import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { encodeProjectDir, getProjectsRoot } from './claudeSessions';
import { TailCursor, freshTail, readAppendedLines } from './jsonlTail';
import { TokenTotals, addTotals, emptyTotals, usageFromRecord } from './tokenUsage';

/**
 * Live "Claude Activity" data layer.
 *
 * Reads only signals that actually exist on disk (verified against a running
 * Claude Code install):
 *   - ~/.claude/sessions/<pid>.json   : one file per RUNNING claude process
 *                                       (newer CLIs also write status: busy | shell | idle | waiting)
 *   - ~/.claude/projects/<slug>/<sessionId>.jsonl            : conversation transcript
 *   - ~/.claude/projects/<slug>/<sessionId>/subagents/.../agent-<id>.jsonl (+ .meta.json)
 *
 * Everything here is DERIVED from those (state, "what it's doing", tokens,
 * elapsed). There is no efficiency/progress metric in Claude Code, so we never
 * fabricate one.
 */

export type ActivityState = 'writing' | 'running' | 'waiting' | 'ready' | 'idle' | 'done';

export interface AgentInfo {
	agentId: string;
	agentType: string;
	spawnDepth: number;
	state: ActivityState;
	doing?: string;
	outputTokens: number;
	ageMs: number;
}

export interface ConversationInfo {
	sessionId: string;
	pid: number;
	cwd: string;
	projectName: string;
	summary: string;
	model?: string;
	state: ActivityState;
	doing?: string;
	startedAt?: number;
	ageMs: number;
	inputTokens: number;
	outputTokens: number;
	cacheTokens: number;
	/** Prompt size of the latest main-chain request (input + cache read + cache write). */
	contextTokens: number;
	effort?: string;
	fastMode: boolean;
	/** What a 'waiting' session is blocked on, e.g. "input needed". */
	waitingFor?: string;
	transcriptPath?: string;
	agents: AgentInfo[];
	agentRunning: number;
	agentDone: number;
}

export interface ProjectInfo {
	projectName: string;
	cwd: string;
	conversations: ConversationInfo[];
}

export interface ActivitySnapshot {
	projects: ProjectInfo[];
	conversations: ConversationInfo[];
	generatedAt: number;
}

// --- tunable heuristics (all in ms) -----------------------------------------
// These translate "time since last transcript write" into a state. They are
// deliberately coarse; a slow tool call can briefly read as idle/done and a
// just-finished agent can briefly read as running. That lag is acceptable.
const WRITING_WINDOW_MS = 10_000;      // wrote within ~10s -> actively writing
const READY_FRESH_MS = 5 * 60_000;     // finished turn within 5min -> "ready for you"
const AGENT_DONE_WINDOW_MS = 60_000;   // subagent idle >60s -> treat as done
const AGENT_KEEP_MS = 5 * 60_000;      // drop done agents older than this from the tree
const STALE_STATUS_MS = 12 * 60 * 60_000; // a session-file status this old (with a quiet transcript) is not trusted

// ---------------------------------------------------------------------------

