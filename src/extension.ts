import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { mdInline, registerAgentActivity } from './agentActivity';
import { encodeProjectDir, getProjectsRoot, scanSessions } from './claudeSessions';
import {
	FIVE_HOUR_MS,
	SEVEN_DAY_MS,
	TokenUsageTracker,
	UsageSums,
	WindowProjection,
	activeWindowStart,
	allTotal,
	cacheHitRate,
	formatTokens,
	nonCacheTotal,
	projectWindow,
	windowStart,
} from './tokenUsage';
import { ApiFailure, ClaudeApiError, classifyApiFailure, formatApiFailure, needsNewSessionKey } from './apiError';
import { normalizeSessionKey, redactSessionKey, sessionKeyProblem } from './sessionKey';
import { quoteArg, quoteCommand, shellKindOf } from './shellQuote';
import { setTranslator, t } from './i18n';
import {
	OneTimeCredit,
	UsageCredits,
	UsageMeter,
	UsageShare,
	UsageSnapshot,
	creditsConfigured,
	describeCredits,
	formatDollars,
	formatMoney,
	hasUsageData,
	hasWindowData,
	inBandError,
	isUsageBody,
	normalizeUsage,
} from './usageModel';

interface ClaudeOrganization {
	uuid?: string;
	name?: string;
	capabilities?: string[];
	billing_type?: string | null;
	rate_limit_tier?: string | null;
	raven_type?: string | null;
}

interface AutoContinueSettings {
	taskId: string;
	command: string;
	workingDirectory: string;
	prompt: string;
	permissionMode: string;
	delayMinutes: number;
	afterResetSeconds: number;
}

/** One organization's usage request, kept for the raw-response view. */
interface UsageAttempt {
	organizationId: string;
	status: number;
	hasData?: boolean;
	error?: string;
	/** A 200 body that was not a usage response (error envelope, unknown format), kept as received. */
	body?: unknown;
	/** The start of a non-JSON or failed response (e.g. a Cloudflare challenge page). */
	bodySnippet?: string;
	/** What a non-2xx response said: the error envelope's type, code and message. */
	failure?: ApiFailure;
}

/** The organization-list request, kept for the raw-response view: the request that fails first when the login is rejected. */
interface OrgListRequest {
	status: number;
	/** How many organizations it listed. */
	count?: number;
	error?: string;
	failure?: ApiFailure;
	bodySnippet?: string;
}

interface UsageFetchResult {
	organizationId: string;
	body: unknown;
	snapshot: UsageSnapshot;
}

/** What "Show Raw Usage Response" displays: the body as received and how the org was chosen — never the sessionKey. */
interface RawUsageRecord {
	fetchedAt: string;
	endpoint?: string;
	organization?: ClaudeOrganization;
	organizationList?: OrgListRequest;
	attempts: UsageAttempt[];
	error?: string;
	body?: unknown;
	/** After a failure, the last response that did work, so the view still has a body to compare against. */
	previousSuccess?: RawUsageRecord;
}

const BODY_SNIPPET_LENGTH = 500;

let fiveHourStatusBarItem: vscode.StatusBarItem;
let weeklyStatusBarItem: vscode.StatusBarItem;
let autoContinueStatusBarItem: vscode.StatusBarItem;
let updateIntervalId: ReturnType<typeof setInterval> | undefined;
let autoContinueTimeoutId: ReturnType<typeof setTimeout> | undefined;
let scheduledAutoContinueAt: number | undefined;
let scheduledAutoContinueKey: string | undefined;
let completedAutoContinueKey: string | undefined;
let autoContinueArmed = false;
let continueTerminal: vscode.Terminal | undefined;
let extensionSecrets: vscode.SecretStorage;
let localRefreshId: ReturnType<typeof setInterval> | undefined;
let localRefreshing = false;
/** The last successful usage response; cleared while a fetch is in flight or after it fails. */
let lastSnapshot: UsageSnapshot | undefined;
/** The last usage response or failure as received, for the raw-response view. */
let lastRawUsage: RawUsageRecord | undefined;
/** Footer note naming the org whose usage is shown, when there was more than one to choose from. */
let lastOrgNote: string | undefined;
/** The latest reset time seen per window, so an idle window (no reset time) is not mistaken for the one before it. */
const lastSeenResetAt: { session?: number; weekly?: number } = {};
const tokenTracker = new TokenUsageTracker();

const claudeUsagePriority = Number.MIN_SAFE_INTEGER;
/** Local re-render cadence: recounts transcript tokens and the countdown without touching the network. */
const localRefreshMs = 60 * 1000;
const sessionKeySecretId = 'claudeUsage.sessionKey';
const updateCommandId = 'claudeUsage.forceUpdate';
const setSessionKeyCommandId = 'claudeUsage.setSessionKey';
const clearSessionKeyCommandId = 'claudeUsage.clearSessionKey';
const setResumeTaskIdCommandId = 'claudeUsage.setResumeTaskId';
const pickResumeTaskIdCommandId = 'claudeUsage.pickResumeTaskId';
const runAutoContinueNowCommandId = 'claudeUsage.runAutoContinueNow';
const toggleAutoContinueCommandId = 'claudeUsage.toggleAutoContinue';
const openAutoContinueMenuCommandId = 'claudeUsage.openAutoContinueMenu';
const showRawUsageCommandId = 'claudeUsage.showRawUsage';

export function activate(context: vscode.ExtensionContext) {
	setTranslator((message, ...args) => vscode.l10n.t(message, ...args));
	extensionSecrets = context.secrets;
	fiveHourStatusBarItem = vscode.window.createStatusBarItem('claudeUsage.fiveHour', vscode.StatusBarAlignment.Right, claudeUsagePriority);
	weeklyStatusBarItem = vscode.window.createStatusBarItem('claudeUsage.weekly', vscode.StatusBarAlignment.Right, claudeUsagePriority);
	autoContinueStatusBarItem = vscode.window.createStatusBarItem('claudeUsage.autoContinue', vscode.StatusBarAlignment.Right, claudeUsagePriority);

	fiveHourStatusBarItem.name = 'Claude 5-hour Usage';
	weeklyStatusBarItem.name = 'Claude Weekly Usage';
	autoContinueStatusBarItem.name = 'Claude Auto Continue';
	fiveHourStatusBarItem.command = updateCommandId;
	weeklyStatusBarItem.command = updateCommandId;
	autoContinueStatusBarItem.command = openAutoContinueMenuCommandId;

	context.subscriptions.push(
		vscode.commands.registerCommand(updateCommandId, () => {
			void updateStatus();
		}),
		vscode.commands.registerCommand(setSessionKeyCommandId, () => {
			void setSessionKey();
		}),
		vscode.commands.registerCommand(clearSessionKeyCommandId, () => {
			void clearSessionKey();
		}),
		vscode.commands.registerCommand(showRawUsageCommandId, () => {
			void showRawUsage();
		}),
		// The one refresh path for key changes: store and delete both land here, so
		// setSessionKey/clearSessionKey never call updateStatus themselves.
		extensionSecrets.onDidChange(event => {
			if (event.key === sessionKeySecretId) {
				void updateStatus();
			}
		}),
		vscode.commands.registerCommand(setResumeTaskIdCommandId, () => {
			void setResumeTaskId();
		}),
		vscode.commands.registerCommand(pickResumeTaskIdCommandId, () => {
			void pickResumeTaskId();
		}),
		vscode.commands.registerCommand(runAutoContinueNowCommandId, () => {
			runAutoContinue(t('manual run'));
		}),
		vscode.commands.registerCommand(toggleAutoContinueCommandId, () => {
			void toggleAutoContinue();
		}),
		vscode.commands.registerCommand(openAutoContinueMenuCommandId, () => {
			void openAutoContinueMenu();
		}),
		fiveHourStatusBarItem,
		weeklyStatusBarItem,
		autoContinueStatusBarItem,
		vscode.window.onDidCloseTerminal(terminal => {
			if (terminal === continueTerminal) {
				continueTerminal = undefined;
			}
		}),
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('claudeUsage')) {
				startUpdateInterval();
				clearAutoContinueSchedule();
				updateAutoContinueStatusBar();
				void updateStatus();
			}
		}),
		{
			dispose: () => {
				clearUpdateInterval();
				clearLocalRefresh();
				clearAutoContinueSchedule();
			}
		}
	);

	registerAgentActivity(context);

	updateAutoContinueStatusBar();
	void updateStatus();
	startUpdateInterval();
	startLocalRefresh();
}

