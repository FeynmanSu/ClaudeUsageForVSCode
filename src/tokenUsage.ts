import * as fs from 'node:fs';
import * as path from 'node:path';
import { getProjectsRoot } from './claudeSessions';
import { TailCursor, freshTail, readAppendedLines } from './jsonlTail';

/**
 * Local token accounting for the usage windows.
 *
 * The claude.ai usage API only reports a utilization % and a reset time, so
 * token counts come from the local Claude Code transcripts
 * (~/.claude/projects/**\/*.jsonl, subagents included). They therefore cover
 * Claude Code on this machine only — never claude.ai web chat or other machines.
 *
 * Claude Code writes one transcript line per assistant content block (thinking,
 * text, each tool_use), and every one of those lines carries the message's full
 * `usage`. The copies can be interleaved with other lines, and a later copy can
 * hold a larger (final) output count than an earlier streaming one. So usage is
 * keyed by `message.id:requestId` and the LAST copy seen wins; naively summing
 * the lines overcounts by ~2.5x.
 */

export interface TokenTotals {
	input: number;
	output: number;
	cacheWrite: number;
	cacheRead: number;
	messages: number;
}

export interface UsageRecord extends TokenTotals {
	key: string;
	timestamp: number;
	model: string;
	fast: boolean;
}

export interface UsageSums {
	totals: TokenTotals;
	byModel: Map<string, TokenTotals>;
	fast: TokenTotals;
}

export interface WindowProjection {
	/** When the window resets (epoch ms). */
	resetAt: number;
	/** Time since the window started. */
	elapsedMs: number;
	/** Average burn rate since the window started, in % per hour. */
	percentPerHour: number;
	/** Where utilization lands at reset if the average pace holds. */
	projectedAtReset: number;
	/** When the average pace reaches 100% — only set when that is before the reset. */
	hitsLimitAt?: number;
}

export const FIVE_HOUR_MS = 5 * 60 * 60 * 1000;
export const SEVEN_DAY_MS = 7 * 24 * 60 * 60 * 1000;

/** A projection made from the first sliver of a window is mostly noise; wait for this fraction to elapse. */
const MIN_PROJECTION_FRACTION = 0.1;

// --- totals -----------------------------------------------------------------

export function emptyTotals(): TokenTotals {
	return { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, messages: 0 };
}

export function addTotals(into: TokenTotals, from: TokenTotals, sign = 1): void {
	into.input += sign * from.input;
	into.output += sign * from.output;
	into.cacheWrite += sign * from.cacheWrite;
	into.cacheRead += sign * from.cacheRead;
	into.messages += sign * from.messages;
}

/** Freshly processed tokens: input + output + cache writes. Cache reads (~99% of the raw total) are excluded. */
export function nonCacheTotal(t: TokenTotals): number {
	return t.input + t.output + t.cacheWrite;
}

export function allTotal(t: TokenTotals): number {
	return t.input + t.output + t.cacheWrite + t.cacheRead;
}

/** Share of prompt tokens served from cache, or undefined when there were no prompt tokens. */
export function cacheHitRate(t: TokenTotals): number | undefined {
	const prompt = t.input + t.cacheWrite + t.cacheRead;
	return prompt > 0 ? t.cacheRead / prompt : undefined;
}

/** Round first, then pick the unit, so 999,500 reads "1.0M" rather than "1000k". */
export function formatTokens(n: number): string {
	if (n < 1000) {
		return String(n);
	}
	const k = n / 1000;
	if (Number(k.toFixed(1)) < 10) {
		return `${k.toFixed(1)}k`;
	}
	if (Math.round(k) < 1000) {
		return `${Math.round(k)}k`;
	}
	const m = n / 1_000_000;
	if (Number(m.toFixed(1)) < 1000) {
		return `${m.toFixed(1)}M`;
	}
	return `${(n / 1_000_000_000).toFixed(1)}B`;
}

function num(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Pull the usage out of a parsed transcript record. Returns undefined for
 * anything that is not an assistant message with real usage (synthetic error
 * messages carry all-zero usage and are skipped).
 */
export function usageFromRecord(rec: Record<string, unknown>): UsageRecord | undefined {
	if (rec.type !== 'assistant') {
		return undefined;
	}
	const message = rec.message as { id?: unknown; model?: unknown; usage?: Record<string, unknown> } | undefined;
	const usage = message?.usage;
	if (!usage || typeof usage !== 'object') {
		return undefined;
	}

	const requestId = typeof rec.requestId === 'string' ? rec.requestId : '';
	const key = typeof message.id === 'string'
		? `${message.id}:${requestId}`
		: typeof rec.uuid === 'string' ? rec.uuid : undefined;
	if (!key) {
		return undefined;
	}

	const record: UsageRecord = {
		key,
		timestamp: typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) || 0 : 0,
		model: typeof message.model === 'string' ? message.model : 'unknown',
		fast: usage.speed === 'fast',
		input: num(usage.input_tokens),
		output: num(usage.output_tokens),
		cacheWrite: num(usage.cache_creation_input_tokens),
		cacheRead: num(usage.cache_read_input_tokens),
		messages: 1,
	};
	return allTotal(record) > 0 ? record : undefined;
}

// --- windows ----------------------------------------------------------------

/**
 * Start of the usage window that ends at `resetsAt`. A reset already in the
 * past means the window rolled over since the last poll, so count from the
 * reset. Without a reset time, fall back to a rolling window — the widest
 * plausible range.
 */
