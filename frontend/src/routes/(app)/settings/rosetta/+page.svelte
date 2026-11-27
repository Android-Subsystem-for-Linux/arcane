<script lang="ts">
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';

	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import {
		getRosettaDaemonConfig,
		getRosettaEngineStatus,
		isRosettaBridgeAvailable,
		probeRosettaRegistry,
		updateRosettaDaemonConfig,
		type RosettaDaemonConfig,
		type RosettaEngineStatus,
		type RosettaRegistryProbeResult
	} from '#lib/rosetta/bridge.js';

	const bridgeAvailable = isRosettaBridgeAvailable();

	let loading = $state(false);
	let saving = $state(false);
	let status = $state<RosettaEngineStatus | null>(null);
	let config = $state<RosettaDaemonConfig>({
		raw: '{}',
		registryMirrors: [],
		insecureRegistries: [],
		ip: '127.0.0.1',
		extra: {}
	});

	let newMirror = $state('');
	let newInsecure = $state('');
	let probeTarget = $state('https://registry-1.docker.io');
	let probing = $state(false);
	let probeResult = $state<RosettaRegistryProbeResult | null>(null);
	let initialIp = $state('127.0.0.1');

	async function loadAll() {
		if (!bridgeAvailable) return;
		loading = true;
		try {
			const [st, cfg] = await Promise.all([getRosettaEngineStatus(), getRosettaDaemonConfig()]);
			status = st;
			config = cfg;
			initialIp = cfg.ip;
			if (cfg.registryMirrors.length > 0 && probeTarget === 'https://registry-1.docker.io') {
				probeTarget = cfg.registryMirrors[0] ?? probeTarget;
			}
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Failed to load Rosetta engine settings');
		} finally {
			loading = false;
		}
	}

	onMount(() => {
		void loadAll();
	});

	function addMirror() {
		const trimmed = newMirror.trim();
		if (!trimmed) return;
		if (!config.registryMirrors.includes(trimmed)) {
			config = { ...config, registryMirrors: [...config.registryMirrors, trimmed] };
		}
		newMirror = '';
	}

	function removeMirror(mirror: string) {
		config = { ...config, registryMirrors: config.registryMirrors.filter((m) => m !== mirror) };
	}

	function addInsecure() {
		const trimmed = newInsecure.trim();
		if (!trimmed) return;
		if (!config.insecureRegistries.includes(trimmed)) {
			config = { ...config, insecureRegistries: [...config.insecureRegistries, trimmed] };
		}
		newInsecure = '';
	}

	function removeInsecure(entry: string) {
		config = { ...config, insecureRegistries: config.insecureRegistries.filter((e) => e !== entry) };
	}

	async function saveConfig() {
		if (!bridgeAvailable) return;
		saving = true;
		try {
			const ipChanged = config.ip.trim() !== initialIp.trim();
			await updateRosettaDaemonConfig(config);
			initialIp = config.ip.trim();
			toast.success(
				ipChanged
					? 'Saved daemon.json and live-reloaded mirrors. Bind address changes apply after engine restart.'
					: 'Saved daemon.json and live-reloaded engine configuration (SIGHUP).'
			);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Failed to save daemon.json');
		} finally {
			saving = false;
		}
	}

	async function runProbe(target = probeTarget) {
		const trimmed = target.trim();
		if (!trimmed || !bridgeAvailable) return;
		probeTarget = trimmed;
		probing = true;
		probeResult = null;
		try {
			probeResult = await probeRosettaRegistry(trimmed);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Registry connectivity test failed');
		} finally {
			probing = false;
		}
	}
</script>