function startUpdateInterval() {
	clearUpdateInterval();

	const config = vscode.workspace.getConfiguration('claudeUsage');
	const intervalMinutes = Math.max(1, config.get<number>('updateIntervalMinutes') ?? 5);
	updateIntervalId = setInterval(() => {
		void updateStatus();
	}, intervalMinutes * 60 * 1000);
}

function clearUpdateInterval() {
	if (updateIntervalId) {
		clearInterval(updateIntervalId);
		updateIntervalId = undefined;
	}
}

function startLocalRefresh() {
	clearLocalRefresh();
	localRefreshId = setInterval(() => {
		void refreshLocal();
	}, localRefreshMs);
}

function clearLocalRefresh() {
	if (localRefreshId) {
		clearInterval(localRefreshId);
		localRefreshId = undefined;
	}
}

/** Recount local tokens and re-render from the cached usage response; no network. */
async function refreshLocal() {
	if (!lastSnapshot || localRefreshing) {
		return;
	}

	localRefreshing = true;
	try {
		await refreshTokenUsage(lastSnapshot);
		// Re-read after the await: a fetch that started meanwhile clears it and owns the status bar.
		if (lastSnapshot) {
			renderUsageStatus(lastSnapshot);
		}
	} finally {
		localRefreshing = false;
	}
}

function isTokenUsageEnabled(): boolean {
	return vscode.workspace.getConfiguration('claudeUsage').get<boolean>('showTokenUsage') ?? true;
}

async function refreshTokenUsage(snapshot: UsageSnapshot) {
	if (!isTokenUsageEnabled()) {
		return;
	}

	// Cover every window a render may count: both plan windows and the rolling 7 days of the budget hover.
	const now = Date.now();
	const oldest = Math.min(
		now - SEVEN_DAY_MS,
		windowStart(snapshot.session?.resetsAt, FIVE_HOUR_MS, now),
		windowStart(snapshot.weekly?.resetsAt, SEVEN_DAY_MS, now)
	);
	try {
		await tokenTracker.refresh(oldest);
	} catch {
		// Local transcripts are a best-effort extra; render with whatever was counted so far.
	}
}

function clearAutoContinueSchedule() {
	if (autoContinueTimeoutId) {
		clearTimeout(autoContinueTimeoutId);
		autoContinueTimeoutId = undefined;
	}

	scheduledAutoContinueAt = undefined;
	scheduledAutoContinueKey = undefined;
}

/** `command` is what a click does: refresh by default, or the fix (e.g. setting the key) when there is one. */
function setMessageStatus(text: string, tooltip: string | vscode.MarkdownString, color?: vscode.ThemeColor, command = updateCommandId) {
	fiveHourStatusBarItem.text = text;
	fiveHourStatusBarItem.tooltip = tooltip;
	fiveHourStatusBarItem.color = color;
	fiveHourStatusBarItem.command = command;
	fiveHourStatusBarItem.show();
	weeklyStatusBarItem.hide();
}

/** 0 normal · 1 warning · 2 critical. */
type Grade = 0 | 1 | 2;

/**
 * The worse of the server's own severity (limits[] rows) and the extension's
 * long-standing 80% / 90% thresholds, so a server warning shows even below 80%
 * and rows without a severity (legacy windows) still get graded.
 */
function meterGrade(meter: { percent: number; severity?: string }): Grade {
	const server: Grade = meter.severity === 'critical' ? 2 : meter.severity === 'warning' ? 1 : 0;
	const local: Grade = meter.percent >= 90 ? 2 : meter.percent >= 80 ? 1 : 0;
	return Math.max(server, local) as Grade;
}

function gradeColor(grade: Grade): vscode.ThemeColor | undefined {
	if (grade === 2) {
		return new vscode.ThemeColor('errorForeground');
	}

	if (grade === 1) {
		return new vscode.ThemeColor('terminal.ansiYellow');
	}

	return undefined;
}

/** A pace that reaches 100% before the window resets warns early, like a server warning. */
function windowGrade(meter: UsageMeter, projection: WindowProjection | undefined): Grade {
	return Math.max(meterGrade(meter), projection?.hitsLimitAt !== undefined ? 1 : 0) as Grade;
}

function creditsGrade(credits: UsageCredits): Grade {
	if (credits.state === 'exhausted') {
		return 2;
	}

	return credits.percent !== undefined ? meterGrade({ percent: credits.percent, severity: credits.severity }) : 0;
}

/** Utilization can be fractional (39.52) or exceed 100; show whole numbers, rounded down like Claude's own /usage. */
function formatPercent(percent: number): string {
	return String(Math.floor(percent));
}

function formatTimeRemaining(resetTimeStr: string | null | undefined): string {
	if (!resetTimeStr) {
		return '--:--';
	}

	const resetTime = new Date(resetTimeStr).getTime();
	if (Number.isNaN(resetTime)) {
		return '--:--';
	}

	const diffMinutes = Math.floor((resetTime - Date.now()) / (1000 * 60));
	if (diffMinutes <= 0) {
		return t('Reset');
	}

	return formatMinutes(diffMinutes);
}

function formatMinutes(totalMinutes: number): string {
	if (totalMinutes < 60) {
		return `${totalMinutes}m`;
	}

	if (totalMinutes < 24 * 60) {
		const hours = Math.floor(totalMinutes / 60);
		const minutes = totalMinutes % 60;
		return `${hours}h${minutes}m`;
	}

	const days = Math.floor(totalMinutes / (24 * 60));
	const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
	return `${days}d${hours}h`;
}

function formatDuration(ms: number): string {
	return formatMinutes(Math.max(0, Math.floor(ms / (1000 * 60))));
}

