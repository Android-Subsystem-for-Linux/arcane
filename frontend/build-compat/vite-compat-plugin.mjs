import * as babel from '@babel/core';
import presetEnv from '@babel/preset-env';
import * as esbuild from 'esbuild';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';

import { transformCssForApi26 } from './css-compat.mjs';
import { verifyDist } from './verify-dist.mjs';

const require = createRequire(import.meta.url);
const COMPAT_DIR = path.dirname(new URL(import.meta.url).pathname);

function rewriteRelativeJsSpecifier(specifier) {
	if (!specifier || typeof specifier !== 'string') return null;
	if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null;
	if (!specifier.endsWith('.js') || specifier.endsWith('.legacy.js')) return null;
	return specifier.slice(0, -3) + '.legacy.js';
}

/**
 * Babel plugin for legacy SystemJS chunks:
 * 1. Rewrites relative `.js` static and dynamic imports to sibling `.legacy.js` chunks.
 * 2. Replaces `import.meta.resolve` with `undefined` because SystemJS's `context.meta.resolve`
 *    returns a Promise whereas Vite's preload helper expects a synchronous string.
 * 3. Eliminates harmless `x === 0n` / `x !== 0n` checks in clsx/tailwind-variants so Chrome 58-66
 *    can parse core chunks without BigInt support.
 */
function rosettaLegacyTransformPlugin({ types: t }) {
	function rewriteSourceNode(source) {
		if (!source) return;
		if (t.isStringLiteral(source)) {
			const next = rewriteRelativeJsSpecifier(source.value);
			if (next) source.value = next;
		} else if (t.isTemplateLiteral(source) && source.expressions.length === 0 && source.quasis.length === 1) {
			const next = rewriteRelativeJsSpecifier(source.quasis[0].value.cooked);
			if (next) {
				source.quasis[0].value.raw = next;
				source.quasis[0].value.cooked = next;
			}
		}
	}

	return {
		name: 'rosetta-legacy-transform',
		visitor: {
			ImportDeclaration(nodePath) {
				rewriteSourceNode(nodePath.node.source);
			},
			ExportNamedDeclaration(nodePath) {
				rewriteSourceNode(nodePath.node.source);
			},
			ExportAllDeclaration(nodePath) {
				rewriteSourceNode(nodePath.node.source);
			},
			CallExpression(nodePath) {
				if (t.isImport(nodePath.node.callee) && nodePath.node.arguments.length >= 1) {
					rewriteSourceNode(nodePath.node.arguments[0]);
				}
			},
			ImportExpression(nodePath) {
				rewriteSourceNode(nodePath.node.source);
			},
			MemberExpression(nodePath) {
				const { object, property, computed } = nodePath.node;
				if (
					!computed &&
					t.isMetaProperty(object) &&
					object.meta.name === 'import' &&
					object.property.name === 'meta' &&
					t.isIdentifier(property, { name: 'resolve' })
				) {
					nodePath.replaceWith(t.unaryExpression('void', t.numericLiteral(0)));
				}
			},
			BinaryExpression(nodePath) {
				const { operator, left, right } = nodePath.node;
				if (operator !== '===' && operator !== '!==' && operator !== '==' && operator !== '!=') return;
				const isZeroBigInt = (node) => t.isBigIntLiteral(node) && node.value === '0';
				if (!isZeroBigInt(left) && !isZeroBigInt(right)) return;
				// Only rewrite harmless falsy comparisons like `e !== 0n` (not arithmetic in temporal-polyfill).
				const other = isZeroBigInt(left) ? right : left;
				if (t.isIdentifier(other)) {
					nodePath.replaceWith(t.booleanLiteral(operator === '!==' || operator === '!='));
				}
			}
		}
	};
}

async function walkFiles(dir, predicate) {
	const out = [];
	const entries = await fs.readdir(dir, { withFileTypes: true });
	for (const entry of entries) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...(await walkFiles(full, predicate)));
		} else if (predicate(full)) {
			out.push(full);
		}
	}
	return out;
}

