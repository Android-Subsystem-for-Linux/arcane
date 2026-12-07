import cascadeLayers from '@csstools/postcss-cascade-layers';
import isPseudoClass from '@csstools/postcss-is-pseudo-class';
import { transform as lightningTransform } from 'lightningcss';
import postcss from 'postcss';
import selectorParser from 'postcss-selector-parser';

function linearToSrgb(channel) {
	const clamped = Math.min(1, Math.max(0, channel));
	const srgb = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
	return Math.round(srgb * 255);
}

function parseColorToRgbTriple(value) {
	const trimmed = value.trim();
	const hex = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
	if (hex) {
		const raw = hex[1];
		if (raw.length === 3 || raw.length === 4) {
			return [parseInt(raw[0] + raw[0], 16), parseInt(raw[1] + raw[1], 16), parseInt(raw[2] + raw[2], 16)].join(', ');
		}
		return [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16)].join(', ');
	}

	const oklch = trimmed.match(
		/^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?(?:\s*\/\s*[\d.]+%?)?\s*\)$/i
	);
	if (oklch) {
		const L = oklch[2] === '%' ? Number(oklch[1]) / 100 : Number(oklch[1]);
		const C = Number(oklch[3]);
		const hRad = (Number(oklch[4]) * Math.PI) / 180;
		const aCh = C * Math.cos(hRad);
		const bCh = C * Math.sin(hRad);
		const l_ = L + 0.3963377774 * aCh + 0.2158037573 * bCh;
		const m_ = L - 0.1055613458 * aCh - 0.0638541728 * bCh;
		const s_ = L - 0.0894841775 * aCh - 1.291485548 * bCh;
		const l = l_ * l_ * l_;
		const m = m_ * m_ * m_;
		const s = s_ * s_ * s_;
		return [
			linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
			linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
			linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
		].join(', ');
	}

	const oklab = trimmed.match(/^oklab\(\s*([\d.]+)(%?)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)(?:\s*\/\s*[\d.]+%?)?\s*\)$/i);
	if (oklab) {
		const L = oklab[2] === '%' ? Number(oklab[1]) / 100 : Number(oklab[1]);
		const aCh = Number(oklab[3]);
		const bCh = Number(oklab[4]);
		const l_ = L + 0.3963377774 * aCh + 0.2158037573 * bCh;
		const m_ = L - 0.1055613458 * aCh - 0.0638541728 * bCh;
		const s_ = L - 0.0894841775 * aCh - 1.291485548 * bCh;
		const l = l_ * l_ * l_;
		const m = m_ * m_ * m_;
		const s = s_ * s_ * s_;
		return [
			linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
			linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
			linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
		].join(', ');
	}

	const rgb = trimmed.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*[\d.]+%?)?\s*\)$/i);
	if (rgb) {
		return [Math.round(Number(rgb[1])), Math.round(Number(rgb[2])), Math.round(Number(rgb[3]))].join(', ');
	}

	return null;
}

/**
 * Unwraps Tailwind v4's Safari/Firefox-only `@supports` guard inside `@layer properties`
 * so Chrome 58-84 (which also lack `@property`) receive the exact same `--tw-*` initial values
 * at the lowest cascade priority.
 */
function unwrapTailwindPropertyFallback() {
	return {
		postcssPlugin: 'rosetta-tw-property-fallback',
		AtRule: {
			layer(atRule) {
				if (atRule.params.trim() !== 'properties') return;
				atRule.each((child) => {
					if (child.type === 'atrule' && child.name === 'supports') {
						child.replaceWith(child.nodes);
					}
				});
			}
		}
	};
}

/**
 * Emits `--<token>-rgb: r, g, b` companions for every custom color variable and replaces
 * opaque / missing `color-mix(in ..., var(--X) P%, transparent)` fallbacks with true RGBA alpha.
 */