async function updateStatus() {
	const config = vscode.workspace.getConfiguration('claudeUsage');
	const sessionKey = await getSessionKey();

	// Until this fetch succeeds the status bar shows a message, not usage, so the
	// local refresh must not paint the previous response over it.
	lastSnapshot = undefined;

	if (!sessionKey) {
		// Nothing from a previous key (another account, perhaps) may linger in the raw view.
		lastRawUsage = undefined;
		lastOrgNote = undefined;
		setMessageStatus(
			`$(warning) ${t('Claude: No session key')}`,
			t('Click here or run "Claude: Set Session Key" to set your session key (stored in the OS keychain).'),
			undefined,
			setSessionKeyCommandId
		);
		return;
	}

	setMessageStatus(`$(sync~spin) ${t('Claude: Updating...')}`, t('Reading your Claude usage'));

	const attempts: UsageAttempt[] = [];
	let orgList: OrgListRequest | undefined;
	let orgs: ClaudeOrganization[] = [];
	const manualOrgId = config.get<string>('organizationId')?.trim();
	try {
		const orgResponse = await fetch('https://claude.ai/api/organizations', {
			headers: getClaudeHeaders(sessionKey)
		});
		const orgText = await orgResponse.text().catch(() => '');

		if (!orgResponse.ok) {
			// Keep what the server said: "Auth failed: 403" alone cannot tell a rejected login from a Cloudflare block.
			const failure = classifyApiFailure(orgResponse.status, orgText, orgResponse.headers.get('cf-mitigated'));
			orgList = { status: orgResponse.status, error: formatApiFailure(failure), failure, bodySnippet: snippet(orgText) };
			throw new ClaudeApiError('organizations', failure);
		}

		const orgBody = parseJson(orgText);
		orgs = Array.isArray(orgBody) ? orgBody as ClaudeOrganization[] : [];
		orgList = Array.isArray(orgBody)
			? { status: orgResponse.status, count: orgs.length }
			: { status: orgResponse.status, error: inBandError(orgBody) ?? 'not an organization list', bodySnippet: snippet(orgText) };
		const candidates = selectOrganizationCandidates(orgs, manualOrgId);
		if (candidates.length === 0) {
			throw new Error(orgList.error ? t('No organization ID found ({0})', orgList.error) : t('No organization ID found'));
		}

		const result = await fetchUsageFromCandidates(sessionKey, candidates, attempts);
		lastRawUsage = {
			fetchedAt: new Date().toISOString(),
			endpoint: usageEndpoint(result.organizationId),
			organization: describeOrganization(orgs, result.organizationId),
			organizationList: orgList,
			attempts,
			body: result.body
		};
		lastOrgNote = describeOrgChoice(orgs, candidates, attempts, result.organizationId);
		scheduleAutoContinueIfNeeded(result.snapshot);
		await refreshTokenUsage(result.snapshot);
		lastSnapshot = result.snapshot;
		renderUsageStatus(result.snapshot);
	} catch (error: unknown) {
		// fetch quotes a rejected header value verbatim in its error — never let the key reach a tooltip or the raw view.
		const message = redactSessionKey(error instanceof Error ? error.message : String(error), sessionKey);
		const previous = lastRawUsage?.body !== undefined ? lastRawUsage : lastRawUsage?.previousSuccess;
		lastRawUsage = {
			fetchedAt: new Date().toISOString(),
			organizationList: orgList,
			attempts,
			error: message,
			previousSuccess: previous && { ...previous, previousSuccess: undefined }
		};
		renderFailure(error, message, manualOrgId);
	}
}

/**
 * The status bar after a failed update. A rejected login says so and turns the
 * item into the way to set a new key. A Cloudflare block says it is not a key
 * problem. Anything else shows the error and stays click-to-retry.
 */
function renderFailure(error: unknown, message: string, manualOrgId: string | undefined) {
	const errorColor = new vscode.ThemeColor('errorForeground');
	if (error instanceof ClaudeApiError && error.sessionRejected) {
		setMessageStatus(`$(key) ${t('Claude: Session key rejected')}`, buildSessionRejectedTooltip(message), errorColor, setSessionKeyCommandId);
		return;
	}

	const lines = [t('Error: {0}', message)];
	if (error instanceof ClaudeApiError && error.failure.kind === 'cloudflare') {
		lines.push(t('Cloudflare, in front of claude.ai, blocked this request. This is not a problem with your session key or the usage format. It is usually temporary and is retried at the next update; if it keeps happening, Cloudflare may be flagging your network (VPN or proxy).'));
	} else if (error instanceof ClaudeApiError && error.request === 'usage' && manualOrgId
		&& (error.failure.kind === 'forbidden' || error.failure.kind === 'not_found')) {
		lines.push(t('The organization {0} is set by hand in the {1} setting: check that it belongs to the account of this session key, or clear the setting to let the extension choose.', manualOrgId, 'claudeUsage.organizationId'));
	}
	lines.push(t('Click to retry. Run "Claude: Show Raw Usage API Response" to see the full server response.'));
	setMessageStatus(`$(error) ${t('Claude: Failed to read usage')}`, lines.join('\n\n'), errorColor);
}

/** Hover for a login claude.ai would not accept: what the server said, why that happens, and how to get a new key. */
function buildSessionRejectedTooltip(message: string): vscode.MarkdownString {
	const md = new vscode.MarkdownString(undefined, true);
	md.isTrusted = { enabledCommands: [setSessionKeyCommandId, showRawUsageCommandId] };
	md.appendMarkdown('**' + t('claude.ai does not accept the current session key') + '**\n\n');
	md.appendMarkdown(t('Server response: {0}', mdInline(message)) + '\n\n');
	md.appendMarkdown(t('The session key is your claude.ai login cookie. It stops working when you sign out in that browser, when the login expires or when it is revoked; this has nothing to do with the usage API format. To get a new one:') + '\n\n');
	md.appendMarkdown('1. ' + t('Open claude.ai in your browser and sign in') + '\n');
	md.appendMarkdown('2. ' + t('Developer tools (F12) → Application → Cookies → `https://claude.ai`: copy the value of `sessionKey` (`sk-ant-sid…`)') + '\n');
	md.appendMarkdown('3. ' + t('Click this status bar item (or run "Claude: Set Session Key") and paste it') + '\n\n');
	md.appendMarkdown(t('Afterwards, do not sign out of claude.ai in that browser: signing out invalidates this session key too.') + '\n\n');
	md.appendMarkdown(`[$(key) ${t('Set a new session key')}](command:${setSessionKeyCommandId}) · [${t('Show raw response')}](command:${showRawUsageCommandId})`);
	return md;
}

