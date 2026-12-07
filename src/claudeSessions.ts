import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';

export interface SessionInfo {
	sessionId: string;
	project: string;
	summary: string;
	cwd?: string;
	mtimeMs: number;
}

const SUMMARY_MAX_LENGTH = 80;

/**
 * Encode a working directory into the folder name Claude Code uses under
 * ~/.claude/projects. Every non-alphanumeric character becomes a dash.
 *
 *   'C:\\Users\\me\\My_App'  -> 'C--Users-me-My-App'
 *   '/home/me/my.app'        -> '-home-me-my-app'
 */
export function encodeProjectDir(cwd: string): string {
	return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * Default location of Claude Code session transcripts.
 */
export function getProjectsRoot(): string {
	return path.join(os.homedir(), '.claude', 'projects');
}

function truncate(text: string): string {
	const trimmed = text.trim().replace(/\s+/g, ' ');
	if (trimmed.length <= SUMMARY_MAX_LENGTH) {
		return trimmed;
	}

	return `${trimmed.slice(0, SUMMARY_MAX_LENGTH - 1)}…`;
}

function extractTextFromUserLine(line: string): string | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return undefined;
	}

	if (!parsed || typeof parsed !== 'object') {
		return undefined;
	}

	const record = parsed as { type?: unknown; message?: unknown };
	if (record.type !== 'user' || !record.message || typeof record.message !== 'object') {
		return undefined;
	}

	const content = (record.message as { content?: unknown }).content;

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
		if (!trimmed || trimmed.startsWith('<ide_opened_file>') || trimmed.startsWith('<system-reminder>')) {
			continue;
		}

		return truncate(trimmed);
	}

	return undefined;
}

/**
 * Find the first meaningful user prompt across the given jsonl lines,
 * skipping IDE/system wrappers. Returns undefined when none is found.
 */
export function extractFirstUserText(lines: string[]): string | undefined {
	for (const line of lines) {
		if (!line) {
			continue;
		}

		const text = extractTextFromUserLine(line);
		if (text) {
			return text;
		}
	}

	return undefined;
}

interface SessionMeta {
	summary?: string;
	cwd?: string;
}

function extractCwdFromLine(line: string): string | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return undefined;
	}

	if (parsed && typeof parsed === 'object') {
		const cwd = (parsed as { cwd?: unknown }).cwd;
		if (typeof cwd === 'string' && cwd.length > 0) {
			return cwd;
		}
	}

	return undefined;
}

/**
 * Read a jsonl transcript line by line, collecting the first meaningful user
 * prompt and the session's working directory, stopping as soon as both are
 * found so large files are not fully buffered.
 */
async function readSessionMeta(filePath: string): Promise<SessionMeta> {
	return new Promise(resolve => {
		const meta: SessionMeta = {};
		let settled = false;
		const finish = () => {
			if (settled) {
				return;
			}
			settled = true;
			rl.close();
			stream.destroy();
			resolve(meta);
		};

		const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
		stream.on('error', () => finish());

		const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
		rl.on('line', line => {
			if (!meta.summary) {
				meta.summary = extractTextFromUserLine(line);
			}
			if (!meta.cwd) {
				meta.cwd = extractCwdFromLine(line);
			}
			if (meta.summary && meta.cwd) {
				finish();
			}
		});
		rl.on('close', () => finish());
		rl.on('error', () => finish());
	});
}

/**
 * Scan the projects root for session transcripts. Sessions in `preferredDir`
 * are surfaced first; the rest follow. Within each group the newest sessions
 * (by file mtime) come first.
 */
export async function scanSessions(projectsRoot: string, preferredDir?: string): Promise<SessionInfo[]> {
	let projectDirs: fs.Dirent[];
	try {
		projectDirs = await fs.promises.readdir(projectsRoot, { withFileTypes: true });
	} catch {
		return [];
	}

	const sessions: SessionInfo[] = [];

	for (const projectDir of projectDirs) {
		if (!projectDir.isDirectory()) {
			continue;
		}

		const project = projectDir.name;
		const dirPath = path.join(projectsRoot, project);

		let files: string[];
		try {
			files = await fs.promises.readdir(dirPath);
		} catch {
			continue;
		}

		for (const file of files) {
			if (!file.endsWith('.jsonl')) {
				continue;
			}

			const filePath = path.join(dirPath, file);
			let mtimeMs = 0;
			try {
				mtimeMs = (await fs.promises.stat(filePath)).mtimeMs;
			} catch {
				continue;
			}

			const sessionId = file.slice(0, -'.jsonl'.length);
			const meta = await readSessionMeta(filePath);
			sessions.push({ sessionId, project, summary: meta.summary ?? sessionId, cwd: meta.cwd, mtimeMs });
		}
	}

	sessions.sort((a, b) => {
		if (preferredDir) {
			const aPreferred = a.project === preferredDir;
			const bPreferred = b.project === preferredDir;
			if (aPreferred !== bPreferred) {
				return aPreferred ? -1 : 1;
			}
		}

		return b.mtimeMs - a.mtimeMs;
	});

	return sessions;
}
