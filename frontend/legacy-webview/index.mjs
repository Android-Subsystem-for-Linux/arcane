// Post-build step for Android 10+ WebViews (Chromium 74+):
// - Keeps a single native-ESM JS bundle (built with Vite `target: 'chrome74'`), verifying every
//   emitted chunk passes Chromium 74 syntax lowering via esbuild;
// - Emits lowered `*.legacy.css` + `flex-gap.legacy.css` + `legacy-theme.js` for Chromium 74-110;
// - Emits lightweight `compat-polyfills.js` for Chromium 74-124;
// - Rewrites `index.html` with a zero-overhead feature-detecting loader.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

import * as esbuild from 'esbuild';

import { legacyStylesheet } from './css.mjs';
import { rewriteIndexHtml } from './html.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);

async function walk(dir) {
	const entries = await fs.readdir(dir, { withFileTypes: true });
	const nested = await Promise.all(
		entries.map((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]))
	);
	return nested.flat();
}

/** Writes `file` with the .gz/.br siblings adapter-static produces. */
async function emit(file, content) {
	const buffer = Buffer.from(content);
	await Promise.all([
		fs.writeFile(file, buffer),
		fs.writeFile(`${file}.gz`, gzipSync(buffer, { level: 9 })),
		fs.writeFile(
			`${file}.br`,
			brotliCompressSync(buffer, {
				params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT }
			})
		)
	]);
}

async function inParallel(items, fn) {
	let next = 0;
	const worker = async () => {
		while (next < items.length) await fn(items[next++]);
	};
	await Promise.all(Array.from({ length: Math.max(2, os.availableParallelism()) }, worker));
}

async function bundleIife(source, define = {}) {
	const result = await esbuild.build({
		stdin: { contents: source, resolveDir: HERE, loader: 'js' },
		bundle: true,
		minify: true,
		format: 'iife',
		target: 'chrome74',
		define,
		write: false,
		legalComments: 'none'
	});
	return result.outputFiles[0].text;
}

/** Ensures one emitted ESM chunk contains only Chromium 74-compatible syntax. */
async function ensureLegacyEsm(file) {
	const original = await fs.readFile(file, 'utf8');
	// import.meta.resolve arrived in Chromium 105; Vite's preload-helper falls back to import.meta.url when absent.
	const patched = original.replace(/\bimport\.meta\.resolve\b/g, '(void 0)');
	const transformed = await esbuild.transform(patched, {
		loader: 'js',
		sourcefile: file,
		format: 'esm',
		target: 'chrome74',
		minify: true,
		legalComments: 'none'
	});
	if (transformed.code !== original) {
		await emit(file, transformed.code);
	}
}

export async function emitLegacyWebView(distDir) {
	const immutable = path.join(distDir, '_app', 'immutable');
	const files = await walk(immutable);
	const chunks = files.filter((f) => f.endsWith('.js'));
	const sheets = files.filter((f) => f.endsWith('.css'));

	await inParallel(chunks, ensureLegacyEsm);

	const colorNeeds = {};
	const flexGap = [];
	const warnings = [];
	for (const file of sheets) {
		const result = legacyStylesheet(await fs.readFile(file, 'utf8'), path.relative(distDir, file));
		await emit(file.replace(/\.css$/, '.legacy.css'), result.legacy);
		if (result.flexGap) flexGap.push(result.flexGap);
		warnings.push(...result.warnings);
		for (const [name, alphas] of result.colorNeeds) {
			colorNeeds[name] = [...new Set([...(colorNeeds[name] ?? []), ...alphas])].sort();
		}
	}
	for (const warning of warnings) console.warn(`legacy-webview: ${warning}`);

	const [polyfills, themeColors] = await Promise.all([
		bundleIife(`import './runtime/platform.js';`),
		bundleIife(`import './runtime/theme-colors.js';`, { COLOR_NEEDS: JSON.stringify(colorNeeds) })
	]);
	await emit(path.join(immutable, 'compat-polyfills.js'), polyfills);
	await emit(path.join(immutable, 'legacy-theme.js'), themeColors);
	if (flexGap.length) await emit(path.join(immutable, 'assets', 'flex-gap.legacy.css'), flexGap.join('\n'));

	const indexPath = path.join(distDir, 'index.html');
	const html = rewriteIndexHtml(await fs.readFile(indexPath, 'utf8'), {
		legacyCss: (url) => url.replace(/\.css$/, '.legacy.css'),
		polyfills: '/_app/immutable/compat-polyfills.js',
		themeColors: '/_app/immutable/legacy-theme.js',
		flexGap: flexGap.length ? '/_app/immutable/assets/flex-gap.legacy.css' : null
	});
	await emit(indexPath, html);
}
