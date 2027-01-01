import {
	ACQUISITION_STATUS_VALUES,
	MEDIUM_VALUES,
	type AcquisitionStatus,
	type Medium
} from '#lib/types.js';

export const ADDBOOK_ACQUISITION_STATUS_KEY = 'librislog_addbook_acquisition_status';
export const ADDBOOK_MEDIUM_KEY = 'librislog_addbook_medium';

/** Preselected possession when nothing has been remembered yet. */
const DEFAULT_ACQUISITION_STATUS: AcquisitionStatus = 'owned';

export function isAcquisitionStatus(value: string | null): value is AcquisitionStatus {
	return value !== null && (ACQUISITION_STATUS_VALUES as readonly string[]).includes(value);
}

export function isMedium(value: string | null): value is Medium {
	return value !== null && (MEDIUM_VALUES as readonly string[]).includes(value);
}

/**
 * The possession last chosen in the add-book dialog. On a fresh browser
 * nothing has been stored at all, and any corrupt or foreign value counts
 * as absent; both cases fall back to `owned`, so a valid possession is
 * guaranteed.
 */
export function loadAddBookAcquisitionStatus(): AcquisitionStatus {
	try {
		const raw = localStorage.getItem(ADDBOOK_ACQUISITION_STATUS_KEY);
		if (isAcquisitionStatus(raw)) {
			return raw;
		}
	} catch {
		// localStorage unavailable (private mode, blocked storage)
	}
	return DEFAULT_ACQUISITION_STATUS;
}

/**
 * The medium last chosen in the add-book dialog, or empty when the last
 * selection was the empty option, nothing was stored, or the stored value
 * was corrupt or foreign.
 */
export function loadAddBookMedium(): Medium | '' {
	try {
		const raw = localStorage.getItem(ADDBOOK_MEDIUM_KEY);
		if (isMedium(raw)) {
			return raw;
		}
	} catch {
		// localStorage unavailable (private mode, blocked storage)
	}
	return '';
}

export function saveAddBookAcquisitionStatus(value: AcquisitionStatus): void {
	// No empty branch: the possession select's empty option is disabled and
	// the handler validates, so a non-empty AcquisitionStatus is the only
	// value this ever receives.
	try {
		localStorage.setItem(ADDBOOK_ACQUISITION_STATUS_KEY, value);
	} catch {
		// localStorage unavailable (private mode, blocked storage)
	}
}

export function saveAddBookMedium(value: Medium | ''): void {
	// The empty string is stored on purpose: deliberately picking the empty
	// Medium option is a selection, so the next dialog starts with no
	// medium instead of resurrecting the old one.
	try {
		localStorage.setItem(ADDBOOK_MEDIUM_KEY, value);
	} catch {
		// localStorage unavailable (private mode, blocked storage)
	}
}
