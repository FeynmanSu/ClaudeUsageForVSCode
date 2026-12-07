import * as assert from 'assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { t } from '../i18n';

/** The repository root: tests run from out/test. */
const root = path.resolve(__dirname, '..', '..');

function readJson(relativePath: string): Record<string, string> {
	return JSON.parse(fs.readFileSync(path.join(root, relativePath), 'utf8')) as Record<string, string>;
}

/** Source files with user-facing text: everything in src/ except the tests and i18n.ts itself. */
function sourceFiles(): string[] {
	const dir = path.join(root, 'src');
	return fs.readdirSync(dir)
		.filter(name => name.endsWith('.ts') && name !== 'i18n.ts')
		.map(name => path.join(dir, name));
}

/** Every message passed as a string literal to t('...') or msg('...'). */
function sourceMessages(): Set<string> {
	const messages = new Set<string>();
	const call = /(?<![\w.$])(?:t|msg)\(\s*'((?:[^'\\\n]|\\.)*)'/g;
	for (const file of sourceFiles()) {
		const text = fs.readFileSync(file, 'utf8');
		for (const match of text.matchAll(call)) {
			messages.add(match[1].replace(/\\(.)/g, '$1'));
		}
	}
	return messages;
}

function placeholders(text: string): string[] {
	return [...text.matchAll(/\{\d+\}/g)].map(match => match[0]).sort();
}

suite('l10n', () => {
	test('t() fills in placeholders', () => {
		assert.strictEqual(t('{0} of {1}', 3, 'four'), '3 of four');
	});

	test('source text is English; translations live in l10n bundles', () => {
		for (const file of sourceFiles()) {
			const lines = fs.readFileSync(file, 'utf8').split('\n');
			lines.forEach((line, index) => {
				assert.ok(!/[　-〿一-鿿＀-￯]/.test(line), `${path.basename(file)}:${index + 1} has CJK text: ${line.trim()}`);
			});
		}
	});

	test('t() is never given a template literal, so every message can be found', () => {
		for (const file of sourceFiles()) {
			const text = fs.readFileSync(file, 'utf8');
			assert.ok(!/(?<![\w.$])(?:t|msg)\(\s*`/.test(text), `${path.basename(file)} passes a template literal to t() or msg()`);
		}
	});

	test('the Traditional Chinese bundle translates every message, with the same placeholders', () => {
		const bundle = readJson('l10n/bundle.l10n.zh-tw.json');
		const messages = sourceMessages();
		const missing = [...messages].filter(message => !(message in bundle));
		const unused = Object.keys(bundle).filter(key => !messages.has(key));
		assert.deepStrictEqual(missing, [], 'messages without a translation');
		assert.deepStrictEqual(unused, [], 'translations no message uses');
		for (const [message, translation] of Object.entries(bundle)) {
			assert.deepStrictEqual(placeholders(translation), placeholders(message), `placeholders differ for "${message}"`);
		}
	});

	test('package.json strings exist in English and Traditional Chinese', () => {
		const manifest = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
		const keys = new Set([...manifest.matchAll(/"%([^%"]+)%"/g)].map(match => match[1]));
		const english = readJson('package.nls.json');
		const chinese = readJson('package.nls.zh-tw.json');
		assert.deepStrictEqual(Object.keys(english).sort(), [...keys].sort());
		assert.deepStrictEqual(Object.keys(chinese).sort(), [...keys].sort());
	});
});
