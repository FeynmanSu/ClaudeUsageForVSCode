/**
 * What a failed claude.ai API request said, classified so the status bar can say
 * what to do about it.
 *
 * The API answers errors with a JSON envelope. A missing, expired or signed-out
 * sessionKey gets HTTP 403 with this body (checked against the live API 2026-11-16):
 *   {"type":"error","error":{"type":"permission_error","message":"Invalid authorization",
 *    "details":{"error_code":"account_session_invalid","error_visibility":"user_facing"}},
 *    "request_id":"req_…"}
 * Cloudflare sits in front of claude.ai. When it stops a request itself, it answers
 * with an HTML page instead, plus `cf-mitigated: challenge` for a bot challenge.
 */

import { msg, t } from './i18n';

/**
 * - session: the login was not accepted; a new sessionKey fixes it.
 * - cloudflare: stopped by Cloudflare before reaching claude.ai; not a key problem.
 * - forbidden: the login was accepted but has no access (another org, an IP allowlist, ...).
 */
export type ApiFailureKind = 'session' | 'cloudflare' | 'forbidden' | 'not_found' | 'rate_limited' | 'server' | 'other';

export interface ApiFailure {
	status: number;
	kind: ApiFailureKind;
	/** `error.type`, e.g. `permission_error`. */
	errorType?: string;
	/** `error.details.error_code`, e.g. `account_session_invalid`. */
	errorCode?: string;
	/** `error.message` as the server wrote it. */
	message?: string;
	/** The server's request id, for a support ticket. */
	requestId?: string;
}

/** The two requests the extension makes. */
export type ClaudeRequest = 'organizations' | 'usage';

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A server-written string, capped so a long one cannot flood a tooltip. */
function str(value: unknown): string | undefined {
	return typeof value === 'string' && value.length > 0 ? value.slice(0, 200) : undefined;
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** error_code values that mean the session itself was rejected. */
const SESSION_CODES = new Set(['account_session_invalid']);

/** Cloudflare's own challenge or block page, not a claude.ai answer. */
function isCloudflarePage(text: string): boolean {
	return /<html|<!doctype/i.test(text)
		&& /cloudflare|challenge-platform|cf-chl|just a moment|attention required/i.test(text);
}

function failureKind(failure: ApiFailure, fromCloudflare: boolean): ApiFailureKind {
	const { status, errorType, errorCode } = failure;
	if (fromCloudflare) {
		return 'cloudflare';
	}
	if (status === 401 || errorType === 'authentication_error' || (errorCode !== undefined && SESSION_CODES.has(errorCode))) {
		return 'session';
	}
	if (status === 429 || errorType === 'rate_limit_error') {
		return 'rate_limited';
	}
	if (status === 403 || errorType === 'permission_error') {
		return 'forbidden';
	}
	if (status === 404 || errorType === 'not_found_error') {
		return 'not_found';
	}
	if (status >= 500 || errorType === 'overloaded_error' || errorType === 'api_error') {
		return 'server';
	}
	return 'other';
}

/**
 * Read a non-2xx response: the error envelope's fields, or Cloudflare's page.
 * Pass the `cf-mitigated` response header as `cfMitigated`.
 */
export function classifyApiFailure(status: number, bodyText: string, cfMitigated?: string | null): ApiFailure {
	const body = parseJson(bodyText);
	const error = isObject(body) ? body.error : undefined;
	const details = isObject(error) && isObject(error.details) ? error.details : undefined;
	const failure: ApiFailure = {
		status,
		kind: 'other',
		errorType: isObject(error) ? str(error.type) : undefined,
		errorCode: str(details?.error_code),
		// Besides the envelope, accept `{"error": "..."}` and `{"detail": "..."}` as well.
		message: isObject(error) ? str(error.message) : str(error) ?? (isObject(body) ? str(body.detail) ?? str(body.message) : undefined),
		requestId: isObject(body) ? str(body.request_id) : undefined,
	};
	failure.kind = failureKind(failure, Boolean(cfMitigated) || (body === undefined && isCloudflarePage(bodyText)));
	return failure;
}

/**
 * Whether a new sessionKey is the fix. The organization list needs nothing
 * but a valid login, so a 403 there with no more specific code counts as well.
 */
export function needsNewSessionKey(failure: ApiFailure, request: ClaudeRequest): boolean {
	return failure.kind === 'session'
		|| (request === 'organizations' && failure.kind === 'forbidden' && failure.errorCode === undefined);
}

/** Known error codes in words. */
const CODE_TEXT: Record<string, string> = {
	account_session_invalid: msg('the session key is invalid, expired or signed out'),
	organization_not_visible: msg('the signed-in account cannot see this organization'),
	ip_not_in_allowed_range: msg('your IP address is outside the range the organization allows'),
};

/**
 * One line with everything the server said, e.g.
 * "403 · permission_error · account_session_invalid (<explanation>) · Invalid authorization",
 * where a known error code gets its explanation from CODE_TEXT.
 */
export function formatApiFailure(failure: ApiFailure): string {
	const parts = [String(failure.status)];
	if (failure.kind === 'cloudflare') {
		parts.push(t('blocked by Cloudflare (not an answer from claude.ai)'));
	}
	if (failure.errorType) {
		parts.push(failure.errorType);
	}
	if (failure.errorCode) {
		const words = CODE_TEXT[failure.errorCode];
		parts.push(words ? t('{0} ({1})', failure.errorCode, t(words)) : failure.errorCode);
	}
	if (failure.message) {
		parts.push(failure.message);
	}
	return parts.join(' · ');
}

/** A non-2xx answer from claude.ai, carrying what the server said. */
export class ClaudeApiError extends Error {
	readonly request: ClaudeRequest;
	readonly failure: ApiFailure;
	/** True when the fix is a new sessionKey: the status bar then asks for one. */
	readonly sessionRejected: boolean;

	constructor(request: ClaudeRequest, failure: ApiFailure) {
		// The same prefixes earlier versions used, so the message still reads familiar.
		super(`${request === 'organizations' ? 'Auth failed' : 'Usage API failed'}: ${formatApiFailure(failure)}`);
		this.name = 'ClaudeApiError';
		this.request = request;
		this.failure = failure;
		this.sessionRejected = needsNewSessionKey(failure, request);
	}
}
