// Static evaluation of CSS Color 4 values and lowering of `color-mix(..., var(--x) P%, transparent)`.
//
// Chromium 74-110 lacks color-mix(), oklch/oklab/lab/lch, and color(display-p3 ...).
// Tailwind's opacity modifiers (`bg-primary/10`) mix a theme variable with transparent, which is
// that variable's color with scaled alpha. Every such variable gets one companion per alpha in
// use (`--primary-a100` = primary at alpha 0.1), declared next to each declaration of the variable
// so cascading, dark mode, OLED mode, and theme switches keep working identically.

const NAMED = { transparent: [0, 0, 0, 0], black: [0, 0, 0, 1], white: [255, 255, 255, 1], currentcolor: null };

function clamp01(v) {
	return Math.min(1, Math.max(0, v));
}

function srgbToLinear(c) {
	const v = clamp01(c);
	return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c) {
	const v = clamp01(c);
	return Math.round((v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055) * 255);
}

function parseAngleDeg(token) {
	if (token === 'none') return 0;
	const n = parseFloat(token);
	if (token.endsWith('rad')) return (n * 180) / Math.PI;
	if (token.endsWith('grad')) return n * 0.9;
	if (token.endsWith('turn')) return n * 360;
	return n;
}

function oklabToRgb(L, a, b) {
	const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
	return [
		linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
		linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
		linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
	];
}

function labToRgb(L, a, b) {
	// CIE Lab (D50) -> XYZ D50 -> linear sRGB (D65, Bradford-adapted matrix).
	const fy = (L + 16) / 116;
	const fx = fy + a / 500;
	const fz = fy - b / 200;
	const e = 216 / 24389;
	const k = 24389 / 27;
	const x = ((fx ** 3 > e ? fx ** 3 : (116 * fx - 16) / k) * 0.3457) / 0.3585;
	const y = L > k * e ? fy ** 3 : L / k;
	const z = ((fz ** 3 > e ? fz ** 3 : (116 * fz - 16) / k) * (1 - 0.3457 - 0.3585)) / 0.3585;
	return [
		linearToSrgb(3.1341359569958707 * x - 1.6173863321612538 * y - 0.4906619460083532 * z),
		linearToSrgb(-0.978795502912089 * x + 1.916254567259524 * y + 0.03344273116131949 * z),
		linearToSrgb(0.07195537988411677 * x - 0.2289768264158322 * y + 1.405386058324125 * z)
	];
}

function displayP3ToRgb(r, g, b) {
	const lr = srgbToLinear(r);
	const lg = srgbToLinear(g);
	const lb = srgbToLinear(b);
	return [
		linearToSrgb(1.2249401762805588 * lr - 0.2249401762805588 * lg),
		linearToSrgb(-0.0420569547096881 * lr + 1.0420569547096881 * lg),
		linearToSrgb(-0.0196375545903344 * lr - 0.0786360455506319 * lg + 1.0982736001409663 * lb)
	];
}

function hslToRgb(h, s, l) {
	const hue = ((h % 360) + 360) % 360;
	const f = (n) => {
		const k = (n + hue / 30) % 12;
		const a = s * Math.min(l, 1 - l);
		return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
	};
	return [f(0), f(8), f(4)];
}

function number(token, percentScale = 1) {
	if (token === 'none') return 0;
	return token.endsWith('%') ? (parseFloat(token) / 100) * percentScale : parseFloat(token);
}

function alphaOf(token) {
	if (token === undefined || token === 'none') return 1;
	return clamp01(token.endsWith('%') ? parseFloat(token) / 100 : parseFloat(token));
}