function basename(p: string | undefined): string {
	if (!p) {
		return '';
	}
	const norm = p.replace(/\\/g, '/').replace(/\/+$/, '');
	const idx = norm.lastIndexOf('/');
	return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function truncate(text: string, max: number): string {
	const trimmed = text.trim().replace(/\s+/g, ' ');
	return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

function hostOf(url: string | undefined): string {
	if (!url) {
		return '';
	}
	const match = /^https?:\/\/([^/]+)/i.exec(url);
	return match ? match[1] : truncate(url, 24);
}

/** Map a tool_use into a short human verb + target, e.g. `Read extension.ts`. */
function describeTool(name: string, input: unknown): string {
	const obj = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
	const file = typeof obj.file_path === 'string' ? obj.file_path : undefined;
	const pattern = typeof obj.pattern === 'string' ? obj.pattern : undefined;
	const command = typeof obj.command === 'string' ? obj.command : undefined;
	switch (name) {
		case 'Read':
			return `Read ${basename(file)}`;
		case 'Edit':
		case 'Write':
		case 'NotebookEdit':
			return `${name} ${basename(file)}`;
		case 'Bash':
		case 'PowerShell':
			return `${name} ${truncate(command ?? '', 24)}`;
		case 'Grep':
			return `Grep ${pattern ? `"${truncate(pattern, 20)}"` : ''}`.trim();
		case 'Glob':
			return `Glob ${truncate(pattern ?? '', 20)}`;
		case 'Task':
		case 'Agent':
			return `spawn ${typeof obj.subagent_type === 'string' ? obj.subagent_type : 'agent'}`;
		case 'Workflow':
			return 'Workflow';
		case 'WebFetch':
			return `Fetch ${hostOf(typeof obj.url === 'string' ? obj.url : undefined)}`;
		case 'WebSearch':
			return `Search ${typeof obj.query === 'string' ? `"${truncate(obj.query, 20)}"` : ''}`.trim();
		default:
			return name;
	}
}

// --- incremental transcript cursor ------------------------------------------
// JSONL transcripts are append-only and can be large, so we never re-read a
// whole file on every tick. Each cursor tails the file (see jsonlTail) and only
// parses the newly appended bytes.

interface CursorState {
	tail: TailCursor;
	totals: TokenTotals;
	/** Last usage seen per message — each content block repeats it, so only deltas are added. */
	usageByKey: Map<string, TokenTotals>;
	contextTokens: number;
	effort?: string;
	fastMode: boolean;
	model?: string;
	summary?: string;
	lastDoing?: string;
	lastType?: string;
	lastAssistantPendingTool?: boolean;
}

const cursors = new Map<string, CursorState>();

function freshCursor(): CursorState {
	return { tail: freshTail(), totals: emptyTotals(), usageByKey: new Map(), contextTokens: 0, fastMode: false };
}

function extractUserText(rec: Record<string, unknown>): string | undefined {
	const message = rec.message as { content?: unknown } | undefined;
	if (!message) {
		return undefined;
	}
	const content = message.content;
	const texts: string[] = [];
	if (typeof content === 'string') {
		texts.push(content);
	} else if (Array.isArray(content)) {
		for (const part of content) {
			if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text') {
				const text = (part as { text?: unknown }).text;
				if (typeof text === 'string') {
					texts.push(text);
				}
			}
		}
	}
	for (const text of texts) {
		const trimmed = text.trim();
		if (!trimmed || trimmed.startsWith('<ide_opened_file>') || trimmed.startsWith('<system-reminder>') || trimmed.startsWith('<command-')) {
			continue;
		}
		return truncate(trimmed, 70);
	}
	return undefined;
}

function applyLine(cur: CursorState, line: string): void {
	let rec: Record<string, unknown>;
	try {
		rec = JSON.parse(line) as Record<string, unknown>;
	} catch {
		return;
	}
	if (!rec || typeof rec !== 'object') {
		return;
	}

	const type = rec.type;
	if (type === 'assistant') {
		const message = rec.message as { model?: unknown; usage?: Record<string, unknown>; content?: unknown } | undefined;
		if (message) {
			if (typeof message.model === 'string') {
				cur.model = message.model;
			}
			const usage = usageFromRecord(rec);
			if (usage) {
				const previous = cur.usageByKey.get(usage.key);
				if (previous) {
					addTotals(cur.totals, previous, -1);
				}
				addTotals(cur.totals, usage);
				cur.usageByKey.set(usage.key, usage);
				if (rec.isSidechain !== true) {
					cur.contextTokens = usage.input + usage.cacheRead + usage.cacheWrite;
					cur.fastMode = usage.fast;
				}
			}
			let hadTool = false;
			if (Array.isArray(message.content)) {
				for (const part of message.content) {
					if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'tool_use') {
						hadTool = true;
						const p = part as { name?: unknown; input?: unknown };
						cur.lastDoing = describeTool(typeof p.name === 'string' ? p.name : '', p.input);
					}
				}
			}
			cur.lastAssistantPendingTool = hadTool;
		}
		const effort = typeof rec.perTurnEffort === 'string' ? rec.perTurnEffort : rec.effort;
		if (typeof effort === 'string') {
			cur.effort = effort;
		}
		cur.lastType = 'assistant';
	} else if (type === 'user') {
		// A user line is either a human prompt or a tool_result feeding back in;
		// either way Claude is mid-loop, so the turn has not ended.
		if (!cur.summary) {
			const text = extractUserText(rec);
			if (text) {
				cur.summary = text;
			}
		}
		cur.lastType = 'user';
	}
	// other types (ai-title, file-history-snapshot, queue-operation, attachment)
	// are not turn-defining and are ignored for state.
}

async function updateCursor(filePath: string, stat: fs.Stats | undefined, visited?: Set<string>): Promise<CursorState | undefined> {
	if (visited) {
		visited.add(filePath);
	}
	if (!stat) {
		return cursors.get(filePath);
	}
	const existing = cursors.get(filePath) ?? freshCursor();
	cursors.set(filePath, existing);
	try {
		if (await readAppendedLines(filePath, existing.tail, stat.size, line => applyLine(existing, line)) === 'ok') {
			return existing;
		}
		// File was truncated or replaced (e.g. /clear) — start over.
		const restarted = freshCursor();
		cursors.set(filePath, restarted);
		await readAppendedLines(filePath, restarted.tail, stat.size, line => applyLine(restarted, line));
		return restarted;
	} catch {
		// transient read error; the cursor resumes from where it got to
		return cursors.get(filePath);
	}
}

// --- state derivation -------------------------------------------------------

