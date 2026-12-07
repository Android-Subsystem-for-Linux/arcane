// Lowers Tailwind v4 / LightningCSS output for Android 10+ WebViews (Chromium 74-110).
//
// Chromium 74 natively supports CSS Variable Fonts, env(safe-area-inset-*), display:contents,
// CSS Grid `gap`, and `place-items`/`place-content`/`place-self`, so only Chromium 75-110
// features are lowered here:
//   - `@layer` cascade ordering and `@property` initial-value fallback unwrapping;
//   - `:is()`/`:where()` and multi-argument `:not()` selector expansion;
//   - `oklch()`/`oklab()`/`lab()`/`lch()`/`color()` and `color-mix()` lowering (css-color.mjs);
//   - individual `translate`/`scale`/`rotate` composition into `transform`;
//   - logical properties (`inset`, `*-inline*`, `*-block*`, `inline-size`, `block-size`);
//   - `@container` width queries -> `@media`, `overflow: clip` -> `hidden`, `1lh` -> `1.5em`;
//   - `dvh`/`svh`/`lvh` -> `vh`, `min()`/`max()`/`clamp()` fallback, `aspect-ratio` fallback;
//   - flex `gap` emulation in a separate companion sheet loaded only when flex gap is missing (<84).

import { transform as lightning } from 'lightningcss';
import postcss from 'postcss';
import selectorParser from 'postcss-selector-parser';

import { companionsFor, lowerColorMix, parseColor, rgba } from './css-color.mjs';

const TARGETS = { chrome: 74 << 16 };

const LOGICAL = {
	'margin-inline-start': ['margin-left'],
	'margin-inline-end': ['margin-right'],
	'padding-inline-start': ['padding-left'],
	'padding-inline-end': ['padding-right'],
	'inset-inline-start': ['left'],
	'inset-inline-end': ['right'],
	'border-inline-start': ['border-left'],
	'border-inline-end': ['border-right'],
	'border-inline-start-width': ['border-left-width'],
	'border-inline-end-width': ['border-right-width'],
	'border-inline-start-color': ['border-left-color'],
	'border-inline-end-color': ['border-right-color'],
	'border-inline-start-style': ['border-left-style'],
	'border-inline-end-style': ['border-right-style'],
	'border-start-start-radius': ['border-top-left-radius'],
	'border-start-end-radius': ['border-top-right-radius'],
	'border-end-start-radius': ['border-bottom-left-radius'],
	'border-end-end-radius': ['border-bottom-right-radius'],
	'scroll-margin-inline-start': ['scroll-margin-left'],
	'scroll-margin-inline-end': ['scroll-margin-right'],
	'scroll-padding-inline-start': ['scroll-padding-left'],
	'scroll-padding-inline-end': ['scroll-padding-right'],
	'margin-block-start': ['margin-top'],
	'margin-block-end': ['margin-bottom'],
	'padding-block-start': ['padding-top'],
	'padding-block-end': ['padding-bottom'],
	'inset-block-start': ['top'],
	'inset-block-end': ['bottom'],
	'border-block-start': ['border-top'],
	'border-block-end': ['border-bottom'],
	'border-block-start-width': ['border-top-width'],
	'border-block-end-width': ['border-bottom-width'],
	'border-block-start-color': ['border-top-color'],
	'border-block-end-color': ['border-bottom-color'],
	'border-block-start-style': ['border-top-style'],
	'border-block-end-style': ['border-bottom-style'],
	'inline-size': ['width'],
	'block-size': ['height'],
	'min-inline-size': ['min-width'],
	'min-block-size': ['min-height'],
	'max-inline-size': ['max-width'],
	'max-block-size': ['max-height']
};

const LOGICAL_PAIRS = {
	'margin-inline': ['margin-left', 'margin-right'],
	'padding-inline': ['padding-left', 'padding-right'],
	'inset-inline': ['left', 'right'],
	'border-inline': ['border-left', 'border-right'],
	'border-inline-width': ['border-left-width', 'border-right-width'],
	'border-inline-color': ['border-left-color', 'border-right-color'],
	'border-inline-style': ['border-left-style', 'border-right-style'],
	'scroll-margin-inline': ['scroll-margin-left', 'scroll-margin-right'],
	'scroll-padding-inline': ['scroll-padding-left', 'scroll-padding-right'],
	'margin-block': ['margin-top', 'margin-bottom'],
	'padding-block': ['padding-top', 'padding-bottom'],
	'inset-block': ['top', 'bottom'],
	'border-block': ['border-top', 'border-bottom'],
	'border-block-width': ['border-top-width', 'border-bottom-width'],
	'border-block-color': ['border-top-color', 'border-bottom-color'],
	'border-block-style': ['border-top-style', 'border-bottom-style']
};