<div class="rosetta-panel mx-auto max-w-4xl space-y-6 pb-8">
	<div class="flex flex-wrap items-center justify-between gap-3">
		<div>
			<h1 class="text-2xl font-bold tracking-tight">Rosetta Engine</h1>
			<p class="text-sm text-muted-foreground">
				Engine status, registry mirrors, port bind address, and mirror connectivity diagnostics.
			</p>
		</div>
		<div class="flex items-center gap-2">
			<Button variant="outline" size="sm" href={resolve('/(app)/images/registries')}>
				Registry Credentials & Browse
			</Button>
			{#if bridgeAvailable}
				<Button variant="outline" size="sm" disabled={loading} onclick={() => loadAll()}>
					{loading ? 'Refreshing…' : 'Refresh'}
				</Button>
			{/if}
		</div>
	</div>

	{#if !bridgeAvailable}
		<Card.Root class="border-warning/50 bg-warning/10">
			<Card.Header>
				<Card.Title class="text-base">External Browser Mode</Card.Title>
				<Card.Description>
					This page edits <code class="font-mono">daemon.json</code> and runs engine probes through the Rosetta Android WebView
					bridge. Open Rosetta inside the Android app to manage engine settings live.
				</Card.Description>
			</Card.Header>
		</Card.Root>
	{/if}

	<Card.Root>
		<Card.Header>
			<div class="flex items-center justify-between gap-2">
				<div>
					<Card.Title>Engine Status</Card.Title>
					<Card.Description>Embedded dockerd + containerd running in the Rosetta engine Worker</Card.Description>
				</div>
				<Badge variant={status?.running ? 'default' : 'secondary'}>
					{status?.running ? 'Running' : bridgeAvailable ? 'Checking…' : 'Unavailable'}
				</Badge>
			</div>
		</Card.Header>
		<Card.Content>
			<div class="grid grid-cols-1 gap-3 @[34rem]:grid-cols-2 @[50rem]:grid-cols-3">
				<div class="rounded-xl border border-border/70 bg-muted/40 p-3">
					<div class="text-xs text-muted-foreground">Docker Version</div>
					<div class="mt-1 font-mono text-sm font-semibold">{status?.dockerVersion ?? '--'}</div>
				</div>
				<div class="rounded-xl border border-border/70 bg-muted/40 p-3">
					<div class="text-xs text-muted-foreground">Platforms</div>
					<div class="mt-1 font-mono text-sm font-semibold">linux/arm64, linux/amd64</div>
				</div>
				<div class="rounded-xl border border-border/70 bg-muted/40 p-3">
					<div class="text-xs text-muted-foreground">Containers / Images</div>
					<div class="mt-1 text-sm font-semibold">
						{status ? `${status.containersRunning ?? 0} running · ${status.images ?? 0} images` : '--'}
					</div>
				</div>
			</div>
			{#if status?.socketPath}
				<p class="mt-3 truncate font-mono text-xs text-muted-foreground">Socket: {status.socketPath}</p>
			{/if}
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title>Registry Mirrors & Insecure Registries</Card.Title>
			<Card.Description>
				Stored in <code class="font-mono">daemon.json</code> (<code class="font-mono">registry-mirrors</code> and
				<code class="font-mono">insecure-registries</code>) and live-reloaded via <code class="font-mono">SIGHUP</code>.
			</Card.Description>
		</Card.Header>
		<Card.Content class="space-y-5">
			<div class="space-y-2.5">
				<Label for="rosetta-new-mirror">Registry Mirrors</Label>
				<div class="flex gap-2">
					<Input
						id="rosetta-new-mirror"
						placeholder="https://mirror.example.com"
						bind:value={newMirror}
						disabled={!bridgeAvailable}
						onkeydown={(e) => e.key === 'Enter' && (e.preventDefault(), addMirror())}
					/>
					<Button type="button" variant="secondary" disabled={!bridgeAvailable} onclick={addMirror}>Add</Button>
				</div>
				{#if config.registryMirrors.length > 0}
					<ul class="space-y-2">
						{#each config.registryMirrors as mirror (mirror)}
							<li class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/30 px-3 py-2">
								<span class="min-w-0 flex-1 truncate font-mono text-xs">{mirror}</span>
								<div class="flex items-center gap-1.5">
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={!bridgeAvailable || probing}
										onclick={() => runProbe(mirror)}
									>
										Test
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										disabled={!bridgeAvailable}
										onclick={() => removeMirror(mirror)}
									>
										Remove
									</Button>
								</div>
							</li>
						{/each}
					</ul>
				{:else}
					<p class="text-xs text-muted-foreground">No mirrors configured; pulls go directly to upstream registries.</p>
				{/if}
			</div>

			<div class="space-y-2.5">
				<Label for="rosetta-new-insecure">Insecure / Plain-HTTP Registries</Label>
				<div class="flex gap-2">
					<Input
						id="rosetta-new-insecure"
						placeholder="192.168.1.10:5000"
						bind:value={newInsecure}
						disabled={!bridgeAvailable}
						onkeydown={(e) => e.key === 'Enter' && (e.preventDefault(), addInsecure())}
					/>
					<Button type="button" variant="secondary" disabled={!bridgeAvailable} onclick={addInsecure}>Add</Button>
				</div>
				{#if config.insecureRegistries.length > 0}
					<ul class="space-y-2">
						{#each config.insecureRegistries as entry (entry)}
							<li class="flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/30 px-3 py-2">
								<span class="truncate font-mono text-xs">{entry}</span>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									disabled={!bridgeAvailable}
									onclick={() => removeInsecure(entry)}
								>
									Remove
								</Button>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title>Published Port Bind Address</Card.Title>
			<Card.Description>
				Default host IP for <code class="font-mono">-p</code> port publishing (<code class="font-mono">daemon.json</code>
				<code class="font-mono">ip</code>). Defaults to <code class="font-mono">127.0.0.1</code> for local-only access; use
				<code class="font-mono">0.0.0.0</code> to expose published ports on the LAN.
			</Card.Description>
		</Card.Header>
		<Card.Content class="space-y-3">
			<div class="flex flex-wrap gap-2">
				<Button
					type="button"
					size="sm"
					variant={config.ip === '127.0.0.1' || config.ip === '' ? 'default' : 'outline'}
					disabled={!bridgeAvailable}
					onclick={() => (config = { ...config, ip: '127.0.0.1' })}
				>
					127.0.0.1 (Local only)
				</Button>
				<Button
					type="button"
					size="sm"
					variant={config.ip === '0.0.0.0' ? 'default' : 'outline'}
					disabled={!bridgeAvailable}
					onclick={() => (config = { ...config, ip: '0.0.0.0' })}
				>
					0.0.0.0 (LAN)
				</Button>
			</div>
			<div class="max-w-xs space-y-1.5">
				<Label for="rosetta-bind-ip">Bind IP Address</Label>
				<Input
					id="rosetta-bind-ip"
					placeholder="127.0.0.1"
					bind:value={config.ip}
					disabled={!bridgeAvailable}
				/>
			</div>
		</Card.Content>
		<Card.Footer class="flex justify-end border-t border-border/60 pt-4">
			<Button type="button" disabled={!bridgeAvailable || saving} onclick={saveConfig}>
				{saving ? 'Saving & Reloading…' : 'Save & Live Reload'}
			</Button>
		</Card.Footer>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title>Mirror Connectivity Test</Card.Title>
			<Card.Description>
				Executed inside the engine process using the same DNS and network egress as <code class="font-mono">docker pull</code>:
				measures DNS, TCP, TLS, <code class="font-mono">/v2/</code>, token auth, and <code class="font-mono">alpine:latest</code>
				manifest HEAD latency.
			</Card.Description>
		</Card.Header>
		<Card.Content class="space-y-4">
			<div class="flex flex-wrap gap-2">
				<Input
					class="min-w-[14rem] flex-1"
					placeholder="https://registry-1.docker.io"
					bind:value={probeTarget}
					disabled={!bridgeAvailable || probing}
					onkeydown={(e) => e.key === 'Enter' && (e.preventDefault(), runProbe())}
				/>
				<Button type="button" disabled={!bridgeAvailable || probing} onclick={() => runProbe()}>
					{probing ? 'Testing…' : 'Run Test'}
				</Button>
			</div>

			<div class="flex flex-wrap gap-1.5">
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={!bridgeAvailable || probing}
					onclick={() => runProbe('https://registry-1.docker.io')}
				>
					Docker Hub
				</Button>
				{#each config.registryMirrors as mirror (mirror)}
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={!bridgeAvailable || probing}
						onclick={() => runProbe(mirror)}
					>
						{mirror}
					</Button>
				{/each}
			</div>

			{#if probeResult}
				<div class="space-y-3 rounded-xl border border-border/70 bg-muted/30 p-4">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex items-center gap-2">
							<Badge variant={probeResult.ok ? 'default' : 'destructive'}>
								{probeResult.ok ? 'Reachable' : `Failed at ${probeResult.failedStep || 'probe'}`}
							</Badge>
							<span class="font-mono text-xs">{probeResult.target}</span>
						</div>
						<span class="font-mono text-xs text-muted-foreground">Total: {probeResult.totalMs} ms</span>
					</div>

					<div class="grid grid-cols-2 gap-2 @[38rem]:grid-cols-3 @[52rem]:grid-cols-6">
						{#each probeResult.steps as step (step.name)}
							<div
								class="rounded-lg border p-2.5 text-xs"
								class:border-success={step.status === 'ok'}
								class:border-destructive={step.status === 'error'}
								class:border-border={step.status === 'skipped'}
							>
								<div class="flex items-center justify-between font-semibold uppercase">
									<span>{step.name}</span>
									<span class="font-mono">{step.status === 'skipped' ? 'skip' : `${step.durationMs}ms`}</span>
								</div>
								{#if step.detail}
									<div class="mt-1 truncate font-mono text-[11px] text-muted-foreground" title={step.detail}>
										{step.detail}
									</div>
								{/if}
							</div>
						{/each}
					</div>

					{#if probeResult.error}
						<p class="rounded-lg bg-destructive/10 p-2.5 font-mono text-xs text-destructive">{probeResult.error}</p>
					{/if}
				</div>
			{/if}
		</Card.Content>
	</Card.Root>
</div>
