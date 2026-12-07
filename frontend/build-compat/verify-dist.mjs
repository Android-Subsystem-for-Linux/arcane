import * as babel from '@babel/core';
import fs from 'node:fs/promises';
import path from 'node:path';
import postcss from 'postcss';

async function walk(dir, ext) {
	const out = [];
	const entries = await fs.readdir(dir, { withFileTypes: true });
	for (const entry of entries) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...(await walk(full, ext)));
		} else if (entry.name.endsWith(ext)) {
			out.push(full);
		}
	}
	return out;
}

function checkJsAst(ast, filePath, { allowBigInt }) {
	const violations = [];

	function visit(node) {
		if (!node || typeof node !== 'object') return;
		if (Array.isArray(node)) {
			for (const item of node) visit(item);
			return;
		}

		switch (node.type) {
			case 'OptionalMemberExpression':
			case 'OptionalCallExpression':
				violations.push('optional chaining (?.)');
				break;
			case 'LogicalExpression':
				if (node.operator === '??') violations.push('nullish coalescing (??)');
				break;
			case 'AssignmentExpression':
				if (node.operator === '??=' || node.operator === '||=' || node.operator === '&&=') {
					violations.push(`logical assignment (${node.operator})`);
				}
				break;
			case 'PrivateName':
			case 'ClassPrivateProperty':
			case 'ClassPrivateMethod':
				violations.push('private class field/method (#)');
				break;
			case 'StaticBlock':
				violations.push('static class block');
				break;
			case 'CatchClause':
				if (node.param === null) violations.push('optional catch binding');
				break;
			case 'SpreadElement':
				if (node.parentType === 'ObjectExpression') violations.push('object spread');
				break;
			case 'ForOfStatement':
				if (node.await) violations.push('for-await-of');
				break;
			case 'ImportDeclaration':
			case 'ExportNamedDeclaration':
			case 'ExportDefaultDeclaration':
			case 'ExportAllDeclaration':
				violations.push(`ESM syntax (${node.type})`);
				break;
			case 'Import':
			case 'ImportExpression':
				violations.push('dynamic import()');
				break;
			case 'MetaProperty':
				if (node.meta?.name === 'import') violations.push('import.meta');
				break;
			case 'BigIntLiteral':
				if (!allowBigInt) violations.push(`BigInt literal (${node.value}n)`);
				break;
			case 'RegExpLiteral': {
				const { pattern, flags } = node;
				if (flags.includes('s')) violations.push(`RegExp /s flag (/${pattern.slice(0, 30)}/${flags})`);
				if (flags.includes('d')) violations.push(`RegExp /d flag (/${pattern.slice(0, 30)}/${flags})`);
				if (flags.includes('v')) violations.push(`RegExp /v flag (/${pattern.slice(0, 30)}/${flags})`);
				if (/\(\?<[=!]/.test(pattern)) violations.push(`RegExp lookbehind (${pattern.slice(0, 30)})`);
				if (/\(\?<[a-zA-Z_$]/.test(pattern)) violations.push(`RegExp named group (${pattern.slice(0, 30)})`);
				if ((flags.includes('u') || flags.includes('v')) && /\\p\{|\\P\{/.test(pattern)) {
					violations.push(`RegExp unicode property (${pattern.slice(0, 30)})`);
				}
				break;
			}
		}

		for (const key of Object.keys(node)) {
			if (key === 'type' || key === 'loc' || key === 'start' || key === 'end' || key === 'parentType') continue;
			const child = node[key];
			if (child && typeof child === 'object') {
				if (Array.isArray(child)) {
					for (const el of child) {
						if (el && typeof el === 'object') el.parentType = node.type;
						visit(el);
					}
				} else {
					child.parentType = node.type;
					visit(child);
				}
			}
		}
	}

	visit(ast.program);
	return violations.length > 0 ? [`${path.basename(filePath)}: ${[...new Set(violations)].join(', ')}`] : [];
}

export async function verifyDist(distDir) {
	const errors = [];

	// 1. Verify index.html inline scripts are Chrome 58 safe.
	const html = await fs.readFile(path.join(distDir, 'index.html'), 'utf8');
	const scriptMatches = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
	if (scriptMatches.length < 2) {
		errors.push('index.html: expected appearance and bootstrap inline <script> tags');
	}
	for (let i = 0; i < scriptMatches.length; i++) {
		const code = scriptMatches[i][1];
		const ast = babel.parseSync(code, { sourceType: 'script', configFile: false, babelrc: false });
		errors.push(...checkJsAst(ast, `index.html#script${i}`, { allowBigInt: false }));
	}

	// 2. Verify all legacy JS files + polyfill bundles + system.min.js.
	const immutableDir = path.join(distDir, '_app', 'immutable');
	const legacyFiles = [
		...(await walk(immutableDir, '.legacy.js')),
		path.join(immutableDir, 'polyfills-es2022.js'),
		path.join(immutableDir, 'polyfills-legacy.js'),
		path.join(immutableDir, 'system.min.js')
	];

	for (const file of legacyFiles) {
		const code = await fs.readFile(file, 'utf8');
		// temporal-polyfill is strictly gated by `typeof BigInt === 'function'` in hooks.client.ts.
		const isTemporalPolyfill = code.includes('Temporal') && code.includes('epochNanoseconds') && code.includes('0n');
		const ast = babel.parseSync(code, { sourceType: 'script', configFile: false, babelrc: false });
		errors.push(...checkJsAst(ast, file, { allowBigInt: isTemporalPolyfill }));
	}

	// 3. Verify emitted CSS has zero remaining @layer, :is(, :where(, or unguarded top-level oklch(.
	const cssFiles = await walk(immutableDir, '.css');
	for (const file of cssFiles) {
		const css = await fs.readFile(file, 'utf8');
		const root = postcss.parse(css, { from: file });
		let layers = 0;
		let isWhere = 0;
		let unguardedOklch = 0;

		root.walkAtRules('layer', () => layers++);
		root.walkRules((rule) => {
			if (rule.selector.includes(':has(')) return;
			if (/:(?:is|where)\(/.test(rule.selector)) isWhere++;
		});
		root.walkDecls((decl) => {
			if (!/\boklch\(/.test(decl.value)) return;
			let cur = decl.parent;
			let guarded = false;
			while (cur) {
				if (cur.type === 'atrule' && cur.name === 'supports') {
					guarded = true;
					break;
				}
				cur = cur.parent;
			}
			if (!guarded) unguardedOklch++;
		});

		if (layers > 0) errors.push(`${path.basename(file)}: ${layers} un-unwrapped @layer at-rules`);
		if (isWhere > 0) errors.push(`${path.basename(file)}: ${isWhere} un-expanded :is()/:where() selectors`);
		if (unguardedOklch > 0) errors.push(`${path.basename(file)}: ${unguardedOklch} unguarded oklch() declarations`);
	}

	if (errors.length > 0) {
		throw new Error(`API 26 WebView compatibility audit failed:\n  - ${errors.join('\n  - ')}`);
	}
	console.log(
		`[rosetta-api26-compat] Verified ${legacyFiles.length} legacy JS files and ${cssFiles.length} CSS files for Chrome 58+`
	);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
	const targetDir = process.argv[2] || path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../backend/frontend/dist');
	await verifyDist(targetDir);
}