function colorMixRgbFallback() {
	const COLOR_MIX_TRANSPARENT =
		/color-mix\(\s*in\s+(?:oklab|oklch|srgb|lab|lch)\s*,\s*var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*var\(\s*(--[a-zA-Z0-9_-]+)\s*\))?\s*\)\s+([\d.]+)%\s*,\s*transparent\s*\)/gi;

	function replaceColorMixWithRgba(value, knownTokens) {
		let changed = false;
		const next = value.replace(COLOR_MIX_TRANSPARENT, (match, token, fallbackToken, pct) => {
			if (!knownTokens.has(token) && (!fallbackToken || !knownTokens.has(fallbackToken))) {
				return match;
			}
			const alpha = Number((Number(pct) / 100).toFixed(4));
			changed = true;
			const rgbRef = fallbackToken
				? `var(${token}-rgb, var(${fallbackToken}-rgb))`
				: `var(${token}-rgb)`;
			return `rgba(${rgbRef}, ${alpha})`;
		});
		return changed ? next : null;
	}

	return {
		postcssPlugin: 'rosetta-color-mix-rgb-fallback',
		Once(root) {
			const knownTokens = new Set();
			const varAliases = [];

			// Pass 1: emit `--<name>-rgb` for direct color values.
			root.walkDecls((decl) => {
				if (!decl.prop.startsWith('--') || decl.prop.endsWith('-rgb')) return;
				const triple = parseColorToRgbTriple(decl.value);
				if (triple) {
					knownTokens.add(decl.prop);
					decl.cloneAfter({ prop: `${decl.prop}-rgb`, value: triple });
				} else {
					const alias = decl.value.trim().match(/^var\(\s*(--[a-zA-Z0-9_-]+)\s*\)$/);
					if (alias) varAliases.push({ decl, target: alias[1] });
				}
			});

			// Pass 2: propagate `--<name>-rgb` through `var(--other)` aliases (fixed point).
			let progress = true;
			while (progress) {
				progress = false;
				for (const item of varAliases) {
					if (knownTokens.has(item.decl.prop)) continue;
					if (knownTokens.has(item.target)) {
						knownTokens.add(item.decl.prop);
						item.decl.cloneAfter({ prop: `${item.decl.prop}-rgb`, value: `var(${item.target}-rgb)` });
						progress = true;
					}
				}
			}

			// Pass 3: upgrade Tailwind's `@supports (color: color-mix(...))` preceding opaque fallbacks
			// and add RGBA fallbacks for standalone `color-mix(..., var(--X) P%, transparent)` decls.
			root.walkDecls((decl) => {
				if (!decl.value.includes('color-mix(')) return;
				const rgbaValue = replaceColorMixWithRgba(decl.value, knownTokens);
				if (!rgbaValue) return;

				const parentRule = decl.parent;
				if (!parentRule || parentRule.type !== 'rule') return;
				const grandParent = parentRule.parent;
				if (grandParent && grandParent.type === 'atrule' && grandParent.name === 'supports' && grandParent.params.includes('color-mix')) {
					// Upgrade matching preceding fallback rule if Tailwind emitted one right before `@supports`.
					const prev = grandParent.prev();
					if (prev && prev.type === 'rule' && prev.selector === parentRule.selector) {
						let upgraded = false;
						prev.walkDecls(decl.prop, (fallbackDecl) => {
							fallbackDecl.value = rgbaValue;
							upgraded = true;
						});
						if (upgraded) return;
					}
					// Otherwise insert an explicit fallback rule before `@supports`.
					const fallbackRule = postcss.rule({ selector: parentRule.selector });
					fallbackRule.append(decl.clone({ value: rgbaValue }));
					grandParent.before(fallbackRule);
				} else {
					// Standalone color-mix declaration outside @supports: insert fallback right before it.
					decl.cloneBefore({ value: rgbaValue });
				}
			});
		}
	};
}

/**
 * Flattens `:where(...)` and remaining `:is(...)` pseudo-classes (Chrome 88+) into Chrome-58-safe
 * selectors, including Tailwind v4's single-argument complex `:is(A > .target)` / `:is(A ~ .target)`
 * patterns emitted for combined `group-*`/`peer-*`/arbitrary variants. Skips `:has(...)` rules.
 */
