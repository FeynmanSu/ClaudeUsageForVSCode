import * as vscode from 'vscode';
import {
	ActivitySnapshot,
	ActivityState,
	AgentInfo,
	ConversationInfo,
	ProjectInfo,
	collectActivity,
	statePriority,
} from './claudeActivity';
import { msg, t } from './i18n';
import { formatTokens } from './tokenUsage';

/**
 * "Claude Activity" presentation layer: a native sidebar TreeView
 * (Project › Conversation › Agent) plus one roll-up status-bar item with a
 * markdown hover. State is encoded by icon SHAPE first (spinner / filled dot /
 * bell / check / hollow ring); the single status-bar colour is reserved for
 * exactly one meaning — green = it's your turn (Claude is waiting on you, or
 * a conversation finished).
 */

const VIEW_ID = 'claudeUsage.activityView';
const refreshCommandId = 'claudeUsage.refreshAgentActivity';
const toggleFilterCommandId = 'claudeUsage.toggleAgentActivityFilter';
const setResumeCommandId = 'claudeUsage.setResumeFromConversation';
const openTranscriptCommandId = 'claudeUsage.openTranscript';
const hideIdleStateKey = 'claudeUsage.agentActivity.hideIdle';

// Status-bar item sits just left of the usage items (which use MIN_SAFE_INTEGER).
const statusBarPriority = Number.MIN_SAFE_INTEGER + 1000;

type TreeNode =
	| { kind: 'project'; project: ProjectInfo }
	| { kind: 'conversation'; conv: ConversationInfo }
	| { kind: 'agent'; agent: AgentInfo; conv: ConversationInfo };

/** Stable id per node so expand/collapse and selection survive the live refresh. */
function nodeId(node: TreeNode): string {
	if (node.kind === 'project') {
		return `proj:${node.project.cwd}`;
	}
	if (node.kind === 'conversation') {
		return `conv:${node.conv.sessionId}`;
	}
	return `agent:${node.conv.sessionId}:${node.agent.agentId}`;
}

