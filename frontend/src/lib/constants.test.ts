import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ACQUISITION_OPTIONS, MEDIUM_OPTIONS } from './constants';

// The shared option tables are built by mapping the enum value arrays in
// types.ts, so a membership test against those arrays proves nothing: it
// passes for any order. These expectations are therefore fully literal:
// each one pins the values, their order, and the label key of every entry at
// once, so reordering or retargeting a value array or a label key record
// fails here. enum-parity.guard.test.ts pins the value arrays to the backend
// enums as a set; together the two files cover set and order, and neither one
// alone covers both.

// Vitest runs with frontend/ as its working directory (see vite.config.ts),
// the same assumption enum-parity.guard.test.ts makes.
const LOCALE_DIR = join(process.cwd(), 'src', 'lib', 'i18n', 'locales');
// Mirrors SUPPORTED_LOCALES in src/lib/i18n/index.ts.
const CATALOGUES = ['en', 'de', 'zh', 'es', 'fr'];

function lookupKey(messages: Record<string, unknown>, key: string): unknown {
	let node: unknown = messages;
	for (const part of key.split('.')) {
		if (typeof node !== 'object' || node === null || !(part in node)) return undefined;
		node = (node as Record<string, unknown>)[part];
	}
	return node;
}

// The order the UI has to render, written out rather than derived, because
// deriving it from the array under test is what made the old assertion
// vacuous.
const EXPECTED_MEDIUM_OPTIONS = [
	{ value: 'Print', labelKey: 'medium.print' },
	{ value: 'eBook', labelKey: 'medium.ebook' },
	{ value: 'Audiobook', labelKey: 'medium.audiobook' },
	{ value: 'Comic / Graphic Novel', labelKey: 'medium.comic_graphic_novel' },
	{ value: 'Magazine / Newspaper', labelKey: 'medium.magazine_newspaper' }
];

const EXPECTED_ACQUISITION_OPTIONS = [
	{ value: 'owned', labelKey: 'acquisition.owned' },
	{ value: 'borrowed', labelKey: 'acquisition.borrowed' },
	{ value: 'digital_access', labelKey: 'acquisition.digital_access' },
	{ value: 'to_acquire', labelKey: 'acquisition.to_acquire' },
	{ value: 'not_owned_anymore', labelKey: 'acquisition.not_owned_anymore' }
];

describe('shared enum option tables', () => {
	it('MEDIUM_OPTIONS is exactly the expected options in the expected order', () => {
		expect(MEDIUM_OPTIONS).toEqual(EXPECTED_MEDIUM_OPTIONS);
		// A missing label key record entry yields undefined, which a
		// non-empty-string check would let through as "not the empty string".
		for (const opt of MEDIUM_OPTIONS) {
			expect(typeof opt.labelKey, `label key for ${opt.value} must be a string`).toBe('string');
		}
	});

	it('ACQUISITION_OPTIONS is exactly the expected options in the expected order', () => {
		expect(ACQUISITION_OPTIONS).toEqual(EXPECTED_ACQUISITION_OPTIONS);
		for (const opt of ACQUISITION_OPTIONS) {
			expect(typeof opt.labelKey, `label key for ${opt.value} must be a string`).toBe('string');
		}
	});

	for (const catalogue of CATALOGUES) {
		const messages = JSON.parse(
			readFileSync(join(LOCALE_DIR, `${catalogue}.json`), 'utf8')
		) as Record<string, unknown>;

		for (const [name, table] of [
			['ACQUISITION_OPTIONS', ACQUISITION_OPTIONS],
			['MEDIUM_OPTIONS', MEDIUM_OPTIONS]
		] as const) {
			it(`${name} label keys resolve in the ${catalogue} catalogue`, () => {
				const missing = table
					.filter((opt) => {
						const value = lookupKey(messages, opt.labelKey);
						return typeof value !== 'string' || value.trim() === '';
					})
					.map((opt) => `${opt.value} -> ${opt.labelKey}`);
				expect(missing, `label keys missing or empty in ${catalogue}.json`).toEqual([]);
			});
		}
	}
});