const LOGICAL_VALUES = { start: 'left', end: 'right', 'inline-start': 'left', 'inline-end': 'right' };

/** Splits a declaration value on top-level whitespace or a single delimiter regex. */
function splitTopLevel(value, separator = /\s/) {
	const parts = [];
	let depth = 0;
	let current = '';
	for (const ch of value) {
		if (ch === '(') depth++;
		if (ch === ')') depth--;
		if (depth === 0 && separator.test(ch)) {
			if (current) parts.push(current);
			current = '';
		} else {
			current += ch;
		}
	}
	if (current) parts.push(current);
	return parts;
}

function flattenLayers(root) {
	const order = [];
	const buckets = new Map();
	const unlayered = [];
	const bucket = (name) => {
		if (!buckets.has(name)) {
			buckets.set(name, []);
			order.push(name);
		}
		return buckets.get(name);
	};
	for (const node of root.nodes) {
		if (node.type === 'atrule' && node.name === 'layer') {
			const names = node.params.split(',').map((n) => n.trim());
			if (!node.nodes) {
				names.forEach(bucket);
			} else {
				bucket(names[0]).push(...node.nodes);
			}
		} else {
			unlayered.push(node);
		}
	}
	root.removeAll();
	for (const name of order) root.append(...buckets.get(name));
	root.append(...unlayered);
	root.walkAtRules('layer', (rule) => {
		if (rule.nodes) rule.replaceWith(rule.nodes);
		else rule.remove();
	});
}

/** Tailwind's registered-property fallback is gated on non-Chromium engines; old Chromium needs it too. */
function unwrapPropertyFallback(root) {
	root.walkAtRules('supports', (rule) => {
		if (rule.params.includes('-webkit-hyphens') && rule.params.includes('margin-trim')) rule.replaceWith(rule.nodes);
	});
	root.walkAtRules('property', (rule) => rule.remove());
}

function expandPseudo(root, warn) {
	for (;;) {
		let found = null;
		root.walkPseudos((pseudo) => {
			if (found || (pseudo.value !== ':is' && pseudo.value !== ':where' && pseudo.value !== ':-webkit-any')) return;
			if (pseudo.parent?.parent?.type === 'pseudo') return;
			found = pseudo;
		});
		if (!found) return;
		replaceIs(found.parent, found, warn);
	}
}

/** Index range of the compound selector containing `node` inside `selector.nodes`. */
function compoundBounds(nodes, index) {
	let start = index;
	while (start > 0 && nodes[start - 1].type !== 'combinator') start--;
	let end = index;
	while (end < nodes.length - 1 && nodes[end + 1].type !== 'combinator') end++;
	return [start, end];
}

function replaceIs(selector, pseudo, warn) {
	const container = pseudo.parent;
	const root = container.parent;
	const nodes = container.nodes;
	const index = nodes.indexOf(pseudo);
	const [start, end] = compoundBounds(nodes, index);
	const before = nodes.slice(0, start);
	const head = nodes.slice(start, index);
	const tail = nodes.slice(index + 1, end + 1);
	const after = nodes.slice(end + 1);
	const results = [];
	for (const inner of pseudo.nodes) {
		const innerNodes = inner.nodes;
		const lastComb = innerNodes.findLastIndex((n) => n.type === 'combinator');
		const prefix = innerNodes.slice(0, lastComb + 1);
		const target = innerNodes.slice(lastComb + 1);
		const outerHasSubject = head.length + tail.length > 0;
		const merged = compound([...head, ...target.filter((n) => !(n.type === 'universal' && outerHasSubject)), ...tail]);
		const out = selectorParser.selector({ value: '' });
		const push = (list) => list.forEach((n) => out.append(n.clone()));
		const innerComb = prefix[prefix.length - 1]?.value.trim();
		const outerComb = before[before.length - 1]?.value.trim();
		const prefixHead = prefix.slice(0, -1);
		if (prefix.length === 0 || before.length === 0) {
			push(prefix);
			push(before);
		} else if (innerComb === '') {
			push(prefixHead);
			out.append(selectorParser.combinator({ value: ' ' }));
			push(before);
		} else if (innerComb === outerComb && !prefixHead.some((n) => n.type === 'combinator')) {
			const [s] = compoundBounds(before, before.length - 2);
			push(before.slice(0, s));
			push(compound([...before.slice(s, -1), ...prefixHead]));
			push(before.slice(-1));
		} else {
			if (outerComb !== '') warn(`approximated ${selector.toString()}`);
			push(before);
			push(prefix);
		}
		push(merged);
		push(after);
		results.push(out);
	}
	const at = root.nodes.indexOf(container);
	root.nodes.splice(at, 1, ...results);
	results.forEach((r) => (r.parent = root));
}

