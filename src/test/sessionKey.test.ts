import * as assert from 'assert';

import { normalizeSessionKey, redactSessionKey, sanitizeSessionKey, sessionKeyProblem } from '../sessionKey';

suite('sessionKey', () => {
	const key = 'sk-ant-sid01-AbC_d-3fG9-hIjKlMnOAA';

	test('normalizeSessionKey keeps a bare key and strips what a paste adds around it', () => {
		assert.strictEqual(normalizeSessionKey(key), key);
		assert.strictEqual(normalizeSessionKey(`  ${key}\r\n`), key);
		assert.strictEqual(normalizeSessionKey(`"${key}"`), key);
		assert.strictEqual(normalizeSessionKey(`'${key}'`), key);
	});

	test('normalizeSessionKey takes the value out of a sessionKey= pair (else it is sent as sessionKey=sessionKey=...)', () => {
		assert.strictEqual(normalizeSessionKey(`sessionKey=${key}`), key);
		assert.strictEqual(normalizeSessionKey(`sessionKey=${key};`), key);
		assert.strictEqual(normalizeSessionKey(`sessionKey = "${key}"`), key);
	});

	test('normalizeSessionKey finds the key in a whole Cookie header, cURL command or cookie export', () => {
		assert.strictEqual(normalizeSessionKey(`Cookie: anthropic-device-id=1f2e; sessionKeyLC=1794795853; sessionKey=${key}; lastActiveOrg=4c70`), key);
		assert.strictEqual(normalizeSessionKey(`sessionKeyLC=1794795853; sessionKey=${key}`), key);
		assert.strictEqual(normalizeSessionKey(`curl 'https://claude.ai/api/organizations' -H 'cookie: sessionKey=${key}; x=1'`), key);
		assert.strictEqual(normalizeSessionKey(`curl https://claude.ai -b "sessionKey=${key}"`), key);
		assert.strictEqual(normalizeSessionKey(`{"domain":".claude.ai","name":"sessionKey","value":"${key}"}`), key);
		assert.strictEqual(normalizeSessionKey(`sessionKey: ${key}`), key);
	});

	test('normalizeSessionKey leaves a key broken by spaces for validation to flag rather than truncating it', () => {
		assert.strictEqual(normalizeSessionKey('sk-ant-sid01-AAA BBB'), 'sk-ant-sid01-AAA BBB');
		assert.strictEqual(normalizeSessionKey(''), '');
		assert.strictEqual(normalizeSessionKey('\r\n'), '');
	});

	test('sessionKeyProblem blocks values a cookie cannot carry and only warns about unusual ones', () => {
		assert.strictEqual(sessionKeyProblem(key), undefined);
		assert.strictEqual(sessionKeyProblem(''), undefined);
		assert.strictEqual(sessionKeyProblem('sk-ant-sid01-AAA BBB')?.blocking, true);
		assert.strictEqual(sessionKeyProblem('a;b')?.blocking, true);
		assert.strictEqual(sessionKeyProblem('some-other-token')?.blocking, false);
	});

	test('sanitizeSessionKey strips control characters a pasted or migrated key may carry', () => {
		assert.strictEqual(sanitizeSessionKey('  sk-ant-sid01-AAA\r\nBBB\u0000 '), 'sk-ant-sid01-AAABBB');
		assert.strictEqual(sanitizeSessionKey('sk-ant-sid01-plain'), 'sk-ant-sid01-plain');
		assert.strictEqual(sanitizeSessionKey('\r\n'), '');
	});

	test('redactSessionKey removes the key and any sessionKey= cookie value', () => {
		const key = 'sk-ant-sid01-SECRET';
		assert.strictEqual(redactSessionKey(`bad header "sessionKey=${key}"`, key), 'bad header "sessionKey=«sessionKey»"');
		assert.strictEqual(redactSessionKey('Cookie: sessionKey=other-value; Path=/', undefined), 'Cookie: sessionKey=«sessionKey»; Path=/');
		assert.strictEqual(redactSessionKey(`raw ${key} text`, key), 'raw «sessionKey» text');
		assert.strictEqual(redactSessionKey('Usage API failed: 429', key), 'Usage API failed: 429');
		assert.strictEqual(redactSessionKey('nothing to hide', ''), 'nothing to hide');
	});

	test('the header error fetch raises for a bad key does not survive redaction', () => {
		const key = 'sk-ant-sid01-FAKE\r\nX';
		let message: string | undefined;
		try {
			new Headers([['Cookie', `sessionKey=${key}`]]);
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}
		// Runtimes that accept the value raise nothing to leak; the others must be redacted.
		if (message !== undefined) {
			const redacted = redactSessionKey(message, key);
			assert.ok(!redacted.includes('sk-ant-sid01-FAKE'), redacted);
		}
	});
});
