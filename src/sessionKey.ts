/**
 * The sessionKey is a full claude.ai login, so it must never reach anything a
 * user might copy out of the editor: tooltips, the raw-response view, logs.
 */

import { t } from './i18n';

/**
 * Control characters (CR, LF, NUL, ...) are never part of a cookie value, yet a
 * pasted or stored key can carry them — and fetch then rejects the header with
 * an error message that quotes the whole `sessionKey=<key>` value.
 */
export function sanitizeSessionKey(value: string): string {
	return value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

/**
 * The bare cookie value from whatever was pasted: the value itself, quoted or
 * not, a `sessionKey=<value>` pair, or a whole Cookie header, cURL command or
 * cookie export containing one. The pair matters most. Sent as it is,
 * `sessionKey=<value>` becomes the cookie `sessionKey=sessionKey=<value>`, which
 * claude.ai rejects with 403 account_session_invalid.
 */
export function normalizeSessionKey(value: string): string {
	const text = sanitizeSessionKey(value);
	// The pair wherever it sits, but not a longer cookie name such as sessionKeyLC.
	const pair = /(?:^|[^A-Za-z0-9_-])sessionKey\s*=\s*["']?([^\s;,"']+)/i.exec(text);
	if (pair) {
		return pair[1];
	}

	const unquoted = text.replace(/^(["'])(.*)\1$/s, '$2').trim();
	// Structured or labelled text (a JSON cookie export, "sessionKey: <value>"): take the key by its shape.
	// Text that is only broken by spaces is left alone, so validation flags it instead of truncating it.
	if (/[;,"'{}]|sessionKey/i.test(unquoted)) {
		const token = /sk-ant-[A-Za-z0-9_-]+/.exec(unquoted);
		if (token) {
			return token[0];
		}
	}
	return unquoted;
}

export interface SessionKeyProblem {
	message: string;
	/** True when the value cannot be sent as a cookie at all; false for a value that only looks unusual. */
	blocking: boolean;
}

/** What is wrong with a normalized key, if anything. Empty is fine, because it clears the key. */
export function sessionKeyProblem(key: string): SessionKeyProblem | undefined {
	if (!key) {
		return undefined;
	}
	// RFC 6265 cookie-octet: no whitespace, DQUOTE, comma, semicolon or backslash.
	if (/[\s;,"\\]/.test(key)) {
		return { message: t('A session key cannot contain spaces, semicolons, commas, quotes or backslashes: paste only the sessionKey value'), blocking: true };
	}
	if (!key.startsWith('sk-ant-')) {
		return { message: t('This does not look like a claude.ai session key (they usually start with sk-ant-sid). You can still save it.'), blocking: false };
	}
	return undefined;
}

const REDACTED = '«sessionKey»';

/** Remove the key — and any `sessionKey=` cookie value — from text meant for display. */
export function redactSessionKey(text: string, sessionKey: string | undefined): string {
	const withoutKey = sessionKey ? text.split(sessionKey).join(REDACTED) : text;
	return withoutKey.replace(/sessionKey=[^\s"';,]+/g, `sessionKey=${REDACTED}`);
}
