import * as fs from 'node:fs';

/**
 * Incremental reader for append-only JSONL transcripts.
 *
 * Transcripts can reach hundreds of MB, so a cursor remembers the byte offset
 * already consumed plus any trailing partial line, and each poll parses only
 * the newly appended bytes. Bytes are processed chunk by chunk as the stream
 * delivers them — the unread tail is never buffered whole.
 */

export interface TailCursor {
	size: number;
	partial: Buffer;
}

export type TailResult = 'ok' | 'truncated';

export function freshTail(): TailCursor {
	return { size: 0, partial: Buffer.alloc(0) };
}

/**
 * Feed every complete line appended since `cursor` to `onLine`. When `needle`
 * is given, lines that do not contain it are skipped before being decoded, which
 * keeps multi-MB tool_result lines from ever becoming strings.
 *
 * Returns 'truncated' without reading when the file shrank below the cursor
 * (e.g. /clear replaced it); the caller resets its state and reads again.
 */
export function readAppendedLines(
	filePath: string,
	cursor: TailCursor,
	statSize: number,
	onLine: (line: string) => void,
	needle?: string,
): Promise<TailResult> {
	if (statSize < cursor.size) {
		return Promise.resolve('truncated');
	}
	if (statSize === cursor.size) {
		return Promise.resolve('ok');
	}

	return new Promise((resolve, reject) => {
		// Pieces of the line still being assembled. Kept as a list and joined once
		// per line, so a multi-MB line spanning many chunks is not re-copied per chunk.
		let pending: Buffer[] = cursor.partial.length ? [cursor.partial] : [];

		const emit = (line: Buffer): void => {
			let end = line.length;
			if (end > 0 && line[end - 1] === 0x0D) {
				end--; // strip a trailing CR (CRLF transcripts)
			}
			if (end === 0 || (needle !== undefined && !line.subarray(0, end).includes(needle))) {
				return;
			}
			onLine(line.toString('utf8', 0, end));
		};

		const settlePartial = (): void => {
			cursor.partial = pending.length ? Buffer.concat(pending) : Buffer.alloc(0);
			pending = [];
		};

		const stream = fs.createReadStream(filePath, { start: cursor.size });
		stream.on('data', data => {
			const chunk = data as Buffer;
			// Advance by the bytes actually read, not the (possibly stale) stat size, so
			// content appended between stat() and the read is never re-counted next tick.
			cursor.size += chunk.length;

			// Split on the newline BYTE and decode whole lines only. A 0x0A byte never
			// occurs inside a multi-byte UTF-8 sequence, so each complete line decodes
			// cleanly even when a character straddles a chunk boundary.
			let lineStart = 0;
			let newline = chunk.indexOf(0x0A);
			while (newline !== -1) {
				const piece = chunk.subarray(lineStart, newline);
				if (pending.length) {
					pending.push(piece);
					emit(Buffer.concat(pending));
					pending = [];
				} else {
					emit(piece);
				}
				lineStart = newline + 1;
				newline = chunk.indexOf(0x0A, lineStart);
			}
			if (lineStart < chunk.length) {
				pending.push(chunk.subarray(lineStart));
			}
		});
		stream.on('end', () => {
			settlePartial();
			resolve('ok');
		});
		stream.on('error', error => {
			// Keep the cursor consistent with what was consumed so the next poll resumes cleanly.
			settlePartial();
			reject(error);
		});
	});
}
