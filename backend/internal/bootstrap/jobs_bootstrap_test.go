package bootstrap

import (
	"context"
	"errors"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-openapi/testify/v2/require"
	"go.uber.org/fx/fxtest"

	"getarcane.dev/arcane/v3/internal/config"
	imageInternal "getarcane.dev/arcane/v3/internal/image"
	"getarcane.dev/arcane/v3/internal/scheduler"
	vulnerabilityInternal "getarcane.dev/arcane/v3/internal/vulnerability"
	"getarcane.dev/types/v3"
)

type (
	settingsSubscriptionStub struct {
		featureCallbacks []func([]types.SettingUpdate)
	}

	settingsSubscriptionSchedulerStub struct {
		rescheduled chan struct{}
		jobs        []string
	}

	settingsSubscriptionKeysStub struct {
		subscribedKeys [][]string
	}
)

func (s *settingsSubscriptionStub) SubscribeSettingsChanges(keys []string, callback func([]types.SettingUpdate)) func() {
	if slices.Contains(keys, types.FeatureVulnerabilityManagementSettingKey) {
		s.featureCallbacks = append(s.featureCallbacks, callback)
	}
	return func() {}
}

func (s *settingsSubscriptionSchedulerStub) AddJob(_ context.Context, job types.SchedulerJob) error {
	if job != nil {
		s.jobs = append(s.jobs, job.Name())
	}
	select {
	case <-s.rescheduled:
	default:
		close(s.rescheduled)
	}
	return nil
}

func TestFeatureChangeReschedulesScanAndPatchJobs(t *testing.T) {
	lifecycle := fxtest.NewLifecycle(t)
	settings := &settingsSubscriptionStub{}
	schedulerStub := &settingsSubscriptionSchedulerStub{rescheduled: make(chan struct{})}
	require.NoError(t, setupSettingsSubscriptions(settingsSubscriptionsParams{
		Lifecycle:         lifecycle,
		LifecycleCtx:      t.Context(),
		Config:            &config.Config{},
		Scheduler:         schedulerStub,
		Settings:          settings,
		VulnerabilityScan: scheduler.NewVulnerabilityScanJob(nil, &vulnerabilityInternal.VulnerabilityService{}, nil, nil),
		VulnerabilityRisk: scheduler.NewVulnerabilityRiskJob(nil, nil),
		AutoPatch:         scheduler.NewAutoPatchJob(nil, &imageInternal.ImageService{}, nil, nil),
	}))
	require.Len(t, settings.featureCallbacks, 3)
	for _, callback := range settings.featureCallbacks {
		callback([]types.SettingUpdate{{Key: types.FeatureVulnerabilityManagementSettingKey, Value: "false"}})
	}
	require.ElementsMatch(t, []string{scheduler.VulnerabilityScanJobName, scheduler.VulnerabilityRiskJobName, scheduler.AutoPatchJobName}, schedulerStub.jobs)
	stopCtx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	require.NoError(t, lifecycle.Stop(stopCtx))
}

func (s *settingsSubscriptionKeysStub) SubscribeSettingsChanges(keys []string, _ func([]types.SettingUpdate)) func() {
	s.subscribedKeys = append(s.subscribedKeys, keys)
	return func() {}
}

func TestExpiredSessionsCleanupJobMetadata(t *testing.T) {
	meta, ok := types.GetJobMetadata("expired-sessions-cleanup")
	require.True(t, ok)
	require.True(t, meta.ManagerOnly)
}

func TestSetupSettingsSubscriptions_AgentEnabled(t *testing.T) {
	lifecycle := fxtest.NewLifecycle(t)
	settings := &settingsSubscriptionKeysStub{}
	schedulerStub := &settingsSubscriptionSchedulerStub{}
	require.NoError(t, setupSettingsSubscriptions(settingsSubscriptionsParams{
		Lifecycle:    lifecycle,
		LifecycleCtx: t.Context(),
		Config:       &config.Config{AgentEnabled: true},
		Scheduler:    schedulerStub,
		Settings:     settings,
	}))
	for _, keys := range settings.subscribedKeys {
		require.NotContains(t, keys, "apnsEnabled")
	}
	stopCtx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	require.NoError(t, lifecycle.Stop(stopCtx))
}

