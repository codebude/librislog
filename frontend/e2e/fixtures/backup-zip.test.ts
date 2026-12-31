import { deflateRawSync } from 'node:zlib';

// Imported rather than taken from the globals vitest injects: the e2e project's
// tsconfig types @playwright/test, whose describe and expect are a different
// API, so an unqualified expect here would be type checked against Playwright.
import { describe, expect, it } from 'vitest';

import { csvRecords, zipTextEntry } from './backup-zip';

/**
 * Pinned limits of the backup reader the browser specs rely on.
 *
 * The archives here are written by these tests rather than by the application,
 * because the point is the shapes the reader must refuse, and the application
 * produces only one of them. Every entry is built from the header layout the
 * reader documents, and a central directory sentinel is appended so the shape
 * matches a real archive in the one way the walk cares about.
 */

interface EntrySpec {
	name: string;
	/** The ZIP compression method written into the header. */
	method: number;
	body: Buffer;
	/** General purpose bit flags; 0x08 means the sizes are not in the header. */
	flags?: number;
	/** Overrides the declared sizes, to build a lying or truncated header. */
	compressedSize?: number;
	uncompressedSize?: number;
	/** Extra field bytes, which follow the entry name in a local file header. */
	extra?: Buffer;
}

function localFileHeader(spec: EntrySpec): Buffer {
	const name = Buffer.from(spec.name, 'utf8');
	const extra = spec.extra ?? Buffer.alloc(0);
	const header = Buffer.alloc(30);
	header.writeUInt32LE(0x04034b50, 0); // local file header signature
	header.writeUInt16LE(20, 4); // version needed to extract
	header.writeUInt16LE(spec.flags ?? 0, 6);
	header.writeUInt16LE(spec.method, 8);
	header.writeUInt16LE(0, 10); // last modified time
	header.writeUInt16LE(0, 12); // last modified date
	header.writeUInt32LE(0, 14); // crc-32, which the reader never verifies
	header.writeUInt32LE(spec.compressedSize ?? spec.body.length, 18);
	header.writeUInt32LE(spec.uncompressedSize ?? spec.body.length, 22);
	header.writeUInt16LE(name.length, 26);
	header.writeUInt16LE(extra.length, 28);
	// The layout after the fixed 30 bytes is the name, then the extra field.
	return Buffer.concat([header, name, extra, spec.body]);
}

function archiveWith(...entries: EntrySpec[]): Buffer {
	const centralDirectorySentinel = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
	return Buffer.concat([
		...entries.map(localFileHeader),
		centralDirectorySentinel,
		Buffer.alloc(20)
	]);
}

function deflated(text: string): Buffer {
	return deflateRawSync(Buffer.from(text, 'utf8'));
}