/** The start of a response body for the raw view, or undefined when it was empty. */
function snippet(text: string): string | undefined {
	return text.slice(0, BODY_SNIPPET_LENGTH) || undefined;
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function attemptFailed(attempt: UsageAttempt): boolean {
	return attempt.error !== undefined || attempt.status < 200 || attempt.status >= 300;
}

/**
 * For accounts with several organizations: which org's usage is on screen, and
 * which better-ranked org could not be read — otherwise a switch is invisible.
 */
function describeOrgChoice(orgs: ClaudeOrganization[], candidates: string[], attempts: UsageAttempt[], chosenId: string): string | undefined {
	if (candidates.length < 2) {
		return undefined;
	}

	const name = (id: string) => orgs.find(org => org.uuid === id)?.name ?? id;
	const notes = [t('Showing the usage of organization "{0}"', name(chosenId))];
	for (const attempt of attempts) {
		if (attempt.organizationId !== chosenId && attemptFailed(attempt)) {
			notes.push(t('"{0}" could not be read ({1})', name(attempt.organizationId), attempt.error ?? attempt.status));
		}
	}
	return notes.join(t('; '));
}

function usageEndpoint(organizationId: string): string {
	return `https://claude.ai/api/organizations/${organizationId}/usage`;
}

/** The org's identifying and plan fields only — enough to tell which org answered and why it was picked. */
function describeOrganization(orgs: ClaudeOrganization[], organizationId: string): ClaudeOrganization {
	const org = orgs.find(candidate => candidate.uuid === organizationId);
	return {
		uuid: organizationId,
		name: org?.name,
		capabilities: org?.capabilities,
		billing_type: org?.billing_type,
		rate_limit_tier: org?.rate_limit_tier,
		raven_type: org?.raven_type
	};
}

/**
 * Open the last usage response exactly as the API sent it, plus which
 * organizations were tried — for checking what an account actually reports when
 * the status bar looks wrong. The sessionKey never appears in it.
 */
async function showRawUsage() {
	if (!lastRawUsage) {
		await updateStatus();
	}

	if (!lastRawUsage) {
		void vscode.window.showWarningMessage(t('No Claude usage response yet: first run "Claude: Set Session Key" to set your session key.'));
		return;
	}

	// Belt and braces: whatever a server or fetch put in the record, the key itself never leaves.
	const content = redactSessionKey(JSON.stringify(lastRawUsage, null, 2), await getSessionKey());
	const doc = await vscode.workspace.openTextDocument({ language: 'json', content });
	await vscode.window.showTextDocument(doc, { preview: false });
}

/**
 * The sessionKey is a claude.ai login cookie — it grants the whole account — so
 * it lives in SecretStorage (the OS keychain: Credential Manager / Keychain /
 * libsecret), never in settings.json: settings are plain text on disk, travel
 * with Settings Sync, and are readable by anything that can read the file.
 */
async function getSessionKey(): Promise<string | undefined> {
	// Normalized on every read too: a key stored with control characters, in quotes or as `sessionKey=<value>`
	// (sent as the cookie `sessionKey=sessionKey=<value>`, which claude.ai rejects with 403) must not reach fetch as it is.
	return normalizeSessionKey(await extensionSecrets.get(sessionKeySecretId) ?? '') || undefined;
}

async function setSessionKey() {
	const entered = await vscode.window.showInputBox({
		title: t('Set Claude session key'),
		prompt: t('Paste the value of the claude.ai sessionKey cookie from your browser (sk-ant-sid...; a whole Cookie header also works, the value is extracted). It is stored in the OS keychain, never in settings.json.'),
		password: true,
		ignoreFocusOut: true,
		validateInput: validateSessionKeyInput
	});

	if (entered === undefined) {
		return;
	}

	const value = normalizeSessionKey(entered);
	if (!value) {
		await clearSessionKey();
		return;
	}

	await extensionSecrets.store(sessionKeySecretId, value);
}

/** Feedback while the key is typed or pasted: an error blocks Enter, a warning only notes something unusual. */
function validateSessionKeyInput(text: string): vscode.InputBoxValidationMessage | undefined {
	const problem = sessionKeyProblem(normalizeSessionKey(text));
	if (!problem) {
		return undefined;
	}
	return {
		message: problem.message,
		severity: problem.blocking ? vscode.InputBoxValidationSeverity.Error : vscode.InputBoxValidationSeverity.Warning
	};
}

async function clearSessionKey() {
	await extensionSecrets.delete(sessionKeySecretId);
	void vscode.window.showInformationMessage(t('The Claude session key was removed from the OS keychain.'));
}

function getClaudeHeaders(sessionKey: string): Record<string, string> {
	return {
		'Cookie': `sessionKey=${sessionKey}`,
		'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
		'Accept': 'application/json',
		'Origin': 'https://claude.ai',
		'Referer': 'https://claude.ai/chats'
	};
}

/**
 * Pick which organization(s) to query for usage, in priority order.
 *
 * A Team/Enterprise member belongs to multiple organizations: their personal
 * default org (capabilities ["chat"], no subscription) plus the Team org
 * (raven_type "team", billing_type set). The subscription usage lives under the
 * Team org, while the personal org reports all-zero/no reset time — so blindly
 * using orgs[0] shows no usage. We rank chat-capable orgs so that those with an
 * active subscription come first, then probe them until one returns real data.
 */
function selectOrganizationCandidates(orgs: ClaudeOrganization[], manualOrgId?: string): string[] {
	const overrideId = manualOrgId?.trim();
	if (overrideId) {
		return [overrideId];
	}

	const chatOrgs = orgs.filter(org => org.uuid && (org.capabilities ?? []).includes('chat'));
	const ranked = [...chatOrgs].sort((a, b) => orgPriority(b) - orgPriority(a));
	const ids = ranked.map(org => org.uuid as string);

	// Fall back to the raw first org if nothing was chat-capable (defensive).
	if (ids.length === 0 && orgs[0]?.uuid) {
		ids.push(orgs[0].uuid);
	}

	return ids;
}

/** Higher score = more likely to hold the active subscription usage. */
function orgPriority(org: ClaudeOrganization): number {
	let score = 0;
	if (org.billing_type) {
		score += 2;
	}
	if (org.rate_limit_tier && org.rate_limit_tier !== 'default_claude_ai') {
		score += 1;
	}
	if (org.raven_type) {
		score += 1;
	}
	return score;
}

/**
 * Query each candidate org's usage endpoint in priority order and pick, in tiers:
 * 1. the first org with a live 5-hour or weekly window — returned at once;
 * 2. else the first org with any other data (a money budget, credits);
 * 3. else, if any org failed, that failure: an org that could not be read may be
 *    the one holding the plan, so its error is more truthful than another org's
 *    empty answer;
 * 4. else the first empty answer (a free plan, or no data at all).
 * Every request is recorded in `attempts` for the raw-response view.
 */
async function fetchUsageFromCandidates(sessionKey: string, candidateOrgIds: string[], attempts: UsageAttempt[]): Promise<UsageFetchResult> {
	let withOtherData: UsageFetchResult | undefined;
	let empty: UsageFetchResult | undefined;
	let firstFailure: UsageAttempt | undefined;

	for (const orgId of candidateOrgIds) {
		const { attempt, result } = await requestUsage(sessionKey, orgId);
		attempts.push(attempt);
		if (!result) {
			// A rejected login fails every org the same way; asking the rest would only repeat it.
			if (attempt.failure && needsNewSessionKey(attempt.failure, 'usage')) {
				throw new ClaudeApiError('usage', attempt.failure);
			}
			firstFailure ??= attempt;
			continue;
		}

		if (hasWindowData(result.snapshot)) {
			return result;
		}

		if (attempt.hasData) {
			withOtherData ??= result;
		} else {
			empty ??= result;
		}
	}

	if (withOtherData) {
		return withOtherData;
	}

	if (firstFailure) {
		throw firstFailure.failure
			? new ClaudeApiError('usage', firstFailure.failure)
			: new Error(`Usage API failed: ${firstFailure.error ?? firstFailure.status}`);
	}

	if (empty) {
		return empty;
	}

	throw new Error('Usage API failed: no organization returned usage');
}

async function requestUsage(sessionKey: string, orgId: string): Promise<{ attempt: UsageAttempt; result?: UsageFetchResult }> {
	const response = await fetch(usageEndpoint(orgId), {
		headers: getClaudeHeaders(sessionKey)
	});
	const text = await response.text().catch(() => '');

	if (!response.ok) {
		const failure = classifyApiFailure(response.status, text, response.headers.get('cf-mitigated'));
		return { attempt: { organizationId: orgId, status: response.status, error: formatApiFailure(failure), failure, bodySnippet: snippet(text) } };
	}

	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return { attempt: { organizationId: orgId, status: response.status, error: 'response is not JSON', bodySnippet: text.slice(0, BODY_SNIPPET_LENGTH) } };
	}

	// A 200 can still carry an error envelope (e.g. rate limiting) or a format this version does not know — never render that as 0%.
	if (!isUsageBody(body)) {
		return { attempt: { organizationId: orgId, status: response.status, error: inBandError(body) ?? 'unrecognized response body', body } };
	}

	const snapshot = normalizeUsage(body);
	return {
		attempt: { organizationId: orgId, status: response.status, hasData: hasUsageData(snapshot) },
		result: { organizationId: orgId, body, snapshot }
	};
}