export function windowStart(resetsAt: string | null | undefined, windowMs: number, now: number): number {
	const reset = resetsAt ? Date.parse(resetsAt) : Number.NaN;
	if (Number.isNaN(reset)) {
		return now - windowMs;
	}
	return reset > now ? reset - windowMs : reset;
}

/**
 * Start of the window the "this window" token count covers. Like windowStart,
 * except for a window with no reset time at 0%: the server reports a window that
 * has not started that way, so nothing belongs to it yet — counting a rolling
 * 5 hours would re-show the tokens of the window that just reset. Tokens since
 * the last reset seen (if it has passed) can only belong to the next window.
 */
export function activeWindowStart(resetsAt: string | null | undefined, percent: number, windowMs: number, now: number, lastSeenResetAt?: number): number {
	if (resetsAt || percent > 0) {
		return windowStart(resetsAt, windowMs, now);
	}
	return lastSeenResetAt !== undefined && lastSeenResetAt <= now ? Math.max(lastSeenResetAt, now - windowMs) : now;
}

/**
 * Linear projection from the average pace since the window started. Returns
 * undefined when there is nothing meaningful to project: no reset time, no
 * usage yet, already at the limit, or too early in the window.
 */
export function projectWindow(utilization: number, resetsAt: string | null | undefined, windowMs: number, now: number): WindowProjection | undefined {
	const reset = resetsAt ? Date.parse(resetsAt) : Number.NaN;
	if (Number.isNaN(reset) || reset <= now || utilization <= 0 || utilization >= 100) {
		return undefined;
	}

	const elapsedMs = now - (reset - windowMs);
	if (elapsedMs < windowMs * MIN_PROJECTION_FRACTION) {
		return undefined;
	}

	const percentPerMs = utilization / elapsedMs;
	const hitsLimitAt = now + (100 - utilization) / percentPerMs;
	return {
		resetAt: reset,
		elapsedMs,
		percentPerHour: percentPerMs * 60 * 60 * 1000,
		projectedAtReset: percentPerMs * windowMs,
		hitsLimitAt: hitsLimitAt < reset ? hitsLimitAt : undefined,
	};
}

// --- tracker ----------------------------------------------------------------

async function listTranscripts(dir: string): Promise<string[]> {
	let entries: fs.Dirent[];
	try {
		entries = await fs.promises.readdir(dir, { withFileTypes: true });
	} catch {
		return [];
	}

	const out: string[] = [];
	for (const entry of entries) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...await listTranscripts(full));
		} else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
			out.push(full);
		}
	}
	return out;
}

/**
 * Keeps per-message usage for every transcript touched inside the oldest
 * window of interest. Each refresh reads only newly appended bytes; records are
 * keyed by message, so re-reading a file (after truncation) never double counts.
 */
export class TokenUsageTracker {
	private readonly cursors = new Map<string, TailCursor>();
	private readonly records = new Map<string, UsageRecord>();
	private inFlight: Promise<void> | undefined;

	constructor(private readonly root: string = getProjectsRoot()) {}

	/** Concurrent callers share one pass — two passes over the same cursor would skip bytes. */
	refresh(oldestMs: number): Promise<void> {
		this.inFlight ??= this.scan(oldestMs).finally(() => {
			this.inFlight = undefined;
		});
		return this.inFlight;
	}

	sumSince(startMs: number): UsageSums {
		const sums: UsageSums = { totals: emptyTotals(), byModel: new Map(), fast: emptyTotals() };
		for (const rec of this.records.values()) {
			if (rec.timestamp < startMs) {
				continue;
			}
			addTotals(sums.totals, rec);
			let model = sums.byModel.get(rec.model);
			if (!model) {
				model = emptyTotals();
				sums.byModel.set(rec.model, model);
			}
			addTotals(model, rec);
			if (rec.fast) {
				addTotals(sums.fast, rec);
			}
		}
		return sums;
	}

	private async scan(oldestMs: number): Promise<void> {
		const seen = new Set<string>();
		const onLine = (line: string): void => this.applyLine(line, oldestMs);

		for (const file of await listTranscripts(this.root)) {
			let stat: fs.Stats;
			try {
				stat = await fs.promises.stat(file);
			} catch {
				continue;
			}
			// A file untouched since the window opened holds only older messages.
			if (stat.mtimeMs < oldestMs) {
				continue;
			}
			seen.add(file);

			let cursor = this.cursors.get(file) ?? freshTail();
			this.cursors.set(file, cursor);
			try {
				if (await readAppendedLines(file, cursor, stat.size, onLine, '"usage"') === 'truncated') {
					cursor = freshTail();
					this.cursors.set(file, cursor);
					await readAppendedLines(file, cursor, stat.size, onLine, '"usage"');
				}
			} catch {
				// transient read error; the next refresh resumes from the cursor
			}
		}

		// Bound memory over a long-lived editor session.
		for (const file of this.cursors.keys()) {
			if (!seen.has(file)) {
				this.cursors.delete(file);
			}
		}
		for (const [key, rec] of this.records) {
			if (rec.timestamp < oldestMs) {
				this.records.delete(key);
			}
		}
	}

	private applyLine(line: string, oldestMs: number): void {
		let rec: unknown;
		try {
			rec = JSON.parse(line);
		} catch {
			return;
		}
		if (!rec || typeof rec !== 'object') {
			return;
		}
		const usage = usageFromRecord(rec as Record<string, unknown>);
		if (usage && usage.timestamp >= oldestMs) {
			this.records.set(usage.key, usage);
		}
	}
}