describe('zipTextEntry', () => {
	it('reads a stored entry as the text it holds', () => {
		const archive = archiveWith({ name: 'books.csv', method: 0, body: Buffer.from('title,series\n') });
		expect(zipTextEntry(archive, 'books.csv')).toBe('title,series\n');
	});

	it('reads a deflated entry through node:zlib', () => {
		const text = 'title,series\r\nDune,E2E Series\r\n';
		const archive = archiveWith({
			name: 'books.csv',
			method: 8,
			body: deflated(text),
			uncompressedSize: Buffer.byteLength(text)
		});
		expect(zipTextEntry(archive, 'books.csv')).toBe(text);
	});

	it('skips an entry whose header carries an extra field', () => {
		const archive = archiveWith({
			name: 'books.csv',
			method: 0,
			body: Buffer.from('title\r\n'),
			extra: Buffer.from([0x01, 0x00, 0x04, 0x00, 0x00, 0x00])
		});
		expect(zipTextEntry(archive, 'books.csv')).toBe('title\r\n');
	});

	it('returns null when the archive simply has no such entry', () => {
		const archive = archiveWith({ name: 'progress.csv', method: 0, body: Buffer.from('book_id\r\n') });
		expect(zipTextEntry(archive, 'books.csv')).toBeNull();
	});

	it('names the compression method it cannot read instead of returning bytes', () => {
		const archive = archiveWith({
			name: 'books.csv',
			method: 14,
			body: Buffer.from('not actually deflate data')
		});
		expect(() => zipTextEntry(archive, 'books.csv')).toThrow(/unsupported compression method 14/);
		expect(() => zipTextEntry(archive, 'books.csv')).toThrow(/node:zlib inflateRaw/);
	});

	it('refuses a streamed entry whose sizes are not in the local header', () => {
		const archive = archiveWith({
			name: 'books.csv',
			method: 8,
			body: deflated('title\r\n'),
			flags: 0x08,
			compressedSize: 0,
			uncompressedSize: 0
		});
		expect(() => zipTextEntry(archive, 'books.csv')).toThrow(/bit 3 is set/);
		expect(() => zipTextEntry(archive, 'books.csv')).toThrow(/central directory/);
	});

	it('refuses bytes that are not a ZIP archive at all', () => {
		const notAnArchive = Buffer.from('title,series\r\nDune,E2E Series\r\n');
		expect(() => zipTextEntry(notAnArchive, 'books.csv')).toThrow(/not a ZIP archive/);
	});

	it('refuses an entry whose body is shorter than its header declares', () => {
		const archive = archiveWith({
			name: 'books.csv',
			method: 0,
			body: Buffer.from('title\r\n'),
			compressedSize: 4096
		});
		expect(() => zipTextEntry(archive, 'books.csv')).toThrow(/truncated entry "books.csv"/);
	});

	it('refuses a header that runs past the end of the archive', () => {
		const header = localFileHeader({
			name: 'books.csv',
			method: 0,
			body: Buffer.alloc(0),
			extra: Buffer.alloc(200)
		});
		expect(() => zipTextEntry(header.subarray(0, 40), 'books.csv')).toThrow(
			/truncated local file header at byte 0/
		);
	});

	it('refuses a zero compressed size that claims uncompressed bytes', () => {
		const archive = archiveWith({
			name: 'books.csv',
			method: 0,
			body: Buffer.alloc(0),
			compressedSize: 0,
			uncompressedSize: 90
		});
		expect(() => zipTextEntry(archive, 'books.csv')).toThrow(/cannot be true/);
	});
});

describe('csvRecords', () => {
	it('splits the CRLF records an export uses into cells', () => {
		expect(csvRecords('title,series\r\nDune,Foundation\r\n')).toEqual([
			['title', 'series'],
			['Dune', 'Foundation']
		]);
	});

	it('keeps empty cells in their columns', () => {
		expect(csvRecords('title,series,volume_number\r\nDune,,3\r\n')).toEqual([
			['title', 'series', 'volume_number'],
			['Dune', '', '3']
		]);
	});

	it('keeps a quoted comma inside one cell', () => {
		expect(csvRecords('author,title\r\n"Pratchett, Terry",Discworld\r\n')).toEqual([
			['author', 'title'],
			['Pratchett, Terry', 'Discworld']
		]);
	});

	it('keeps a quoted newline inside the record it belongs to', () => {
		// The case that breaks a line based reader: one book whose notes hold a
		// paragraph break spans three physical lines, so the row after it must
		// still start in the first column.
		const csv =
			'title,notes\r\n' +
			'"Revolting News","line one\n\nline two"\r\n' +
			'Dune,\r\n';
		expect(csvRecords(csv)).toEqual([
			['title', 'notes'],
			['Revolting News', 'line one\n\nline two'],
			['Dune', '']
		]);
	});

	it('turns a doubled quote inside a quoted value back into one quote', () => {
		expect(csvRecords('title\r\n"the ""Excession"" volume"\r\n')).toEqual([
			['title'],
			['the "Excession" volume']
		]);
	});

	it('reads the last record when the text has no trailing newline', () => {
		expect(csvRecords('title,series\r\nDune,Foundation')).toEqual([
			['title', 'series'],
			['Dune', 'Foundation']
		]);
	});

	it('drops the blank line a trailing CRLF leaves', () => {
		expect(csvRecords('title\r\n\r\n')).toEqual([['title']]);
	});

	it('refuses a quoted value the text never closes', () => {
		expect(() => csvRecords('title,notes\r\nDune,"open ended')).toThrow(
			/ends inside a quoted value/
		);
	});
});
