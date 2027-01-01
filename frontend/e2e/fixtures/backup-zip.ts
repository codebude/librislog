import { inflateRawSync } from 'node:zlib';

/**
 * Reading a backup archive from a browser test, with no dependency added.
 *
 * An export is always a ZIP archive (`backend/app/services/data_export.py`
 * writes it with `ZIP_DEFLATED`), so a spec that wants to look at `books.csv`
 * has to open one. Node has no ZIP reader and this project adds no dependency
 * for a single assertion, so the local file headers are walked directly.
 *
 * That is only safe while the reader says what it cannot do, so the limits below
 * are part of the contract, and every one of them raises instead of returning a
 * plausible-looking value:
 *
 * - Compression: only method 0 and method 8 are read, see `READABLE_METHODS`.
 * - Sizes: the sizes are taken from the local header, so an entry written
 *   without them (general purpose bit 3, a streamed entry that carries its
 *   sizes in a trailing data descriptor) is refused rather than guessed.
 * - Truncation: an entry whose declared body runs past the end of the buffer is
 *   refused, because `subarray` clamps silently and a clamped body would read as
 *   a short file.
 * - CRC-32: not verified. A corrupt body surfaces as a `node:zlib` error for a
 *   deflated entry, and as wrong text for a stored one, so this reader is for
 *   archives the application produced seconds earlier, not for hostile input.
 * - Names: entry names are compared as raw UTF-8, and only the first entry with
 *   a matching name is returned. That is enough here because one archive holds
 *   each dataset name at most once.
 * - The walk looks for the local header signature `PK\x03\x04`. The central
 *   directory uses `PK\x01\x02` and is never mistaken for an entry. Text that
 *   happens to contain the bytes `PK\x03\x04`, in a name or in a body, would
 *   confuse the walk; no dataset name or exported value does.
 */

/** Starts the local file header of every entry in a ZIP archive. */
const LOCAL_FILE_HEADER = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/** General purpose bit 3: sizes and CRC live after the body, so the header has none. */
const FLAG_SIZES_IN_TRAILING_DESCRIPTOR = 0x08;

/** The compression methods whose bytes this reader can turn into text. */
const READABLE_METHODS: Readonly<Record<number, string>> = {
	0: 'method 0, stored, the entry bytes are the text',
	8: 'method 8, deflated, a raw DEFLATE stream, which node:zlib inflateRaw reads'
};

function readableMethodsList(): string {
	return Object.values(READABLE_METHODS).join('; ');
}

/**
 * Reads the text of one entry out of a ZIP archive.
 *
 * Returns null only when the archive is readable and simply has no entry with
 * that name, so a caller can compare against what it expected with a normal
 * assertion. Anything that would need a guess raises.
 */
