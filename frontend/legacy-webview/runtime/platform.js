// Lightweight JS stdlib + Web Platform polyfills for Chromium 74-124 (Android 10+ WebViews).
// Loaded only when the engine lacks modern APIs; Chrome 125+ skips this file completely.
// Chromium 74 already provides ES Modules, BigInt (and full temporal-polyfill), globalThis,
// Object.fromEntries, Array.flat/flatMap, String.trimStart/trimEnd/matchAll, queueMicrotask,
// new EventTarget(), Element.toggleAttribute, CSSStyleSheet.replaceSync, AbortController,
// ResizeObserver, Intl.PluralRules, Intl.RelativeTimeFormat, and Intl.ListFormat.

const define = (target, name, value) => {
	if (target && !(name in target)) {
		Object.defineProperty(target, name, { value, configurable: true, writable: true });
	}
};

// --- ES2020-ES2024 standard library ---

define(Object, 'hasOwn', (obj, key) => Object.prototype.hasOwnProperty.call(Object(obj), key));

define(Object, 'groupBy', (items, callback) => {
	const out = Object.create(null);
	let i = 0;
	for (const item of items) {
		const key = callback(item, i++);
		(out[key] ?? (out[key] = [])).push(item);
	}
	return out;
});

define(Map, 'groupBy', (items, callback) => {
	const out = new Map();
	let i = 0;
	for (const item of items) {
		const key = callback(item, i++);
		let list = out.get(key);
		if (!list) {
			list = [];
			out.set(key, list);
		}
		list.push(item);
	}
	return out;
});

const atImpl = function (index) {
	const len = this.length;
	const k = Math.trunc(Number(index)) || 0;
	const idx = k < 0 ? len + k : k;
	return idx < 0 || idx >= len ? undefined : this[idx];
};

const findLastImpl = function (predicate, thisArg) {
	for (let i = this.length - 1; i >= 0; i--) {
		const v = this[i];
		if (predicate.call(thisArg, v, i, this)) return v;
	}
	return undefined;
};

const findLastIndexImpl = function (predicate, thisArg) {
	for (let i = this.length - 1; i >= 0; i--) {
		if (predicate.call(thisArg, this[i], i, this)) return i;
	}
	return -1;
};

define(Array.prototype, 'at', atImpl);
define(Array.prototype, 'findLast', findLastImpl);
define(Array.prototype, 'findLastIndex', findLastIndexImpl);
define(Array.prototype, 'toSorted', function (compareFn) {
	return Array.from(this).sort(compareFn);
});
define(Array.prototype, 'toReversed', function () {
	return Array.from(this).reverse();
});
define(Array.prototype, 'toSpliced', function (start, deleteCount, ...items) {
	const copy = Array.from(this);
	if (arguments.length === 0) return copy;
	if (arguments.length === 1) copy.splice(start);
	else copy.splice(start, deleteCount, ...items);
	return copy;
});
define(Array.prototype, 'with', function (index, value) {
	const copy = Array.from(this);
	const len = copy.length;
	const k = Math.trunc(Number(index)) || 0;
	const idx = k < 0 ? len + k : k;
	if (idx < 0 || idx >= len) throw new RangeError('Invalid index');
	copy[idx] = value;
	return copy;
});

const TypedArrayProto = Object.getPrototypeOf(Uint8Array.prototype);
if (TypedArrayProto) {
	define(TypedArrayProto, 'at', atImpl);
	define(TypedArrayProto, 'findLast', findLastImpl);
	define(TypedArrayProto, 'findLastIndex', findLastIndexImpl);
	define(TypedArrayProto, 'toSorted', function (compareFn) {
		return new this.constructor(this).sort(compareFn);
	});
	define(TypedArrayProto, 'toReversed', function () {
		return new this.constructor(this).reverse();
	});
	define(TypedArrayProto, 'with', function (index, value) {
		const copy = new this.constructor(this);
		const len = copy.length;
		const k = Math.trunc(Number(index)) || 0;
		const idx = k < 0 ? len + k : k;
		if (idx < 0 || idx >= len) throw new RangeError('Invalid index');
		copy[idx] = value;
		return copy;
	});
}

define(String.prototype, 'at', atImpl);

define(String.prototype, 'replaceAll', function (search, replace) {
	const str = String(this);
	if (search instanceof RegExp) {
		if (!search.global) throw new TypeError('String.prototype.replaceAll called with a non-global RegExp argument');
		return str.replace(search, replace);
	}
	const needle = String(search);
	if (needle === '') {
		const chars = Array.from(str);
		if (typeof replace === 'function') {
			let out = String(replace('', 0, str));
			for (let i = 0; i < chars.length; i++) out += chars[i] + String(replace('', i + 1, str));
			return out;
		}
		return String(replace) + chars.join(String(replace)) + String(replace);
	}
	if (typeof replace === 'function') {
		let out = '';
		let pos = 0;
		for (;;) {
			const idx = str.indexOf(needle, pos);
			if (idx === -1) return out + str.slice(pos);
			out += str.slice(pos, idx) + String(replace(needle, idx, str));
			pos = idx + needle.length;
		}
	}
	return str.split(needle).join(String(replace));
});