async function writePrecompressed(filePath, contentBuffer) {
	await fs.writeFile(filePath, contentBuffer);
	await fs.writeFile(filePath + '.gz', gzipSync(contentBuffer, { level: 9 }));
	await fs.writeFile(
		filePath + '.br',
		brotliCompressSync(contentBuffer, {
			params: {
				[zlibConstants.BROTLI_PARAM_QUALITY]: 6,
				[zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT
			}
		})
	);
}

async function mapConcurrent(items, limit, fn) {
	let cursor = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (cursor < items.length) {
			const index = cursor++;
			await fn(items[index]);
		}
	});
	await Promise.all(workers);
}

async function buildPolyfillBundle(entryFile) {
	const result = await esbuild.build({
		entryPoints: [entryFile],
		bundle: true,
		minify: true,
		format: 'iife',
		target: ['chrome58'],
		write: false,
		legalComments: 'none'
	});
	return Buffer.from(result.outputFiles[0].contents);
}

function buildEs5BootstrapScript({ globalVar, base, version, startPath, appPath }) {
	const legacyStart = startPath.replace(/\.js$/, '.legacy.js');
	const legacyApp = appPath.replace(/\.js$/, '.legacy.js');
	return `
				{
					${globalVar} = {
						base: ${JSON.stringify(base)},
						version: ${JSON.stringify(version)}
					};

					window.__rosettaMountEl = document.currentScript.parentElement;

					function loadScript(src, type, done) {
						var s = document.createElement('script');
						if (type) s.type = type;
						s.src = src;
						s.async = false;
						if (done) {
							s.onload = done;
							s.onerror = done;
						}
						document.head.appendChild(s);
					}

					function bootModern() {
						loadScript('/_app/immutable/boot-modern.js', 'module');
					}

					function bootLegacy() {
						loadScript('/_app/immutable/polyfills-legacy.js', null, function () {
							loadScript('/_app/immutable/system.min.js', null, function () {
								System.import(${JSON.stringify(legacyStart)}).then(function (kit) {
									kit.init(${globalVar});
									return System.import(${JSON.stringify(legacyApp)}).then(function (app) {
										kit.start(app, window.__rosettaMountEl);
									});
								});
							});
						});
					}

					var hasModernSyntax =
						'noModule' in document.createElement('script') &&
						typeof BigInt === 'function' &&
						typeof WeakRef === 'function' &&
						typeof String.prototype.replaceAll === 'function' &&
						typeof Promise !== 'undefined' &&
						typeof Promise.any === 'function';

					var hasEs2025Apis =
						hasModernSyntax &&
						typeof URL !== 'undefined' &&
						typeof URL.canParse === 'function' &&
						typeof Promise.withResolvers === 'function' &&
						typeof Map !== 'undefined' &&
						typeof Map.groupBy === 'function' &&
						typeof AbortSignal !== 'undefined' &&
						typeof AbortSignal.any === 'function' &&
						typeof Array.prototype.toSorted === 'function';

					if (hasEs2025Apis) {
						bootModern();
					} else if (hasModernSyntax) {
						loadScript('/_app/immutable/polyfills-es2022.js', null, bootModern);
					} else {
						bootLegacy();
					}
				}
			`;
}

