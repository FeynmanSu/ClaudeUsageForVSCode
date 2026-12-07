import * as assert from 'assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { freshTail, readAppendedLines } from '../jsonlTail';
import {
	FIVE_HOUR_MS,
	TokenUsageTracker,
	activeWindowStart,
	allTotal,
	formatTokens,
	nonCacheTotal,
	projectWindow,
	usageFromRecord,
	windowStart,
} from '../tokenUsage';

const HOUR = 60 * 60 * 1000;

interface Usage {
	input_tokens?: number;
	output_tokens?: number;
	cache_creation_input_tokens?: number;
	cache_read_input_tokens?: number;
	speed?: string;
}

function assistantLine(id: string, timestamp: number, usage: Usage, model = 'claude-test'): string {
	return JSON.stringify({
		type: 'assistant',
		requestId: `req_${id}`,
		timestamp: new Date(timestamp).toISOString(),
		message: { id, model, usage },
	}) + '\n';
}

function makeTempRoot(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'claude-status-test-'));
}

suite('tokenUsage', () => {
	let root: string;

	setup(() => {
		root = makeTempRoot();
	});

	teardown(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});

	suite('TokenUsageTracker', () => {
		test('counts a message split across content-block lines once, keeping the last copy', async () => {
			const now = Date.now();
			const file = path.join(root, 'proj', 'session.jsonl');
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file,
				assistantLine('msg_a', now - HOUR, { input_tokens: 2, output_tokens: 4, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 })
				+ JSON.stringify({ type: 'user', message: { content: 'tool result' } }) + '\n'
				+ assistantLine('msg_a', now - HOUR, { input_tokens: 2, output_tokens: 5902, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 })
				+ assistantLine('msg_b', now - HOUR, { input_tokens: 1, output_tokens: 10 }));

			const tracker = new TokenUsageTracker(root);
			await tracker.refresh(now - 7 * 24 * HOUR);
			const { totals } = tracker.sumSince(now - 5 * HOUR);

			assert.strictEqual(totals.messages, 2);
			assert.strictEqual(totals.output, 5912);
			assert.strictEqual(totals.input, 3);
			assert.strictEqual(totals.cacheWrite, 100);
			assert.strictEqual(totals.cacheRead, 1000);
			assert.strictEqual(nonCacheTotal(totals), 3 + 5912 + 100);
			assert.strictEqual(allTotal(totals), 3 + 5912 + 100 + 1000);
		});

		test('sums only messages inside the window', async () => {
			const now = Date.now();
			const file = path.join(root, 'proj', 'session.jsonl');
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file,
				assistantLine('old', now - 6 * HOUR, { output_tokens: 100 })
				+ assistantLine('new', now - HOUR, { output_tokens: 7 }));

			const tracker = new TokenUsageTracker(root);
			await tracker.refresh(now - 7 * 24 * HOUR);

			assert.strictEqual(tracker.sumSince(now - 5 * HOUR).totals.output, 7);
			assert.strictEqual(tracker.sumSince(now - 7 * 24 * HOUR).totals.output, 107);
		});

		test('includes subagent transcripts and splits by model and fast mode', async () => {
			const now = Date.now();
			const main = path.join(root, 'proj', 'session.jsonl');
			const agent = path.join(root, 'proj', 'session', 'subagents', 'agent-x.jsonl');
			fs.mkdirSync(path.dirname(agent), { recursive: true });
			fs.writeFileSync(main, assistantLine('m1', now - HOUR, { output_tokens: 10 }, 'claude-opus'));
			fs.writeFileSync(agent, assistantLine('a1', now - HOUR, { output_tokens: 20, speed: 'fast' }, 'claude-haiku'));

			const tracker = new TokenUsageTracker(root);
			await tracker.refresh(now - 7 * 24 * HOUR);
			const sums = tracker.sumSince(now - 5 * HOUR);

			assert.strictEqual(sums.totals.output, 30);
			assert.strictEqual(sums.byModel.get('claude-opus')?.output, 10);
			assert.strictEqual(sums.byModel.get('claude-haiku')?.output, 20);
			assert.strictEqual(sums.fast.output, 20);
		});

		test('reads appended content incrementally without double counting', async () => {
			const now = Date.now();
			const file = path.join(root, 'proj', 'session.jsonl');
			fs.mkdirSync(path.dirname(file), { recursive: true });
			const second = assistantLine('m2', now - HOUR, { output_tokens: 5 });
			const cut = Math.floor(second.length / 2);
			fs.writeFileSync(file, assistantLine('m1', now - HOUR, { output_tokens: 3 }) + second.slice(0, cut));

			const tracker = new TokenUsageTracker(root);
			await tracker.refresh(now - 7 * 24 * HOUR);
			assert.strictEqual(tracker.sumSince(0).totals.output, 3);

			fs.appendFileSync(file, second.slice(cut));
			await tracker.refresh(now - 7 * 24 * HOUR);
			assert.strictEqual(tracker.sumSince(0).totals.output, 8);

			await tracker.refresh(now - 7 * 24 * HOUR);
			assert.strictEqual(tracker.sumSince(0).totals.output, 8);
		});

		test('drops records older than the oldest window on refresh', async () => {
			const now = Date.now();
			const file = path.join(root, 'proj', 'session.jsonl');
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file,
				assistantLine('old', now - 6 * HOUR, { output_tokens: 100 })
				+ assistantLine('new', now - HOUR, { output_tokens: 7 }));

			const tracker = new TokenUsageTracker(root);
			await tracker.refresh(now - 5 * HOUR);
			assert.strictEqual(tracker.sumSince(0).totals.output, 7);
		});

		test('returns zero totals when the projects root does not exist', async () => {
			const tracker = new TokenUsageTracker(path.join(root, 'missing'));
			await tracker.refresh(0);
			assert.strictEqual(allTotal(tracker.sumSince(0).totals), 0);
		});
	});

	suite('usageFromRecord', () => {
		test('skips non-assistant records and all-zero synthetic usage', () => {
			assert.strictEqual(usageFromRecord({ type: 'user', message: { usage: { output_tokens: 5 } } }), undefined);
			assert.strictEqual(usageFromRecord({ type: 'assistant', message: { id: 'x', model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } } }), undefined);
		});

		test('keys by message id and request id', () => {
			const rec = usageFromRecord({ type: 'assistant', requestId: 'req_1', message: { id: 'msg_1', usage: { output_tokens: 1 } } });
			assert.strictEqual(rec?.key, 'msg_1:req_1');
		});
	});

	suite('readAppendedLines', () => {
		test('handles CRLF, partial lines across reads, and truncation', async () => {
			const file = path.join(root, 'tail.jsonl');
			fs.writeFileSync(file, 'one\r\ntw');
			const cursor = freshTail();
			const lines: string[] = [];
			const read = () => readAppendedLines(file, cursor, fs.statSync(file).size, line => lines.push(line));

			assert.strictEqual(await read(), 'ok');
			assert.deepStrictEqual(lines, ['one']);

			fs.appendFileSync(file, 'o\n三\n');
			assert.strictEqual(await read(), 'ok');
			assert.deepStrictEqual(lines, ['one', 'two', '三']);

			fs.writeFileSync(file, 'x\n');
			assert.strictEqual(await read(), 'truncated');
		});

		test('skips lines without the needle', async () => {
			const file = path.join(root, 'tail.jsonl');
			fs.writeFileSync(file, '{"usage":1}\n{"other":2}\n');
			const lines: string[] = [];
			await readAppendedLines(file, freshTail(), fs.statSync(file).size, line => lines.push(line), '"usage"');
			assert.deepStrictEqual(lines, ['{"usage":1}']);
		});
	});

	suite('windowStart', () => {
		const now = Date.parse('2026-10-15T10:00:00Z');

		test('counts back from a future reset', () => {
			assert.strictEqual(windowStart('2026-10-15T12:00:00Z', FIVE_HOUR_MS, now), Date.parse('2026-10-15T07:00:00Z'));
		});

		test('starts at a reset that already passed', () => {
			assert.strictEqual(windowStart('2026-10-15T09:00:00Z', FIVE_HOUR_MS, now), Date.parse('2026-10-15T09:00:00Z'));
		});

		test('falls back to a rolling window without a reset time', () => {
			assert.strictEqual(windowStart(undefined, FIVE_HOUR_MS, now), now - FIVE_HOUR_MS);
			assert.strictEqual(windowStart('not a date', FIVE_HOUR_MS, now), now - FIVE_HOUR_MS);
		});
	});

	suite('activeWindowStart', () => {
		const now = Date.parse('2026-10-15T10:00:00Z');

		test('a window with a reset time or usage behaves like windowStart', () => {
			assert.strictEqual(activeWindowStart('2026-10-15T12:00:00Z', 40, FIVE_HOUR_MS, now), Date.parse('2026-10-15T07:00:00Z'));
			assert.strictEqual(activeWindowStart(undefined, 40, FIVE_HOUR_MS, now), now - FIVE_HOUR_MS);
		});

		test('an idle window (0%, no reset) never counts the window that just reset', () => {
			// Nothing seen before: nothing belongs to the idle window yet.
			assert.strictEqual(activeWindowStart(null, 0, FIVE_HOUR_MS, now), now);
			// The last reset seen has passed: only tokens after it could belong to the next window.
			assert.strictEqual(activeWindowStart(null, 0, FIVE_HOUR_MS, now, Date.parse('2026-10-15T09:40:00Z')), Date.parse('2026-10-15T09:40:00Z'));
			// A reset seen long ago is capped to the window length.
			assert.strictEqual(activeWindowStart(null, 0, FIVE_HOUR_MS, now, Date.parse('2026-10-14T00:00:00Z')), now - FIVE_HOUR_MS);
			// A reset still in the future means the old window was cleared early.
			assert.strictEqual(activeWindowStart(null, 0, FIVE_HOUR_MS, now, Date.parse('2026-10-15T12:00:00Z')), now);
		});
	});

	suite('projectWindow', () => {
		const now = Date.parse('2026-10-15T10:00:00Z');
		// Reset 2.5h away → 2.5h of the 5h window elapsed.
		const resetsAt = '2026-10-15T12:30:00Z';

		test('predicts when a fast pace hits 100% before the reset', () => {
			const p = projectWindow(60, resetsAt, FIVE_HOUR_MS, now);
			assert.ok(p);
			assert.strictEqual(p!.elapsedMs, 2.5 * HOUR);
			assert.strictEqual(Math.round(p!.percentPerHour), 24);
			assert.strictEqual(Math.round(p!.projectedAtReset), 120);
			// 40% left at 24%/h → 1h40m from now.
			assert.strictEqual(Math.round(p!.hitsLimitAt! - now), Math.round((40 / 24) * HOUR));
			assert.strictEqual(p!.resetAt, Date.parse(resetsAt));
		});

		test('reports the landing % when the pace stays under the limit', () => {
			const p = projectWindow(40, resetsAt, FIVE_HOUR_MS, now);
			assert.ok(p);
			assert.strictEqual(Math.round(p!.projectedAtReset), 80);
			assert.strictEqual(p!.hitsLimitAt, undefined);
		});

		test('declines to project early in the window, at 0%, at 100%, or past the reset', () => {
			const earlyReset = new Date(now + FIVE_HOUR_MS - 10 * 60 * 1000).toISOString();
			assert.strictEqual(projectWindow(10, earlyReset, FIVE_HOUR_MS, now), undefined);
			assert.strictEqual(projectWindow(0, resetsAt, FIVE_HOUR_MS, now), undefined);
			assert.strictEqual(projectWindow(100, resetsAt, FIVE_HOUR_MS, now), undefined);
			assert.strictEqual(projectWindow(50, '2026-10-15T09:00:00Z', FIVE_HOUR_MS, now), undefined);
		});
	});

	suite('formatTokens', () => {
		test('scales through k, M and B', () => {
			assert.strictEqual(formatTokens(999), '999');
			assert.strictEqual(formatTokens(1500), '1.5k');
			assert.strictEqual(formatTokens(226_000), '226k');
			assert.strictEqual(formatTokens(2_303_911), '2.3M');
			assert.strictEqual(formatTokens(3_164_563_192), '3.2B');
		});

		test('rounds before choosing the unit', () => {
			assert.strictEqual(formatTokens(9_999), '10k');
			assert.strictEqual(formatTokens(999_499), '999k');
			assert.strictEqual(formatTokens(999_500), '1.0M');
			assert.strictEqual(formatTokens(999_950_000), '1.0B');
		});
	});
});
