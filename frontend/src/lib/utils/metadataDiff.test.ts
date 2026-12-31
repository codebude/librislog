import { describe, it, expect } from 'vitest';
import {
	authorSetKey,
	authorsChange,
	candidateAuthors,
	hasText,
	languageChange,
	languageCode,
	normalizeAuthorList,
	normalizeWhitespace,
	nonNegativeInt,
	nonNegativeIntFromText,
	numberChange,
	positiveInt,
	positiveIntFromText,
	textChange,
	volumeChange
} from '#lib/utils/metadataDiff.js';

describe('metadataDiff text comparison', () => {
	it('collapses whitespace runs and trims before comparing', () => {
		expect(normalizeWhitespace('  the  quick\tbrown\nfox ')).toBe('the quick brown fox');
		expect(textChange('Dune\tMessiah', 'Dune Messiah')).toBe(false);
		expect(textChange('  Pygmalion  ', 'Pygmalion')).toBe(false);
	});

	it('compares case-insensitively', () => {
		expect(textChange('PYGMALION', 'Pygmalion')).toBe(false);
		expect(textChange('dune', 'Dune')).toBe(false);
	});

	it('offers a change when the values differ beyond spacing and case', () => {
		expect(textChange('Dune: Deluxe Edition', 'Dune')).toBe(true);
		expect(textChange('Harper Voyager', 'HarperCollins')).toBe(true);
	});

	it('does not offer a change when the edition reports no value', () => {
		expect(textChange(null, 'Dune')).toBe(false);
		expect(textChange('   ', 'Dune')).toBe(false);
		expect(textChange('', '')).toBe(false);
	});

	it('offers a change when the edition fills an empty field', () => {
		expect(textChange('The Great Desert', '')).toBe(true);
		expect(textChange('The Great Desert', '   ')).toBe(true);
	});

	it('reports whether a text value holds anything at all', () => {
		expect(hasText('')).toBe(false);
		expect(hasText(' \n ')).toBe(false);
		expect(hasText('x')).toBe(true);
	});
});

describe('metadataDiff number comparison', () => {
	it('treats absent and zero as no value', () => {
		expect(positiveInt(0)).toBeNull();
		expect(positiveInt(null)).toBeNull();
		expect(positiveInt(-3)).toBeNull();
		expect(positiveInt(1990)).toBe(1990);
		expect(positiveIntFromText('0')).toBeNull();
		expect(positiveIntFromText('')).toBeNull();
		expect(positiveIntFromText('  ')).toBeNull();
		expect(positiveIntFromText('nonsense')).toBeNull();
		expect(positiveIntFromText(' 412 ')).toBe(412);
	});

	it('reads only plain positive integers out of form text', () => {
		// The number inputs can still be fed odd shapes; anything that is not a
		// plain positive integer is "no value", never a fractional parse.
		expect(positiveIntFromText('1990.5')).toBeNull();
		expect(positiveIntFromText('1e3')).toBeNull();
		expect(positiveIntFromText('-5')).toBeNull();
		expect(positiveIntFromText('007')).toBe(7);
	});

	it('reads a real number from a number input binding the same way', () => {
		// Svelte's `bind:value` on an `<input type="number">` writes a number
		// into the form state mid-typing, and the panel compares against that
		// raw value; it must be read by the same rules as text, never crash.
		expect(positiveIntFromText(300)).toBe(300);
		expect(positiveIntFromText(0)).toBeNull();
		expect(positiveIntFromText(1990.5)).toBeNull();
		expect(positiveIntFromText(NaN)).toBeNull();
	});

	it('is equal when the numbers are equal', () => {
		expect(numberChange(1990, '1990')).toBe(false);
		expect(numberChange(1990, 1990)).toBe(false);
		expect(numberChange(412, ' 412')).toBe(false);
	});

	it('is a change when the numbers differ', () => {
		expect(numberChange(1990, '1999')).toBe(true);
		expect(numberChange(1990, '')).toBe(true);
		expect(numberChange(1990, '0')).toBe(true);
	});

	it('is no change when the edition reports no usable number', () => {
		expect(numberChange(null, '1999')).toBe(false);
		expect(numberChange(0, '1999')).toBe(false);
	});
});

