/**
 * Comparison rules for the "Find missing metadata" panel.
 *
 * The panel offers a field only when the chosen edition reports a value for
 * it AND that value differs from what the book currently holds. Everything
 * that decides "differs" lives here, in one pure module, so the panel itself
 * only renders rows. The rules are deliberately plain: text is compared after
 * trimming, collapsing internal whitespace runs, and lowering case; years and
 * page counts compare as positive integers; languages compare as two-letter
 * codes; authors compare as a normalized set. No stemming, no fuzzy matching,
 * and no punctuation stripping beyond that.
 */

/** Trim and collapse every internal run of whitespace to a single space. */
export function normalizeWhitespace(value: string | null | undefined): string {
	return (value ?? '').trim().replace(/\s+/g, ' ');
}

/** True when a text value holds anything at all. */
export function hasText(value: string | null | undefined): boolean {
	return normalizeWhitespace(value) !== '';
}

/**
 * True when the edition reports a text value and the book holds a different
 * one. Equal means: same after trimming, whitespace collapsing, and case
 * folding.
 */
export function textChange(
	candidateValue: string | null | undefined,
	currentValue: string | null | undefined
): boolean {
	const candidate = normalizeWhitespace(candidateValue);
	if (!candidate) return false;
	return candidate.toLowerCase() !== normalizeWhitespace(currentValue).toLowerCase();
}

/** A year or page count: absent or zero (or negative) is no value. */
export function positiveInt(value: number | null | undefined): number | null {
	return value !== null && value !== undefined && value > 0 ? value : null;
}

/**
 * Read a form input ("1998", "", "0") as a positive integer, or nothing.
 * Svelte's `bind:value` on a number input writes a real number mid-typing,
 * so the raw form value reaching here may be a number rather than a string;
 * it takes the same no-value rules either way.
 */
export function positiveIntFromText(
	value: string | number | null | undefined
): number | null {
	const trimmed = typeof value === 'number' ? String(value) : (value ?? '').trim();
	// Only a plain digit string is a number here: "1990.5", "1e3" and "-5"
	// are all "no value" rather than fractional or negative parses.
	if (!/^\d+$/.test(trimmed)) return null;
	const parsed = Number(trimmed);
	return parsed > 0 ? parsed : null;
}

/**
 * True when the edition reports a positive number that the book does not
 * already hold. The current value may still be the raw form string.
 */
export function numberChange(
	candidateValue: number | null | undefined,
	currentValue: number | string | null | undefined
): boolean {
	const candidate = positiveInt(candidateValue);
	if (candidate === null) return false;
	const current =
		typeof currentValue === 'number' ? positiveInt(currentValue) : positiveIntFromText(currentValue);
	return candidate !== current;
}

/**
 * A volume number: a whole number of zero or higher, where zero is a value.
 *
 * The plan's whole premise is that the library's fields are not all the same
 * shape, and this is the one that differs: a series may start at volume 0, so
 * reading 0 as "no value" (what `positiveInt` does for a year or a page count)
 * would hide a real place in a series and drop it from an apply. A negative is
 * no volume, because the backend refuses one everywhere.
 */
export function nonNegativeInt(value: number | null | undefined): number | null {
	return value !== null && value !== undefined && Number.isFinite(value) && value >= 0
		? Math.trunc(value)
		: null;
}

/**
 * Read a form input ("0", "12", "") as a volume number. Same digit-string rule as
 * `positiveIntFromText`, without the positivity requirement.
 */
export function nonNegativeIntFromText(
	value: string | number | null | undefined
): number | null {
	const trimmed = typeof value === 'number' ? String(value) : (value ?? '').trim();
	if (!/^\d+$/.test(trimmed)) return null;
	return Number(trimmed);
}

/**
 * True when the edition reports a volume number the book does not already hold,
 * zero being a value on both sides. The current value may be the raw form string.
 */
export function volumeChange(
	candidateValue: number | null | undefined,
	currentValue: number | string | null | undefined
): boolean {
	const candidate = nonNegativeInt(candidateValue);
	if (candidate === null) return false;
	const current =
		typeof currentValue === 'number'
			? nonNegativeInt(currentValue)
			: nonNegativeIntFromText(currentValue);
	return candidate !== current;
}

/**
 * The stored form of a language: the backend keeps uppercase ISO 639-1, so an
 * accepted code is stored the same way whether the source wrote "en" or "EN".
 * Anything that is not a two-letter code cannot go into the book form.
 */
export function languageCode(value: string | null | undefined): string | null {
	const trimmed = (value ?? '').trim();
	return /^[A-Za-z]{2}$/.test(trimmed) ? trimmed.toUpperCase() : null;
}

/** True when the edition reports a usable code that differs from the book's. */
export function languageChange(
	candidateValue: string | null | undefined,
	currentValue: string | null | undefined
): boolean {
	const candidate = languageCode(candidateValue);
	if (candidate === null) return false;
	return candidate !== languageCode(currentValue);
}

/**
 * Trim each author entry, collapse internal whitespace, and drop empty ones
 * and duplicates. Deduplication is case-insensitive and keeps the first
 * spelling seen, the same rule the backend's `normalize_author_list` applies:
 * the drawer's chip list is keyed by name, so two entries spelling one author
 * would break the form, not merge in it.
 */
export function normalizeAuthorList(
	entries: readonly (string | null | undefined)[] | null | undefined
): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const entry of entries ?? []) {
		const cleaned = normalizeWhitespace(entry ?? '');
		if (!cleaned) continue;
		const key = cleaned.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(cleaned);
	}
	return result;
}

/**
 * The candidate's authors the way the add-book flow reads them: the plural
 * list when the candidate carries one, otherwise the deprecated singular
 * author as a single entry, each entry trimmed and empties dropped.
 */
export function candidateAuthors(
	candidate: Pick<BookImportCandidateLike, 'authors' | 'author'>
): string[] {
	const list = candidate.authors ?? (candidate.author ? [candidate.author] : []);
	return normalizeAuthorList(list);
}

/**
 * A shape-compatible slice of `BookImportCandidate`, so tests and callers can
 * pass the two author fields alone. Kept structurally identical to the member
 * pair in `#lib/types.js`.
 */
interface BookImportCandidateLike {
	author: string | null;
	authors: string[] | null;
}

/** Comparison key for an author list: normalized, deduplicated, and sorted. */
export function authorSetKey(entries: readonly string[]): string {
	const normalized = entries
		.map((entry) => normalizeWhitespace(entry).toLowerCase())
		.filter((entry) => entry !== '');
	return [...new Set(normalized)].sort().join('\n');
}

/**
 * True when the edition reports at least one usable author and the book's
 * author list differs as a set. A different ordering of the same authors is
 * the same set, so it is not offered as a change. An empty candidate list is
 * never a change: there is no row and nothing to apply.
 */
export function authorsChange(
	candidateEntries: readonly string[],
	currentEntries: readonly string[]
): boolean {
	const candidate = authorSetKey(candidateEntries);
	if (!candidate) return false;
	return candidate !== authorSetKey(currentEntries);
}