func TestStartJobScheduler_NonBlockingHalf2AndSyncHalf1(t *testing.T) {
	lifecycle := fxtest.NewLifecycle(t)
	appCtx, cancelApp := context.WithCancelCause(t.Context())
	defer cancelApp(nil)

	wantStandalone := []types.SchedulerRun{{ID: "standalone-1", ActivityID: "act-1"}}
	wantRecords := []types.SchedulerQueueRecord{{JobID: "job-1", EnvironmentID: "0"}}

	var (
		workflowCalls    atomic.Int32
		coordinatorCalls atomic.Int32
		reconciled       atomic.Bool
		watchersReady    atomic.Bool
		schedulerStarted = make(chan struct{})
		releaseScheduler = make(chan struct{})
		workflowsReadyCh = make(chan struct{})
		mu               sync.Mutex
		order            []string
		gotRecords       []types.SchedulerQueueRecord
		gotStandalone    []types.SchedulerRun
		schedRecords     []types.SchedulerQueueRecord
	)
	recordStep := func(step string) {
		mu.Lock()
		order = append(order, step)
		mu.Unlock()
	}

	startJobSchedulerHooks(lifecycle, appCtx, cancelApp, false, schedulerStartupHooks{
		startWorkflows: func(context.Context) ([]types.SchedulerRun, error) {
			workflowCalls.Add(1)
			return wantStandalone, nil
		},
		startCoordinator: func(context.Context, context.Context) ([]types.SchedulerQueueRecord, error) {
			coordinatorCalls.Add(1)
			return wantRecords, nil
		},
		reconcileStartup: func(_ context.Context, records []types.SchedulerQueueRecord, standalone []types.SchedulerRun) error {
			gotRecords = records
			gotStandalone = standalone
			reconciled.Store(true)
			return nil
		},
		registerBusWatchers: func() error {
			watchersReady.Store(true)
			return nil
		},
		registerAutoSyncJobs: func(context.Context) {
			recordStep("auto-sync")
		},
		startScheduler: func(_ context.Context, records []types.SchedulerQueueRecord) error {
			schedRecords = records
			close(schedulerStarted)
			<-releaseScheduler
			recordStep("start-scheduler")
			return nil
		},
		activateCoordinator: func() {
			recordStep("activate")
		},
		submitStartupJobs: func(context.Context) {
			recordStep("submit-startup")
		},
		resumeUpgradeJob: func(context.Context) {
			recordStep("resume-upgrade")
		},
		workflowsReady: func() {
			recordStep("workflows-ready")
			close(workflowsReadyCh)
		},
		stopCoordinator: func(context.Context) error { return nil },
		stopScheduler:   func(context.Context) error { return nil },
	})

	startCtx, cancelStart := context.WithTimeout(t.Context(), time.Second)
	defer cancelStart()
	// OnStart must return promptly while startScheduler is still blocked.
	require.NoError(t, lifecycle.Start(startCtx))
	require.True(t, reconciled.Load(), "reconcileStartup must complete synchronously before OnStart returns")
	require.True(t, watchersReady.Load(), "bus watchers must register synchronously before OnStart returns")
	require.Equal(t, int32(1), workflowCalls.Load())
	require.Equal(t, int32(1), coordinatorCalls.Load())
	require.Equal(t, wantRecords, gotRecords)
	require.Equal(t, wantStandalone, gotStandalone)

	select {
	case <-schedulerStarted:
	case <-time.After(time.Second):
		t.Fatal("background scheduler goroutine did not start")
	}

	close(releaseScheduler)
	select {
	case <-workflowsReadyCh:
	case <-time.After(time.Second):
		t.Fatal("background scheduler goroutine did not reach workflowsReady")
	}

	require.Equal(t, wantRecords, schedRecords)
	mu.Lock()
	require.Equal(t, []string{"auto-sync", "start-scheduler", "activate", "submit-startup", "resume-upgrade", "workflows-ready"}, order)
	mu.Unlock()

	stopCtx, cancelStop := context.WithTimeout(t.Context(), time.Second)
	defer cancelStop()
	require.NoError(t, lifecycle.Stop(stopCtx))
}

func TestStartJobScheduler_OnStopCancelsAndJoinsBeforeStoppingServices(t *testing.T) {
	lifecycle := fxtest.NewLifecycle(t)
	appCtx, cancelApp := context.WithCancelCause(t.Context())
	defer cancelApp(nil)

	var (
		appCanceled      atomic.Bool
		schedulerEntered = make(chan struct{})
		mu               sync.Mutex
		events           []string
	)
	recordEvent := func(ev string) {
		mu.Lock()
		events = append(events, ev)
		mu.Unlock()
	}

	startJobSchedulerHooks(lifecycle, appCtx, func(err error) {
		if err != nil {
			appCanceled.Store(true)
		}
		cancelApp(err)
	}, false, schedulerStartupHooks{
		startWorkflows:   func(context.Context) ([]types.SchedulerRun, error) { return nil, nil },
		startCoordinator: func(context.Context, context.Context) ([]types.SchedulerQueueRecord, error) { return nil, nil },
		reconcileStartup: func(context.Context, []types.SchedulerQueueRecord, []types.SchedulerRun) error { return nil },
		startScheduler: func(ctx context.Context, _ []types.SchedulerQueueRecord) error {
			close(schedulerEntered)
			<-ctx.Done()
			time.Sleep(15 * time.Millisecond)
			recordEvent("bg-exited")
			return ctx.Err()
		},
		stopCoordinator: func(context.Context) error {
			recordEvent("stop-coordinator")
			return nil
		},
		stopScheduler: func(context.Context) error {
			recordEvent("stop-scheduler")
			return nil
		},
	})

	startCtx, cancelStart := context.WithTimeout(t.Context(), time.Second)
	defer cancelStart()
	require.NoError(t, lifecycle.Start(startCtx))

	select {
	case <-schedulerEntered:
	case <-time.After(time.Second):
		t.Fatal("startScheduler never entered")
	}

	stopCtx, cancelStop := context.WithTimeout(t.Context(), time.Second)
	defer cancelStop()
	require.NoError(t, lifecycle.Stop(stopCtx))

	require.False(t, appCanceled.Load(), "normal shutdown cancellation must not trigger cancelApp error")
	mu.Lock()
	require.Equal(t, []string{"bg-exited", "stop-coordinator", "stop-scheduler"}, events)
	mu.Unlock()
}

