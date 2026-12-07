/**
 * User-facing text.
 *
 * Messages are written in English. VS Code translates them with the bundles in
 * l10n/ (bundle.l10n.<locale>.json), which are keyed by the English text itself.
 * Placeholders are {0}, {1}, ... in the order of the arguments.
 *
 * The pure modules (no `vscode` import, so they stay unit-testable) call t() too;
 * the extension installs vscode.l10n.t on activation. Before that, and in plain
 * Node, t() only fills in the placeholders, which gives the English text.
 *
 * Rules that the l10n test relies on:
 *  - Pass t() a plain single-quoted string literal, never a template literal.
 *  - Text kept in a lookup table is wrapped in msg('...') where it is defined and
 *    translated with t(value) where it is used.
 */

export type Translate = (message: string, ...args: Array<string | number | boolean>) => string;

function fillPlaceholders(message: string, ...args: Array<string | number | boolean>): string {
	return message.replace(/\{(\d+)\}/g, (match, index: string) => {
		const i = Number(index);
		return i < args.length ? String(args[i]) : match;
	});
}

let translate: Translate = fillPlaceholders;

/** Install the translator; the extension passes vscode.l10n.t. */
export function setTranslator(translator: Translate): void {
	translate = translator;
}

/** Translate a message and fill in its {0}, {1}, ... placeholders. */
export function t(message: string, ...args: Array<string | number | boolean>): string {
	return translate(message, ...args);
}

/** Mark text in a lookup table for translation; translate it with t() where it is shown. */
export function msg(message: string): string {
	return message;
}