function renderUsageStatus(snapshot: UsageSnapshot) {
	const { session, weekly } = snapshot;
	// A message state (no key, key rejected) may have pointed the click elsewhere; usage clicks refresh.
	fiveHourStatusBarItem.command = updateCommandId;
	if (!session && !weekly) {
		renderBudgetStatus(snapshot);
		updateAutoContinueStatusBar();
		return;
	}

	const now = Date.now();
	const showTokens = isTokenUsageEnabled();
	const extras: TooltipExtras = {
		scoped: snapshot.scoped,
		otherMeters: [...snapshot.spend, ...snapshot.other],
		breakdown: snapshot.weeklyBreakdown,
		credits: snapshot.credits,
		oneTimeCredits: snapshot.oneTimeCredits
	};
	noteReset('session', session);
	noteReset('weekly', weekly);

	if (session) {
		const start = activeWindowStart(session.resetsAt, session.percent, FIVE_HOUR_MS, now, lastSeenResetAt.session);
		const sums = showTokens ? tokenTracker.sumSince(start) : undefined;
		const projection = projectWindow(session.percent, session.resetsAt, FIVE_HOUR_MS, now);
		const remaining = formatTimeRemaining(session.resetsAt);
		const value = session.percent >= 100 ? formatToLocalClock(session.resetsAt) : `${formatPercent(session.percent)}%`;
		const tokenSuffix = sums ? ` · ${formatTokens(nonCacheTotal(sums.totals))}` : '';
		fiveHourStatusBarItem.text = `5️⃣: ${value} (${remaining})${tokenSuffix}`;
		fiveHourStatusBarItem.tooltip = buildWindowTooltip({
			title: t('Claude 5-hour usage'),
			meter: session,
			resetLabel: session.resetsAt ? t('{0} ({1})', formatToLocalClock(session.resetsAt), remaining) : undefined,
			start,
			projection,
			sums,
			now,
			// The weekly hover carries the full extras; this one only needs to say whether credits take over at 100%.
			extras: weekly ? { ...emptyExtras(), credits: snapshot.credits } : extras
		});
		fiveHourStatusBarItem.color = gradeColor(windowGrade(session, projection));
		fiveHourStatusBarItem.show();
	} else {
		fiveHourStatusBarItem.hide();
	}

	if (weekly) {
		const start = activeWindowStart(weekly.resetsAt, weekly.percent, SEVEN_DAY_MS, now, lastSeenResetAt.weekly);
		const sums = showTokens ? tokenTracker.sumSince(start) : undefined;
		const projection = projectWindow(weekly.percent, weekly.resetsAt, SEVEN_DAY_MS, now);
		const resetTime = formatToSystemLocalTime(weekly.resetsAt);
		// A per-model weekly limit near its cap blocks that model even while the all-models week is fine, so surface it.
		const alerts = snapshot.scoped.filter(meter => meterGrade(meter) > 0);
		const alertText = alerts.map(meter => ` · ${meter.label} ${formatPercent(meter.percent)}%`).join('');
		weeklyStatusBarItem.text = `📅: ${formatPercent(weekly.percent)}%${alertText} (${resetTime})`;
		weeklyStatusBarItem.tooltip = buildWindowTooltip({
			title: t('Claude weekly usage (all models)'),
			meter: weekly,
			resetLabel: weekly.resetsAt ? t('{0} ({1})', resetTime, formatTimeRemaining(weekly.resetsAt)) : undefined,
			start,
			projection,
			sums,
			now,
			extras
		});
		weeklyStatusBarItem.color = gradeColor(Math.max(windowGrade(weekly, projection), ...alerts.map(meterGrade)) as Grade);
		weeklyStatusBarItem.show();
	} else {
		weeklyStatusBarItem.hide();
	}

	updateAutoContinueStatusBar();
}

function noteReset(window: 'session' | 'weekly', meter: UsageMeter | undefined) {
	const resetAt = meter?.resetsAt ? Date.parse(meter.resetsAt) : Number.NaN;
	if (!Number.isNaN(resetAt)) {
		lastSeenResetAt[window] = resetAt;
	}
}

/**
 * No 5-hour or weekly window: a usage-based company plan (its only limit is a
 * money budget), a free plan, or meters this version does not know. Show the
 * budget, else the server's headline row, else a one-time credit, else credits
 * that are switched off (with the reason), else say there is nothing to show.
 */
function renderBudgetStatus(snapshot: UsageSnapshot) {
	const credits = snapshot.credits;
	const headline = snapshot.headline ?? snapshot.spend[0] ?? snapshot.scoped[0] ?? snapshot.other[0];
	const credit = snapshot.oneTimeCredits.find(candidate => !candidate.locked) ?? snapshot.oneTimeCredits[0];
	let text: string;
	let grade: Grade;
	if (credits && credits.state !== 'off') {
		text = `💳: ${budgetSummary(credits)}`;
		grade = creditsGrade(credits);
	} else if (headline) {
		text = `📊: ${headline.label} ${formatPercent(headline.percent)}%`;
		grade = meterGrade(headline);
	} else if (credit) {
		text = `🎁: ${oneTimeCreditSummary(credit)}`;
		grade = credit.percent !== undefined ? meterGrade({ percent: credit.percent }) : 0;
	} else if (credits && creditsConfigured(credits)) {
		// Switched off, but set up: say why rather than suggesting a free plan.
		text = `💳: ${describeCredits(credits)}`;
		grade = 0;
	} else {
		setMessageStatus(
			`$(info) ${t('Claude: No plan usage data')}`,
			t('The usage API reported no usage limits (perhaps a free plan, or this organization provides no usage data). Run "Claude: Show Raw Usage API Response" to see what it returned.')
		);
		return;
	}

	weeklyStatusBarItem.hide();
	fiveHourStatusBarItem.text = text;
	fiveHourStatusBarItem.tooltip = buildBudgetTooltip(snapshot);
	fiveHourStatusBarItem.color = gradeColor(grade);
	fiveHourStatusBarItem.show();
}

/** Status-bar text for a money budget: "9% ($46.31/$500)", "$408.43" when uncapped, or that it is used up. */
function budgetSummary(credits: UsageCredits): string {
	if (credits.state === 'exhausted') {
		return t('Limit reached');
	}

	const used = credits.usedMinor !== undefined ? formatMoney(credits.usedMinor, credits.currency, credits.decimals) : undefined;
	if (typeof credits.limitMinor === 'number' && credits.percent !== undefined) {
		return `${formatPercent(credits.percent)}% (${used ?? '?'}/${formatMoney(credits.limitMinor, credits.currency, credits.decimals)})`;
	}

	return used ?? t('Enabled');
}

/** Status-bar text for a one-time credit: "39% ($395.17/$1,000)", or that it cannot be used right now. */
function oneTimeCreditSummary(credit: OneTimeCredit): string {
	if (credit.locked) {
		return t('{0} (locked)', credit.label);
	}

	const parts: string[] = [];
	if (credit.percent !== undefined) {
		parts.push(`${formatPercent(credit.percent)}%`);
	}
	if (credit.limitDollars !== undefined) {
		parts.push(`(${formatDollars(credit.usedDollars ?? 0)}/${formatDollars(credit.limitDollars)})`);
	}
	return parts.join(' ') || credit.label;
}

/** The rest of the response, shown in one hover: per-model limits, other meters, where usage came from, and credits. */
interface TooltipExtras {
	scoped: UsageMeter[];
	otherMeters: UsageMeter[];
	breakdown: UsageShare[];
	credits?: UsageCredits;
	oneTimeCredits: OneTimeCredit[];
}

function emptyExtras(): TooltipExtras {
	return { scoped: [], otherMeters: [], breakdown: [], oneTimeCredits: [] };
}

interface WindowTooltipInput {
	title: string;
	meter: UsageMeter;
	resetLabel?: string;
	start: number;
	projection?: WindowProjection;
	sums?: UsageSums;
	now: number;
	extras: TooltipExtras;
}

/**
 * Hover for a usage item: utilization and reset, the burn-rate projection
 * (from the account-wide %), the extra limits and credits the API reported,
 * then this machine's Claude Code tokens for the same window.
 */
function buildWindowTooltip(input: WindowTooltipInput): vscode.MarkdownString {
	const { title, meter, resetLabel, start, projection, sums, now, extras } = input;
	const md = new vscode.MarkdownString(undefined, true);
	const mark = meterGrade(meter) > 0 ? ' $(warning)' : '';
	md.appendMarkdown(t('{0}: {1}%', `**${title}**`, formatPercent(meter.percent)) + mark);
	md.appendMarkdown(resetLabel ? ` · ${t('resets {0}', resetLabel)}\n\n` : '\n\n');

	if (projection) {
		md.appendMarkdown(t('Pace: about {0}% per hour ({1} into the window)', projection.percentPerHour.toFixed(1), formatDuration(projection.elapsedMs)) + '\n\n');
		if (projection.hitsLimitAt !== undefined) {
			// The weekly window projects days ahead; a bare clock time would read as today.
			const hitsAt = formatResetShort(new Date(projection.hitsLimitAt).toISOString(), now);
			const early = formatDuration(projection.resetAt - projection.hitsLimitAt);
			md.appendMarkdown(`$(warning) ${t('At this pace you reach 100% at about {0} ({1} before the reset)', `**${hitsAt}**`, early)}\n\n`);
		} else {
			md.appendMarkdown(t('At this pace, about {0}% at the reset', Math.round(projection.projectedAtReset)) + '\n\n');
		}
	}

	appendExtras(md, extras, now);
	appendTokens(md, sums, start, now, t('Local Claude Code (this window)'));
	appendFooter(md, sums !== undefined);
	return md;
}