func TestStartJobScheduler_BackgroundErrorCancelsApp(t *testing.T) {
	lifecycle := fxtest.NewLifecycle(t)
	appCtx, cancelApp := context.WithCancelCause(t.Context())
	defer cancelApp(nil)

	sentinel := errors.New("corrupt schedule store")
	var (
		activated      atomic.Bool
		workflowsReady atomic.Bool
		causeCh        = make(chan error, 1)
	)

	startJobSchedulerHooks(lifecycle, appCtx, func(err error) {
		causeCh <- err
		cancelApp(err)
	}, false, schedulerStartupHooks{
		startWorkflows:   func(context.Context) ([]types.SchedulerRun, error) { return nil, nil },
		startCoordinator: func(context.Context, context.Context) ([]types.SchedulerQueueRecord, error) { return nil, nil },
		reconcileStartup: func(context.Context, []types.SchedulerQueueRecord, []types.SchedulerRun) error { return nil },
		startScheduler: func(context.Context, []types.SchedulerQueueRecord) error {
			return sentinel
		},
		activateCoordinator: func() { activated.Store(true) },
		workflowsReady:      func() { workflowsReady.Store(true) },
		stopCoordinator:     func(context.Context) error { return nil },
		stopScheduler:       func(context.Context) error { return nil },
	})

	startCtx, cancelStart := context.WithTimeout(t.Context(), time.Second)
	defer cancelStart()
	require.NoError(t, lifecycle.Start(startCtx))

	select {
	case cause := <-causeCh:
		require.ErrorIs(t, cause, sentinel)
	case <-time.After(time.Second):
		t.Fatal("expected cancelApp to be called on background StartScheduler failure")
	}

	require.False(t, activated.Load())
	require.False(t, workflowsReady.Load())

	stopCtx, cancelStop := context.WithTimeout(t.Context(), time.Second)
	defer cancelStop()
	require.NoError(t, lifecycle.Stop(stopCtx))
}

func TestStartJobScheduler_AgentModeSkipsUpgradeResume(t *testing.T) {
	lifecycle := fxtest.NewLifecycle(t)
	appCtx, cancelApp := context.WithCancelCause(t.Context())
	defer cancelApp(nil)

	var (
		upgradeResumed   atomic.Bool
		workflowsReadyCh = make(chan struct{})
	)

	startJobSchedulerHooks(lifecycle, appCtx, cancelApp, true, schedulerStartupHooks{
		startWorkflows:   func(context.Context) ([]types.SchedulerRun, error) { return nil, nil },
		startCoordinator: func(context.Context, context.Context) ([]types.SchedulerQueueRecord, error) { return nil, nil },
		reconcileStartup: func(context.Context, []types.SchedulerQueueRecord, []types.SchedulerRun) error { return nil },
		startScheduler:   func(context.Context, []types.SchedulerQueueRecord) error { return nil },
		resumeUpgradeJob: func(context.Context) { upgradeResumed.Store(true) },
		workflowsReady:   func() { close(workflowsReadyCh) },
		stopCoordinator:  func(context.Context) error { return nil },
		stopScheduler:    func(context.Context) error { return nil },
	})

	startCtx, cancelStart := context.WithTimeout(t.Context(), time.Second)
	defer cancelStart()
	require.NoError(t, lifecycle.Start(startCtx))

	select {
	case <-workflowsReadyCh:
	case <-time.After(time.Second):
		t.Fatal("workflowsReady not called in agent mode")
	}
	require.False(t, upgradeResumed.Load())

	stopCtx, cancelStop := context.WithTimeout(t.Context(), time.Second)
	defer cancelStop()
	require.NoError(t, lifecycle.Stop(stopCtx))
}
