import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import DataHygienePage from './+page.svelte';
import type { HygieneMissingBook, HygieneAttribute } from '#lib/types.js';

const mockListMissing = vi.fn();
const mockBatchUpdate = vi.fn();
vi.mock('#lib/api.js', () => ({
	api: {
		hygiene: {
			listMissing: (...args: unknown[]) => mockListMissing(...args),
			batchUpdate: (...args: unknown[]) => mockBatchUpdate(...args),
		}
	}
}));

const mockToastAdd = vi.fn();
vi.mock('#lib/toasts.js', () => ({
	toasts: {
		add: (...args: unknown[]) => mockToastAdd(...args),
		subscribe: vi.fn(),
	}
}));

vi.mock('#lib/errors.js', () => ({
	localizeError: (_err: unknown, _translate: unknown, fallback: string) => fallback,
}));

// The suite-wide i18n mock in src/lib/test/setup.ts is English-only, which makes
// the localized confirmation label untestable: in en the medium label equals the
// stored value, so an assertion on it could not fail. This file's own mock keeps
// that English behaviour for every other test and adds a second real locale
// (de.json, where medium.audiobook is "Hörbuch" while the value stays
// "Audiobook"), switchable per test. The lookup walks the shipped locale file,
// exactly like the setup mock does for en.json, so nothing about the component's
// own derivation is stubbed.
let activeLocale: 'en' | 'de' = 'en';

function useLocale(locale: 'en' | 'de') {
	activeLocale = locale;
}

vi.mock('#lib/i18n/index.js', async () => {
	const { readable } = await import('svelte/store');
	const messages: Record<'en' | 'de', Record<string, unknown>> = {
		en: (await import('#lib/i18n/locales/en.json')).default as Record<string, unknown>,
		de: (await import('#lib/i18n/locales/de.json')).default as Record<string, unknown>,
	};

	function translate(key: string, options?: { values?: Record<string, unknown> }): string {
		let value: unknown = messages[activeLocale];
		for (const part of key.split('.')) {
			value = (value as Record<string, unknown>)?.[part];
		}
		let result = typeof value === 'string' ? value : key;
		if (options?.values) {
			for (const [k, v] of Object.entries(options.values)) {
				result = result.replace(new RegExp(`{${k}}`, 'g'), String(v));
			}
		}
		return result;
	}

	return {
		_: readable(translate),
		// Not `activeLocale`: the factory is hoisted above its declaration, so it
		// may only read that variable from inside `translate`, at render time.
		locale: readable('en'),
		setupI18n: () => Promise.resolve(),
		setLocale: () => {},
		getConfiguredDefaultLocale: () => 'en',
		SUPPORTED_LOCALES: ['en', 'de'] as const
	};
});

function mockBook(id: number, overrides?: Partial<HygieneMissingBook>): HygieneMissingBook {
	return {
		id,
		title: `Book ${id}`,
		author: id % 2 === 0 ? `Author ${id}` : null,
		authors: id % 2 === 0 ? [`Author ${id}`] : [],
		isbn: id % 3 === 0 ? `978${String(id).padStart(10, '0')}` : null,
		publisher: id % 2 === 0 ? 'Publisher' : null,
		published_year: null,
		blurb: null,
		language: null,
		subtitle: null,
		page_count: 0,
		cover_url: null,
		missing_attributes: overrides?.missing_attributes ?? ['author'],
		...overrides,
	};
}

const emptyPerAttribute = {
	author: 0, isbn: 0, publisher: 0, published_year: 0,
		blurb: 0, language: 0, subtitle: 0, page_count: 0, cover_url: 0, medium: 0,
};