/** Parses a static CSS color into [r, g, b, a] (0-255, 0-1), or null when it is not static. */
export function parseColor(input) {
	const value = input.trim().toLowerCase();
	if (value in NAMED) return NAMED[value];
	const hex = value.match(/^#([0-9a-f]{3,8})$/);
	if (hex) {
		let h = hex[1];
		if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
		if (h.length !== 6 && h.length !== 8) return null;
		const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
		return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), a];
	}
	const fn = value.match(/^(rgba?|hsla?|oklch|oklab|lab|lch|color)\(([^()]*)\)$/);
	if (!fn) return null;
	const [main, alphaToken] = fn[2].split('/').map((p) => p.trim());
	const parts = main.split(/[\s,]+/).filter(Boolean);
	if (fn[1] === 'color') {
		if (parts.length !== 4) return null;
		const [space, c1, c2, c3] = parts;
		const alpha = alphaOf(alphaToken);
		const r = number(c1, 1);
		const g = number(c2, 1);
		const b = number(c3, 1);
		if (space === 'display-p3') return [...displayP3ToRgb(r, g, b), alpha];
		if (space === 'srgb') return [Math.round(clamp01(r) * 255), Math.round(clamp01(g) * 255), Math.round(clamp01(b) * 255), alpha];
		if (space === 'srgb-linear') return [linearToSrgb(r), linearToSrgb(g), linearToSrgb(b), alpha];
		return null;
	}
	const alpha = alphaOf(alphaToken ?? (parts.length === 4 ? parts.pop() : undefined));
	if (parts.length !== 3) return null;
	switch (fn[1]) {
		case 'rgb':
		case 'rgba':
			return [...parts.map((p) => Math.round(Math.min(255, Math.max(0, number(p, 255))))), alpha];
		case 'hsl':
		case 'hsla':
			return [...hslToRgb(parseAngleDeg(parts[0]), number(parts[1]), number(parts[2])), alpha];
		case 'oklch': {
			const h = (parseAngleDeg(parts[2]) * Math.PI) / 180;
			const c = number(parts[1], 0.4);
			return [...oklabToRgb(number(parts[0]), c * Math.cos(h), c * Math.sin(h)), alpha];
		}
		case 'oklab':
			return [...oklabToRgb(number(parts[0]), number(parts[1], 0.4), number(parts[2], 0.4)), alpha];
		case 'lab':
			return [...labToRgb(number(parts[0], 100), number(parts[1], 125), number(parts[2], 125)), alpha];
		case 'lch': {
			const h = (parseAngleDeg(parts[2]) * Math.PI) / 180;
			const c = number(parts[1], 150);
			return [...labToRgb(number(parts[0], 100), c * Math.cos(h), c * Math.sin(h)), alpha];
		}
	}
	return null;
}

