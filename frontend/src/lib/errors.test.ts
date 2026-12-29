import { describe, expect, it } from 'vitest';
import { localizeBackendError, shouldShowActionToast } from './errors';

describe('shouldShowActionToast', () => {
	it('suppresses expected missing API key message', () => {
		expect(shouldShowActionToast('Missing API key')).toBe(false);
	});

	it('suppresses expected not authenticated message', () => {
		expect(shouldShowActionToast('Not authenticated')).toBe(false);
	});

	it('shows toast for other error messages', () => {
		expect(shouldShowActionToast('HTTP 500')).toBe(true);
		expect(shouldShowActionToast('Network error')).toBe(true);
	});
});

describe('localizeBackendError', () => {
	it('maps the medium validation detail to its translation key', () => {
		// The key must match the backend 422 detail character for character,
		// trailing period included (app/routers/hygiene.py).
		const err = new Error(
			'Medium must be one of: Print, eBook, Audiobook, Comic / Graphic Novel, Magazine / Newspaper.'
		);
		expect(localizeBackendError(err)).toEqual({ id: 'error.invalidMediumValue' });
	});

	it('maps the published year range detail to its translation key', () => {
		// The key matches the backend detail character for character; this one
		// has no trailing period (app/routers/hygiene.py).
		const err = new Error('published_year must be an integer no greater than 2099');
		expect(localizeBackendError(err)).toEqual({ id: 'error.publishedYearRange' });
	});
});
