import * as assert from 'assert';

import { encodeProjectDir, extractFirstUserText } from '../claudeSessions';

suite('claudeSessions', () => {
	suite('encodeProjectDir', () => {
		test('encodes a Windows path the way Claude Code stores it', () => {
			assert.strictEqual(
				encodeProjectDir('C:\\Users\\me\\Projects\\My_App'),
				'C--Users-me-Projects-My-App'
			);
		});

		test('replaces every non-alphanumeric character with a dash', () => {
			assert.strictEqual(encodeProjectDir('/home/user/my.project'), '-home-user-my-project');
		});
	});

	suite('extractFirstUserText', () => {
		test('returns the first meaningful user prompt', () => {
			const lines = [
				JSON.stringify({ type: 'queue-operation', operation: 'enqueue' }),
				JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '請幫我加一個功能' }] } })
			];
			assert.strictEqual(extractFirstUserText(lines), '請幫我加一個功能');
		});

		test('skips the ide_opened_file wrapper and takes the next text part', () => {
			const lines = [
				JSON.stringify({
					type: 'user',
					message: {
						role: 'user',
						content: [
							{ type: 'text', text: '<ide_opened_file>The user opened extension.ts</ide_opened_file>' },
							{ type: 'text', text: '實際的需求在這裡' }
						]
					}
				})
			];
			assert.strictEqual(extractFirstUserText(lines), '實際的需求在這裡');
		});

		test('accepts string content', () => {
			const lines = [JSON.stringify({ type: 'user', message: { role: 'user', content: 'hello world' } })];
			assert.strictEqual(extractFirstUserText(lines), 'hello world');
		});

		test('returns undefined when there is no user text', () => {
			const lines = [
				'not json',
				JSON.stringify({ type: 'queue-operation' }),
				JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } })
			];
			assert.strictEqual(extractFirstUserText(lines), undefined);
		});

		test('truncates long prompts to a summary length', () => {
			const long = 'a'.repeat(200);
			const lines = [JSON.stringify({ type: 'user', message: { role: 'user', content: long } })];
			const result = extractFirstUserText(lines);
			assert.ok(result);
			assert.ok(result!.length <= 80);
			assert.ok(result!.endsWith('…'));
		});
	});
});
