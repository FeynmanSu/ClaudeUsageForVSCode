/**
 * Normalizes the claude.ai usage response into one shape the status bar can render.
 *
 * GET /api/organizations/{org}/usage has carried two formats side by side since mid-2026:
 *  - legacy top-level windows: five_hour, seven_day, seven_day_{opus,sonnet,cowork,...}
 *    as { utilization: 0-100 | null, resets_at: ISO | null }
 *  - limits[]: rows of { kind, group, percent, resets_at, severity, is_active, scope }.
 *    Anthropic's own SDK documents them as the server's meters, to be rendered as sent:
 *    classify on `kind` (session, weekly_all, weekly_scoped, spend, ... — open-ended),
 *    group by `group`, colour by the server's `severity`, and `is_active` marks the
 *    headline row. An empty array means the server reported no meters.
 * Personal plans get both (limits[] mirrors five_hour/seven_day and adds per-model
 * weekly rows such as Fable that exist nowhere else). Usage-based company accounts get
 * null windows, `limits: []`, and only a money budget in `extra_usage` / `spend`.
 *
 * Money is in minor units of the currency (cents for USD). `extra_usage` and `spend`
 * describe the same usage-credit budget, so they are merged into one `UsageCredits`.
 * Every field is treated as optional; unknown keys and kinds never break parsing.
 */

import { msg, t } from './i18n';

export type Severity = 'normal' | 'warning' | 'critical';

export interface UsageMeter {
	/** Stable identity, e.g. `session`, `weekly_scoped:Fable`, `legacy:seven_day_sonnet`. */
	key: string;
	kind: string;
	group: string;
	/** Short display name: the model / surface for scoped rows, a description otherwise. */
	label: string;
	/** 0-100; may exceed 100 once over. */
	percent: number;
	resetsAt?: string;
	/** The server's grading, when it sent one. */
	severity?: Severity;
	/** The server's headline pick. */
	isActive: boolean;
	/** The model or surface a scoped row applies to. */
	scopeName?: string;
	source: 'limits' | 'legacy';
}

/** on: credits cover sends · exhausted: configured but used up or capped · off: not in use. */
export type CreditsState = 'on' | 'exhausted' | 'off';

export interface UsageCredits {
	state: CreditsState;
	usedMinor?: number;
	/** null = no cap; undefined = not reported. */
	limitMinor?: number | null;
	currency: string;
	/** Digits after the decimal point for this currency (2 for cents). */
	decimals: number;
	/** 0-100+; only meaningful with a cap. */
	percent?: number;
	severity?: Severity;
	disabledReason?: string;
	userDisabled: boolean;
}

/** A dollar-denominated one-time credit (e.g. cinder_cove, wattle_ember); resets_at is its expiry. */
export interface OneTimeCredit {
	key: string;
	label: string;
	percent?: number;
	usedDollars?: number;
	limitDollars?: number;
	expiresAt?: string;
	/** The server's reason the credit cannot be used right now. */
	locked?: string;
}

export interface UsageShare {
	label: string;
	percent: number;
}

export interface UsageSnapshot {
	/** The 5-hour window. */
	session?: UsageMeter;
	/** The weekly all-models window. */
	weekly?: UsageMeter;
	/** Per-model / per-surface weekly windows. */
	scoped: UsageMeter[];
	/** Spend-cap rows (kind `spend`), grouped by period. */
	spend: UsageMeter[];
	/** Rows of kinds this version does not know, shown generically. */
	other: UsageMeter[];
	headline?: UsageMeter;
	credits?: UsageCredits;
	oneTimeCredits: OneTimeCredit[];
	/** Each surface's share of this week's usage (seven_day_breakdown). */
	weeklyBreakdown: UsageShare[];
}

