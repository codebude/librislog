import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { CoverWarning, DataImportEvent } from '#lib/types.js';
import {
	COVER_WARNING_REASON_KEYS,
	COVER_WARNING_REASONS,
	COVER_WARNING_UNKNOWN_KEY,
	coverWarningReasonKey,
	coverWarningSummary,
	isKnownCoverWarningReason
} from './coverWarnings.js';

function completeEvent(overrides: Partial<Extract<DataImportEvent, { event: 'complete' }>> = {}): Extract<
	DataImportEvent,
	{ event: 'complete' }
> {
	return { event: 'complete', imported: 3, failed: 0, failures: [], ...overrides };
}

function warning(row: number, reason: string = 'fetch_failed'): CoverWarning {
	return { row, reason: reason as CoverWarning['reason'], url: `https://covers.example.com/${row}.jpg` };
}

describe('coverWarningSummary', () => {
	it('is empty for an event that reports no covers at all', () => {
		expect(coverWarningSummary(completeEvent())).toEqual({ total: 0, warnings: [], omitted: 0 });
	});

	it('reports the total, the listed refusals, and the omissions', () => {
		const summary = coverWarningSummary(
			completeEvent({ covers_skipped: 7, cover_warnings: [warning(1), warning(2)], cover_warnings_omitted: 5 })
		);

		expect(summary.total).toBe(7);
		expect(summary.warnings.map((item) => item.row)).toEqual([1, 2]);
		expect(summary.omitted).toBe(5);
	});

	it('prefers the backend total over the listed count so a cap cannot hide rows', () => {
		const listed = Array.from({ length: 50 }, (_, index) => warning(index + 1));
		const summary = coverWarningSummary(
			completeEvent({ covers_skipped: 49_950, cover_warnings: listed, cover_warnings_omitted: 49_900 })
		);

		expect(summary.total).toBe(49_950);
		expect(summary.total).toBeGreaterThan(summary.warnings.length);
	});

	it('derives a total when an older event shape carries only the list', () => {
		const summary = coverWarningSummary(completeEvent({ cover_warnings: [warning(1), warning(2)] }));

		expect(summary).toEqual({ total: 2, warnings: [warning(1), warning(2)], omitted: 0 });
	});

	it('derives a total from the omission count when the list is capped to nothing', () => {
		const summary = coverWarningSummary(completeEvent({ cover_warnings: [], cover_warnings_omitted: 9 }));

		expect(summary).toEqual({ total: 9, warnings: [], omitted: 9 });
	});

	it('never lets a missing or bogus total fall below what is listed', () => {
		const summary = coverWarningSummary(
			completeEvent({ covers_skipped: 1, cover_warnings: [warning(1), warning(2)], cover_warnings_omitted: 0 })
		);

		expect(summary.total).toBe(2);
	});

	it('treats a negative omission count as zero', () => {
		const summary = coverWarningSummary(
			completeEvent({ covers_skipped: 2, cover_warnings: [warning(1), warning(2)], cover_warnings_omitted: -5 })
		);

		expect(summary.omitted).toBe(0);
		expect(summary.total).toBe(2);
	});

	it('ignores a cover_warnings value that is not a list', () => {
		const summary = coverWarningSummary(
			completeEvent({ cover_warnings: 'nope' as unknown as CoverWarning[], covers_skipped: 0, cover_warnings_omitted: 0 })
		);

		expect(summary).toEqual({ total: 0, warnings: [], omitted: 0 });
	});

	it('shows a zero total without inventing warnings when the run skipped nothing', () => {
		const summary = coverWarningSummary(
			completeEvent({ covers_skipped: 0, cover_warnings: [], cover_warnings_omitted: 0 })
		);

		expect(summary.total).toBe(0);
		expect(summary.warnings).toEqual([]);
	});
});

describe('coverWarningReasonKey', () => {
	it('maps every reason the backend reports to a translation key', () => {
		for (const reason of COVER_WARNING_REASONS) {
			expect(isKnownCoverWarningReason(reason)).toBe(true);
			expect(coverWarningReasonKey(reason)).toBe(COVER_WARNING_REASON_KEYS[reason]);
			expect(coverWarningReasonKey(reason)).toMatch(/^data\.import\.coverReasons\.[A-Za-z]+$/);
		}
	});

	it('maps a reason this build does not know to a generic label instead of itself', () => {
		expect(isKnownCoverWarningReason('tls_handshake_failed')).toBe(false);
		expect(coverWarningReasonKey('tls_handshake_failed')).toBe(COVER_WARNING_UNKNOWN_KEY);
		expect(coverWarningReasonKey('')).toBe(COVER_WARNING_UNKNOWN_KEY);
	});

	it('labels each reason distinctly so two refusals never read the same', () => {
		expect(new Set(Object.values(COVER_WARNING_REASON_KEYS)).size).toBe(COVER_WARNING_REASONS.length);
	});
});

describe('cover reason translation keys in the locale files', () => {
	const locales = ['en', 'de', 'es', 'fr', 'zh'] as const;

	function lookup(locale: string, key: string): string | undefined {
		const messages = JSON.parse(readFileSync(resolve(process.cwd(), `src/lib/i18n/locales/${locale}.json`), 'utf-8'));
		let node: unknown = messages;
		for (const part of key.split('.')) {
			if (node === null || typeof node !== 'object') return undefined;
			node = (node as Record<string, unknown>)[part];
		}
		return typeof node === 'string' ? node : undefined;
	}

	const keys = [...Object.values(COVER_WARNING_REASON_KEYS), COVER_WARNING_UNKNOWN_KEY];

	for (const locale of locales) {
		it(`${locale} translates every cover reason`, () => {
			const missing = keys.filter((key) => !lookup(locale, key)?.trim());
			expect(missing).toEqual([]);
		});
	}

	it('en uses one label per reason, so the list stays readable', () => {
		const labels = Object.values(COVER_WARNING_REASON_KEYS).map((key) => lookup('en', key));
		expect(new Set(labels).size).toBe(labels.length);
	});
});