/** Hover for an account with no 5-hour / weekly window: the budget and whatever meters the API did report. */
function buildBudgetTooltip(snapshot: UsageSnapshot): vscode.MarkdownString {
	const now = Date.now();
	const md = new vscode.MarkdownString(undefined, true);
	md.appendMarkdown(t('**Claude usage**: the API reported no 5-hour or weekly limit; below are the budget and other limits it reported') + '\n\n');
	appendExtras(md, {
		scoped: snapshot.scoped,
		otherMeters: [...snapshot.spend, ...snapshot.other],
		breakdown: snapshot.weeklyBreakdown,
		credits: snapshot.credits,
		oneTimeCredits: snapshot.oneTimeCredits
	}, now);

	const start = now - SEVEN_DAY_MS;
	const sums = isTokenUsageEnabled() ? tokenTracker.sumSince(start) : undefined;
	appendTokens(md, sums, start, now, t('Local Claude Code (last 7 days)'));
	appendFooter(md, sums !== undefined);
	return md;
}

function appendMeterTable(md: vscode.MarkdownString, heading: string, meters: UsageMeter[], now: number) {
	if (meters.length === 0) {
		return;
	}

	md.appendMarkdown(`**${heading}**\n\n`);
	md.appendMarkdown(t('| Limit | Usage | Resets |') + '\n');
	md.appendMarkdown('|---|--:|---|\n');
	for (const meter of meters) {
		const mark = meterGrade(meter) > 0 ? '$(warning) ' : '';
		const reset = meter.resetsAt ? formatResetShort(meter.resetsAt, now) : '--';
		md.appendMarkdown(`| ${mark}${mdInline(meter.label)} | ${formatPercent(meter.percent)}% | ${reset} |\n`);
	}
	md.appendMarkdown('\n');
}

function appendExtras(md: vscode.MarkdownString, extras: TooltipExtras, now: number) {
	appendMeterTable(md, t('Weekly limits per model or feature'), extras.scoped, now);
	appendMeterTable(md, t('Other limits'), extras.otherMeters, now);

	if (extras.breakdown.length > 0) {
		const shares = extras.breakdown.map(share => `${mdInline(share.label)} ${formatPercent(share.percent)}%`).join(' · ');
		md.appendMarkdown(t('This week by product: {0}', shares) + '\n\n');
	}

	if (extras.credits) {
		const mark = creditsGrade(extras.credits) > 0 ? ' $(warning)' : '';
		md.appendMarkdown(t('**Usage credits** (paid usage beyond your plan): {0}', mdInline(describeCredits(extras.credits))) + `${mark}\n\n`);
	}

	for (const credit of extras.oneTimeCredits) {
		const parts: string[] = [];
		if (credit.limitDollars !== undefined) {
			parts.push(`${formatDollars(credit.usedDollars ?? 0)} / ${formatDollars(credit.limitDollars)}`);
		}
		if (credit.percent !== undefined) {
			parts.push(`${formatPercent(credit.percent)}%`);
		}
		if (credit.expiresAt) {
			parts.push(t('expires {0}', formatDate(credit.expiresAt)));
		}
		if (credit.locked) {
			parts.push(t('locked ({0})', mdInline(credit.locked)));
		}
		md.appendMarkdown(t('{0}: {1}', `**${mdInline(credit.label)}**`, parts.join(' · ') || '—') + '\n\n');
	}
}

function appendTokens(md: vscode.MarkdownString, sums: UsageSums | undefined, start: number, now: number, heading: string) {
	if (!sums) {
		return;
	}

	const { totals } = sums;
	md.appendMarkdown(`| ${heading} | Tokens |\n`);
	md.appendMarkdown('|---|--:|\n');
	md.appendMarkdown(`| Input | ${formatTokens(totals.input)} |\n`);
	md.appendMarkdown(`| Output | ${formatTokens(totals.output)} |\n`);
	md.appendMarkdown(`| ${t('Cache writes')} | ${formatTokens(totals.cacheWrite)} |\n`);
	md.appendMarkdown(`| ${t('Cache reads')} | ${formatTokens(totals.cacheRead)} |\n`);
	md.appendMarkdown(`| **${t('Excluding cache reads')}** | **${formatTokens(nonCacheTotal(totals))}** |\n`);
	md.appendMarkdown(`| **${t('Total')}** | **${formatTokens(allTotal(totals))}** |\n\n`);

	const stats = [t('{0} responses', totals.messages)];
	const hitRate = cacheHitRate(totals);
	if (hitRate !== undefined) {
		stats.push(t('cache hit rate {0}%', Math.round(hitRate * 100)));
	}
	const elapsedHours = (now - start) / (60 * 60 * 1000);
	if (elapsedHours >= 1 / 60) {
		stats.push(t('{0}/h (excluding cache reads)', formatTokens(Math.round(nonCacheTotal(totals) / elapsedHours))));
	}
	md.appendMarkdown(`${stats.join(' · ')}\n\n`);

	const models = [...sums.byModel.entries()].sort((a, b) => allTotal(b[1]) - allTotal(a[1]));
	if (models.length > 0) {
		const modelText = models
			.map(([model, t]) => `${mdInline(model.replace(/^claude-/, ''))} ${formatTokens(nonCacheTotal(t))}`)
			.join(' · ');
		md.appendMarkdown(t('By model (excluding cache reads): {0}', modelText) + '\n\n');
	}

	if (sums.fast.messages > 0) {
		md.appendMarkdown(t('⚡ Fast mode: {0} responses · {1} (excluding cache reads)', sums.fast.messages, formatTokens(nonCacheTotal(sums.fast))) + '\n\n');
	}
}

function appendFooter(md: vscode.MarkdownString, showedTokens: boolean) {
	if (lastOrgNote) {
		md.appendMarkdown(`${mdInline(lastOrgNote)}\n\n`);
	}
	md.appendMarkdown(showedTokens
		? t('*Tokens come only from the Claude Code transcripts on this machine; claude.ai on the web and other computers are not counted. Click to update now.*')
		: t('*Click to update now.*'));
}

/** Compact reset time: "15:40" within a day, "Sun 17:00" within a week, else "11/1". */
function formatResetShort(resetsAt: string, now: number): string {
	const time = Date.parse(resetsAt);
	if (Number.isNaN(time)) {
		return '--';
	}

	const diff = time - now;
	if (diff <= 0) {
		return t('Reset');
	}

	if (diff < 24 * 60 * 60 * 1000) {
		return formatToLocalClock(resetsAt);
	}

	if (diff < SEVEN_DAY_MS) {
		return formatToSystemLocalTime(resetsAt);
	}

	return formatDate(resetsAt);
}

function formatDate(timeString: string): string {
	const date = new Date(timeString);
	if (Number.isNaN(date.getTime())) {
		return '--';
	}

	return new Intl.DateTimeFormat('en-US', { month: 'numeric', day: 'numeric' }).format(date);
}

/**
 * Whether the Continue status item is shown at all. When false the status bar
 * item is hidden and auto continue never schedules or fires — independent of the
 * runtime "armed" toggle, so a user can hide it without losing their arm state.
 */
function isAutoContinueVisible(): boolean {
	const config = vscode.workspace.getConfiguration('claudeUsage');
	return config.get<boolean>('showAutoContinue') ?? true;
}

function getAutoContinueSettings(): AutoContinueSettings {
	const config = vscode.workspace.getConfiguration('claudeUsage');
	return {
		taskId: (config.get<string>('resumeTaskId') ?? '').trim(),
		command: (config.get<string>('claudeCommand') ?? 'claude').trim() || 'claude',
		workingDirectory: (config.get<string>('autoContinueWorkingDirectory') ?? '').trim(),
		prompt: (config.get<string>('autoContinuePrompt') ?? 'continue').trim() || 'continue',
		permissionMode: (config.get<string>('autoContinuePermissionMode') ?? 'default').trim() || 'default',
		delayMinutes: Math.max(0, config.get<number>('autoContinueDelayMinutes') ?? 0),
		afterResetSeconds: Math.max(0, config.get<number>('autoContinueAfterResetSeconds') ?? 30)
	};
}

