import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { ACQUISITION_STATUS_VALUES } from '#lib/types.js';
import {
	ADDBOOK_ACQUISITION_STATUS_KEY,
	ADDBOOK_MEDIUM_KEY,
	loadAddBookAcquisitionStatus,
	loadAddBookMedium,
	saveAddBookAcquisitionStatus,
	saveAddBookMedium
} from './addBookDefaults';

describe('addBookDefaults store', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('defaults to owned possession and no medium when nothing is stored', () => {
		expect(loadAddBookAcquisitionStatus()).toBe('owned');
		expect(loadAddBookMedium()).toBe('');
	});

	it('round trips a valid possession and medium pair', () => {
		saveAddBookAcquisitionStatus('borrowed');
		saveAddBookMedium('Comic / Graphic Novel');

		expect(localStorage.getItem(ADDBOOK_ACQUISITION_STATUS_KEY)).toBe('borrowed');
		expect(localStorage.getItem(ADDBOOK_MEDIUM_KEY)).toBe('Comic / Graphic Novel');
		expect(loadAddBookAcquisitionStatus()).toBe('borrowed');
		expect(loadAddBookMedium()).toBe('Comic / Graphic Novel');
	});

	it('treats corrupt or foreign stored values as absent', () => {
		for (const garbage of ['', 'Owned', 'PRINT', 'not_a_value', '{"a":1}', '0']) {
			localStorage.setItem(ADDBOOK_ACQUISITION_STATUS_KEY, garbage);
			localStorage.setItem(ADDBOOK_MEDIUM_KEY, garbage);
			expect(loadAddBookAcquisitionStatus()).toBe('owned');
			expect(loadAddBookMedium()).toBe('');
		}
	});

	it('never stores anything while merely reading, and always returns a valid possession', () => {
		// Pins the guarantee the dialog relies on instead of a defensive
		// branch: loadAddBookAcquisitionStatus cannot hand out an empty or
		// invalid value, and loading never writes to storage, so a fresh
		// browser that has picked nothing has nothing stored.
		localStorage.setItem(ADDBOOK_ACQUISITION_STATUS_KEY, 'not_a_value');
		const values = [null, '', 'garbage', 'not_a_value', 'Owned'];
		for (const value of values) {
			if (value === null) {
				localStorage.removeItem(ADDBOOK_ACQUISITION_STATUS_KEY);
			} else {
				localStorage.setItem(ADDBOOK_ACQUISITION_STATUS_KEY, value);
			}
			expect(ACQUISITION_STATUS_VALUES).toContain(loadAddBookAcquisitionStatus());
			expect(loadAddBookAcquisitionStatus()).not.toBe('');
		}
		localStorage.removeItem(ADDBOOK_ACQUISITION_STATUS_KEY);
		loadAddBookAcquisitionStatus();
		loadAddBookMedium();
		expect(localStorage.getItem(ADDBOOK_ACQUISITION_STATUS_KEY)).toBeNull();
		expect(localStorage.getItem(ADDBOOK_MEDIUM_KEY)).toBeNull();
	});

	it('a deliberate empty medium write is remembered as no medium', () => {
		saveAddBookMedium('Audiobook');
		saveAddBookMedium('');

		expect(localStorage.getItem(ADDBOOK_MEDIUM_KEY)).toBe('');
		expect(loadAddBookMedium()).toBe('');
	});

	it('survives a localStorage that throws on reads and writes', () => {
		vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
			throw new Error('storage blocked');
		});
		expect(() => loadAddBookAcquisitionStatus()).not.toThrow();
		expect(loadAddBookAcquisitionStatus()).toBe('owned');
		expect(loadAddBookMedium()).toBe('');

		vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
			throw new Error('storage blocked');
		});
		expect(() => saveAddBookAcquisitionStatus('borrowed')).not.toThrow();
		expect(() => saveAddBookMedium('Print')).not.toThrow();
	});
});