define(Promise, 'allSettled', (iterable) =>
	Promise.all(
		Array.from(iterable, (item) =>
			Promise.resolve(item).then(
				(value) => ({ status: 'fulfilled', value }),
				(reason) => ({ status: 'rejected', reason })
			)
		)
	)
);

if (typeof AggregateError === 'undefined') {
	window.AggregateError = class AggregateError extends Error {
		constructor(errors, message = '') {
			super(message);
			this.name = 'AggregateError';
			this.errors = Array.from(errors);
		}
	};
}

define(Promise, 'any', (iterable) => {
	const items = Array.from(iterable);
	if (items.length === 0) return Promise.reject(new AggregateError([], 'All promises were rejected'));
	return new Promise((resolve, reject) => {
		const errors = new Array(items.length);
		let rejected = 0;
		items.forEach((item, i) => {
			Promise.resolve(item).then(resolve, (err) => {
				errors[i] = err;
				if (++rejected === items.length) reject(new AggregateError(errors, 'All promises were rejected'));
			});
		});
	});
});

define(Promise, 'withResolvers', () => {
	let resolve;
	let reject;
	const promise = new Promise((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
});

// --- Web Platform APIs (Chrome 75-124) ---

define(URL, 'canParse', (url, base) => {
	try {
		new URL(url, base);
		return true;
	} catch {
		return false;
	}
});

if (typeof window.structuredClone !== 'function') {
	window.structuredClone = (value) => {
		const seen = new WeakMap();
		const clone = (v) => {
			if (v === null || typeof v !== 'object') return v;
			if (seen.has(v)) return seen.get(v);
			if (v instanceof Date) return new Date(v.getTime());
			if (v instanceof RegExp) return new RegExp(v.source, v.flags);
			if (v instanceof ArrayBuffer) return v.slice(0);
			if (ArrayBuffer.isView(v)) {
				const buf = v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
				return new v.constructor(buf);
			}
			if (Array.isArray(v)) {
				const out = [];
				seen.set(v, out);
				for (let i = 0; i < v.length; i++) if (i in v) out[i] = clone(v[i]);
				return out;
			}
			if (v instanceof Map) {
				const out = new Map();
				seen.set(v, out);
				v.forEach((val, key) => out.set(clone(key), clone(val)));
				return out;
			}
			if (v instanceof Set) {
				const out = new Set();
				seen.set(v, out);
				v.forEach((val) => out.add(clone(val)));
				return out;
			}
			if (v instanceof Error) {
				const out = new v.constructor(v.message);
				out.name = v.name;
				if (v.stack) out.stack = v.stack;
				return out;
			}
			const out = Object.create(Object.getPrototypeOf(v) === null ? null : Object.prototype);
			seen.set(v, out);
			for (const key of Object.keys(v)) out[key] = clone(v[key]);
			return out;
		};
		return clone(value);
	};
}

if (window.crypto && !crypto.randomUUID) {
	crypto.randomUUID = () => {
		const b = crypto.getRandomValues(new Uint8Array(16));
		b[6] = (b[6] & 0x0f) | 0x40;
		b[8] = (b[8] & 0x3f) | 0x80;
		const h = Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
		return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
	};
}

// AbortSignal.reason arrived in Chromium 98; patch AbortController.prototype.abort if needed.
if (typeof AbortSignal !== 'undefined' && !('reason' in AbortSignal.prototype)) {
	const reasons = new WeakMap();
	const nativeAbort = AbortController.prototype.abort;
	AbortController.prototype.abort = function (reason) {
		if (!this.signal.aborted) {
			reasons.set(this.signal, reason !== undefined ? reason : new DOMException('This operation was aborted', 'AbortError'));
		}
		return nativeAbort.call(this);
	};
	Object.defineProperty(AbortSignal.prototype, 'reason', {
		configurable: true,
		get() {
			return this.aborted ? reasons.get(this) : undefined;
		}
	});
}

if (typeof AbortSignal !== 'undefined') {
	define(AbortSignal, 'abort', (reason) => {
		const controller = new AbortController();
		controller.abort(reason);
		return controller.signal;
	});
	define(AbortSignal, 'timeout', (ms) => {
		const controller = new AbortController();
		setTimeout(() => controller.abort(new DOMException('signal timed out', 'TimeoutError')), ms);
		return controller.signal;
	});
	define(AbortSignal, 'any', (signals) => {
		const controller = new AbortController();
		for (const signal of signals) {
			if (signal.aborted) {
				controller.abort(signal.reason);
				break;
			}
			signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
		}
		return controller.signal;
	});
	define(AbortSignal.prototype, 'throwIfAborted', function () {
		if (this.aborted) throw this.reason ?? new DOMException('signal is aborted without reason', 'AbortError');
	});
}

if (!window.WeakRef) {
	window.WeakRef = class WeakRef {
		constructor(target) {
			this.target = target;
		}
		deref() {
			return this.target;
		}
	};
}
if (!window.FinalizationRegistry) {
	window.FinalizationRegistry = class FinalizationRegistry {
		register() {}
		unregister() {}
	};
}

for (const proto of [Element.prototype, Document.prototype, DocumentFragment.prototype]) {
	define(proto, 'replaceChildren', function (...nodes) {
		while (this.lastChild) this.removeChild(this.lastChild);
		this.append(...nodes);
	});
}

define(Element.prototype, 'checkVisibility', function (options = {}) {
	if (!this.isConnected) return false;
	const style = getComputedStyle(this);
	if (style.display === 'none') return false;
	if (options.checkVisibilityCSS && (style.visibility === 'hidden' || style.visibility === 'collapse')) return false;
	if (options.checkOpacity && style.opacity === '0') return false;
	return true;
});

// FormData(form, submitter) arrived in Chromium 111 (used by SvelteKit form actions).
if (typeof FormData === 'function') {
	let supportsSubmitter = false;
	try {
		const f = document.createElement('form');
		const b = document.createElement('button');
		b.type = 'submit';
		b.name = '__t';
		b.value = '1';
		f.appendChild(b);
		supportsSubmitter = new FormData(f, b).get('__t') === '1';
	} catch {}
	if (!supportsSubmitter) {
		const NativeFormData = window.FormData;
		window.FormData = function FormData(form, submitter) {
			const fd = form === undefined ? new NativeFormData() : new NativeFormData(form);
			if (submitter && submitter.name) fd.append(submitter.name, submitter.value ?? '');
			return fd;
		};
		window.FormData.prototype = NativeFormData.prototype;
	}
}

// MediaQueryList became an EventTarget in Chromium 82.
const mql = window.matchMedia('all');
const mqlProto = Object.getPrototypeOf(mql);
if (typeof mql.addEventListener !== 'function') {
	mqlProto.addEventListener = function (type, listener) {
		if (type === 'change') this.addListener(listener);
	};
	mqlProto.removeEventListener = function (type, listener) {
		if (type === 'change') this.removeListener(listener);
	};
}

if (typeof Response === 'function') {
	define(Response, 'json', (data, init = {}) => {
		const headers = new Headers(init.headers);
		if (!headers.has('content-type')) headers.set('content-type', 'application/json');
		return new Response(JSON.stringify(data), { ...init, headers });
	});
}

// Intl.NumberFormat({ style: 'unit' }) arrived in Chromium 77 (shipped locales: en, zh-CN, zh-TW).
if (typeof Intl !== 'undefined') {
	let supportsUnitFormat = false;
	try {
		new Intl.NumberFormat('en', { style: 'unit', unit: 'second' });
		supportsUnitFormat = true;
	} catch {}
	if (!supportsUnitFormat) {
		const ZH_UNITS = {
			second: ['秒', '秒'],
			minute: ['分钟', '分鐘'],
			hour: ['小时', '小時'],
			day: ['天', '天'],
			week: ['周', '週'],
			month: ['个月', '個月'],
			quarter: ['季度', '季'],
			year: ['年', '年']
		};
		const zhVariant = (locale) => {
			const lower = String(locale || '').toLowerCase();
			if (!lower.startsWith('zh')) return -1;
			return lower.includes('tw') || lower.includes('hk') || lower.includes('hant') ? 1 : 0;
		};
		const NativeNumberFormat = Intl.NumberFormat;
		const WrappedNumberFormat = function NumberFormat(locales, options) {
			if (options && options.style === 'unit' && options.unit) {
				const cleanUnit = String(options.unit).replace(/s$/, '');
				const base = new NativeNumberFormat(locales);
				const zh = zhVariant(Array.isArray(locales) ? locales[0] : locales);
				return {
					format(value) {
						const num = base.format(value);
						if (zh >= 0) return `${num} ${ZH_UNITS[cleanUnit]?.[zh] ?? cleanUnit}`;
						return `${num} ${Math.abs(Number(value)) === 1 ? cleanUnit : `${cleanUnit}s`}`;
					},
					resolvedOptions: () => base.resolvedOptions()
				};
			}
			return new NativeNumberFormat(locales, options);
		};
		WrappedNumberFormat.prototype = NativeNumberFormat.prototype;
		WrappedNumberFormat.supportedLocalesOf = NativeNumberFormat.supportedLocalesOf.bind(NativeNumberFormat);
		Intl.NumberFormat = WrappedNumberFormat;
	}
}
