// Full compatibility polyfill bundle for Chromium WebView 58-84 (API 26 stock WebView).
import 'core-js/actual/global-this';
import 'core-js/actual/object/from-entries';
import 'core-js/actual/object/values';
import 'core-js/actual/object/entries';
import 'core-js/actual/object/get-own-property-descriptors';
import 'core-js/actual/array/flat';
import 'core-js/actual/array/flat-map';
import 'core-js/actual/string/match-all';
import 'core-js/actual/string/replace-all';
import 'core-js/actual/string/trim-start';
import 'core-js/actual/string/trim-end';
import 'core-js/actual/promise/all-settled';
import 'core-js/actual/promise/any';
import 'core-js/actual/promise/finally';
import 'core-js/actual/symbol/async-iterator';
import 'core-js/actual/symbol/description';
import 'core-js/actual/queue-microtask';

import { ResizeObserver as ResizeObserverPolyfill } from '@juggle/resize-observer';

// Install AbortController BEFORE ES2022 AbortSignal.any/timeout statics.
if (typeof globalThis.AbortController === 'undefined') {
	function makeAbortError(reason) {
		if (reason !== undefined) return reason;
		if (typeof DOMException === 'function') {
			try {
				return new DOMException('The operation was aborted.', 'AbortError');
			} catch (_) {}
		}
		var err = new Error('The operation was aborted.');
		err.name = 'AbortError';
		return err;
	}

	class PolyfillAbortSignal {
		constructor() {
			this.aborted = false;
			this.reason = undefined;
			this.onabort = null;
			this._listeners = [];
		}

		addEventListener(type, listener, options) {
			if (type !== 'abort' || typeof listener !== 'function') return;
			this._listeners.push({ fn: listener, once: !!(options && options.once) });
		}

		removeEventListener(type, listener) {
			if (type !== 'abort') return;
			this._listeners = this._listeners.filter(function (entry) {
				return entry.fn !== listener;
			});
		}

		dispatchEvent(event) {
			if (!event || event.type !== 'abort') return true;
			if (typeof this.onabort === 'function') this.onabort(event);
			var snapshot = this._listeners.slice();
			for (var i = 0; i < snapshot.length; i++) {
				if (snapshot[i].once) this.removeEventListener('abort', snapshot[i].fn);
				snapshot[i].fn.call(this, event);
			}
			return true;
		}

		throwIfAborted() {
			if (this.aborted) throw this.reason;
		}
	}

	class PolyfillAbortController {
		constructor() {
			this.signal = new PolyfillAbortSignal();
		}

		abort(reason) {
			if (this.signal.aborted) return;
			this.signal.aborted = true;
			this.signal.reason = makeAbortError(reason);
			this.signal.dispatchEvent({ type: 'abort', target: this.signal });
		}
	}

	globalThis.AbortSignal = PolyfillAbortSignal;
	globalThis.AbortController = PolyfillAbortController;

	// Native fetch in Chrome 58-65 ignores init.signal; reject promptly on abort.
	if (typeof globalThis.fetch === 'function') {
		var nativeFetch = globalThis.fetch;
		globalThis.fetch = function (input, init) {
			var signal = init && init.signal;
			if (!signal) return nativeFetch.call(this, input, init);
			if (signal.aborted) return Promise.reject(makeAbortError(signal.reason));
			return new Promise(function (resolve, reject) {
				var settled = false;
				var onAbort = function () {
					if (settled) return;
					settled = true;
					reject(makeAbortError(signal.reason));
				};
				signal.addEventListener('abort', onAbort, { once: true });
				nativeFetch.call(globalThis, input, init).then(
					function (res) {
						signal.removeEventListener('abort', onAbort);
						if (!settled) {
							settled = true;
							resolve(res);
						}
					},
					function (err) {
						signal.removeEventListener('abort', onAbort);
						if (!settled) {
							settled = true;
							reject(err);
						}
					}
				);
			});
		};
	}
}

import { installAbortSignalStatics } from './polyfills-es2022.js';
import { installTemporalShim } from './temporal-shim.js';

installAbortSignalStatics();
installTemporalShim();

if (typeof globalThis.ResizeObserver === 'undefined') {
	globalThis.ResizeObserver = ResizeObserverPolyfill;
}

if (typeof globalThis.WeakRef === 'undefined') {
	globalThis.WeakRef = class WeakRefShim {
		constructor(target) {
			this._target = target;
		}
		deref() {
			return this._target;
		}
	};
}

if (typeof Element !== 'undefined' && typeof Element.prototype.toggleAttribute !== 'function') {
	Element.prototype.toggleAttribute = function (name, force) {
		var has = this.hasAttribute(name);
		if (force === undefined) {
			if (has) {
				this.removeAttribute(name);
				return false;
			}
			this.setAttribute(name, '');
			return true;
		}
		if (force) {
			if (!has) this.setAttribute(name, '');
			return true;
		}
		if (has) this.removeAttribute(name);
		return false;
	};
}

if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
	var sampleMql = window.matchMedia('(min-width: 0px)');
	var mqlProto = Object.getPrototypeOf(sampleMql);
	if (mqlProto && typeof mqlProto.addEventListener !== 'function' && typeof mqlProto.addListener === 'function') {
		mqlProto.addEventListener = function (type, listener) {
			if (type === 'change' && typeof listener === 'function') this.addListener(listener);
		};
		mqlProto.removeEventListener = function (type, listener) {
			if (type === 'change' && typeof listener === 'function') this.removeListener(listener);
		};
	}
}

// Detect flex-gap support (Chrome 84+); CSS @supports(gap:1px) is unreliable because Grid gap landed in Chrome 66.
if (typeof document !== 'undefined') {
	var detectFlexGap = function () {
		try {
			var flex = document.createElement('div');
			flex.style.display = 'flex';
			flex.style.flexDirection = 'column';
			flex.style.rowGap = '1px';
			flex.style.position = 'absolute';
			flex.style.visibility = 'hidden';
			flex.appendChild(document.createElement('div'));
			flex.appendChild(document.createElement('div'));
			(document.body || document.documentElement).appendChild(flex);
			var supported = flex.scrollHeight === 1;
			flex.parentNode.removeChild(flex);
			if (!supported) document.documentElement.classList.add('no-flex-gap');
		} catch (_) {}
	};
	if (document.body) {
		detectFlexGap();
	} else {
		document.addEventListener('DOMContentLoaded', detectFlexGap, { once: true });
	}
}
