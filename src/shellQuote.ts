/**
 * Quoting for the command line Auto Continue sends to the integrated terminal.
 * The values come from user settings, so each one is quoted for the shell that
 * will read it: nothing in a prompt or path may be expanded or run by that shell.
 */

/** The shell families whose quoting rules differ. */
export type ShellKind = 'powershell' | 'cmd' | 'posix';

/**
 * The shell family of a terminal shell path (VS Code's `env.shell`). Without a
 * path, assume the platform's VS Code default: PowerShell on Windows.
 */
export function shellKindOf(shellPath: string | undefined, platform: NodeJS.Platform): ShellKind {
	const name = (shellPath ?? '').split(/[\\/]/).pop()?.toLowerCase() ?? '';
	if (/^(powershell|pwsh)(\.exe)?$/.test(name)) {
		return 'powershell';
	}
	if (/^cmd(\.exe)?$/.test(name)) {
		return 'cmd';
	}
	if (name) {
		return 'posix';
	}
	return platform === 'win32' ? 'powershell' : 'posix';
}

/**
 * Quote one argument so the shell passes it through literally. PowerShell and
 * POSIX single quotes expand nothing inside ($, backticks); cmd only has double quotes.
 */
export function quoteArg(value: string, shell: ShellKind): string {
	switch (shell) {
		case 'powershell':
			return `'${value.replace(/'/g, `''`)}'`;
		case 'cmd':
			return `"${value.replace(/"/g, '""')}"`;
		default:
			return `'${value.replace(/'/g, `'\\''`)}'`;
	}
}

/**
 * Quote the executable only when it needs it (e.g. a path with spaces), so a
 * plain `claude` or `~/bin/claude` still resolves as usual. PowerShell runs a
 * quoted path only through its call operator `&`.
 */
export function quoteCommand(command: string, shell: ShellKind): string {
	if (/^[\w.:\\/~+-]+$/.test(command)) {
		return command;
	}

	const quoted = quoteArg(command, shell);
	return shell === 'powershell' ? `& ${quoted}` : quoted;
}
