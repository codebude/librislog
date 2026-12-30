import { ACQUISITION_STATUS_VALUES, MEDIUM_VALUES } from './types.js';
import type { AcquisitionStatus, Medium } from './types.js';

export const ALERT_DURATION_MS = 5000;

// The single source for the Medium and Possession option lists of the
// production UI: form selects, filter selects, badge labels, and chart
// labels. The e2e fixtures and specs deliberately carry their own value
// lists and do not import these, so that a wrong shared table cannot confirm
// itself. What is pinned where: enum-parity.guard.test.ts pins the value
// arrays to the backend enums as a set; constants.test.ts pins these tables
// to a literal value order and label pairing, and pins every label key to a
// non-empty string in every locale catalogue. A new value belongs in the
// backend enum, in the value array in types.ts, and in one of the label-key
// records below; the option order of every select follows the value-array
// order.

export interface MediumOption {
	value: Medium;
	labelKey: string;
}

export interface AcquisitionStatusOption {
	value: AcquisitionStatus;
	labelKey: string;
}

// Exhaustive records: a new member of MEDIUM_VALUES or
// ACQUISITION_STATUS_VALUES fails svelte-check here until its label key is
// added, and the unit test then fails until all catalogues carry it.
const MEDIUM_LABEL_KEYS: Record<Medium, string> = {
	'Print': 'medium.print',
	'eBook': 'medium.ebook',
	'Audiobook': 'medium.audiobook',
	'Comic / Graphic Novel': 'medium.comic_graphic_novel',
	'Magazine / Newspaper': 'medium.magazine_newspaper'
};

const ACQUISITION_STATUS_LABEL_KEYS: Record<AcquisitionStatus, string> = {
	owned: 'acquisition.owned',
	borrowed: 'acquisition.borrowed',
	digital_access: 'acquisition.digital_access',
	to_acquire: 'acquisition.to_acquire',
	not_owned_anymore: 'acquisition.not_owned_anymore'
};

export const MEDIUM_OPTIONS: MediumOption[] = MEDIUM_VALUES.map((value) => ({
	value,
	labelKey: MEDIUM_LABEL_KEYS[value]
}));

export const ACQUISITION_OPTIONS: AcquisitionStatusOption[] = ACQUISITION_STATUS_VALUES.map(
	(value) => ({
		value,
		labelKey: ACQUISITION_STATUS_LABEL_KEYS[value]
	})
);