// A volume number is the one number field of the panel where zero is a real
// value (plan 93 D8: a series may start at zero), so it cannot share the year
// and page-count rule that reads 0 as "no value".
describe('metadataDiff volume comparison', () => {
	it('reads zero as a value and only absence as none', () => {
		expect(nonNegativeInt(0)).toBe(0);
		expect(nonNegativeInt(8)).toBe(8);
		expect(nonNegativeInt(null)).toBeNull();
		expect(nonNegativeInt(undefined)).toBeNull();
		expect(nonNegativeInt(-1)).toBeNull();
	});

	it('reads a form value the same way, empty or junk text aside', () => {
		expect(nonNegativeIntFromText('0')).toBe(0);
		expect(nonNegativeIntFromText('8')).toBe(8);
		expect(nonNegativeIntFromText(0)).toBe(0);
		expect(nonNegativeIntFromText('')).toBeNull();
		expect(nonNegativeIntFromText('  ')).toBeNull();
		expect(nonNegativeIntFromText('-1')).toBeNull();
		expect(nonNegativeIntFromText('nonsense')).toBeNull();
	});

	it('offers a zero volume the book does not already hold', () => {
		expect(volumeChange(0, '')).toBe(true);
		expect(volumeChange(0, null)).toBe(true);
		expect(volumeChange(0, '7')).toBe(true);
	});

	it('is no change when the stored volume is already that zero', () => {
		expect(volumeChange(0, '0')).toBe(false);
		expect(volumeChange(0, 0)).toBe(false);
	});

	it('offers a differing volume over a stored zero', () => {
		expect(volumeChange(7, '0')).toBe(true);
		expect(volumeChange(7, 0)).toBe(true);
	});

	it('is no change when the edition reports no volume at all', () => {
		expect(volumeChange(null, '7')).toBe(false);
		expect(volumeChange(null, '0')).toBe(false);
		expect(volumeChange(undefined, '')).toBe(false);
	});
});

describe('metadataDiff language comparison', () => {
	it('normalizes two-letter codes to the stored uppercase form', () => {
		expect(languageCode('en')).toBe('EN');
		expect(languageCode(' EN ')).toBe('EN');
		expect(languageCode('eng')).toBeNull();
		expect(languageCode('E1')).toBeNull();
		expect(languageCode(null)).toBeNull();
	});

	it('is equal when the codes agree regardless of case', () => {
		expect(languageChange('EN', 'en')).toBe(false);
		expect(languageChange('en', 'EN')).toBe(false);
	});

	it('is a change when the codes differ', () => {
		expect(languageChange('EN', 'DE')).toBe(true);
		expect(languageChange('EN', '')).toBe(true);
		// A stored non-code like a language name is no code, so the offered
		// code differs from it and the row is offered.
		expect(languageChange('EN', 'English')).toBe(true);
	});

	it('is no change when the edition has no usable code', () => {
		expect(languageChange(null, 'DE')).toBe(false);
		expect(languageChange('eng', 'DE')).toBe(false);
	});
});

describe('metadataDiff author comparison', () => {
	it('trims entries and drops empty ones', () => {
		expect(normalizeAuthorList([' Frank Herbert ', '', '  '])).toEqual(['Frank Herbert']);
		expect(normalizeAuthorList(null)).toEqual([]);
		expect(normalizeAuthorList(undefined)).toEqual([]);
	});

	it('collapses internal whitespace and deduplicates case-insensitively', () => {
		// Same shape as the backend's normalize_author_list: the applied list
		// can never carry two spellings of one author, which would break the
		// keyless-by-design chip input in the drawer.
		expect(normalizeAuthorList(['  Frank\tHerbert  '])).toEqual(['Frank Herbert']);
		expect(
			normalizeAuthorList(['Frank Herbert', ' frank   HERBERT ', 'Frank Herbert'])
		).toEqual(['Frank Herbert']);
		// The first spelling seen is the one kept.
		expect(normalizeAuthorList(['FRANK HERBERT', 'Frank Herbert'])).toEqual(['FRANK HERBERT']);
	});

	it('falls back to the deprecated singular author', () => {
		expect(candidateAuthors({ authors: ['Frank Herbert'], author: 'Ignored' })).toEqual([
			'Frank Herbert'
		]);
		expect(candidateAuthors({ authors: null, author: ' Frank Herbert ' })).toEqual([
			'Frank Herbert'
		]);
		expect(candidateAuthors({ authors: null, author: '  ' })).toEqual([]);
		expect(candidateAuthors({ authors: null, author: null })).toEqual([]);
		// An explicit empty list is a candidate that has no authors; the
		// deprecated singular is only consulted when no list is present at all,
		// exactly like the backend's resolve_authors_payload.
		expect(candidateAuthors({ authors: [], author: 'Frank Herbert' })).toEqual([]);
	});

	it('compares authors as a normalized set', () => {
		// Different order is the same set, so it is not a change.
		expect(authorsChange(['Frank Herbert', 'Brian Herbert'], ['Brian Herbert', 'Frank Herbert'])).toBe(
			false
		);
		// Case and internal spacing are ignored.
		expect(authorsChange(['Frank Herbert'], ['  frank   herbert '])).toBe(false);
		// Duplicates collapse.
		expect(authorSetKey(['A B', 'a  b'])).toBe(authorSetKey(['a b']));
	});

	it('is a change when the sets differ', () => {
		expect(authorsChange(['Frank Herbert', 'Brian Herbert'], ['Frank Herbert'])).toBe(true);
		expect(authorsChange(['Frank Herbert'], [])).toBe(true);
		// No punctuation stripping: a trailing period is a different name.
		expect(authorsChange(['Frank Herbert.'], ['Frank Herbert'])).toBe(true);
	});

	it('is no change when the candidate has no usable author', () => {
		expect(authorsChange([], ['Frank Herbert'])).toBe(false);
		expect(authorsChange(['  ', ''], [])).toBe(false);
	});
});