function scheduleAutoContinueIfNeeded(snapshot: UsageSnapshot) {
	const settings = getAutoContinueSettings();
	if (!isAutoContinueVisible() || !autoContinueArmed || !settings.taskId) {
		clearAutoContinueSchedule();
		return;
	}

	const fiveHourPercent = snapshot.session?.percent ?? 0;
	if (fiveHourPercent < 100) {
		if (!scheduledAutoContinueKey) {
			completedAutoContinueKey = undefined;
		}
		return;
	}

	const schedule = getAutoContinueSchedule(snapshot.session?.resetsAt, settings);
	if (!schedule) {
		return;
	}

	if (completedAutoContinueKey === schedule.key || scheduledAutoContinueKey === schedule.key) {
		return;
	}

	clearAutoContinueSchedule();

	const delayMs = Math.max(0, schedule.runAt - Date.now());
	scheduledAutoContinueAt = schedule.runAt;
	scheduledAutoContinueKey = schedule.key;
	autoContinueTimeoutId = setTimeout(() => {
		runAutoContinue(t('scheduled after the reset'));
	}, delayMs);
	updateAutoContinueStatusBar();
}

function getAutoContinueSchedule(resetTimeStr: string | null | undefined, settings: AutoContinueSettings): { runAt: number; key: string } | undefined {
	const resetTime = resetTimeStr ? new Date(resetTimeStr).getTime() : Number.NaN;
	if (!Number.isNaN(resetTime)) {
		const runAt = resetTime + settings.afterResetSeconds * 1000;
		return {
			runAt,
			key: `${settings.taskId}:${resetTimeStr}:${settings.afterResetSeconds}`
		};
	}

	if (settings.delayMinutes <= 0) {
		return undefined;
	}

	const runAt = Date.now() + settings.delayMinutes * 60 * 1000;
	return {
		runAt,
		key: `${settings.taskId}:manual-delay:${runAt}`
	};
}

function runAutoContinue(reason: string) {
	if (!isAutoContinueVisible()) {
		clearAutoContinueSchedule();
		void vscode.window.showWarningMessage(t('The Claude Continue item is turned off ({0}), so continue does not run.', 'claudeUsage.showAutoContinue'));
		return;
	}

	const settings = getAutoContinueSettings();
	if (!settings.taskId) {
		void vscode.window.showWarningMessage(t('Claude Auto Continue has no resume task ID yet.'));
		return;
	}

	const key = scheduledAutoContinueKey;
	clearAutoContinueSchedule();
	autoContinueArmed = false;

	if (!continueTerminal) {
		continueTerminal = vscode.window.createTerminal({
			name: 'Claude Continue',
			cwd: getAutoContinueWorkingDirectory(settings)
		});
	}

	continueTerminal.show();
	continueTerminal.sendText(buildContinueCommandLine(settings));

	if (key) {
		completedAutoContinueKey = key;
	}

	// Clear the resume target after firing so a stale session id can't be reused
	// by accident on the next reset. The working directory was auto-filled from
	// that session, so clear it too.
	const config = vscode.workspace.getConfiguration('claudeUsage');
	void config.update('resumeTaskId', '', vscode.ConfigurationTarget.Global);
	void config.update('autoContinueWorkingDirectory', '', vscode.ConfigurationTarget.Global);

	updateAutoContinueStatusBar();
	void vscode.window.showInformationMessage(t('Claude Auto Continue ran in the terminal ({0}); the session ID was cleared.', reason));
}

function getAutoContinueWorkingDirectory(settings: AutoContinueSettings): string | undefined {
	if (settings.workingDirectory) {
		return settings.workingDirectory;
	}

	return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/**
 * Resolve the claude executable. If the user configured an explicit path (or a
 * command that contains a path separator) we trust it; otherwise we probe the
 * common install locations so it works even when `claude` is not on PATH.
 */
function resolveClaudeCommand(command: string): string {
	if (command !== 'claude' || command.includes('/') || command.includes('\\')) {
		return command;
	}

	const candidates = process.platform === 'win32'
		? [
			path.join(os.homedir(), '.local', 'bin', 'claude.exe'),
			path.join(process.env.APPDATA ?? '', 'npm', 'claude.cmd'),
			path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'claude', 'claude.exe')
		]
		: [
			path.join(os.homedir(), '.local', 'bin', 'claude'),
			'/usr/local/bin/claude',
			'/opt/homebrew/bin/claude'
		];

	for (const candidate of candidates) {
		try {
			if (candidate && fs.existsSync(candidate)) {
				return candidate;
			}
		} catch {
			// ignore and try the next candidate
		}
	}

	return command;
}

/**
 * Build the headless continue command. Running with -p makes Claude actually
 * process the prompt and exit, and skips the workspace trust dialog (it only
 * appears in interactive mode). A non-default permission mode is appended when
 * configured. Every value is quoted for the terminal's shell (the default
 * profile, which the Continue terminal uses), since settings are free text.
 */
function buildContinueCommandLine(settings: AutoContinueSettings): string {
	const shell = shellKindOf(vscode.env.shell, process.platform);
	const parts = [
		quoteCommand(resolveClaudeCommand(settings.command), shell),
		'--resume',
		quoteArg(settings.taskId, shell),
		'-p',
		quoteArg(settings.prompt, shell)
	];

	if (settings.permissionMode && settings.permissionMode !== 'default') {
		parts.push('--permission-mode', quoteArg(settings.permissionMode, shell));
	}

	return parts.join(' ');
}

async function toggleAutoContinue() {
	if (autoContinueArmed) {
		autoContinueArmed = false;
		clearAutoContinueSchedule();
		updateAutoContinueStatusBar();
		return;
	}

	const settings = getAutoContinueSettings();
	if (!settings.taskId) {
		const picked = await pickResumeTaskId();
		if (!picked) {
			return;
		}
	}

	autoContinueArmed = true;
	updateAutoContinueStatusBar();
	void updateStatus();
}

async function openAutoContinueMenu() {
	const settings = getAutoContinueSettings();
	const delayLabel = formatDelayLabel(settings);
	const items: Array<vscode.QuickPickItem & { action: string }> = [
		{
			label: autoContinueArmed ? `$(check) ${t('Disable Continue countdown')}` : `$(circle-outline) ${t('Enable Continue countdown')}`,
			description: autoContinueArmed ? t('Currently enabled') : t('Continue automatically when the time comes'),
			action: 'toggle'
		},
		{
			label: `$(list-selection) ${t('Pick Task ID (scan sessions)')}`,
			description: settings.taskId || t('Not set'),
			action: 'pick'
		},
		{
			label: `$(edit) ${t('Enter Task ID')}`,
			description: settings.taskId || t('Not set'),
			action: 'input'
		},
		{
			label: `$(clock) ${t('Set delay in seconds')}`,
			description: delayLabel,
			action: 'delay'
		},
		{
			label: `$(comment) ${t('Set continue prompt')}`,
			description: settings.prompt,
			action: 'prompt'
		},
		{
			label: `$(debug-continue) ${t('Run now')}`,
			description: settings.taskId ? `claude --resume ${settings.taskId} -p "${settings.prompt}"` : t('No task ID set'),
			action: 'run'
		}
	];

	const picked = await vscode.window.showQuickPick(items, {
		title: 'Claude Auto Continue',
		placeHolder: autoContinueArmed ? t('Continue countdown is enabled') : t('Not enabled')
	});

	if (!picked) {
		return;
	}

	switch (picked.action) {
		case 'toggle':
			await toggleAutoContinue();
			break;
		case 'pick':
			await pickResumeTaskId();
			break;
		case 'input':
			await setResumeTaskId();
			break;
		case 'delay':
			await setAutoContinueDelay();
			break;
		case 'prompt':
			await setAutoContinuePrompt();
			break;
		case 'run':
			runAutoContinue(t('manual run'));
			break;
	}
}