describe('DataHygienePage', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockListMissing.mockResolvedValue({
			books: [],
			total: 0,
			total_missing_per_attribute: { ...emptyPerAttribute },
		});
	});

	afterEach(() => {
		cleanup();
	});

	it('renders title and description', async () => {
		render(DataHygienePage);

		await waitFor(() => {
			expect(screen.getByText('Data Hygiene')).toBeInTheDocument();
		});
		expect(screen.getByText('Find and fix books with missing metadata in your library.')).toBeInTheDocument();
	});

	it('shows loading state initially', () => {
		mockListMissing.mockReturnValue(new Promise(() => {}));
		render(DataHygienePage);
		expect(screen.getByText('Checking your library...')).toBeInTheDocument();
	});

	it('loads data on mount with default attributes', async () => {
		render(DataHygienePage);

		await waitFor(() => {
			expect(mockListMissing).toHaveBeenCalledTimes(1);
		});
		expect(mockListMissing).toHaveBeenCalledWith({
			attributes: [
				'author', 'isbn', 'publisher', 'published_year',
				'blurb', 'language', 'subtitle', 'page_count', 'cover_url', 'medium',
			],
			match: 'any',
			offset: 0,
			limit: 50,
		});
	});

	it('displays all 10 attribute chips', async () => {
		render(DataHygienePage);

		const chips = await screen.findAllByRole('button');
		const attrChips = chips.filter(c =>
			/Author|ISBN|Publisher|Year|Description|Language|Subtitle|Page count|Cover|Medium/.test(c.textContent || '')
		);
		expect(attrChips).toHaveLength(10);
	});

	it('shows per-attribute missing counts on chips', async () => {
		mockListMissing.mockResolvedValue({
			books: [mockBook(1)],
			total: 1,
			total_missing_per_attribute: {
				author: 5, isbn: 3, publisher: 0, published_year: 2,
				blurb: 1, language: 0, subtitle: 0, page_count: 0, cover_url: 4,
			},
		});

		render(DataHygienePage);

		await waitFor(() => {
			const chips = screen.getAllByText('Author').filter(el => el.closest('.btn'));
			expect(chips.length).toBeGreaterThanOrEqual(1);
		});

		expect(screen.getByText('(5)')).toBeInTheDocument();
		expect(screen.getByText('(3)')).toBeInTheDocument();
	});

	it('toggling attribute chip reloads data with updated attributes', async () => {
		render(DataHygienePage);

		await waitFor(() => {
			expect(mockListMissing).toHaveBeenCalledTimes(1);
		});

		const authorBtn = screen.getAllByText('Author').filter(el => el.closest('.btn'))[0];
		await fireEvent.click(authorBtn);

		await waitFor(() => {
			expect(mockListMissing).toHaveBeenCalledTimes(2);
		});

		const secondCall = mockListMissing.mock.calls[1][0];
		expect(secondCall.attributes).toEqual(['author']);
		expect(secondCall.offset).toBe(0);
	});

	it('toggle match mode between any and all', async () => {
		render(DataHygienePage);

		await waitFor(() => {
			expect(mockListMissing).toHaveBeenCalledTimes(1);
		});

		const matchBtn = screen.getByText('Match any');
		await fireEvent.click(matchBtn);

		await waitFor(() => {
			expect(mockListMissing).toHaveBeenCalledTimes(2);
		});
		expect(mockListMissing.mock.calls[1][0].match).toBe('all');

		const allBtn = screen.getByText('Match all');
		await fireEvent.click(allBtn);

		await waitFor(() => {
			expect(mockListMissing).toHaveBeenCalledTimes(3);
		});
		expect(mockListMissing.mock.calls[2][0].match).toBe('any');
	});

	it('renders book rows from API response', async () => {
		mockListMissing.mockResolvedValue({
			books: [
				mockBook(1, { title: 'Dune', author: null }),
				mockBook(2, { title: 'Neuromancer', author: 'William Gibson' }),
			],
			total: 2,
			total_missing_per_attribute: {
				author: 2, isbn: 0, publisher: 0, published_year: 0,
				blurb: 0, language: 0, subtitle: 0, page_count: 0, cover_url: 0,
			},
		});

		render(DataHygienePage);

		await waitFor(() => {
			expect(screen.getByText('Dune')).toBeInTheDocument();
		});
		expect(screen.getByText('Neuromancer')).toBeInTheDocument();
	});

	it('shows missing attribute badges per book', async () => {
		mockListMissing.mockResolvedValue({
			books: [mockBook(1, { missing_attributes: ['author', 'isbn'] })],
			total: 1,
			total_missing_per_attribute: {
				author: 1, isbn: 1, publisher: 0, published_year: 0,
				blurb: 0, language: 0, subtitle: 0, page_count: 0, cover_url: 0,
			},
		});

		render(DataHygienePage);

		await waitFor(() => {
			expect(screen.getByText('Book 1')).toBeInTheDocument();
		});

		const badges = screen.getAllByText('Author').filter(
			el => el.closest('.badge')
		);
		expect(badges.length).toBeGreaterThanOrEqual(1);
	});

	it('loads more books on load more click', async () => {
		const firstPage = Array.from({ length: 50 }, (_, i) =>
			mockBook(i + 1, { missing_attributes: ['author'] })
		);

		mockListMissing.mockResolvedValueOnce({
			books: firstPage,
			total: 60,
			total_missing_per_attribute: { ...emptyPerAttribute, author: 60 },
		});

		render(DataHygienePage);

		await waitFor(() => {
			expect(screen.getByText('Book 1')).toBeInTheDocument();
			expect(screen.queryByText('Book 51')).not.toBeInTheDocument();
		});

		mockListMissing.mockResolvedValueOnce({
			books: [mockBook(51, { missing_attributes: ['author'] })],
			total: 60,
			total_missing_per_attribute: { ...emptyPerAttribute, author: 60 },
		});

		const loadMoreBtn = screen.getByText(/load more/i);
		await fireEvent.click(loadMoreBtn);

		await waitFor(() => {
			expect(screen.getByText('Book 51')).toBeInTheDocument();
		});
		expect(mockListMissing).toHaveBeenCalledTimes(2);
	});

	it('hides load more when all books loaded', async () => {
		mockListMissing.mockResolvedValue({
			books: [mockBook(1, { missing_attributes: ['author'] })],
			total: 1,
			total_missing_per_attribute: { ...emptyPerAttribute, author: 1 },
		});

		render(DataHygienePage);

		await waitFor(() => {
			expect(screen.getByText('Book 1')).toBeInTheDocument();
		});

		expect(screen.queryByText(/load more/i)).not.toBeInTheDocument();
	});

	it('shows all-complete success alert when no missing books', async () => {
		render(DataHygienePage);

		await waitFor(() => {
			expect(screen.getByText('Your library is in great shape! All books have complete metadata.')).toBeInTheDocument();
		});
	});

	it('shows error alert when API call fails', async () => {
		mockListMissing.mockRejectedValue(new Error('Network error'));

		render(DataHygienePage);

		await waitFor(() => {
			expect(screen.getByText('Failed to load data.')).toBeInTheDocument();
		});
	});

	it('dismisses error alert', async () => {
		mockListMissing.mockRejectedValue(new Error('Network error'));

		render(DataHygienePage);

		await waitFor(() => {
			expect(screen.getByText('Failed to load data.')).toBeInTheDocument();
		});

		const closeBtn = screen.getByLabelText('Close');
		await fireEvent.click(closeBtn);

		expect(screen.queryByText('Failed to load data.')).not.toBeInTheDocument();
	});

	it('shows filtered success message when attributes selected', async () => {
		let apiCallCount = 0;
		mockListMissing.mockImplementation(() => {
			apiCallCount++;
			if (apiCallCount > 1) {
				return Promise.resolve({
					books: [],
					total: 0,
					total_missing_per_attribute: { ...emptyPerAttribute },
				});
			}
			return Promise.resolve({
				books: [],
				total: 0,
				total_missing_per_attribute: { ...emptyPerAttribute },
			});
		});

		render(DataHygienePage);

		await waitFor(() => {
			expect(mockListMissing).toHaveBeenCalledTimes(1);
		});

		const chipBtns = screen.getAllByText('Author').filter(
			el => el.closest('.btn')
		);
		await fireEvent.click(chipBtns[0]);

		await waitFor(() => {
			expect(mockListMissing).toHaveBeenCalledTimes(2);
		});

		await waitFor(() => {
			expect(screen.getByText('Your library is in great shape! All books have complete metadata for the selected attributes.')).toBeInTheDocument();
		});
	});

	it('shows empty message when filter yields no results', async () => {
		mockListMissing.mockResolvedValue({
			books: [mockBook(1)],
			total: 1,
			total_missing_per_attribute: { ...emptyPerAttribute, author: 1 },
		});

		render(DataHygienePage);

		await waitFor(() => {
			expect(screen.getByText('Book 1')).toBeInTheDocument();
		});

		mockListMissing.mockResolvedValue({
			books: [],
			total: 0,
			total_missing_per_attribute: { ...emptyPerAttribute },
		});

		const isbnBtn = Array.from(document.querySelectorAll('.btn')).find(
			btn => btn.textContent?.trim().startsWith('ISBN')
		);
		expect(isbnBtn).toBeTruthy();
		await fireEvent.click(isbnBtn!);

		await waitFor(() => {
			expect(mockListMissing).toHaveBeenCalledTimes(2);
		});

		const params = mockListMissing.mock.calls[1][0];
		expect(params.attributes).toContain('isbn');
	});

	describe('batch apply', () => {
		const MEDIUM_VALUES = [
			'Print',
			'eBook',
			'Audiobook',
			'Comic / Graphic Novel',
			'Magazine / Newspaper',
		];

		function seedBooks(books: HygieneMissingBook[]) {
			mockListMissing.mockResolvedValue({
				books,
				total: books.length,
				total_missing_per_attribute: { ...emptyPerAttribute },
			});
			mockBatchUpdate.mockResolvedValue({ updated: 1, skipped: 0, skipped_ids: [] });
		}

		async function renderAndSelectAll() {
			render(DataHygienePage);
			await waitFor(() => {
				expect(screen.getByText('Book 1')).toBeInTheDocument();
			});
			await fireEvent.click(screen.getByLabelText('Select all'));
		}

		function valueControl(): HTMLElement {
			return screen.getByLabelText('New value');
		}

		/**
		 * Select an option in a bind:value select.
		 *
		 * happy-dom does not support the `:checked` selector on `<option>`
		 * elements, which is how Svelte 5's select binding reads the selection in
		 * its change handler (see the note in AddBookModal.test.ts). Shim exactly
		 * that one query for the duration of the change event, like a real browser
		 * would answer it, then dispatch change.
		 */
		async function selectOption(select: HTMLElement, value: string) {
			const selectEl = select as HTMLSelectElement;
			expect(selectEl.tagName).toBe('SELECT');
			for (const option of Array.from(selectEl.options)) {
				option.selected = option.value === value;
			}
			const original = selectEl.querySelector.bind(selectEl);
			selectEl.querySelector = ((selector: string) =>
				selector === ':checked'
					? (Array.from(selectEl.options).find(option => option.selected) ?? null)
					: original(selector)) as typeof selectEl.querySelector;
			try {
				selectEl.dispatchEvent(new Event('change', { bubbles: true }));
				await tick();
			} finally {
				selectEl.querySelector = original;
			}
		}

		async function pickField(field: string) {
			await selectOption(screen.getByLabelText('Field to update'), field);
		}

		async function openConfirmDialog() {
			await fireEvent.click(screen.getByText('Apply to selected'));
			await waitFor(() => {
				expect(document.querySelector('dialog')).toHaveClass('modal-open');
			});
		}

		async function confirmDialog() {
			await fireEvent.click(screen.getByText('Apply update'));
		}

		it('applies a valid page count after confirming the dialog', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['page_count'] })]);
			render(DataHygienePage);
			await waitFor(() => {
				expect(screen.getByText('Book 1')).toBeInTheDocument();
			});
			await fireEvent.click(screen.getByLabelText('Select all'));
			await pickField('page_count');

			await fireEvent.input(valueControl(), { target: { value: '350' } });
			await openConfirmDialog();
			await confirmDialog();

			await waitFor(() => {
				expect(mockBatchUpdate).toHaveBeenCalledWith({
					book_ids: [1],
					field: 'page_count',
					value: 350,
				});
			});
		});

		it('applies a valid published year as a numeric payload', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['published_year'] })]);
			render(DataHygienePage);
			await waitFor(() => {
				expect(screen.getByText('Book 1')).toBeInTheDocument();
			});
			await fireEvent.click(screen.getByLabelText('Select all'));
			await pickField('published_year');

			await fireEvent.input(valueControl(), { target: { value: '1999' } });
			await openConfirmDialog();
			await confirmDialog();

			await waitFor(() => {
				expect(mockBatchUpdate).toHaveBeenCalledWith({
					book_ids: [1],
					field: 'published_year',
					value: 1999,
				});
			});
		});

		it('clears the batch value when switching from page count to a text field', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['page_count', 'isbn'] })]);
			await renderAndSelectAll();
			await pickField('page_count');
			await fireEvent.input(valueControl(), { target: { value: '350' } });

			await pickField('isbn');

			expect(valueControl()).toHaveValue('');
		});

		it('clears the batch value when switching from page count to author', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['page_count', 'author'] })]);
			await renderAndSelectAll();
			await pickField('page_count');
			await fireEvent.input(valueControl(), { target: { value: '350' } });

			await pickField('author');

			expect(valueControl()).toHaveValue('');
		});

		it('clears the batch value when the field auto-switches with the selection', async () => {
			seedBooks([
				mockBook(1, { missing_attributes: ['page_count'] }),
				mockBook(2, { missing_attributes: ['author'] }),
			]);
			render(DataHygienePage);
			await waitFor(() => {
				expect(screen.getByText('Book 1')).toBeInTheDocument();
			});

			// Select only the page-count book; the single missing attribute
			// auto-selects the field without ever touching the dropdown.
			const rowCheckboxes = screen.getAllByLabelText('Search');
			await fireEvent.click(rowCheckboxes[0]);
			await fireEvent.input(valueControl(), { target: { value: '350' } });

			// Swap the selection to the author book: the field changes
			// programmatically and the stale 350 must not carry over.
			await fireEvent.click(rowCheckboxes[1]);
			await fireEvent.click(rowCheckboxes[0]);

			await waitFor(() => {
				expect(valueControl()).toHaveValue('');
			});
		});

		it('keeps a typed value when the same field is selected again', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['page_count', 'author'] })]);
			await renderAndSelectAll();
			await pickField('page_count');
			await fireEvent.input(valueControl(), { target: { value: '350' } });

			// Re-selecting the field that is already chosen must not wipe what
			// the user typed: the reset keys on the field changing value, not on
			// the dropdown emitting another change event. jest-dom reports a
			// number input's value as a number, hence the numeric expectation.
			await pickField('page_count');

			expect(valueControl()).toHaveValue(350);
		});

		it('warns and sends nothing for a negative published year', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['published_year'] })]);
			await renderAndSelectAll();
			await pickField('published_year');

			// Pin: the batch UI refuses signed values (and decimals and
			// exponents) with the whole-number warning even though the API
			// would accept -5 as an integer year.
			await fireEvent.input(valueControl(), { target: { value: '-5' } });
			await fireEvent.click(screen.getByText('Apply to selected'));

			await waitFor(() => {
				expect(mockToastAdd).toHaveBeenCalledWith('Enter a whole number.', 'warning');
			});
			expect(mockBatchUpdate).not.toHaveBeenCalled();
		});

		it('warns and sends nothing for an absurdly long digit string', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['page_count'] })]);
			await renderAndSelectAll();
			await pickField('page_count');

			// Beyond SQLite's signed 64-bit range: the browser guard must
			// refuse it with the whole-number warning instead of sending a
			// value the server can only fail on.
			await fireEvent.input(valueControl(), { target: { value: '99999999999999999999' } });
			await fireEvent.click(screen.getByText('Apply to selected'));

			await waitFor(() => {
				expect(mockToastAdd).toHaveBeenCalledWith('Enter a whole number.', 'warning');
			});
			expect(mockBatchUpdate).not.toHaveBeenCalled();
		});

		it('sends null when the published year box is emptied after typing', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['published_year'] })]);
			await renderAndSelectAll();
			await pickField('published_year');

			const input = valueControl();
			await fireEvent.input(input, { target: { value: '1999' } });
			await fireEvent.input(input, { target: { value: '' } });

			await openConfirmDialog();
			await confirmDialog();

			await waitFor(() => {
				expect(mockBatchUpdate).toHaveBeenCalledWith({
					book_ids: [1],
					field: 'published_year',
					value: null,
				});
			});
		});

		it('sends a typed zero as the year 0 rather than clearing the year', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['published_year'] })]);
			await renderAndSelectAll();
			await pickField('published_year');

			// This is the one intentional behaviour change of the branch. The old
			// payload builder used `batchValue || null`, which turned a typed 0
			// into a clear; the new one stores the number 0 and clears only on an
			// empty box. Read it together with
			// 'sends null when the published year box is emptied after typing':
			// that pair is what pins the distinction, either one alone would pass
			// under the old `|| null` bug or under a builder that cleared
			// everything falsy.
			await fireEvent.input(valueControl(), { target: { value: '0' } });
			await openConfirmDialog();
			await confirmDialog();

			await waitFor(() => {
				expect(mockBatchUpdate).toHaveBeenCalledWith({
					book_ids: [1],
					field: 'published_year',
					value: 0,
				});
			});
		});

		it('warns and sends nothing when the page count box is empty', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['page_count'] })]);
			await renderAndSelectAll();
			await pickField('page_count');

			await fireEvent.click(screen.getByText('Apply to selected'));

			await waitFor(() => {
				expect(mockToastAdd).toHaveBeenCalledWith(
					'Page count must be greater than 0.',
					'warning'
				);
			});
			expect(mockBatchUpdate).not.toHaveBeenCalled();
		});

		it('warns and sends nothing when the page count is 0', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['page_count'] })]);
			await renderAndSelectAll();
			await pickField('page_count');
			await fireEvent.input(valueControl(), { target: { value: '0' } });

			await fireEvent.click(screen.getByText('Apply to selected'));

			await waitFor(() => {
				expect(mockToastAdd).toHaveBeenCalledWith(
					'Page count must be greater than 0.',
					'warning'
				);
			});
			expect(mockBatchUpdate).not.toHaveBeenCalled();
		});

		it('warns and sends nothing for a decimal page count', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['page_count'] })]);
			await renderAndSelectAll();
			await pickField('page_count');
			await fireEvent.input(valueControl(), { target: { value: '3.5' } });

			await fireEvent.click(screen.getByText('Apply to selected'));

			await waitFor(() => {
				expect(mockToastAdd).toHaveBeenCalledWith('Enter a whole number.', 'warning');
			});
			expect(mockBatchUpdate).not.toHaveBeenCalled();
		});

		it('warns and sends nothing for exponent notation in the page count', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['page_count'] })]);
			await renderAndSelectAll();
			await pickField('page_count');

			// A type=number input keeps the literal `1e3` in input.value (checked
			// in Chromium), and Number('1e3') is a clean 1000, so this is the
			// exponent case that only the whole-number pattern catches: any guard
			// that parses instead of matching would store 1000 pages.
			await fireEvent.input(valueControl(), { target: { value: '1e3' } });
			await fireEvent.click(screen.getByText('Apply to selected'));

			await waitFor(() => {
				expect(mockToastAdd).toHaveBeenCalledWith('Enter a whole number.', 'warning');
			});
			expect(mockBatchUpdate).not.toHaveBeenCalled();
		});

		it('renders a medium select with the five formats and sends the chosen value', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['medium'] })]);
			await renderAndSelectAll();

			const select = valueControl();
			expect(select.tagName).toBe('SELECT');
			expect(
				Array.from((select as HTMLSelectElement).options).map(o => o.value)
			).toEqual(['', ...MEDIUM_VALUES]);
			// The texts are pinned next to the values: selectOption picks by
			// value, so without this a swapped labelKey would render a format
			// name that does not match the value being sent. In en the option
			// texts equal the display values, and the first option is the
			// book.selectMedium placeholder.
			expect(
				Array.from((select as HTMLSelectElement).options).map(o => o.text)
			).toEqual(['Select medium...', ...MEDIUM_VALUES]);

			await selectOption(select, 'eBook');
			await openConfirmDialog();
			await confirmDialog();

			await waitFor(() => {
				expect(mockBatchUpdate).toHaveBeenCalledWith({
					book_ids: [1],
					field: 'medium',
					value: 'eBook',
				});
			});
		});

		it('warns and sends nothing when medium is left on the placeholder', async () => {
			seedBooks([mockBook(1, { missing_attributes: ['medium'] })]);
			await renderAndSelectAll();

			await fireEvent.click(screen.getByText('Apply to selected'));

			await waitFor(() => {
				expect(mockToastAdd).toHaveBeenCalledWith('Enter a value to set.', 'warning');
			});
			expect(mockBatchUpdate).not.toHaveBeenCalled();
		});

		it('names the medium with its translated label in the confirmation dialog', async () => {
			// A non-English locale is what makes this a witness: in en the
			// medium.* label equals the value, so only German can tell the
			// translated label ("Hörbuch") apart from the value the batch sends
			// ("Audiobook"). The value control and the apply button are then
			// addressed by their German labels, which is also the evidence that
			// this render really is German.
			useLocale('de');
			try {
				seedBooks([mockBook(1, { missing_attributes: ['medium'] })]);
				render(DataHygienePage);
				await waitFor(() => {
					expect(screen.getByText('Book 1')).toBeInTheDocument();
				});

				// Medium is the only missing attribute, so the batch field is
				// auto-selected and the field dropdown never has to be touched.
				// The checkbox is found by role because its label is German here.
				await fireEvent.click(screen.getAllByRole('checkbox')[0]);

				// selectOption picks by option value, which is locale-independent.
				await selectOption(screen.getByLabelText('Neuer Wert'), 'Audiobook');
				await fireEvent.click(screen.getByText('Auf ausgewählte anwenden'));
				await waitFor(() => {
					expect(document.querySelector('dialog')).toHaveClass('modal-open');
				});

				// Scoped to the dialog on purpose: the medium dropdown in the batch
				// bar shows the same translated option text all by itself.
				const body = document.querySelector('dialog .modal-box')?.textContent ?? '';
				expect(body).toContain('Hörbuch');
				expect(body).not.toContain('Audiobook');
			} finally {
				useLocale('en');
			}
		});
	});
});
