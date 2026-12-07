// Targeted ES2022-ES2025 + Web API polyfills for Chromium WebView 85-119.
import 'core-js/actual/url/can-parse';
import 'core-js/actual/promise/with-resolvers';
import 'core-js/actual/map/group-by';
import 'core-js/actual/object/group-by';
import 'core-js/actual/array/to-sorted';
import 'core-js/actual/array/to-reversed';
import 'core-js/actual/array/to-spliced';
import 'core-js/actual/array/with';
import 'core-js/actual/array/find-last';
import 'core-js/actual/array/find-last-index';
import 'core-js/actual/array/at';
import 'core-js/actual/string/at';
import 'core-js/actual/typed-array/at';
import 'core-js/actual/typed-array/to-sorted';
import 'core-js/actual/typed-array/to-reversed';
import 'core-js/actual/typed-array/find-last';
import 'core-js/actual/typed-array/find-last-index';
import 'core-js/actual/object/has-own';
import 'core-js/actual/structured-clone';

function createAbortError(message) {
	if (typeof DOMException === 'function') {
		try {
			return new DOMException(message || 'The operation was aborted.', 'AbortError');
		} catch (_) {}
	}
	var err = new Error(message || 'The operation was aborted.');
	err.name = 'AbortError';
	return err;
}

export function installAbortSignalStatics() {
	if (typeof AbortSignal === 'undefined') return;

	if (typeof AbortSignal.abort !== 'function') {
		AbortSignal.abort = function (reason) {
			var controller = new AbortController();
			controller.abort(reason);
			return controller.signal;
		};
	}

	if (typeof AbortSignal.timeout !== 'function') {
		AbortSignal.timeout = function (ms) {
			var controller = new AbortController();
			var timer = setTimeout(function () {
				var err;
				if (typeof DOMException === 'function') {
					try {
						err = new DOMException('The operation timed out.', 'TimeoutError');
					} catch (_) {}
				}
				if (!err) {
					err = new Error('The operation timed out.');
					err.name = 'TimeoutError';
				}
				controller.abort(err);
			}, ms);
			if (timer && typeof timer.unref === 'function') timer.unref();
			return controller.signal;
		};
	}

	if (typeof AbortSignal.any !== 'function') {
		AbortSignal.any = function (signals) {
			var list = Array.from(signals || []);
			var controller = new AbortController();
			var cleanup = [];

			function finish(reason) {
				for (var i = 0; i < cleanup.length; i++) cleanup[i]();
				cleanup.length = 0;
				if (!controller.signal.aborted) {
					try {
						controller.abort(reason);
					} catch (_) {
						controller.abort();
					}
					if (!('reason' in controller.signal)) {
						try {
							Object.defineProperty(controller.signal, 'reason', {
								value: reason !== undefined ? reason : createAbortError(),
								configurable: true
							});
						} catch (_) {}
					}
				}
			}

			for (var i = 0; i < list.length; i++) {
				var sig = list[i];
				if (!sig) continue;
				if (sig.aborted) {
					finish('reason' in sig ? sig.reason : createAbortError());
					return controller.signal;
				}
				(function (target) {
					var onAbort = function () {
						finish('reason' in target ? target.reason : createAbortError());
					};
					target.addEventListener('abort', onAbort, { once: true });
					cleanup.push(function () {
						target.removeEventListener('abort', onAbort);
					});
				})(sig);
			}
			return controller.signal;
		};
	}
}

installAbortSignalStatics();

if (typeof crypto !== 'undefined' && typeof crypto.randomUUID !== 'function' && typeof crypto.getRandomValues === 'function') {
	crypto.randomUUID = function () {
		var bytes = new Uint8Array(16);
		crypto.getRandomValues(bytes);
		bytes[6] = (bytes[6] & 0x0f) | 0x40;
		bytes[8] = (bytes[8] & 0x3f) | 0x80;
		var hex = [];
		for (var i = 0; i < 16; i++) {
			hex.push((bytes[i] + 0x100).toString(16).slice(1));
		}
		return (
			hex.slice(0, 4).join('') +
			'-' +
			hex.slice(4, 6).join('') +
			'-' +
			hex.slice(6, 8).join('') +
			'-' +
			hex.slice(8, 10).join('') +
			'-' +
			hex.slice(10, 16).join('')
		);
	};
}

function polyfillReplaceChildren(proto) {
	if (!proto || typeof proto.replaceChildren === 'function') return;
	proto.replaceChildren = function () {
		while (this.firstChild) this.removeChild(this.firstChild);
		for (var i = 0; i < arguments.length; i++) {
			var node = arguments[i];
			this.appendChild(typeof node === 'string' ? document.createTextNode(node) : node);
		}
	};
}

if (typeof Element !== 'undefined') polyfillReplaceChildren(Element.prototype);
if (typeof Document !== 'undefined') polyfillReplaceChildren(Document.prototype);
if (typeof DocumentFragment !== 'undefined') polyfillReplaceChildren(DocumentFragment.prototype);