function flattenIsWhereSelectors() {
	function unwrapSimpleWhereInTree(container) {
		container.walkPseudos((pseudo) => {
			if (pseudo.value !== ':where') return;
			if (pseudo.nodes.length === 1) {
				pseudo.replaceWith(...pseudo.nodes[0].nodes.map((n) => n.clone()));
			}
		});
	}

	function expandSingleSelector(selNode) {
		unwrapSimpleWhereInTree(selNode);
		const idx = selNode.nodes.findIndex((n) => n.type === 'pseudo' && (n.value === ':where' || n.value === ':is'));
		if (idx === -1) return [selNode];

		const pseudo = selNode.nodes[idx];
		const before = selNode.nodes.slice(0, idx);
		const after = selNode.nodes.slice(idx + 1);
		const expanded = [];

		for (const innerSel of pseudo.nodes) {
			unwrapSimpleWhereInTree(innerSel);
			const innerHasCombinator = innerSel.nodes.some((n) => n.type === 'combinator');
			const combined = selectorParser.selector();

			if (!innerHasCombinator) {
				for (const n of before) combined.append(n.clone());
				for (const n of innerSel.nodes) combined.append(n.clone());
				for (const n of after) combined.append(n.clone());
			} else {
				// Pattern like `A > :is(B C)` or `A ~ :is(B ~ C)` or `A :is(B > C)`:
				// split `before` into prefix + trailing combinator, and `innerSel` into prefix + last compound.
				const lastCombIdx = innerSel.nodes.findLastIndex((n) => n.type === 'combinator');
				const innerPrefix = innerSel.nodes.slice(0, lastCombIdx);
				const innerComb = innerSel.nodes[lastCombIdx];
				const innerTarget = innerSel.nodes.slice(lastCombIdx + 1);

				const beforeLast = before[before.length - 1];
				if (beforeLast && beforeLast.type === 'combinator') {
					const outerComb = beforeLast.value.trim();
					const innerCombVal = innerComb.value.trim();
					if (outerComb === '' && innerCombVal !== '') {
						// `A :is(B > C)` -> `A B > C`
						for (const n of before) combined.append(n.clone());
						for (const n of innerSel.nodes) combined.append(n.clone());
					} else if (outerComb === '>' && innerCombVal === '') {
						// `A > :is(B C)` -> `B A > C`
						for (const n of innerPrefix) combined.append(n.clone());
						combined.append(selectorParser.combinator({ value: ' ' }));
						for (const n of before) combined.append(n.clone());
						for (const n of innerTarget) combined.append(n.clone());
					} else {
						// `A ~ :is(B ~ C)` -> `A ~ C` (merging sibling attributes from innerPrefix onto A when same subject)
						for (const n of before) combined.append(n.clone());
						for (const n of innerTarget) combined.append(n.clone());
					}
					for (const n of after) combined.append(n.clone());
				} else {
					// Compound `:is(B C)` attached directly to `before`, e.g. `.foo:is(.dark *)` -> `.dark .foo`
					for (const n of innerPrefix) combined.append(n.clone());
					combined.append(innerComb.clone());
					for (const n of before) combined.append(n.clone());
					for (const n of innerTarget) {
						if (n.type === 'universal' && n.value === '*') continue;
						combined.append(n.clone());
					}
					for (const n of after) combined.append(n.clone());
				}
			}
			expanded.push(...expandSingleSelector(combined));
		}
		return expanded;
	}

	return {
		postcssPlugin: 'rosetta-flatten-is-where',
		Rule(rule) {
			if (rule.selector.includes(':has(')) return;
			if (!/:(?:is|where)\(/.test(rule.selector)) return;
			const root = selectorParser().astSync(rule.selector);
			const outRoot = selectorParser.root();
			for (const sel of root.nodes) {
				for (const flat of expandSingleSelector(sel)) {
					outRoot.append(flat);
				}
			}
			rule.selector = outRoot.toString();
		}
	};
}

/**
 * Adds Chrome 58-108 fallbacks for:
 * - Individual transform properties (`translate`, `scale`, `rotate`, Chrome 104+)
 * - Dynamic viewport units (`dvh`/`svh`/`lvh`/`dvw`/`svw`/`lvw`, Chrome 108+)
 * - CSS `min()`/`max()` comparisons (Chrome 79+)
 * - Flex `gap` under `.no-flex-gap` (Chrome 58-83)
 */
function legacyPropertiesFallback() {
	function individualToTransform(prop, value) {
		const v = value.trim();
		if (v === 'none' || v === 'initial' || v === 'inherit') return null;
		const parts = v.split(/\s+/);
		if (prop === 'translate') {
			if (parts.length === 1) return `translateX(${parts[0]})`;
			if (parts.length === 2) return `translate(${parts[0]}, ${parts[1]})`;
			if (parts.length === 3) return `translate3d(${parts[0]}, ${parts[1]}, ${parts[2]})`;
			return null;
		}
		if (prop === 'scale') {
			if (parts.length === 1) return `scale(${parts[0]})`;
			if (parts.length === 2) return `scale(${parts[0]}, ${parts[1]})`;
			if (parts.length === 3) return `scale3d(${parts[0]}, ${parts[1]}, ${parts[2]})`;
			return null;
		}
		if (prop === 'rotate') {
			if (parts.length === 1) return `rotate(${parts[0]})`;
			return null;
		}
		return null;
	}

	function extractSimpleMinMaxFallback(value) {
		const match = value.trim().match(/^(?:min|max)\(\s*([^,()]+(?:\([^()]*\))?)\s*,\s*.+\)$/);
		return match ? match[1].trim() : null;
	}

	return {
		postcssPlugin: 'rosetta-legacy-properties',
		Once(root) {
			const extraRules = [];

			root.walkRules((rule) => {
				if (rule.parent && rule.parent.type === 'atrule' && rule.parent.name === 'keyframes') return;

				// 1. Dynamic viewport units -> vh/vw fallback before dvh/svh/lvh
				rule.walkDecls((decl) => {
					if (/\b\d*\.?\d+(?:dvh|svh|lvh|dvw|svw|lvw)\b/.test(decl.value)) {
						const fallback = decl.value
							.replace(/(\d*\.?\d+)(?:dvh|svh|lvh)\b/g, '$1vh')
							.replace(/(\d*\.?\d+)(?:dvw|svw|lvw)\b/g, '$1vw');
						decl.cloneBefore({ value: fallback });
					}

					// 2. Simple top-level min()/max() -> first-argument fallback for Chrome < 79
					if (/^(?:min|max)\(/.test(decl.value.trim())) {
						const fallback = extractSimpleMinMaxFallback(decl.value);
						if (fallback) {
							decl.cloneBefore({ value: fallback });
						}
					}
				});

				// 3. Individual transform properties (`translate`/`scale`/`rotate`, Chrome 104+)
				// Guard with `@supports (translate: 0)` so modern Chrome does not double-apply transform.
				let hasTransformDecl = false;
				const individualDecls = [];
				rule.walkDecls((decl) => {
					if (decl.prop === 'transform') hasTransformDecl = true;
					if (decl.prop === 'translate' || decl.prop === 'scale' || decl.prop === 'rotate') {
						individualDecls.push(decl);
					}
				});
				if (individualDecls.length > 0 && !hasTransformDecl) {
					const fnParts = [];
					for (const d of individualDecls) {
						const fn = individualToTransform(d.prop, d.value);
						if (fn) fnParts.push(fn);
					}
					if (fnParts.length === individualDecls.length) {
						const supportsAt = postcss.atRule({ name: 'supports', params: '(translate: 0)' });
						const modernRule = postcss.rule({ selector: rule.selector });
						modernRule.append(postcss.decl({ prop: 'transform', value: 'none' }));
						for (const d of individualDecls) {
							modernRule.append(d.clone());
							d.remove();
						}
						rule.append(postcss.decl({ prop: 'transform', value: fnParts.join(' ') }));
						supportsAt.append(modernRule);
						// Preserve enclosing media/container at-rule if present.
						rule.after(supportsAt);
					}
				}

				// 4. Flex gap fallback for Chrome 58-83 under `html.no-flex-gap`
				if (rule.selector.startsWith('.gap-') && !rule.selector.includes(' ') && !rule.selector.includes(':')) {
					rule.walkDecls((decl) => {
						if (decl.prop === 'gap') {
							extraRules.push(
								postcss.parse(
									`.no-flex-gap .flex${rule.selector}:not(.flex-col) > * + * { margin-left: ${decl.value}; }` +
										`.no-flex-gap .flex.flex-col${rule.selector} > * + * { margin-top: ${decl.value}; }`
								)
							);
						} else if (decl.prop === 'column-gap') {
							extraRules.push(
								postcss.parse(`.no-flex-gap .flex${rule.selector}:not(.flex-col) > * + * { margin-left: ${decl.value}; }`)
							);
						} else if (decl.prop === 'row-gap') {
							extraRules.push(
								postcss.parse(`.no-flex-gap .flex.flex-col${rule.selector} > * + * { margin-top: ${decl.value}; }`)
							);
						}
					});
				}
			});

			for (const fragment of extraRules) {
				root.append(fragment);
			}
		}
	};
}

/**
 * LightningCSS lowers logical properties (`margin-inline-start`, etc.) using
 * `:is(:lang(ae),...)` / `:-webkit-any(:lang(ae),...)` and their `:not(...)` counterparts.
 * Rewrite via AST so LTR applies by default and RTL is gated on `[dir="rtl"]` (Chrome 1+).
 */
function rewriteLightningLangSelectors(cssText) {
	if (!cssText.includes(':lang(ae)')) return cssText;

	function isRtlLangPseudo(node) {
		if (!node || node.type !== 'pseudo') return false;
		if (node.value !== ':is' && node.value !== ':-webkit-any' && node.value !== ':matches') return false;
		return node.toString().includes(':lang(ae)');
	}

	const root = postcss.parse(cssText);
	root.walkRules((rule) => {
		if (!rule.selector.includes(':lang(ae)')) return;
		const ast = selectorParser().astSync(rule.selector);
		const outRoot = selectorParser.root();
		const seen = new Set();

		for (const sel of ast.nodes) {
			let isRtl = false;
			sel.walkPseudos((pseudo) => {
				if (pseudo.value === ':not' && pseudo.nodes.length === 1 && pseudo.nodes[0].nodes.some(isRtlLangPseudo)) {
					pseudo.remove();
				} else if (isRtlLangPseudo(pseudo)) {
					isRtl = true;
					pseudo.remove();
				}
			});
			if (isRtl) {
				sel.prepend(selectorParser.combinator({ value: ' ' }));
				sel.prepend(selectorParser.attribute({ attribute: 'dir', operator: '=', value: 'rtl', quoteMark: '"' }));
			}
			const rendered = sel.toString().trim();
			if (rendered && !seen.has(rendered)) {
				seen.add(rendered);
				outRoot.append(sel);
			}
		}
		rule.selector = outRoot.toString();
	});
	return root.toString();
}

export async function transformCssForApi26(cssText, filename) {
	const processed = await postcss([
		unwrapTailwindPropertyFallback(),
		colorMixRgbFallback(),
		cascadeLayers(),
		isPseudoClass({ preserve: false }),
		flattenIsWhereSelectors(),
		legacyPropertiesFallback()
	]).process(cssText, { from: filename });

	const lowered = lightningTransform({
		filename,
		code: Buffer.from(processed.css),
		minify: true,
		targets: { chrome: 58 << 16 }
	});

	return rewriteLightningLangSelectors(lowered.code.toString('utf8'));
}