export function rgba([r, g, b, a]) {
	const alpha = Math.round(clamp01(a) * 1000) / 1000;
	return alpha === 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha})`;
}

/** Companion property name for `name` at `alpha`. */
export function companion(name, alpha) {
	return `${name}-a${Math.round(clamp01(alpha) * 1000)}`;
}

const VAR = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.*))?\)$/s;

/** Splits `text` on top-level occurrences of `separator`. */
function splitTop(text, separator) {
	const parts = [];
	let depth = 0;
	let current = '';
	for (const ch of text) {
		if (ch === '(') depth++;
		if (ch === ')') depth--;
		if (depth === 0 && separator.test(ch)) {
			parts.push(current);
			current = '';
		} else {
			current += ch;
		}
	}
	parts.push(current);
	return parts.map((p) => p.trim()).filter((p, i, all) => p !== '' || all.length === 1);
}

/** `var(--x)` / `var(--x, var(--y))` rewritten to the companions at `alpha`, or null. */
function varAtAlpha(text, alpha, need) {
	const match = text.match(VAR);
	if (!match) return null;
	need(match[1], alpha);
	if (match[2] === undefined) return `var(${companion(match[1], alpha)})`;
	const fallback = varAtAlpha(match[2].trim(), alpha, need) ?? staticAtAlpha(match[2].trim(), alpha);
	return fallback ? `var(${companion(match[1], alpha)},${fallback})` : null;
}

function staticAtAlpha(text, alpha) {
	const color = parseColor(text);
	return color ? rgba([color[0], color[1], color[2], color[3] * alpha]) : null;
}

/** One `color-mix(...)` argument list, lowered. */
function lowerMix(args, need) {
	const [, first, second] = splitTop(args, /,/);
	if (first === undefined || second === undefined) return null;
	const parse = (part) => {
		const tokens = splitTop(part, /\s/);
		const last = tokens[tokens.length - 1];
		if (tokens.length > 1 && /%$/.test(last)) return { color: tokens.slice(0, -1).join(' '), pct: last };
		return { color: part, pct: null };
	};
	const a = parse(first);
	const b = parse(second);
	const pa = a.pct && /^[\d.]+%$/.test(a.pct) ? parseFloat(a.pct) / 100 : null;
	const pb = b.pct && /^[\d.]+%$/.test(b.pct) ? parseFloat(b.pct) / 100 : null;
	if ((a.pct && pa === null) || (b.pct && pb === null)) return a.color;
	const p = pa ?? (pb !== null ? 1 - pb : 0.5);
	const q = pb ?? 1 - p;
	const aLower = a.color.toLowerCase();
	const bLower = b.color.toLowerCase();
	if (bLower === 'transparent') {
		if (aLower === 'currentcolor') return 'currentcolor';
		return varAtAlpha(a.color, p, need) ?? staticAtAlpha(a.color, p) ?? a.color;
	}
	if (aLower === 'transparent') {
		if (bLower === 'currentcolor') return 'currentcolor';
		return varAtAlpha(b.color, q, need) ?? staticAtAlpha(b.color, q) ?? b.color;
	}
	const ca = parseColor(a.color);
	const cb = parseColor(b.color);
	if (ca && cb) {
		const t = p / (p + q);
		return rgba(ca.map((v, i) => (i < 3 ? Math.round(v * t + cb[i] * (1 - t)) : v * t + cb[i] * (1 - t))));
	}
	// Two variables: no static answer exists, the dominant side stands in.
	return p >= q ? a.color : b.color;
}

/**
 * Rewrites every color-mix() in `value`, innermost first. `need(name, alpha)` records the
 * companions the rewritten value refers to.
 */
export function lowerColorMix(value, need) {
	let out = value;
	for (;;) {
		const start = out.lastIndexOf('color-mix(');
		if (start < 0) return out;
		let depth = 0;
		let end = start + 'color-mix'.length;
		for (; end < out.length; end++) {
			if (out[end] === '(') depth++;
			if (out[end] === ')' && --depth === 0) break;
		}
		const args = out.slice(start + 'color-mix('.length, end);
		const lowered = lowerMix(args, need) ?? 'transparent';
		out = out.slice(0, start) + lowered + out.slice(end + 1);
	}
}

/**
 * Companion declarations for one declaration of `name: value`, given the alphas needed for
 * `name`. Aliases and nested mixes defer to the referenced variable's companions, recorded via
 * `need`.
 */
export function companionsFor(name, value, alphas, need) {
	const trimmed = value.trim();
	const color = parseColor(trimmed);
	if (color) return alphas.map((a) => [companion(name, a), rgba([color[0], color[1], color[2], color[3] * a])]);
	const alias = trimmed.match(VAR);
	if (alias && !alias[1].match(/-a\d+$/)) {
		return alphas.map((a) => [companion(name, a), varAtAlpha(trimmed, a, need) ?? `var(${companion(alias[1], a)})`]);
	}
	const mixed = trimmed.match(/^var\(\s*(--[\w-]+)-a(\d+)\s*\)$/);
	if (mixed) {
		const base = parseInt(mixed[2], 10) / 1000;
		return alphas.map((a) => {
			need(mixed[1], base * a);
			return [companion(name, a), `var(${companion(mixed[1], base * a)})`];
		});
	}
	return null;
}
