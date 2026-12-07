import * as assert from 'assert';

import { quoteArg, quoteCommand, shellKindOf } from '../shellQuote';

suite('shellQuote', () => {
	test('shellKindOf recognises each shell family', () => {
		assert.strictEqual(shellKindOf('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'win32'), 'powershell');
		assert.strictEqual(shellKindOf('C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'win32'), 'powershell');
		assert.strictEqual(shellKindOf('/usr/local/bin/pwsh', 'darwin'), 'powershell');
		assert.strictEqual(shellKindOf('C:\\Windows\\System32\\cmd.exe', 'win32'), 'cmd');
		assert.strictEqual(shellKindOf('C:\\Program Files\\Git\\bin\\bash.exe', 'win32'), 'posix');
		assert.strictEqual(shellKindOf('/bin/zsh', 'darwin'), 'posix');
	});

	test('shellKindOf falls back to the platform default', () => {
		assert.strictEqual(shellKindOf('', 'win32'), 'powershell');
		assert.strictEqual(shellKindOf(undefined, 'linux'), 'posix');
	});

	test('PowerShell arguments are literal single-quoted strings', () => {
		assert.strictEqual(quoteArg('continue', 'powershell'), `'continue'`);
		assert.strictEqual(quoteArg(`it's $(calc) \`n`, 'powershell'), `'it''s $(calc) \`n'`);
	});

	test('POSIX arguments are single-quoted with embedded quotes escaped', () => {
		assert.strictEqual(quoteArg(`it's $(id)`, 'posix'), `'it'\\''s $(id)'`);
	});

	test('cmd arguments are double-quoted', () => {
		assert.strictEqual(quoteArg('say "hi"', 'cmd'), `"say ""hi"""`);
	});

	test('plain commands and paths stay unquoted', () => {
		assert.strictEqual(quoteCommand('claude', 'powershell'), 'claude');
		assert.strictEqual(quoteCommand('C:\\Users\\me\\.local\\bin\\claude.exe', 'powershell'), 'C:\\Users\\me\\.local\\bin\\claude.exe');
		assert.strictEqual(quoteCommand('~/.local/bin/claude', 'posix'), '~/.local/bin/claude');
	});

	test('a command with spaces or shell syntax is quoted, through & in PowerShell', () => {
		assert.strictEqual(quoteCommand('C:\\Program Files\\claude\\claude.exe', 'powershell'), `& 'C:\\Program Files\\claude\\claude.exe'`);
		assert.strictEqual(quoteCommand('/opt/my tools/claude', 'posix'), `'/opt/my tools/claude'`);
		assert.strictEqual(quoteCommand('claude; rm -rf ~', 'posix'), `'claude; rm -rf ~'`);
	});
});
