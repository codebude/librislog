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

	it('maps the rich import conflict detail to the shared ISBN conflict key', () => {
		// The import pre-check (app/routers/import_.py) answers 409 with the ISBN
		// and internal row id embedded; the ISBN and id are dropped, one
		// translated sentence is shown for both conflict shapes.
		const err = new Error('A book with ISBN 9780441013593 already exists (id=42).');
		expect(localizeBackendError(err)).toEqual({ id: 'error.isbnAlreadyExists' });
	});

	it('maps a rich import conflict whose ISBN value contains a space', () => {
		// The endpoint interpolates the submitted isbn string unvalidated
		// (no schema validator), so the embedded value can hold whitespace.
		const err = new Error('A book with ISBN 978 0441 01359 3 already exists (id=42).');
		expect(localizeBackendError(err)).toEqual({ id: 'error.isbnAlreadyExists' });
	});

	it('does not treat an array-shaped validation detail as a string message', () => {
		// FastAPI returns array-shaped `detail` values for Pydantic validation
		// errors and api.ts assigns them verbatim, so Error.message is not
		// necessarily a string here. The helper must not throw on it.
		const err = new Error('HTTP 422');
		err.message = [{ loc: ['body', 'isbn'], msg: 'value is not a valid string' }] as unknown as string;
		expect(localizeBackendError(err)).toEqual({ id: 'Unknown error' });
	});
});