function deriveConversationState(cur: CursorState | undefined, ageMs: number, session: SessionFile, now: number): ActivityState {
	// Unknown (no parsed data yet) is treated as still working, never "ready",
	// so a freshly-started live session is not mislabelled as awaiting the user.
	const turnEnded = !!cur && cur.lastType === 'assistant' && !cur.lastAssistantPendingTool;

	// Newer CLIs report their own status — trust it over the write-time guesswork,
	// unless both the status and the transcript have been still for half a day:
	// then the file may belong to a dead process whose pid was reused.
	const statusAgeMs = typeof session.statusUpdatedAt === 'number' ? now - session.statusUpdatedAt : undefined;
	const statusStale = statusAgeMs !== undefined && statusAgeMs > STALE_STATUS_MS && ageMs > STALE_STATUS_MS;
	switch (statusStale ? undefined : session.status) {
		case 'waiting':
			return 'waiting';
		case 'busy':
		case 'shell':
			return ageMs < WRITING_WINDOW_MS ? 'writing' : 'running';
		case 'idle': {
			const idleMs = typeof session.statusUpdatedAt === 'number' ? now - session.statusUpdatedAt : ageMs;
			return turnEnded && idleMs < READY_FRESH_MS ? 'ready' : 'idle';
		}
	}

	if (!turnEnded) {
		return ageMs < WRITING_WINDOW_MS ? 'writing' : 'running';
	}
	return ageMs < READY_FRESH_MS ? 'ready' : 'idle';
}

function deriveAgentState(ageMs: number): ActivityState {
	if (ageMs < WRITING_WINDOW_MS) {
		return 'writing';
	}
	return ageMs < AGENT_DONE_WINDOW_MS ? 'running' : 'done';
}

// --- live process discovery -------------------------------------------------

interface SessionFile {
	pid: number;
	sessionId: string;
	cwd: string;
	startedAt?: number;
	kind?: string;
	entrypoint?: string;
	status?: string;
	waitingFor?: string;
	statusUpdatedAt?: number;
}

function getSessionsDir(): string {
	return path.join(os.homedir(), '.claude', 'sessions');
}

/**
 * A session file left behind by a process that died without cleanup outlives a
 * reboot, and its pid may then belong to an unrelated process. Anything started
 * before the last boot cannot still be running (a minute of slack for clock skew).
 */
function startedBeforeBoot(session: Partial<SessionFile>): boolean {
	const bootTime = Date.now() - os.uptime() * 1000;
	return typeof session.startedAt === 'number' && session.startedAt < bootTime - 60_000;
}

/** True when a pid still maps to a live process (EPERM also means alive). */
function isPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM';
	}
}

async function readLiveSessions(): Promise<SessionFile[]> {
	const dir = getSessionsDir();
	let files: string[];
	try {
		files = await fs.promises.readdir(dir);
	} catch {
		return [];
	}

	const bySession = new Map<string, SessionFile>();
	for (const file of files) {
		if (!file.endsWith('.json')) {
			continue;
		}
		try {
			const raw = await fs.promises.readFile(path.join(dir, file), 'utf8');
			const parsed = JSON.parse(raw) as Partial<SessionFile>;
			if (typeof parsed.pid === 'number' && typeof parsed.sessionId === 'string' && typeof parsed.cwd === 'string') {
				if (isPidAlive(parsed.pid) && !startedBeforeBoot(parsed)) {
					bySession.set(parsed.sessionId, parsed as SessionFile);
				}
			}
		} catch {
			// ignore malformed session file
		}
	}
	return [...bySession.values()];
}

// --- subagents --------------------------------------------------------------

async function walkAgentFiles(dir: string): Promise<string[]> {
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
			out.push(...await walkAgentFiles(full));
		} else if (entry.isFile() && /^agent-.*\.jsonl$/.test(entry.name)) {
			out.push(full);
		}
	}
	return out;
}

async function readAgentMeta(jsonlPath: string): Promise<{ agentType?: string; spawnDepth?: number }> {
	const metaPath = jsonlPath.replace(/\.jsonl$/, '.meta.json');
	try {
		const raw = await fs.promises.readFile(metaPath, 'utf8');
		const parsed = JSON.parse(raw) as { agentType?: string; spawnDepth?: number };
		return parsed ?? {};
	} catch {
		return {};
	}
}

