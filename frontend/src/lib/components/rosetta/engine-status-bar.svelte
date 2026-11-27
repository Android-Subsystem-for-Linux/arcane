<script lang="ts">
	import { browser } from '$app/env';
	import { resolve } from '$app/paths';
	import { onDestroy } from 'svelte';

	import { environmentStatusStore } from '#lib/stores/environment-status.store.svelte.js';
	import { environmentStore } from '#lib/stores/environment.store.svelte.js';
	import type { SystemStats } from '#lib/types/system.js';
	import { bytes } from '#lib/utils/formatting.js';
	import { createStatsWebSocket, type ReconnectingWebSocket } from '#lib/utils/ws.js';

	let { compact = false }: { compact?: boolean } = $props();

	let stats = $state<SystemStats | null>(null);
	let connected = $state(false);
	let ws: ReconnectingWebSocket<SystemStats> | null = null;
	let activeEnvId = $state<string | null>(null);

	const envId = $derived(
		environmentStore.shown[0]?.id ?? environmentStore.getLocalEnvironment()?.id ?? environmentStore.available[0]?.id ?? '0'
	);
	const engineOnline = $derived(connected || environmentStatusStore.streamConnected);

	$effect(() => {
		if (!browser) return;
		const targetEnv = envId;
		if (activeEnvId === targetEnv && ws) return;
		ws?.close();
		activeEnvId = targetEnv;
		ws = createStatsWebSocket({
			getEnvId: () => targetEnv,
			onOpen: () => {
				connected = true;
			},
			onMessage: (next) => {
				connected = true;
				stats = next;
			},
			onError: () => {
				connected = false;
			},
			onClose: () => {
				connected = false;
			}
		});
		void ws.connect();
	});

	onDestroy(() => {
		ws?.close();
		ws = null;
	});

	const cpuText = $derived(stats ? `${Math.round(stats.cpuUsage)}%` : '--');
	const memPct = $derived(stats && stats.memoryTotal > 0 ? Math.round((stats.memoryUsage / stats.memoryTotal) * 100) : null);
	const memText = $derived(
		stats && stats.memoryTotal > 0 ? `${bytes.format(stats.memoryUsage)} / ${bytes.format(stats.memoryTotal)}` : '--'
	);
	const diskPct = $derived(
		stats && stats.diskTotal && stats.diskTotal > 0 && stats.diskUsage != null
			? Math.round((stats.diskUsage / stats.diskTotal) * 100)
			: null
	);
	const diskText = $derived(
		stats && stats.diskTotal && stats.diskTotal > 0 && stats.diskUsage != null
			? `${bytes.format(stats.diskUsage)} / ${bytes.format(stats.diskTotal)}`
			: '--'
	);
</script>

<footer
	data-testid="rosetta-status-bar"
	class="rosetta-status-bar rosetta-panel flex shrink-0 items-center justify-between gap-2 border-t border-border/70 bg-sidebar/95 px-3 text-xs text-sidebar-foreground backdrop-blur-md"
	class:rosetta-status-bar-compact={compact}
>
	<div class="flex min-w-0 items-center gap-2">
		<span
			class="size-2 shrink-0 rounded-full"
			class:bg-success={engineOnline}
			class:bg-warning={!engineOnline}
			aria-hidden="true"
		></span>
		<span class="truncate font-medium">
			{engineOnline ? 'Engine Running' : 'Connecting…'}
		</span>
		{#if stats?.architecture}
			<span class="hidden text-muted-foreground @[34rem]:inline">· {stats.architecture}</span>
		{/if}
	</div>

	<div class="flex shrink-0 items-center gap-3 tabular-nums">
		<span class="flex items-center gap-1" title="CPU">
			<span class="text-muted-foreground">CPU</span>
			<span class="font-medium text-primary-text">{cpuText}</span>
		</span>

		<span class="flex items-center gap-1" title={memText}>
			<span class="text-muted-foreground">MEM</span>
			<span class="font-medium">{memPct !== null ? `${memPct}%` : '--'}</span>
			<span class="hidden text-muted-foreground @[44rem]:inline">({memText})</span>
		</span>

		<span class="flex items-center gap-1" title={diskText}>
			<span class="text-muted-foreground">DISK</span>
			<span class="font-medium">{diskPct !== null ? `${diskPct}%` : '--'}</span>
			<span class="hidden text-muted-foreground @[54rem]:inline">({diskText})</span>
		</span>

		<a
			href={resolve('/(app)/settings/rosetta')}
			class="rounded-full bg-primary/15 px-2 py-0.5 font-medium text-primary-text transition-colors hover:bg-primary/25"
		>
			Rosetta
		</a>
	</div>
</footer>

<style>
	.rosetta-status-bar {
		height: calc(2rem + var(--rosetta-inset-bottom, env(safe-area-inset-bottom, 0px)));
		padding-bottom: var(--rosetta-inset-bottom, env(safe-area-inset-bottom, 0px));
		padding-left: max(0.75rem, var(--rosetta-inset-left, 0px));
		padding-right: max(0.75rem, var(--rosetta-inset-right, 0px));
	}

	.rosetta-status-bar-compact {
		height: 1.75rem;
		padding-bottom: 0;
		border-top: 0;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
	}
</style>
