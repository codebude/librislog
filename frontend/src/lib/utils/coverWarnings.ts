import type { CoverWarning, CoverWarningReason, DataImportEvent } from '#lib/types.js';

/**
 * Presentation helpers for the cover refusals an import reports.
 *
 * The backend (`CoverWarningCollector` in `app/services/data_import.py`) sends a
 * capped list of skipped covers plus the number it left out. Two rules shape
 * what is shown:
 *
 * - The total is the backend's own count, never the length of the list, so a
 *   capped list can never make the summary understate the run.
 * - The only address shown is the cover value the user submitted for that row.
 *   A refusal arrives as one of the categories below and is rendered through a
 *   translation string: nothing here composes a message from a response, a
 *   resolved address, or a redirect target, and nothing here echoes back a URL
 *   that the browser did not send.
 */

/** Complete-event variant, so the helpers can be tested without a full event. */
type CompleteEvent = Extract<DataImportEvent, { event: 'complete' }>;

/** Every reason the backend may report, used to guard the translation map. */
export const COVER_WARNING_REASONS: readonly CoverWarningReason[] = [
	'unsupported_scheme',
	'unencodable_url',
	'unsafe_address',
	'redirect_refused',
	'fetch_failed',
	'not_an_image'
];

/** Translation key per reason. Values are checked against the locale files by tests. */
export const COVER_WARNING_REASON_KEYS: Record<CoverWarningReason, string> = {
	unsupported_scheme: 'data.import.coverReasons.unsupportedScheme',
	unencodable_url: 'data.import.coverReasons.unencodableUrl',
	unsafe_address: 'data.import.coverReasons.unsafeAddress',
	redirect_refused: 'data.import.coverReasons.redirectRefused',
	fetch_failed: 'data.import.coverReasons.fetchFailed',
	not_an_image: 'data.import.coverReasons.notAnImage'
};

/** Shown for a reason this build does not know, so a newer backend cannot print a raw key. */
export const COVER_WARNING_UNKNOWN_KEY = 'data.import.coverReasons.unknown';

/** True when *reason* is a category this build has a label for. */
export function isKnownCoverWarningReason(reason: string): reason is CoverWarningReason {
	return Object.prototype.hasOwnProperty.call(COVER_WARNING_REASON_KEYS, reason);
}

/**
 * Translation key describing *reason*.
 *
 * An unknown category falls back to a generic label rather than being rendered
 * as itself: a reason string is an identifier from the backend, and printing it
 * verbatim would put an untranslated key on the screen.
 */
export function coverWarningReasonKey(reason: string): string {
	return isKnownCoverWarningReason(reason) ? COVER_WARNING_REASON_KEYS[reason] : COVER_WARNING_UNKNOWN_KEY;
}

/** What the completion result shows about skipped covers. */
export interface CoverWarningSummary {
	/** Covers skipped over the whole run, including entries the cap left out. */
	total: number;
	/** The refusals listed, at most the backend's cap. */
	warnings: CoverWarning[];
	/** How many of the skipped covers the list leaves out. */
	omitted: number;
}

const EMPTY_SUMMARY: CoverWarningSummary = { total: 0, warnings: [], omitted: 0 };

/**
 * Read the skipped-cover fields out of a completion event.
 *
 * The three fields are optional in the event type because a server from before
 * this feature sends none of them; such an event yields an empty summary, which
 * keeps the whole section off the screen instead of showing a row of zeros. The
 * total prefers the backend's count and falls back to what the payload does
 * hold, so it can never be lower than what is listed.
 */
export function coverWarningSummary(event: CompleteEvent): CoverWarningSummary {
	const warnings = Array.isArray(event.cover_warnings) ? event.cover_warnings : [];
	if (warnings.length === 0 && event.covers_skipped === undefined && event.cover_warnings_omitted === undefined) {
		return EMPTY_SUMMARY;
	}
	const omitted = Number.isFinite(event.cover_warnings_omitted) ? Math.max(0, event.cover_warnings_omitted ?? 0) : 0;
	const listed = warnings.length + omitted;
	const total = Number.isFinite(event.covers_skipped) ? Math.max(event.covers_skipped ?? 0, listed) : listed;
	return { total, warnings, omitted };
}