async function collectAgents(slug: string, sessionId: string, now: number, visited: Set<string>): Promise<{ agents: AgentInfo[]; running: number; done: number }> {
	const dir = path.join(getProjectsRoot(), slug, sessionId, 'subagents');
	const files = await walkAgentFiles(dir);

	const all: AgentInfo[] = [];
	for (const file of files) {
		let stat: fs.Stats;
		try {
			stat = await fs.promises.stat(file);
		} catch {
			continue;
		}
		const cur = await updateCursor(file, stat, visited);
		const ageMs = Math.max(0, now - stat.mtimeMs);
		const state = deriveAgentState(ageMs);
		const meta = await readAgentMeta(file);
		all.push({
			agentId: basename(file).replace(/^agent-/, '').replace(/\.jsonl$/, ''),
			agentType: meta.agentType ?? 'agent',
			spawnDepth: meta.spawnDepth ?? 1,
			state,
			doing: cur?.lastDoing,
			outputTokens: cur?.totals.output ?? 0,
			ageMs,
		});
	}

	const running = all.filter(a => a.state === 'writing' || a.state === 'running').length;
	const done = all.filter(a => a.state === 'done').length;

	// Keep active agents and recently-finished ones; drop stale history (still counted).
	const shown = all
		.filter(a => a.state !== 'done' || a.ageMs < AGENT_KEEP_MS)
		.sort((a, b) => statePriority(b.state) - statePriority(a.state) || a.ageMs - b.ageMs);

	return { agents: shown, running, done };
}

// --- ordering ---------------------------------------------------------------

/** Higher = more attention-worthy. "waiting" (blocked on you) ranks highest, then "ready" (your turn). */
export function statePriority(state: ActivityState): number {
	switch (state) {
		case 'waiting':
			return 6;
		case 'ready':
			return 5;
		case 'writing':
			return 4;
		case 'running':
			return 3;
		case 'done':
			return 2;
		case 'idle':
		default:
			return 1;
	}
}

// --- public entry point -----------------------------------------------------

export async function collectActivity(): Promise<ActivitySnapshot> {
	const now = Date.now();
	const sessions = await readLiveSessions();
	const conversations: ConversationInfo[] = [];
	const visited = new Set<string>();

	for (const session of sessions) {
		const slug = encodeProjectDir(session.cwd);
		const transcriptPath = path.join(getProjectsRoot(), slug, `${session.sessionId}.jsonl`);

		let stat: fs.Stats | undefined;
		try {
			stat = await fs.promises.stat(transcriptPath);
		} catch {
			stat = undefined;
		}

		const cur = await updateCursor(transcriptPath, stat, visited);
		const ageMs = stat ? Math.max(0, now - stat.mtimeMs) : Number.MAX_SAFE_INTEGER;
		const state = deriveConversationState(cur, ageMs, session, now);
		const { agents, running, done } = await collectAgents(slug, session.sessionId, now, visited);

		conversations.push({
			sessionId: session.sessionId,
			pid: session.pid,
			cwd: session.cwd,
			projectName: basename(session.cwd) || session.cwd,
			summary: cur?.summary ?? session.sessionId,
			model: cur?.model,
			state,
			doing: cur?.lastDoing,
			startedAt: session.startedAt,
			ageMs,
			inputTokens: cur?.totals.input ?? 0,
			outputTokens: cur?.totals.output ?? 0,
			cacheTokens: (cur?.totals.cacheRead ?? 0) + (cur?.totals.cacheWrite ?? 0),
			contextTokens: cur?.contextTokens ?? 0,
			effort: cur?.effort,
			fastMode: cur?.fastMode ?? false,
			waitingFor: state === 'waiting' ? session.waitingFor : undefined,
			transcriptPath: stat ? transcriptPath : undefined,
			agents,
			agentRunning: running,
			agentDone: done,
		});
	}

	// Group by project (cwd basename), stable alphabetical ordering so a project
	// keeps its screen position across polls (spatial memory).
	const projectMap = new Map<string, ProjectInfo>();
	for (const conv of conversations) {
		let project = projectMap.get(conv.cwd);
		if (!project) {
			project = { projectName: conv.projectName, cwd: conv.cwd, conversations: [] };
			projectMap.set(conv.cwd, project);
		}
		project.conversations.push(conv);
	}

	const projects = [...projectMap.values()].sort((a, b) => a.projectName.localeCompare(b.projectName));
	for (const project of projects) {
		project.conversations.sort((a, b) => statePriority(b.state) - statePriority(a.state) || a.ageMs - b.ageMs);
	}

	// Drop cursor state for files no longer seen (ended sessions / gone agents)
	// so the cache cannot grow without bound over a long-lived editor session.
	for (const key of cursors.keys()) {
		if (!visited.has(key)) {
			cursors.delete(key);
		}
	}

	return { projects, conversations, generatedAt: now };
}

/** Pick the single conversation that most wants the user's attention, if any. */
export function pickHeadline(snapshot: ActivitySnapshot): ConversationInfo | undefined {
	let best: ConversationInfo | undefined;
	for (const conv of snapshot.conversations) {
		if (!best || statePriority(conv.state) > statePriority(best.state) || (statePriority(conv.state) === statePriority(best.state) && conv.ageMs < best.ageMs)) {
			best = conv;
		}
	}
	return best;
}
