export interface RosettaEngineStatus {
	running: boolean;
	socketPath: string;
	dockerVersion?: string;
	apiVersion?: string;
	os?: string;
	arch?: string;
	containersRunning?: number;
	containersPaused?: number;
	containersStopped?: number;
	images?: number;
	error?: string;
}

export interface RosettaDaemonConfig {
	raw: string;
	registryMirrors: string[];
	insecureRegistries: string[];
	ip: string;
	extra: Record<string, unknown>;
}

export interface RosettaRegistryProbeStep {
	name: string;
	status: 'ok' | 'error' | 'skipped';
	durationMs: number;
	detail?: string;
}

export interface RosettaRegistryProbeResult {
	target: string;
	ok: boolean;
	totalMs: number;
	failedStep?: string;
	error?: string;
	steps: RosettaRegistryProbeStep[];
}

export interface RosettaDisplayState {
	containerId: string;
	ready: boolean;
	kmsActive: boolean;
	surfaceAttached: boolean;
	width: number;
	height: number;
	refreshMhz: number;
	gpuVendor: string;
	gpuRenderer: string;
	gpuVersion: string;
	vulkanSupported: boolean;
	vulkanDevice: string;
	vulkanVersion: string;
	zinkCapable: boolean;
	imeActive: boolean;
}

export const ROSETTA_DISPLAY_LABEL = 'dev.asl.display';
export const ROSETTA_AUDIO_LABEL = 'dev.asl.audio';
export const ROSETTA_CODEC_LABEL = 'dev.asl.codec';
export const ROSETTA_CAMERA_LABEL = 'dev.asl.camera';

export function isLocalRosettaEnvironment(environmentId: string | undefined | null): boolean {
	return isRosettaBridgeAvailable() && environmentId === '0';
}

export function isRosettaDisplayEnabled(labels: Record<string, string> | undefined | null): boolean {
	return labels?.[ROSETTA_DISPLAY_LABEL] === 'true';
}

interface NativeWebMessageBridge {
	postMessage(message: string): void;
	onmessage: ((event: MessageEvent<string>) => void) | null;
}

declare global {
	interface Window {
		rosettaBridge?: NativeWebMessageBridge;
	}
}

type PendingCall = {
	resolve: (value: unknown) => void;
	reject: (reason: Error) => void;
	timer: ReturnType<typeof setTimeout>;
};

let seq = 0;
let listenerAttached = false;
let firstPageReported = false;
const pending = new Map<string, PendingCall>();

function getBridge(): NativeWebMessageBridge | null {
	if (typeof window === 'undefined') return null;
	return window.rosettaBridge ?? null;
}

export function isRosettaBridgeAvailable(): boolean {
	return getBridge() !== null;
}

type FirstPage = { kind: 'containers' | 'prompt' } | { kind: 'error'; detail: string };

export function reportFirstPage(page: FirstPage): void {
	const bridge = getBridge();
	if (!bridge || firstPageReported) return;
	bridge.postMessage(JSON.stringify({ method: 'firstPage', params: page }));
	firstPageReported = true;
}

function ensureListener(bridge: NativeWebMessageBridge): void {
	if (listenerAttached) return;
	listenerAttached = true;
	bridge.onmessage = (event: MessageEvent<string>) => {
		let parsed: { id?: string; ok?: boolean; result?: unknown; error?: string };
		try {
			parsed = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
		} catch {
			return;
		}
		if (!parsed.id) return;
		const entry = pending.get(parsed.id);
		if (!entry) return;
		pending.delete(parsed.id);
		clearTimeout(entry.timer);
		if (parsed.ok) {
			entry.resolve(parsed.result);
		} else {
			entry.reject(new Error(parsed.error || 'Rosetta bridge request failed'));
		}
	};
}

function callBridge<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<T> {
	const bridge = getBridge();
	if (!bridge) {
		return Promise.reject(new Error('Rosetta Android bridge is not available in an external browser'));
	}
	ensureListener(bridge);
	const id = `r-${++seq}-${Date.now()}`;
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => {
			pending.delete(id);
			reject(new Error(`Rosetta bridge timeout calling ${method}`));
		}, timeoutMs);
		pending.set(id, {
			resolve: resolve as (value: unknown) => void,
			reject,
			timer
		});
		try {
			bridge.postMessage(JSON.stringify({ id, method, params }));
		} catch (error) {
			pending.delete(id);
			clearTimeout(timer);
			reject(error instanceof Error ? error : new Error(String(error)));
		}
	});
}

export async function getRosettaEngineStatus(): Promise<RosettaEngineStatus> {
	return callBridge<RosettaEngineStatus>('getStatus');
}

export async function getRosettaDaemonConfig(): Promise<RosettaDaemonConfig> {
	const raw = await callBridge<string>('readConfig');
	return parseDaemonConfig(raw);
}

export async function updateRosettaDaemonConfig(config: RosettaDaemonConfig): Promise<void> {
	const payload: Record<string, unknown> = { ...config.extra };
	if (config.registryMirrors.length > 0) {
		payload['registry-mirrors'] = config.registryMirrors;
	} else {
		delete payload['registry-mirrors'];
	}
	if (config.insecureRegistries.length > 0) {
		payload['insecure-registries'] = config.insecureRegistries;
	} else {
		delete payload['insecure-registries'];
	}
	const trimmedIp = config.ip.trim();
	if (trimmedIp) {
		payload['ip'] = trimmedIp;
	} else {
		delete payload['ip'];
	}
	await callBridge<void>('updateConfig', { configJson: JSON.stringify(payload, null, 2) });
}

export async function probeRosettaRegistry(target: string): Promise<RosettaRegistryProbeResult> {
	const raw = await callBridge<string>('probeRegistry', { target }, 25_000);
	return JSON.parse(raw) as RosettaRegistryProbeResult;
}

export async function openRosettaDisplay(params: {
	containerId: string;
	containerName?: string;
	dark?: boolean;
	oled?: boolean;
}): Promise<void> {
	const root = typeof document !== 'undefined' ? document.documentElement : null;
	const dark = params.dark ?? (root ? root.classList.contains('dark') : false);
	const oled = params.oled ?? (root ? root.classList.contains('oled') : false);
	await callBridge<{ ok: boolean }>('openDisplay', {
		containerId: params.containerId,
		containerName: params.containerName ?? params.containerId.slice(0, 12),
		dark,
		oled
	});
}

export async function getRosettaDisplayState(containerId: string): Promise<RosettaDisplayState | null> {
	return callBridge<RosettaDisplayState | null>('getDisplayState', { containerId });
}

export async function listRosettaDisplays(): Promise<RosettaDisplayState[]> {
	return callBridge<RosettaDisplayState[]>('listDisplays');
}

export async function openRosettaPermissions(): Promise<void> {
	await callBridge<{ ok: boolean }>('openPermissions');
}

export function parseDaemonConfig(raw: string): RosettaDaemonConfig {
	const obj = (raw.trim() ? JSON.parse(raw) : {}) as Record<string, unknown>;
	const registryMirrors = Array.isArray(obj['registry-mirrors'])
		? obj['registry-mirrors'].filter((v): v is string => typeof v === 'string')
		: [];
	const insecureRegistries = Array.isArray(obj['insecure-registries'])
		? obj['insecure-registries'].filter((v): v is string => typeof v === 'string')
		: [];
	const ip = typeof obj['ip'] === 'string' ? obj['ip'] : '';
	const extra = { ...obj };
	delete extra['registry-mirrors'];
	delete extra['insecure-registries'];
	delete extra['ip'];
	return { raw, registryMirrors, insecureRegistries, ip, extra };
}