// --- primitives -------------------------------------------------------------

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function num(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function str(value: unknown): string | undefined {
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function toSeverity(value: unknown): Severity | undefined {
	const s = typeof value === 'string' ? value.toLowerCase() : undefined;
	return s === 'normal' || s === 'warning' || s === 'critical' ? s : undefined;
}

// --- labels -----------------------------------------------------------------

/** Legacy per-model / per-surface weekly keys and their display names. */
const LEGACY_SCOPED_LABELS: Record<string, string> = {
	seven_day_opus: 'Opus',
	seven_day_sonnet: 'Sonnet',
	seven_day_overage_included: 'Fable',
	seven_day_cowork: 'Cowork',
	seven_day_omelette: 'Claude Design',
	seven_day_oauth_apps: msg('OAuth apps'),
	seven_day_routines: 'Routines',
};

/**
 * Codename credit windows whose meaning is known (the window's own `label` wins).
 * These count even without a dollar cap; any other window needs a positive
 * `limit_dollars` and is shown under its own key.
 */
const CREDIT_LABELS: Record<string, string> = {
	cinder_cove: msg('Claude Code and Cowork credit'),
	wattle_ember: msg('Credit'),
};

function spendLabel(group: string): string {
	switch (group) {
		case 'daily':
			return t('Daily spend limit');
		case 'weekly':
			return t('Weekly spend limit');
		case 'monthly':
			return t('Monthly spend limit');
		default:
			return t('Spend limit ({0})', group);
	}
}

function rowLabel(kind: string, group: string, scopeName: string | undefined): string {
	switch (kind) {
		case 'session':
			return scopeName ? t('5-hour ({0})', scopeName) : t('5-hour');
		case 'weekly_all':
			return scopeName ? t('Weekly ({0})', scopeName) : t('Weekly (all models)');
		case 'weekly_scoped':
			return scopeName ?? t('Weekly (scoped)');
		case 'spend':
			return spendLabel(group);
		default:
			return scopeName ? t('{0} ({1})', scopeName, kind) : kind;
	}
}

// --- parsing ----------------------------------------------------------------

/** Keys whose presence marks a body as a usage response rather than an in-band error. */
const USAGE_KEYS = ['five_hour', 'seven_day', 'limits', 'extra_usage', 'spend', 'seven_day_opus', 'seven_day_sonnet', 'cinder_cove', 'wattle_ember'];

/** A 200 response can still be an error envelope (e.g. `{"error":{"type":"rate_limit_error"}}`). */
export function isUsageBody(body: unknown): boolean {
	return isObject(body) && USAGE_KEYS.some(key => key in body);
}

/** Error text from an in-band error envelope, if the body is one. */
export function inBandError(body: unknown): string | undefined {
	if (!isObject(body) || !isObject(body.error)) {
		return undefined;
	}
	return str(body.error.message) ?? str(body.error.type) ?? 'unknown error';
}

function limitRow(row: Json): UsageMeter | undefined {
	const percent = num(row.percent);
	if (percent === undefined) {
		return undefined;
	}
	const kind = str(row.kind) ?? 'unknown';
	const group = str(row.group) ?? kind;
	const scope = isObject(row.scope) ? row.scope : undefined;
	const scopeName = (isObject(scope?.model) ? str(scope.model.display_name) : undefined)
		?? (isObject(scope?.surface) ? str(scope.surface.display_name) : undefined);
	return {
		key: scopeName ? `${kind}:${scopeName}` : kind === group ? kind : `${kind}:${group}`,
		kind,
		group,
		label: rowLabel(kind, group, scopeName),
		percent,
		resetsAt: str(row.resets_at),
		severity: toSeverity(row.severity),
		isActive: row.is_active === true,
		scopeName,
		source: 'limits',
	};
}

function legacyMeter(window: unknown, key: string, kind: string, group: string, label: string): UsageMeter | undefined {
	if (!isObject(window)) {
		return undefined;
	}
	const percent = num(window.utilization);
	if (percent === undefined) {
		return undefined;
	}
	return { key: `legacy:${key}`, kind, group, label, percent, resetsAt: str(window.resets_at), isActive: false, source: 'legacy' };
}

const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW', 'VND']);
/** disabled_reason values meaning credits are set up but used up or capped for the period. */
const EXHAUSTED_REASONS = new Set(['out_of_credits', 'org_level_disabled_until', 'org_spend_cap_reached']);

function parseCredits(body: Json): UsageCredits | undefined {
	const extra = isObject(body.extra_usage) ? body.extra_usage : undefined;
	const spend = isObject(body.spend) ? body.spend : undefined;
	if (!extra && !spend) {
		return undefined;
	}

	const spendUsed = isObject(spend?.used) ? spend.used : undefined;
	const spendLimit = isObject(spend?.limit) ? spend.limit : undefined;
	const currency = (str(extra?.currency) ?? str(spendUsed?.currency) ?? str(spendLimit?.currency) ?? 'USD').toUpperCase();
	const decimals = num(extra?.decimal_places) ?? num(spendUsed?.exponent) ?? (ZERO_DECIMAL_CURRENCIES.has(currency) ? 0 : 2);
	const usedMinor = num(extra?.used_credits) ?? num(spendUsed?.amount_minor);

	// A null cap means "no cap"; an absent one means the body did not say.
	let limitMinor: number | null | undefined;
	if (extra && 'monthly_limit' in extra) {
		limitMinor = num(extra.monthly_limit) ?? null;
	} else if (spend && 'limit' in spend) {
		limitMinor = num(spendLimit?.amount_minor) ?? null;
	}

	const enabled = typeof extra?.is_enabled === 'boolean' ? extra.is_enabled : spend?.enabled === true;
	const disabledReason = str(extra?.disabled_reason) ?? str(spend?.disabled_reason);
	// org_level_disabled_until with spend_limit_reached === false is a timed disable, not a reached cap.
	const timedDisable = disabledReason === 'org_level_disabled_until' && extra?.spend_limit_reached === false;
	// The cap can also be flagged without a reason, or only visible in the amounts.
	const capReached = extra?.spend_limit_reached === true
		|| (typeof limitMinor === 'number' && limitMinor > 0 && (usedMinor ?? 0) >= limitMinor);
	const exhausted = !enabled && !timedDisable
		&& ((disabledReason !== undefined && EXHAUSTED_REASONS.has(disabledReason)) || capReached);

	let percent: number | undefined;
	if (typeof limitMinor === 'number') {
		percent = num(extra?.utilization) ?? num(spend?.percent)
			?? (limitMinor > 0 ? ((usedMinor ?? 0) / limitMinor) * 100 : 100);
	}

	return {
		state: enabled ? 'on' : exhausted ? 'exhausted' : 'off',
		usedMinor,
		limitMinor,
		currency,
		decimals,
		percent,
		severity: toSeverity(spend?.severity),
		disabledReason,
		userDisabled: extra?.user_disabled === true,
	};
}

function parseOneTimeCredits(body: Json, now: number): OneTimeCredit[] {
	const credits: OneTimeCredit[] = [];
	for (const [key, value] of Object.entries(body)) {
		// Plan windows also carry limit_dollars (always null); only codename credit windows have amounts.
		if (!isObject(value) || key === 'five_hour' || key.startsWith('seven_day')) {
			continue;
		}
		const cap = num(value.limit_dollars);
		const limitDollars = cap !== undefined && cap > 0 ? cap : undefined;
		const percent = num(value.utilization);
		if (limitDollars === undefined && !(key in CREDIT_LABELS && percent !== undefined)) {
			continue;
		}
		// resets_at is a credit's expiry; an expired credit is no longer usable.
		const expiresAt = str(value.resets_at);
		if (expiresAt && Date.parse(expiresAt) <= now) {
			continue;
		}
		credits.push({
			key,
			label: str(value.label) ?? (key in CREDIT_LABELS ? t(CREDIT_LABELS[key]) : t('Credit ({0})', key)),
			percent,
			usedDollars: num(value.used_dollars),
			limitDollars,
			expiresAt,
			locked: str(value.locked_reason),
		});
	}
	return credits;
}

function parseBreakdown(body: Json): UsageShare[] {
	const breakdown = isObject(body.seven_day_breakdown) ? body.seven_day_breakdown : undefined;
	if (!breakdown || !Array.isArray(breakdown.rows)) {
		return [];
	}
	const shares: UsageShare[] = [];
	for (const row of breakdown.rows) {
		const percent = isObject(row) ? num(row.percent) : undefined;
		const label = isObject(row) ? str(row.display_name) ?? str(row.key) : undefined;
		if (percent !== undefined && label) {
			shares.push({ label, percent });
		}
	}
	return shares;
}

/** Labels naming the same model family, e.g. "Fable" and "Fable 5.1", or "Design" and "Claude Design". */
function sameFamily(a: string, b: string): boolean {
	const wordsA = a.toLowerCase().split(/\s+/).filter(Boolean);
	const wordsB = b.toLowerCase().split(/\s+/).filter(Boolean);
	return wordsA.every(word => wordsB.includes(word)) || wordsB.every(word => wordsA.includes(word));
}

/** The same window as the all-models week (Pro and Enterprise report Sonnet that way); listing it again only repeats it. */
function repeatsWeekly(window: unknown, weekly: unknown): boolean {
	return isObject(window) && isObject(weekly)
		&& num(window.utilization) === num(weekly.utilization)
		&& str(window.resets_at) === str(weekly.resets_at);
}

export function normalizeUsage(body: unknown, now = Date.now()): UsageSnapshot {
	const snapshot: UsageSnapshot = { scoped: [], spend: [], other: [], oneTimeCredits: [], weeklyBreakdown: [] };
	if (!isObject(body)) {
		return snapshot;
	}

	// limits[] first: it carries the server's severity and headline pick, in the server's order.
	const rows = Array.isArray(body.limits) ? body.limits : [];
	for (const raw of rows) {
		const meter = isObject(raw) ? limitRow(raw) : undefined;
		if (!meter) {
			continue;
		}
		// The 5-hour and weekly meters are the account-wide rows; a scoped variant is listed with the others.
		if (meter.kind === 'session' && !meter.scopeName && !snapshot.session) {
			snapshot.session = meter;
		} else if (meter.kind === 'weekly_all' && !meter.scopeName && !snapshot.weekly) {
			snapshot.weekly = meter;
		} else if (meter.kind === 'weekly_scoped') {
			snapshot.scoped.push(meter);
		} else if (meter.kind === 'spend') {
			snapshot.spend.push(meter);
		} else {
			snapshot.other.push(meter);
		}
		if (meter.isActive && !snapshot.headline) {
			snapshot.headline = meter;
		}
	}

	// Legacy windows fill whatever limits[] did not cover.
	snapshot.session ??= legacyMeter(body.five_hour, 'five_hour', 'session', 'session', t('5-hour'));
	snapshot.weekly ??= legacyMeter(body.seven_day, 'seven_day', 'weekly_all', 'weekly', t('Weekly (all models)'));
	for (const [key, value] of Object.entries(body)) {
		// Only real windows (with a numeric utilization) count: seven_day_breakdown shares the prefix but is not one.
		if (!key.startsWith('seven_day_') || (key === 'seven_day_sonnet' && repeatsWeekly(value, body.seven_day))) {
			continue;
		}
		const label = key in LEGACY_SCOPED_LABELS ? t(LEGACY_SCOPED_LABELS[key]) : key.slice('seven_day_'.length);
		const meter = legacyMeter(value, key, 'weekly_scoped', 'weekly', label);
		if (meter && !snapshot.scoped.some(existing => sameFamily(existing.label, label))) {
			snapshot.scoped.push(meter);
		}
	}

	snapshot.credits = parseCredits(body);
	snapshot.oneTimeCredits = parseOneTimeCredits(body, now);
	snapshot.weeklyBreakdown = parseBreakdown(body);
	return snapshot;
}

/**
 * Whether a response carries real data. Used to pick the right organization: a
 * Team member's personal org answers with empty meters while the Team org holds
 * the plan's usage.
 */
export function hasUsageData(snapshot: UsageSnapshot): boolean {
	const meters = [snapshot.session, snapshot.weekly, ...snapshot.scoped, ...snapshot.spend, ...snapshot.other];
	if (meters.some(meter => meter && (meter.percent > 0 || meter.resetsAt))) {
		return true;
	}
	const credits = snapshot.credits;
	if (credits && (credits.state !== 'off' || (credits.usedMinor ?? 0) > 0)) {
		return true;
	}
	return snapshot.oneTimeCredits.some(credit => !credit.locked);
}

/**
 * Whether the response has a live 5-hour or weekly window — the plan limits the
 * status bar is built around. Org selection prefers such an org over one that
 * only reports a money budget, as the extension always has.
 */
export function hasWindowData(snapshot: UsageSnapshot): boolean {
	return [snapshot.session, snapshot.weekly].some(meter => meter !== undefined && (meter.percent > 0 || meter.resetsAt !== undefined));
}

/** Credits that are off but were set up (a cap, spend, a reason, or switched off by the user) — still worth showing. */
export function creditsConfigured(credits: UsageCredits): boolean {
	return credits.state !== 'off'
		|| credits.userDisabled
		|| credits.disabledReason !== undefined
		|| typeof credits.limitMinor === 'number'
		|| (credits.usedMinor ?? 0) > 0;
}

// --- presentation helpers (pure) --------------------------------------------

const CURRENCY_SYMBOLS: Record<string, string> = {
	USD: '$', EUR: '€', GBP: '£', JPY: '¥', BRL: 'R$', CAD: 'CA$', AUD: 'A$', NZD: 'NZ$', SGD: 'S$',
};

/** Format minor units as money, dropping a zero fraction ("$500", "$46.31", "TWD 120"). */
export function formatMoney(minor: number, currency: string, decimals: number): string {
	const code = currency.toUpperCase();
	const symbol = CURRENCY_SYMBOLS[code] ?? `${code} `;
	const value = minor / 10 ** decimals;
	const digits = Number.isInteger(value) ? 0 : decimals;
	return `${symbol}${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** Format whole dollars (the *_dollars fields of credit windows). */
export function formatDollars(dollars: number): string {
	return formatMoney(Math.round(dollars * 100), 'USD', 2);
}

const DISABLED_REASON_TEXT: Record<string, string> = {
	out_of_credits: msg('Credits used up'),
	org_level_disabled_until: msg('Spend limit for this period reached'),
	org_spend_cap_reached: msg('Organization spend cap reached'),
	org_level_disabled: msg('Disabled by the organization'),
	org_service_level_disabled: msg('The organization disabled this service'),
	member_level_disabled: msg('An admin disabled it for you'),
	seat_tier_level_disabled: msg('Your seat does not include usage credits'),
	seat_tier_zero_credit_limit: msg('Your seat does not include usage credits'),
	member_zero_credit_limit: msg('Your credit limit is 0'),
	group_zero_credit_limit: msg('The credit limit of your group is 0'),
	overage_not_provisioned: msg('Your plan does not provide usage credits'),
	no_limits_configured: msg('No credit limit set up yet'),
};

/** An off state never means a reached cap: org_level_disabled_until only lands there as a timed disable. */
const OFF_REASON_TEXT: Record<string, string> = {
	org_level_disabled_until: msg('Paused by the organization'),
};

/** The words for a disabled_reason code, when the table knows it. */
function reasonText(reason: string, table: Record<string, string>): string | undefined {
	return reason in table ? t(table[reason]) : undefined;
}

/** One line describing the usage-credit budget, e.g. "$46.31 / $500 (9%)", or its state and reason when it is off or used up. */
export function describeCredits(credits: UsageCredits): string {
	if (credits.state === 'off') {
		if (credits.userDisabled) {
			return t('Off (you switched it off)');
		}
		const reason = credits.disabledReason;
		return reason
			? t('Not enabled ({0})', reasonText(reason, OFF_REASON_TEXT) ?? reasonText(reason, DISABLED_REASON_TEXT) ?? reason)
			: t('Not enabled');
	}

	const used = credits.usedMinor !== undefined ? formatMoney(credits.usedMinor, credits.currency, credits.decimals) : undefined;
	let amount: string | undefined;
	if (typeof credits.limitMinor === 'number') {
		const limit = formatMoney(credits.limitMinor, credits.currency, credits.decimals);
		amount = credits.percent !== undefined
			? t('{0} / {1} ({2}%)', used ?? '?', limit, Math.floor(credits.percent))
			: `${used ?? '?'} / ${limit}`;
	} else if (used !== undefined) {
		// "No cap" only describes credits that are still flowing; next to a used-up budget it would contradict it.
		amount = credits.limitMinor === null && credits.state === 'on' ? t('Spent {0} (no limit)', used) : t('Spent {0}', used);
	}

	if (credits.state === 'exhausted') {
		const reason = credits.disabledReason
			? reasonText(credits.disabledReason, DISABLED_REASON_TEXT) ?? credits.disabledReason
			: t('Spend limit reached');
		return amount ? `${reason} · ${amount}` : reason;
	}
	return amount ?? t('Enabled');
}