function rewriteIndexHtml(html) {
	const match = html.match(
		/<script>\s*\{\s*(__sveltekit_[a-z0-9_]+)\s*=\s*\{\s*base:\s*"([^"]*)",\s*version:\s*"([^"]*)"\s*\};[\s\S]*?import\("([^"]+)"\)[\s\S]*?import\("([^"]+)"\)[\s\S]*?<\/script>/
	);
	if (!match) {
		throw new Error('rosetta-compat: could not locate SvelteKit bootstrap script in index.html');
	}
	const [, globalVar, base, version, startPath, appPath] = match;
	const replacement = `<script>${buildEs5BootstrapScript({ globalVar, base, version, startPath, appPath })}</script>`;
	const bootModernJs = `import(${JSON.stringify(startPath)}).then(async (kit) => {\n\tkit.init(window.${globalVar});\n\tconst app = await import(${JSON.stringify(appPath)});\n\tkit.start(app, window.__rosettaMountEl);\n});\n`;
	return { html: html.replace(match[0], replacement), bootModernJs };
}

export async function applyApi26Compat(distDir) {
	const indexPath = path.join(distDir, 'index.html');
	const immutableDir = path.join(distDir, '_app', 'immutable');

	// 1. Emit polyfill bundles and SystemJS loader.
	const [es2022Buf, legacyBuf, systemJsBuf] = await Promise.all([
		buildPolyfillBundle(path.join(COMPAT_DIR, 'polyfills-es2022.js')),
		buildPolyfillBundle(path.join(COMPAT_DIR, 'polyfills-legacy.js')),
		fs.readFile(require.resolve('systemjs/dist/s.min.js'))
	]);
	await Promise.all([
		writePrecompressed(path.join(immutableDir, 'polyfills-es2022.js'), es2022Buf),
		writePrecompressed(path.join(immutableDir, 'polyfills-legacy.js'), legacyBuf),
		writePrecompressed(path.join(immutableDir, 'system.min.js'), systemJsBuf)
	]);

	// 2. Transform every built ESM chunk into a Chrome-58-safe SystemJS `.legacy.js` sibling.
	const jsFiles = await walkFiles(
		immutableDir,
		(f) =>
			f.endsWith('.js') &&
			!f.endsWith('.legacy.js') &&
			!f.endsWith('/boot-modern.js') &&
			!f.endsWith('/polyfills-es2022.js') &&
			!f.endsWith('/polyfills-legacy.js') &&
			!f.endsWith('/system.min.js')
	);
	const concurrency = Math.max(2, Math.min(8, os.cpus().length));
	await mapConcurrent(jsFiles, concurrency, async (filePath) => {
		const source = await fs.readFile(filePath, 'utf8');
		const transformed = await babel.transformAsync(source, {
			filename: filePath,
			configFile: false,
			babelrc: false,
			compact: true,
			comments: false,
			sourceType: 'module',
			targets: { chrome: '58' },
			plugins: [rosettaLegacyTransformPlugin],
			presets: [[presetEnv, { modules: 'systemjs' }]]
		});
		if (!transformed?.code) {
			throw new Error(`rosetta-compat: Babel produced empty output for ${filePath}`);
		}
		const legacyPath = filePath.slice(0, -3) + '.legacy.js';
		await writePrecompressed(legacyPath, Buffer.from(transformed.code, 'utf8'));
	});

	// 3. Process all emitted CSS assets through PostCSS + LightningCSS (Chrome 58 target).
	const cssFiles = await walkFiles(immutableDir, (f) => f.endsWith('.css'));
	await mapConcurrent(cssFiles, concurrency, async (filePath) => {
		const css = await fs.readFile(filePath, 'utf8');
		const compatCss = await transformCssForApi26(css, filePath);
		await writePrecompressed(filePath, Buffer.from(compatCss, 'utf8'));
	});

	// 4. Rewrite index.html bootstrap script to pure ES5 three-tier loader and emit boot-modern.js.
	const rawHtml = await fs.readFile(indexPath, 'utf8');
	const { html: compatHtml, bootModernJs } = rewriteIndexHtml(rawHtml);
	await Promise.all([
		writePrecompressed(indexPath, Buffer.from(compatHtml, 'utf8')),
		writePrecompressed(path.join(immutableDir, 'boot-modern.js'), Buffer.from(bootModernJs, 'utf8'))
	]);

	// 5. Run automated AST + CSS compatibility verification gate.
	await verifyDist(distDir);
}