/** Escape text interpolated into a MarkdownString (tooltips / hover table cells). */
export function mdInline(text: string): string {
	return text.replace(/[\\`*_{}[\]<>|]/g, '\\$&').replace(/\r?\n/g, ' ');
}

// --- formatting helpers -----------------------------------------------------

function formatAge(ms: number): string {
	if (!Number.isFinite(ms) || ms < 0) {
		return '';
	}
	const seconds = Math.floor(ms / 1000);
	if (seconds < 60) {
		return `${seconds}s`;
	}
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) {
		return `${minutes}m`;
	}
	const hours = Math.floor(minutes / 60);
	const remMinutes = minutes % 60;
	if (hours < 24) {
		return `${hours}h${remMinutes}m`;
	}
	const days = Math.floor(hours / 24);
	return `${days}d${hours % 24}h`;
}

const STATE_WORDS: Record<ActivityState, string> = {
	writing: msg('Running'),
	running: msg('Running'),
	waiting: msg('Waiting for you'),
	ready: msg('Your turn'),
	idle: msg('Idle'),
	done: msg('Done'),
};

function stateWord(state: ActivityState): string {
	return t(STATE_WORDS[state]);
}

/** Codicon id (for $(...) text) per state. */
function iconId(state: ActivityState): string {
	switch (state) {
		case 'writing':
			return 'sync~spin';
		case 'running':
			return 'circle-filled';
		case 'waiting':
			return 'bell-dot';
		case 'ready':
		case 'done':
			return 'pass-filled';
		case 'idle':
		default:
			return 'circle-outline';
	}
}

function themeIcon(state: ActivityState): vscode.ThemeIcon {
	switch (state) {
		case 'writing':
			return new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.blue'));
		case 'running':
			return new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('charts.blue'));
		case 'waiting':
			return new vscode.ThemeIcon('bell-dot', new vscode.ThemeColor('terminal.ansiGreen'));
		case 'ready':
		case 'done':
			return new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('terminal.ansiGreen'));
		case 'idle':
		default:
			return new vscode.ThemeIcon('circle-outline', new vscode.ThemeColor('disabledForeground'));
	}
}

/** What a conversation is doing right now, in words. */
function conversationActivity(conv: ConversationInfo): string {
	switch (conv.state) {
		case 'waiting':
			return conv.waitingFor ? t('Waiting for you: {0}', conv.waitingFor) : t('Waiting for you');
		case 'ready':
			return t('Your turn');
		case 'idle':
			return t('Idle');
		default:
			return conv.doing ?? t('Thinking');
	}
}

/** The dim description for a conversation row: activity · age · context size (· ⚡ in fast mode). */
function conversationDoing(conv: ConversationInfo): string {
	const parts = [conversationActivity(conv), formatAge(conv.ageMs)];
	if (conv.contextTokens > 0) {
		parts.push(`ctx ${formatTokens(conv.contextTokens)}`);
	}
	if (conv.fastMode) {
		parts.push('⚡');
	}
	return parts.join(' · ');
}

function agentDoing(agent: AgentInfo): string {
	if (agent.state === 'done') {
		return t('Done · {0} output', formatTokens(agent.outputTokens));
	}
	const doing = agent.doing ?? t('Thinking');
	return `${doing} · ${formatAge(agent.ageMs)}`;
}

// --- tree provider ----------------------------------------------------------

class ActivityTreeProvider implements vscode.TreeDataProvider<TreeNode> {
	private readonly onDidChange = new vscode.EventEmitter<TreeNode | undefined>();
	readonly onDidChangeTreeData = this.onDidChange.event;

	private snapshot: ActivitySnapshot = { projects: [], conversations: [], generatedAt: 0 };
	private hideIdle = false;
	private readonly collapsed = new Set<string>();

	setHideIdle(value: boolean): void {
		this.hideIdle = value;
	}

	markCollapsed(node: TreeNode): void {
		this.collapsed.add(nodeId(node));
	}

	markExpanded(node: TreeNode): void {
		this.collapsed.delete(nodeId(node));
	}

	update(snapshot: ActivitySnapshot): void {
		this.snapshot = snapshot;
		this.onDidChange.fire(undefined);
	}

	getTreeItem(node: TreeNode): vscode.TreeItem {
		let item: vscode.TreeItem;
		if (node.kind === 'project') {
			item = this.projectItem(node.project);
		} else if (node.kind === 'conversation') {
			item = this.conversationItem(node.conv);
		} else {
			item = this.agentItem(node.agent);
		}
		item.id = nodeId(node);
		// Honour the user's manual collapse instead of forcing Expanded on every poll.
		if (item.collapsibleState !== vscode.TreeItemCollapsibleState.None && this.collapsed.has(item.id)) {
			item.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
		}
		return item;
	}

	getChildren(node?: TreeNode): TreeNode[] {
		if (!node) {
			return this.snapshot.projects
				.filter(project => this.visibleConversations(project).length > 0)
				.map(project => ({ kind: 'project', project } as TreeNode));
		}
		if (node.kind === 'project') {
			return this.visibleConversations(node.project).map(conv => ({ kind: 'conversation', conv } as TreeNode));
		}
		if (node.kind === 'conversation') {
			return node.conv.agents.map(agent => ({ kind: 'agent', agent, conv: node.conv } as TreeNode));
		}
		return [];
	}

	private visibleConversations(project: ProjectInfo): ConversationInfo[] {
		if (!this.hideIdle) {
			return project.conversations;
		}
		return project.conversations.filter(conv => conv.state !== 'idle' || conv.agentRunning > 0);
	}

	private worstState(project: ProjectInfo): ActivityState {
		let worst: ActivityState = 'idle';
		for (const conv of project.conversations) {
			if (statePriority(conv.state) > statePriority(worst)) {
				worst = conv.state;
			}
		}
		return worst;
	}

	private projectItem(project: ProjectInfo): vscode.TreeItem {
		const item = new vscode.TreeItem(project.projectName, vscode.TreeItemCollapsibleState.Expanded);
		const waiting = project.conversations.filter(c => c.state === 'waiting').length;
		const running = project.conversations.filter(c => c.state === 'writing' || c.state === 'running').length;
		const totalTokens = project.conversations.reduce((sum, c) => sum + c.outputTokens, 0);
		// A conversation blocked on you must stay visible when the project is collapsed, even beside running ones.
		const activity = [waiting ? t('{0} waiting for you', waiting) : '', running ? t('{0} running', running) : ''].filter(Boolean).join(' · ')
			|| stateWord(this.worstState(project));
		item.description = t('{0} conversations · {1} · {2} output', project.conversations.length, activity, formatTokens(totalTokens));
		item.iconPath = new vscode.ThemeIcon('folder');
		item.tooltip = project.cwd;
		item.contextValue = 'project';
		return item;
	}

	private conversationItem(conv: ConversationInfo): vscode.TreeItem {
		const collapsible = conv.agents.length > 0
			? vscode.TreeItemCollapsibleState.Expanded
			: vscode.TreeItemCollapsibleState.None;
		const item = new vscode.TreeItem(conv.summary, collapsible);
		item.description = conversationDoing(conv);
		item.iconPath = themeIcon(conv.state);
		item.contextValue = 'conversation';
		item.tooltip = this.conversationTooltip(conv);
		return item;
	}

	private agentItem(agent: AgentInfo): vscode.TreeItem {
		const label = agent.spawnDepth > 1 ? `${agent.agentType} (depth ${agent.spawnDepth})` : agent.agentType;
		const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
		item.description = agentDoing(agent);
		item.iconPath = themeIcon(agent.state);
		item.contextValue = 'agent';
		const lines = [
			`**${mdInline(agent.agentType)}**`,
			t('State: {0}', stateWord(agent.state)),
			t('Spawn depth: {0}', agent.spawnDepth),
			t('Running for: {0}', formatAge(agent.ageMs)),
			t('Output: {0} tokens', formatTokens(agent.outputTokens)),
		];
		if (agent.doing) {
			lines.push(t('Last action: {0}', mdInline(agent.doing)));
		}
		item.tooltip = new vscode.MarkdownString(lines.join('\n\n'));
		return item;
	}

	private conversationTooltip(conv: ConversationInfo): vscode.MarkdownString {
		const md = new vscode.MarkdownString(undefined, true);
		md.appendMarkdown(`**${mdInline(conv.summary)}**\n\n`);
		const state = conv.waitingFor
			? t('State: {0} ({1})', stateWord(conv.state), mdInline(conv.waitingFor))
			: t('State: {0}', stateWord(conv.state));
		md.appendMarkdown(`${state}\n\n`);
		if (conv.model) {
			md.appendMarkdown(`${t('Model: {0}', `\`${conv.model.replace(/`/g, '')}\``)}\n\n`);
		}
		if (conv.effort) {
			md.appendMarkdown(`${t('Effort: {0}', mdInline(conv.effort))}\n\n`);
		}
		md.appendMarkdown(`${conv.fastMode ? t('Fast mode: ⚡ on') : t('Fast mode: off')}\n\n`);
		if (conv.contextTokens > 0) {
			md.appendMarkdown(`${t('Context: {0} (prompt size of the latest request)', formatTokens(conv.contextTokens))}\n\n`);
		}
		md.appendMarkdown(`${t('Last activity: {0} ago', formatAge(conv.ageMs))}\n\n`);
		md.appendMarkdown(`${t('Tokens: in {0} / out {1} / cache {2}', formatTokens(conv.inputTokens), formatTokens(conv.outputTokens), formatTokens(conv.cacheTokens))}\n\n`);
		md.appendMarkdown(`${t('Agents: {0} running · {1} done', conv.agentRunning, conv.agentDone)}\n\n`);
		md.appendMarkdown(t('Project: {0}', mdInline(conv.cwd)));
		return md;
	}
}

// --- status bar -------------------------------------------------------------

function renderStatusBar(item: vscode.StatusBarItem, snapshot: ActivitySnapshot): void {
	if (snapshot.conversations.length === 0) {
		item.hide();
		return;
	}

	// Minimal headline: a 🤖 identity prefix, a single count, then a trailing state
	// icon — mirroring the `emoji: value` layout of the usage items (5️⃣: / 📅:).
	// Detail lives in the hover table and the sidebar tree. The number always
	// matches the state icon's meaning so they can never contradict.
	const waiting = snapshot.conversations.filter(c => c.state === 'waiting').length;
	const running = snapshot.conversations.filter(c => c.state === 'writing' || c.state === 'running').length;
	const ready = snapshot.conversations.filter(c => c.state === 'ready').length;

	if (waiting > 0) {
		// Claude is blocked on you (permission prompt, question, dialog). It outranks
		// everything because nothing moves until you answer — your turn, so green.
		item.text = `🤖: ${waiting} $(${iconId('waiting')})`;
		item.color = new vscode.ThemeColor('terminal.ansiGreen');
	} else if (running > 0) {
		// Spinner while anything is actively writing, otherwise a filled dot.
		const anyWriting = snapshot.conversations.some(c => c.state === 'writing');
		item.text = `🤖: ${running} $(${iconId(anyWriting ? 'writing' : 'running')})`;
		item.color = undefined;
	} else if (ready > 0) {
		// Nothing running, but a finished turn is waiting — the one case that earns
		// the reserved green colour.
		item.text = `🤖: ${ready} $(${iconId('ready')})`;
		item.color = new vscode.ThemeColor('terminal.ansiGreen');
	} else {
		// Only idle conversations remain: nothing demands attention.
		item.hide();
		return;
	}

	item.tooltip = buildStatusTooltip(snapshot);
	item.show();
}

function buildStatusTooltip(snapshot: ActivitySnapshot): vscode.MarkdownString {
	const md = new vscode.MarkdownString(undefined, true);
	md.supportThemeIcons = true;
	md.appendMarkdown(`${t('| State | Project | Doing | Time | Context | Output |')}\n`);
	md.appendMarkdown('|---|---|---|--:|--:|--:|\n');

	const rows = [...snapshot.conversations].sort(
		(a, b) => statePriority(b.state) - statePriority(a.state) || a.ageMs - b.ageMs,
	);

	let waiting = 0;
	let running = 0;
	let ready = 0;
	let idle = 0;
	let totalTokens = 0;
	for (const conv of rows) {
		if (conv.state === 'waiting') {
			waiting++;
		} else if (conv.state === 'ready') {
			ready++;
		} else if (conv.state === 'idle') {
			idle++;
		} else {
			running++;
		}
		totalTokens += conv.outputTokens;
		const context = conv.contextTokens > 0 ? formatTokens(conv.contextTokens) : '';
		md.appendMarkdown(`| $(${iconId(conv.state)}) | ${mdInline(conv.projectName)} | ${mdInline(conversationActivity(conv))} | ${formatAge(conv.ageMs)} | ${context} | ${formatTokens(conv.outputTokens)} |\n`);
	}

	const counts = [t('{0} running', running), t('{0} ready for you', ready), t('{0} idle', idle)];
	if (waiting > 0) {
		counts.unshift(t('{0} waiting for you', waiting));
	}
	md.appendMarkdown(`\n${t('{0} · output Σ {1} · click to open the list', counts.join(' · '), formatTokens(totalTokens))}`);
	return md;
}

// --- registration -----------------------------------------------------------

export function registerAgentActivity(context: vscode.ExtensionContext): void {
	const provider = new ActivityTreeProvider();
	let hideIdle = context.globalState.get<boolean>(hideIdleStateKey, false);
	provider.setHideIdle(hideIdle);

	const treeView = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: provider, showCollapseAll: true });

	const statusBarItem = vscode.window.createStatusBarItem('claudeUsage.agentActivity', vscode.StatusBarAlignment.Right, statusBarPriority);
	statusBarItem.name = 'Claude Activity';
	statusBarItem.command = `${VIEW_ID}.focus`;

	let timer: ReturnType<typeof setInterval> | undefined;
	let refreshing = false;

	const isEnabled = (): boolean =>
		vscode.workspace.getConfiguration('claudeUsage').get<boolean>('showAgentActivity') ?? true;

	const refresh = async (): Promise<void> => {
		if (refreshing) {
			return;
		}
		if (!isEnabled()) {
			// Feature off: hide the headline and stop scanning the filesystem.
			statusBarItem.hide();
			provider.update({ projects: [], conversations: [], generatedAt: Date.now() });
			return;
		}
		refreshing = true;
		try {
			const snapshot = await collectActivity();
			provider.update(snapshot);
			renderStatusBar(statusBarItem, snapshot);
		} catch {
			// transient FS errors are ignored; next tick retries
		} finally {
			refreshing = false;
		}
	};

	const refreshSeconds = (): number => {
		const value = vscode.workspace.getConfiguration('claudeUsage').get<number>('agentActivityRefreshSeconds') ?? 4;
		return Math.max(2, value);
	};

	// Fast tick only while the view is visible; a slower tick keeps the status
	// bar headline fresh when the panel is hidden.
	const restartTimer = (): void => {
		if (timer) {
			clearInterval(timer);
			timer = undefined;
		}
		if (!isEnabled()) {
			return;
		}
		const intervalMs = treeView.visible ? refreshSeconds() * 1000 : 30_000;
		timer = setInterval(() => void refresh(), intervalMs);
	};

	context.subscriptions.push(
		treeView,
		statusBarItem,
		treeView.onDidChangeVisibility(() => {
			restartTimer();
			if (treeView.visible) {
				void refresh();
			}
		}),
		treeView.onDidCollapseElement(event => provider.markCollapsed(event.element)),
		treeView.onDidExpandElement(event => provider.markExpanded(event.element)),
		vscode.commands.registerCommand(refreshCommandId, () => void refresh()),
		vscode.commands.registerCommand(toggleFilterCommandId, async () => {
			hideIdle = !hideIdle;
			provider.setHideIdle(hideIdle);
			await context.globalState.update(hideIdleStateKey, hideIdle);
			await refresh();
			void vscode.window.showInformationMessage(hideIdle ? t('Claude Activity: idle conversations hidden') : t('Claude Activity: showing all conversations'));
		}),
		vscode.commands.registerCommand(setResumeCommandId, async (node?: TreeNode) => {
			if (!node || node.kind !== 'conversation') {
				return;
			}
			const config = vscode.workspace.getConfiguration('claudeUsage');
			await config.update('resumeTaskId', node.conv.sessionId, vscode.ConfigurationTarget.Global);
			await config.update('autoContinueWorkingDirectory', node.conv.cwd, vscode.ConfigurationTarget.Global);
			void vscode.window.showInformationMessage(t('Auto Continue will resume: {0}', node.conv.summary));
		}),
		vscode.commands.registerCommand(openTranscriptCommandId, async (node?: TreeNode) => {
			if (!node || node.kind !== 'conversation' || !node.conv.transcriptPath) {
				return;
			}
			const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(node.conv.transcriptPath));
			await vscode.window.showTextDocument(doc, { preview: true });
		}),
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('claudeUsage.showAgentActivity') || event.affectsConfiguration('claudeUsage.agentActivityRefreshSeconds')) {
				restartTimer();
				void refresh();
			}
		}),
		{ dispose: () => timer && clearInterval(timer) },
	);

	void refresh();
	restartTimer();
}