export function zipTextEntry(archive: Buffer, name: string): string | null {
	const firstHeader = archive.indexOf(LOCAL_FILE_HEADER);
	if (firstHeader === -1) {
		throw new Error(
			`zipTextEntry: not a ZIP archive. No local file header signature (PK\\x03\\x04) appears in the ` +
				`${archive.length} bytes given, so there is no entry named "${name}" to look at. If an export ` +
				`stops being a ZIP archive, this fixture needs a reader for the new format rather than a ` +
				`result that looks like an empty one.`
		);
	}

	for (let offset = firstHeader; offset !== -1; offset = archive.indexOf(LOCAL_FILE_HEADER, offset + 1)) {
		const flags = archive.readUInt16LE(offset + 6);
		const method = archive.readUInt16LE(offset + 8);
		const compressedSize = archive.readUInt32LE(offset + 18);
		const uncompressedSize = archive.readUInt32LE(offset + 22);
		const nameLength = archive.readUInt16LE(offset + 26);
		const extraLength = archive.readUInt16LE(offset + 28);
		const headerEnd = offset + 30 + nameLength + extraLength;
		if (headerEnd > archive.length) {
			throw new Error(
				`zipTextEntry: truncated local file header at byte ${offset}. The header claims a ` +
					`${nameLength} byte name and a ${extraLength} byte extra field, which ends at byte ` +
					`${headerEnd}, past the ${archive.length} bytes of this archive.`
			);
		}
		const entryName = archive.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
		if (entryName !== name) continue;

		if ((flags & FLAG_SIZES_IN_TRAILING_DESCRIPTOR) !== 0) {
			throw new Error(
				`zipTextEntry: cannot read entry "${name}". General purpose bit 3 is set, so the writer ` +
					`streamed this entry and put its sizes in a trailing data descriptor: the local header ` +
					`declares ${compressedSize} compressed bytes, which is not its real length. This fixture ` +
					`reads sizes from the local header only, so it needs to read the central directory ` +
					`before it can handle such an archive, rather than guessing a length.`
			);
		}
		if (!(method in READABLE_METHODS)) {
			throw new Error(
				`zipTextEntry: cannot read entry "${name}": unsupported compression method ${method}. ` +
					`This reader handles only ${readableMethodsList()}, and method ${method} needs a ` +
					`different inflater than node:zlib inflateRaw, so this fixture has to grow a reader for ` +
					`it rather than hand back bytes that are still compressed.`
			);
		}
		if (headerEnd + compressedSize > archive.length) {
			throw new Error(
				`zipTextEntry: truncated entry "${name}". Its header declares ${compressedSize} compressed ` +
					`bytes starting at byte ${headerEnd}, which runs to byte ${headerEnd + compressedSize}, ` +
					`past the ${archive.length} bytes of this archive. Reading it anyway would return a ` +
					`silently shortened file.`
			);
		}
		if (compressedSize === 0 && uncompressedSize > 0) {
			throw new Error(
				`zipTextEntry: entry "${name}" declares 0 compressed bytes but ${uncompressedSize} ` +
					`uncompressed bytes, which cannot be true. Refusing it rather than returning empty text.`
			);
		}

		const body = archive.subarray(headerEnd, headerEnd + compressedSize);
		if (method === 0) return body.toString('utf8');
		return inflateRawSync(body).toString('utf8');
	}

	return null;
}

/**
 * Splits exported CSV text into records of cells.
 *
 * `backend/app/services/data_export.py` renders CSV with Python's default
 * dialect, so records end with CRLF and a value that contains a comma, a quote
 * or a newline is wrapped in double quotes with any inner quote doubled. A book
 * whose notes hold a paragraph break therefore occupies several physical lines,
 * which is why this walks the text as one stream instead of splitting on `\n`:
 * a line based reader would hand a caller half a record and cells shifted by one
 * column, and the assertions would compare the wrong values without noticing.
 *
 * Limits: CRLF and LF are both accepted, a lone CR outside a quoted value is
 * ignored, and blank lines are dropped. An unterminated quoted value raises,
 * because there is no honest way to guess where its record ends.
 */
export function csvRecords(text: string): string[][] {
	const records: string[][] = [];
	let cells: string[] = [];
	let cell = '';
	let recordStarted = false;

	const flushRecord = (): void => {
		if (recordStarted || cell !== '' || cells.length > 0) {
			cells.push(cell);
			records.push(cells);
		}
		cells = [];
		cell = '';
		recordStarted = false;
	};

	let index = 0;
	while (index < text.length) {
		const character = text[index];

		if (character === '"') {
			index += 1;
			let closed = false;
			while (index < text.length) {
				if (text[index] === '"') {
					if (text[index + 1] === '"') {
						cell += '"';
						index += 2;
						continue;
					}
					index += 1;
					closed = true;
					break;
				}
				cell += text[index];
				index += 1;
			}
			if (!closed) {
				throw new Error(
					`csvRecords: the text ends inside a quoted value that started with ` +
						`"${cell.slice(0, 40)}", so a record boundary cannot be found. Refusing to guess the ` +
						`rest of the record.`
				);
			}
			recordStarted = true;
			continue;
		}

		if (character === ',') {
			cells.push(cell);
			cell = '';
			recordStarted = true;
			index += 1;
			continue;
		}

		if (character === '\r') {
			index += 1;
			continue;
		}

		if (character === '\n') {
			flushRecord();
			index += 1;
			continue;
		}

		cell += character;
		recordStarted = true;
		index += 1;
	}

	flushRecord();
	return records;
}
