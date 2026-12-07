import * as assert from 'assert';

import { ClaudeApiError, classifyApiFailure, formatApiFailure, needsNewSessionKey } from '../apiError';

/** The shape of the live API's answer to a missing or invalid sessionKey (GET /api/organizations); the request id is made up. */
const sessionInvalid403 = JSON.stringify({
	type: 'error',
	error: {
		type: 'permission_error',
		message: 'Invalid authorization',
		details: { error_visibility: 'user_facing', error_code: 'account_session_invalid' },
	},
	request_id: 'req_011CExampleRequestId00000',
});

const challengePage = '<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title></head>'
	+ '<body><script src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1"></script></body></html>';

suite('apiError', () => {
	test('the live 403 for an invalid sessionKey is a rejected session', () => {
		const failure = classifyApiFailure(403, sessionInvalid403, null);
		assert.deepStrictEqual(failure, {
			status: 403,
			kind: 'session',
			errorType: 'permission_error',
			errorCode: 'account_session_invalid',
			message: 'Invalid authorization',
			requestId: 'req_011CExampleRequestId00000',
		});
		assert.ok(needsNewSessionKey(failure, 'organizations'));
		assert.ok(needsNewSessionKey(failure, 'usage'));
	});

	test('401 and authentication_error are rejected sessions too', () => {
		assert.strictEqual(classifyApiFailure(401, '', null).kind, 'session');
		assert.strictEqual(classifyApiFailure(400, JSON.stringify({ error: { type: 'authentication_error', message: 'x' } })).kind, 'session');
	});

	test('a Cloudflare page is never mistaken for a rejected key', () => {
		const byHeader = classifyApiFailure(403, challengePage, 'challenge');
		assert.strictEqual(byHeader.kind, 'cloudflare');
		assert.ok(!needsNewSessionKey(byHeader, 'organizations'));
		assert.strictEqual(classifyApiFailure(403, challengePage, null).kind, 'cloudflare');
		const blockPage = '<html><head><title>Attention Required! | Cloudflare</title></head><body>Sorry, you have been blocked</body></html>';
		assert.strictEqual(classifyApiFailure(403, blockPage).kind, 'cloudflare');
		// The header wins even over a JSON body.
		assert.strictEqual(classifyApiFailure(403, sessionInvalid403, 'challenge').kind, 'cloudflare');
	});

	test('a 403 with another code is a missing permission, not a bad key', () => {
		const body = JSON.stringify({ type: 'error', error: { type: 'permission_error', message: 'Not visible', details: { error_code: 'organization_not_visible' } } });
		const failure = classifyApiFailure(403, body);
		assert.strictEqual(failure.kind, 'forbidden');
		assert.ok(!needsNewSessionKey(failure, 'usage'));
		assert.ok(!needsNewSessionKey(failure, 'organizations'));
	});

	test('a bare 403 on the organization list means the login, on the usage call it does not', () => {
		const failure = classifyApiFailure(403, 'Forbidden');
		assert.strictEqual(failure.kind, 'forbidden');
		assert.ok(needsNewSessionKey(failure, 'organizations'));
		assert.ok(!needsNewSessionKey(failure, 'usage'));
	});

	test('rate limits, server errors and missing endpoints', () => {
		assert.strictEqual(classifyApiFailure(429, '').kind, 'rate_limited');
		assert.strictEqual(classifyApiFailure(400, JSON.stringify({ error: { type: 'rate_limit_error' } })).kind, 'rate_limited');
		assert.strictEqual(classifyApiFailure(529, JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })).kind, 'server');
		assert.strictEqual(classifyApiFailure(500, 'oops').kind, 'server');
		assert.strictEqual(classifyApiFailure(404, '').kind, 'not_found');
		assert.strictEqual(classifyApiFailure(418, '').kind, 'other');
	});

	test('other error shapes still give a message', () => {
		assert.strictEqual(classifyApiFailure(400, JSON.stringify({ error: 'Bad cookie' })).message, 'Bad cookie');
		assert.strictEqual(classifyApiFailure(400, JSON.stringify({ detail: 'Not allowed' })).message, 'Not allowed');
		assert.strictEqual(classifyApiFailure(500, 'not json').message, undefined);
		assert.strictEqual(classifyApiFailure(400, JSON.stringify({ error: { message: 'x'.repeat(500) } })).message?.length, 200);
	});

	test('formatApiFailure says everything the server did, with known codes in words', () => {
		assert.strictEqual(
			formatApiFailure(classifyApiFailure(403, sessionInvalid403)),
			'403 · permission_error · account_session_invalid (the session key is invalid, expired or signed out) · Invalid authorization'
		);
		assert.strictEqual(formatApiFailure(classifyApiFailure(403, challengePage, 'challenge')), '403 · blocked by Cloudflare (not an answer from claude.ai)');
		assert.strictEqual(formatApiFailure(classifyApiFailure(502, '')), '502');
	});

	test('ClaudeApiError keeps the familiar prefixes and decides whether a new key is needed', () => {
		const rejected = new ClaudeApiError('organizations', classifyApiFailure(403, sessionInvalid403));
		assert.ok(rejected instanceof Error);
		assert.ok(rejected.sessionRejected);
		assert.ok(rejected.message.startsWith('Auth failed: 403 · permission_error · account_session_invalid'));

		const throttled = new ClaudeApiError('usage', classifyApiFailure(429, ''));
		assert.ok(!throttled.sessionRejected);
		assert.strictEqual(throttled.message, 'Usage API failed: 429');
	});
});