async function setResumeTaskId(): Promise<boolean> {
	const settings = getAutoContinueSettings();
	const taskId = await vscode.window.showInputBox({
		title: t('Set Claude resume task ID'),
		prompt: t('When the time comes, the terminal runs claude --resume <TASK_ID>'),
		value: settings.taskId,
		ignoreFocusOut: true
	});

	if (taskId === undefined) {
		return false;
	}

	await vscode.workspace.getConfiguration('claudeUsage').update('resumeTaskId', taskId.trim(), vscode.ConfigurationTarget.Global);
	updateAutoContinueStatusBar();
	return taskId.trim().length > 0;
}

async function pickResumeTaskId(): Promise<boolean> {
	const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	const preferred = cwd ? encodeProjectDir(cwd) : undefined;

	const sessions = await vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Notification, title: t('Scanning Claude sessions...') },
		() => scanSessions(getProjectsRoot(), preferred)
	);

	if (sessions.length === 0) {
		const enterByHand = t('Enter by hand');
		const choice = await vscode.window.showWarningMessage(t('No Claude session found. Enter an ID by hand instead?'), enterByHand);
		if (choice === enterByHand) {
			return setResumeTaskId();
		}
		return false;
	}

	const items = sessions.map(session => ({
		label: session.summary,
		description: formatRelativeTime(session.mtimeMs),
		detail: `${session.cwd ?? session.project} · ${session.sessionId}`,
		session
	}));

	const picked = await vscode.window.showQuickPick(items, {
		title: t('Pick the Claude session to resume'),
		placeHolder: t('Sessions of this workspace are listed first'),
		matchOnDetail: true
	});

	if (!picked) {
		return false;
	}

	const config = vscode.workspace.getConfiguration('claudeUsage');
	await config.update('resumeTaskId', picked.session.sessionId, vscode.ConfigurationTarget.Global);
	// Claude sessions are scoped to the directory they were created in, so the
	// resume must run there or it reports "No conversation found with session ID".
	if (picked.session.cwd) {
		await config.update('autoContinueWorkingDirectory', picked.session.cwd, vscode.ConfigurationTarget.Global);
	}
	updateAutoContinueStatusBar();
	return true;
}

async function setAutoContinueDelay() {
	const settings = getAutoContinueSettings();
	const input = await vscode.window.showInputBox({
		title: t('Set countdown delay (seconds)'),
		prompt: t('Seconds to wait after the usage reset before running continue'),
		value: String(settings.afterResetSeconds),
		ignoreFocusOut: true,
		validateInput: value => {
			const parsed = Number(value);
			if (!Number.isFinite(parsed) || parsed < 0) {
				return t('Enter 0 or a positive number');
			}
			return undefined;
		}
	});

	if (input === undefined) {
		return;
	}

	const seconds = Math.max(0, Math.floor(Number(input)));
	await vscode.workspace.getConfiguration('claudeUsage').update('autoContinueAfterResetSeconds', seconds, vscode.ConfigurationTarget.Global);
	updateAutoContinueStatusBar();
}

async function setAutoContinuePrompt() {
	const settings = getAutoContinueSettings();
	const prompt = await vscode.window.showInputBox({
		title: t('Set continue prompt'),
		prompt: t('When the time comes, it is sent as claude --resume <ID> -p "<this text>"'),
		value: settings.prompt,
		ignoreFocusOut: true
	});

	if (prompt === undefined) {
		return;
	}

	const value = prompt.trim() || 'continue';
	await vscode.workspace.getConfiguration('claudeUsage').update('autoContinuePrompt', value, vscode.ConfigurationTarget.Global);
	updateAutoContinueStatusBar();
}

function formatDelayLabel(settings: AutoContinueSettings): string {
	if (settings.afterResetSeconds > 0) {
		return `+${settings.afterResetSeconds}s`;
	}

	if (settings.delayMinutes > 0) {
		return `+${settings.delayMinutes}m`;
	}

	return t('immediately');
}

function updateAutoContinueStatusBar() {
	if (!autoContinueStatusBarItem) {
		return;
	}

	if (!isAutoContinueVisible()) {
		autoContinueStatusBarItem.hide();
		return;
	}

	const settings = getAutoContinueSettings();
	const delayLabel = formatDelayLabel(settings);

	if (!autoContinueArmed) {
		autoContinueStatusBarItem.text = '🈚 Continue';
		autoContinueStatusBarItem.tooltip = buildAutoContinueTooltip(settings, false);
		autoContinueStatusBarItem.color = undefined;
		autoContinueStatusBarItem.show();
		return;
	}

	const countdown = scheduledAutoContinueAt ? ` $(debug-continue) ${formatTimeUntil(scheduledAutoContinueAt)}` : '';
	autoContinueStatusBarItem.text = `⏱️ Continue ${delayLabel}${countdown}`;
	autoContinueStatusBarItem.tooltip = buildAutoContinueTooltip(settings, true);
	autoContinueStatusBarItem.color = new vscode.ThemeColor('terminal.ansiGreen');
	autoContinueStatusBarItem.show();
}

function buildAutoContinueTooltip(settings: AutoContinueSettings, armed: boolean): string {
	const lines = [armed ? t('Auto continue: enabled (click to open the menu)') : t('Auto continue: disabled (click to open the menu)')];
	lines.push(settings.taskId ? `Task: claude --resume ${settings.taskId}` : t('Task: no task ID set'));
	lines.push(t('Delay: {0}', formatDelayLabel(settings)));

	if (scheduledAutoContinueAt) {
		lines.push(t('Scheduled: {0} ({1})', formatToLocalClock(new Date(scheduledAutoContinueAt).toISOString()), formatTimeUntil(scheduledAutoContinueAt)));
	}

	return lines.join('\n');
}

function formatRelativeTime(timestampMs: number): string {
	const diffMinutes = Math.floor((Date.now() - timestampMs) / (1000 * 60));
	if (diffMinutes <= 0) {
		return t('just now');
	}

	if (diffMinutes < 60) {
		return t('{0} min ago', diffMinutes);
	}

	if (diffMinutes < 24 * 60) {
		return t('{0} h ago', Math.floor(diffMinutes / 60));
	}

	return t('{0} d ago', Math.floor(diffMinutes / (24 * 60)));
}

function formatTimeUntil(timestamp: number): string {
	const diffSeconds = Math.max(0, Math.ceil((timestamp - Date.now()) / 1000));
	const minutes = Math.floor(diffSeconds / 60);
	const seconds = diffSeconds % 60;

	if (minutes <= 0) {
		return `${seconds}s`;
	}

	return `${minutes}m${seconds}s`;
}

export function deactivate() {
	clearUpdateInterval();
	clearLocalRefresh();
	clearAutoContinueSchedule();
}

function formatToLocalClock(timeString: string | null | undefined): string {
	if (!timeString) {
		return '--:--';
	}

	const date = new Date(timeString);
	if (Number.isNaN(date.getTime())) {
		return '--:--';
	}

	return new Intl.DateTimeFormat('en-US', {
		hour: '2-digit',
		minute: '2-digit',
		hour12: false
	}).format(date);
}

function formatToSystemLocalTime(timeString: string | null | undefined): string {
	if (!timeString) {
		return '--:--';
	}

	const date = new Date(timeString);
	if (Number.isNaN(date.getTime())) {
		return '--:--';
	}

	const weekday = new Intl.DateTimeFormat('en-US', {
		weekday: 'short'
	}).format(date);

	const time = new Intl.DateTimeFormat('en-US', {
		hour: 'numeric',
		minute: '2-digit',
		hour12: false
	}).format(date);

	return `${weekday} ${time}`;
}