function compound(nodes) {
	const types = nodes.filter((n) => n.type === 'tag' || n.type === 'universal');
	const type = types.find((n) => n.type === 'tag') ?? (nodes.length === types.length ? types[0] : undefined);
	const simple = nodes.filter((n) => n.type !== 'tag' && n.type !== 'universal');
	const isElement = (n) => n.type === 'pseudo' && n.value.startsWith('::');
	return [...(type ? [type] : []), ...simple.filter((n) => !isElement(n)), ...simple.filter(isElement)];
}

function lowerSelectors(root, warn) {
	// A selector Chromium 74 cannot parse invalidates its whole rule; strip unsupported selectors.
	root.walkRules((rule) => {
		if (!/:has\(|:dir\(rtl\)|\[dir=rtl\]/.test(rule.selector)) return;
		const kept = rule.selectors.filter((s) => !/:has\(|:dir\(rtl\)|\[dir=rtl\]/.test(s));
		if (kept.length === 0) rule.remove();
		else rule.selectors = kept;
	});
	root.walkRules((rule) => {
		if (rule.parent?.type === 'atrule' && rule.parent.name.endsWith('keyframes')) return;
		if (rule.selector.includes(':focus-visible')) {
			const kept = [];
			for (const s of rule.selectors) {
				if (!s.includes(':focus-visible')) {
					kept.push(s);
				} else if (/(?:^|[\s>+~])(input|textarea|select)\b|\[contenteditable|\[data-slot=input/.test(s)) {
					kept.push(s.replace(/:focus-visible/g, ':focus'));
				}
			}
			if (kept.length === 0) return rule.remove();
			rule.selectors = kept;
		}
		if (!/:(is|where|-webkit-any|not)\(/.test(rule.selector)) return;
		rule.selector = selectorParser((sel) => {
			sel.walkPseudos((pseudo) => {
				if (pseudo.value !== ':not') return;
				for (const inner of [...pseudo.nodes]) {
					const only = inner.nodes.length === 1 ? inner.nodes[0] : null;
					if (only?.type === 'pseudo' && (only.value === ':is' || only.value === ':where')) {
						inner.replaceWith(...only.nodes.map((n) => n.clone()));
					}
				}
			});
			expandPseudo(sel, warn);
			// :not() takes a single simple selector before Chromium 88.
			sel.walkPseudos((pseudo) => {
				if (pseudo.value !== ':not' || pseudo.nodes.length < 2) return;
				const parts = pseudo.nodes.map((n) => selectorParser.pseudo({ value: ':not', nodes: [n.clone()] }));
				pseudo.replaceWith(...parts);
			});
		}).processSync(rule.selector);
	});
}

/** Static lab()/lch()/oklch()/oklab()/color() values become sRGB for Chromium 74-110. */
function lowerColorFunctions(root) {
	root.walkAtRules('supports', (rule) => {
		if (/gradient\(in /.test(rule.params)) {
			rule.remove();
		} else if (/\(color:\s*(lab|lch|oklch|oklab)\(/.test(rule.params) && !rule.params.includes('color-mix(')) {
			rule.remove();
		}
	});
	root.walkDecls((decl) => {
		if (!/\b(lab|lch|oklch|oklab|color)\(/.test(decl.value)) return;
		decl.value = decl.value.replace(/\b(?:lab|lch|oklch|oklab|color)\([^()]*\)/g, (match) => {
			const color = parseColor(match);
			return color ? rgba(color) : match;
		});
	});
}

function lowerColors(root) {
	const needs = new Map();
	const need = (name, alpha) => {
		const set = needs.get(name) ?? new Set();
		const size = set.size;
		set.add(Math.round(alpha * 1000) / 1000);
		needs.set(name, set);
		return set.size !== size;
	};
	// Tailwind pairs each color-mix() rule with an opaque fallback before it; the lowered rule replaces it.
	root.walkAtRules('supports', (rule) => {
		if (rule.params.includes('color-mix(') || rule.params.includes('lab(')) rule.replaceWith(rule.nodes);
	});
	root.walkDecls((decl) => {
		if (decl.value.includes('color-mix(')) decl.value = lowerColorMix(decl.value, need);
	});
	const declarations = new Map();
	root.walkDecls(/^--/, (decl) => {
		const list = declarations.get(decl.prop) ?? [];
		list.push(decl);
		declarations.set(decl.prop, list);
	});
	const emitted = new Map();
	let progress = true;
	while (progress) {
		progress = false;
		for (const [name, alphas] of needs) {
			for (const decl of declarations.get(name) ?? []) {
				const done = emitted.get(decl) ?? new Set();
				const pending = [...alphas].filter((a) => !done.has(a));
				if (pending.length === 0) continue;
				const pairs = companionsFor(name, decl.value, pending, (n, a) => {
					if (need(n, a)) progress = true;
				});
				pending.forEach((a) => done.add(a));
				emitted.set(decl, done);
				for (const [prop, value] of pairs ?? []) decl.cloneAfter({ prop, value });
				progress = true;
			}
		}
	}
	return needs;
}

const COMPOSED_TRANSFORM =
	'translate(var(--tw-translate-x,0),var(--tw-translate-y,0)) rotate(var(--tw-rotate-legacy,0deg)) ' +
	'scale(var(--tw-scale-x,1),var(--tw-scale-y,1))';

function normalizeScaleFactor(value) {
	const match = /^\s*([+-]?(?:\d+\.?\d*|\.\d+))%\s*$/.exec(value);
	return match ? String(Number((Number(match[1]) / 100).toFixed(6))) : value;
}

/**
 * `translate`/`scale`/`rotate` (Chromium 104) compose into one `transform` in their CSS-defined
 * order using Tailwind's per-element `--tw-*` variables. Converts percentage `--tw-scale-*`
 * values to unitless numbers (`transform: scale()` rejects `%` before Chromium 118) and preserves
 * composed individual transforms inside Tailwind's `.transform` / `.transform-gpu` utilities.
 */
function lowerIndividualTransforms(root) {
	root.walkDecls((decl) => {
		if (decl.prop === '--tw-scale-x' || decl.prop === '--tw-scale-y' || decl.prop === '--tw-scale-z') {
			decl.value = normalizeScaleFactor(decl.value);
		} else if (
			decl.prop === 'transform' &&
			(decl.value.includes('--tw-rotate-') || decl.value.includes('--tw-skew-')) &&
			!decl.value.includes('--tw-translate-x')
		) {
			decl.value = `${COMPOSED_TRANSFORM} ${decl.value}`;
		}
	});
	root.walkRules((rule) => {
		const individual = rule.nodes.filter((n) => n.type === 'decl' && ['translate', 'scale', 'rotate'].includes(n.prop));
		if (individual.length === 0) return;
		for (const decl of individual) {
			const none = decl.value === 'none';
			const [x, y] = splitTopLevel(decl.value);
			const set = (prop, value) => decl.cloneBefore({ prop, value });
			if (decl.prop === 'translate' && !decl.value.includes('--tw-translate-')) {
				set('--tw-translate-x', none ? '0' : x);
				set('--tw-translate-y', none ? '0' : (y ?? '0'));
			} else if (decl.prop === 'scale' && !decl.value.includes('--tw-scale-')) {
				set('--tw-scale-x', none ? '1' : normalizeScaleFactor(x));
				set('--tw-scale-y', none ? '1' : normalizeScaleFactor(y ?? x));
			} else if (decl.prop === 'rotate') {
				set('--tw-rotate-legacy', none ? '0deg' : x);
			}
			decl.remove();
		}
		if (!rule.nodes.some((n) => n.type === 'decl' && n.prop === 'transform')) {
			rule.append({ prop: 'transform', value: COMPOSED_TRANSFORM });
		}
	});
	root.prepend(postcss.rule({ selector: '*,:before,:after', nodes: [postcss.decl({ prop: '--tw-rotate-legacy', value: '0deg' })] }));
}

function lowerLogicalAndModernProps(root) {
	// Container queries arrived in Chromium 105; map width thresholds to viewport media queries.
	root.walkAtRules('container', (rule) => {
		const widthMatch = rule.params.match(/\(\s*(?:min-width\s*:\s*|width\s*>=\s*)([\d.]+[a-z]+)\s*\)/i);
		if (widthMatch) {
			rule.name = 'media';
			rule.params = `(min-width: ${widthMatch[1]})`;
		} else {
			rule.remove();
		}
	});

	root.walkRules((rule) => {
		let aspectDecl = null;
		let widthDecl = null;
		let heightDecl = null;
		for (const node of rule.nodes) {
			if (node.type !== 'decl') continue;
			if (node.prop === 'aspect-ratio') aspectDecl = node;
			else if (node.prop === 'width') widthDecl = node;
			else if (node.prop === 'height') heightDecl = node;
		}
		// Fallback for `aspect-ratio: 1 / 1` / `1` on Chromium < 88 when one dimension is fixed.
		if (aspectDecl && /^\s*1(?:\s*\/\s*1)?\s*$/.test(aspectDecl.value)) {
			if (widthDecl && !heightDecl) aspectDecl.cloneBefore({ prop: 'height', value: widthDecl.value });
			else if (heightDecl && !widthDecl) aspectDecl.cloneBefore({ prop: 'width', value: heightDecl.value });
		}
	});

	root.walkDecls((decl) => {
		if (decl.prop === 'inset') {
			const [t, r = t, b = t, l = r] = splitTopLevel(decl.value);
			decl.cloneBefore({ prop: 'top', value: t });
			decl.cloneBefore({ prop: 'right', value: r });
			decl.cloneBefore({ prop: 'bottom', value: b });
			decl.cloneBefore({ prop: 'left', value: l });
			decl.remove();
			return;
		}
		if ((decl.prop === 'overflow' || decl.prop === 'overflow-x' || decl.prop === 'overflow-y') && decl.value.includes('clip')) {
			decl.value = decl.value.replace(/\bclip\b/g, 'hidden');
		}
		if (/\b1lh\b/.test(decl.value)) {
			decl.value = decl.value.replace(/\b1lh\b/g, '1.5em');
		}
		if (/\d(dvh|svh|lvh|dvw|svw|lvw)\b/.test(decl.value)) {
			decl.value = decl.value.replace(/(\d)[dsl]v([hw])\b/g, '$1v$2');
		}
		if (decl.prop in LOGICAL) {
			decl.prop = LOGICAL[decl.prop][0];
		} else if (decl.prop in LOGICAL_PAIRS) {
			const [first, second] = LOGICAL_PAIRS[decl.prop];
			const [a, b = a] = splitTopLevel(decl.value);
			decl.cloneBefore({ prop: first, value: a });
			decl.cloneBefore({ prop: second, value: b });
			decl.remove();
		} else if ((decl.prop === 'text-align' || decl.prop === 'float' || decl.prop === 'clear') && decl.value in LOGICAL_VALUES) {
			decl.value = LOGICAL_VALUES[decl.value];
		}
	});
}

/** Finds `min(`/`max(`/`clamp(` calls (not `minmax(`) and their balanced argument text. */
function findComparison(value) {
	const match = /(?<![\w-])(min|max|clamp)\(/.exec(value);
	if (!match) return null;
	let depth = 0;
	let end = match.index + match[1].length;
	for (; end < value.length; end++) {
		if (value[end] === '(') depth++;
		if (value[end] === ')' && --depth === 0) break;
	}
	return { fn: match[1], start: match.index, end, args: value.slice(match.index + match[1].length + 1, end) };
}

/**
 * min()/max()/clamp() arrived in Chromium 79. Resolve each to the safest static/var argument
 * for Chromium 74-78 phones (preserving safe-area inset variables for max()).
 */
function lowerComparisons(root) {
	root.walkDecls((decl) => {
		for (let found = findComparison(decl.value); found; found = findComparison(decl.value)) {
			const args = splitTopLevel(found.args, /,/).map((a) => a.trim());
			const relative = (a) => /\d(%|vw|vh)/.test(a);
			let pick;
			if (found.fn === 'clamp' && args.length === 3) {
				pick = !relative(args[1]) ? args[1] : args[0];
			} else {
				pick =
					(found.fn === 'max' && args.find((a) => a.includes('var('))) ||
					args.find((a) => !relative(a) && !a.includes('var(')) ||
					args.find((a) => !relative(a)) ||
					args[0];
			}
			const value = /^[\d.]+[a-z]*$|^var\(|^calc\(|^env\(/.test(pick) ? pick : `calc(${pick})`;
			decl.value = decl.value.slice(0, found.start) + value + decl.value.slice(found.end + 1);
		}
	});
}

function childSelectors(rule, suffix) {
	return rule.selectors
		.filter((s) => !s.includes('::'))
		.map((s) => `${s}${suffix}`)
		.join(',');
}

function placeInContext(rule, node, target) {
	let wrapped = node;
	for (let parent = rule.parent; parent && parent.type === 'atrule'; parent = parent.parent) {
		const at = postcss.atRule({ name: parent.name, params: parent.params });
		at.append(wrapped);
		wrapped = at;
	}
	target.append(wrapped);
}

/**
 * Flex gap emulation for Chromium 74-83: gap rules put their spacing on the container's children
 * (custom properties reset on every element), flex containers turn it into sibling margins along
 * their main axis, and wrapping containers into trailing margins on both axes.
 */
function flexGapSheet(root) {
	const sheet = postcss.root();
	sheet.append(
		postcss.rule({
			selector: '*',
			nodes: [postcss.decl({ prop: '--tw-gap-x', value: '0px' }), postcss.decl({ prop: '--tw-gap-y', value: '0px' })]
		})
	);
	root.walkRules((rule) => {
		if (rule.parent?.type === 'atrule' && rule.parent.name.endsWith('keyframes')) return;
		const decls = new Map();
		rule.each((n) => n.type === 'decl' && decls.set(n.prop, n.value));
		const out = [];
		const gap = decls.get('gap');
		if (gap !== undefined || decls.has('row-gap') || decls.has('column-gap')) {
			const [rowGap, columnGap = rowGap] = gap !== undefined ? splitTopLevel(gap) : [];
			const nodes = [];
			const y = decls.get('row-gap') ?? rowGap;
			const x = decls.get('column-gap') ?? columnGap;
			if (x !== undefined) nodes.push(postcss.decl({ prop: '--tw-gap-x', value: x }));
			if (y !== undefined) nodes.push(postcss.decl({ prop: '--tw-gap-y', value: y }));
			out.push(postcss.rule({ selector: childSelectors(rule, '>*'), nodes }));
		}
		const display = decls.get('display');
		const direction = decls.get('flex-direction');
		const wrap = decls.get('flex-wrap');
		const margins = (props) => props.map(([prop, value]) => postcss.decl({ prop, value }));
		if (display === 'flex' || display === 'inline-flex') {
			out.push(postcss.rule({ selector: childSelectors(rule, '>*+*'), nodes: margins([['margin-left', 'var(--tw-gap-x)']]) }));
		}
		const axis = {
			row: [
				['margin-top', '0'],
				['margin-left', 'var(--tw-gap-x)']
			],
			'row-reverse': [
				['margin-left', '0'],
				['margin-right', 'var(--tw-gap-x)']
			],
			column: [
				['margin-left', '0'],
				['margin-top', 'var(--tw-gap-y)']
			],
			'column-reverse': [
				['margin-left', '0'],
				['margin-bottom', 'var(--tw-gap-y)']
			]
		}[direction];
		if (axis) out.push(postcss.rule({ selector: childSelectors(rule, '>*+*'), nodes: margins(axis) }));
		if (wrap === 'wrap' || wrap === 'wrap-reverse') {
			out.push(
				postcss.rule({
					selector: childSelectors(rule, '>*'),
					nodes: margins([
						['margin-left', '0'],
						['margin-top', '0'],
						['margin-right', 'var(--tw-gap-x)'],
						['margin-bottom', 'var(--tw-gap-y)']
					])
				})
			);
		}
		for (const node of out) if (node.selector) placeInContext(rule, node, sheet);
	});
	return sheet;
}

function lower(css, filename) {
	return lightning({ filename, code: Buffer.from(css), minify: true, targets: TARGETS }).code.toString('utf8');
}

/**
 * Lowers one stylesheet for Chromium 74-110. Returns the legacy stylesheet, its flex-gap
 * companion sheet (empty when the sheet has no flex or gap rules), the color variables mixed
 * with alpha, and any selector-approximation warnings.
 */
export function legacyStylesheet(css, filename) {
	const warnings = [];
	const warn = (message) => warnings.push(`${filename}: ${message}`);
	const root = postcss.parse(css, { from: filename });
	unwrapPropertyFallback(root);
	flattenLayers(root);
	lowerSelectors(root, warn);
	lowerColorFunctions(root);
	const colorNeeds = lowerColors(root);
	lowerIndividualTransforms(root);
	lowerLogicalAndModernProps(root);
	lowerComparisons(root);
	const gaps = flexGapSheet(root);
	const legacy = lower(root.toString(), filename);
	const flexGap = gaps.nodes.length > 1 ? lower(gaps.toString(), filename) : '';
	return { legacy, flexGap, colorNeeds, warnings };
}
