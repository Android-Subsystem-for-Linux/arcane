<script lang="ts">
	import { resolve } from '$app/paths';

	import { ArrowRightIcon } from '#lib/icons/index.js';
	import { m } from '#lib/paraglide/messages.js';

	import { EngineStats, type EngineUsage } from './engine-stats.svelte.js';

	let { onNavigate }: { onNavigate?: () => void } = $props();

	const engine = new EngineStats();
	$effect(() => engine.connect());
</script>

{#snippet metric(label: string, value: EngineUsage)}
	<div class="min-w-0" title={value.detail}>
		<div class="flex items-baseline justify-between gap-1 text-xs">
			<span class="text-muted-foreground">{label}</span>
			<span class="font-semibold tabular-nums">{value.text}</span>
		</div>
		<div class="mt-1.5 h-1 overflow-hidden rounded-full bg-foreground/10">
			<div class="meter h-full rounded-full bg-primary" style:--fill={(value.percent ?? 0) / 100}></div>
		</div>
	</div>
{/snippet}

<a
	href={resolve('/(app)/settings/rosetta')}
	onclick={onNavigate}
	data-testid="rosetta-engine-card"
	class="block rounded-3xl border border-border/60 bg-muted/40 p-4 transition-colors active:bg-muted/70"
>
	<div class="flex items-center gap-2.5">
		<span
			class="size-2.5 shrink-0 rounded-full"
			class:bg-success={engine.online}
			class:bg-warning={!engine.online}
			aria-hidden="true"
		></span>
		<span class="text-base font-semibold">{m.layout_title()}</span>
		<span class="truncate text-sm text-muted-foreground">
			{engine.online ? m.rosetta_engine_running() : m.rosetta_engine_connecting()}
		</span>
		<ArrowRightIcon class="ml-auto size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
	</div>
	<div class="mt-4 grid grid-cols-3 gap-4">
		{@render metric('CPU', engine.cpu)}
		{@render metric(m.rosetta_metric_memory(), engine.memory)}
		{@render metric(m.rosetta_metric_disk(), engine.disk)}
	</div>
</a>

<style>
	.meter {
		transform: scaleX(var(--fill));
		transform-origin: left;
		transition: transform 400ms ease-out;
	}
</style>
