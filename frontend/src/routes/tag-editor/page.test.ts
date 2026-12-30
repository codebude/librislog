import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import TagEditorPage from './+page.svelte';
import type { Book } from '#lib/types.js';

// Bulk series control on the Mass Tag Editor page (plan 93 8.4, D14, D15).
//
// `#lib/errors.js` is deliberately NOT mocked here: the acceptance point this
// file has to witness is that a server rejection reaches the screen through
// `localizeError`, so a mocked translator could only prove the page calls
// something. The suite-wide i18n mock in src/lib/test/setup.ts runs the real
// svelte-i18n formatter over en.json, which is what renders both the ICU count
// messages and `error.tooManyBooksSelected`.
const mockBooksList = vi.fn();
const mockBooksIds = vi.fn();
const mockTagsList = vi.fn();
const mockTagsBatch = vi.fn();
const mockBulkMetadata = vi.fn();

vi.mock('#lib/api.js', () => ({
	api: {
		books: {
			list: (...args: unknown[]) => mockBooksList(...args),
			ids: (...args: unknown[]) => mockBooksIds(...args),
			get: vi.fn(),
			suggestions: {
				tags: vi.fn().mockResolvedValue([]),
				authors: vi.fn().mockResolvedValue([]),
				publishers: vi.fn().mockResolvedValue([])
			}
		},
		tags: {
			list: (...args: unknown[]) => mockTagsList(...args),
			batch: (...args: unknown[]) => mockTagsBatch(...args)
		},
		hygiene: {
			bulkMetadata: (...args: unknown[]) => mockBulkMetadata(...args)
		}
	}
}));

const mockToastAdd = vi.fn();
vi.mock('#lib/toasts.js', () => ({
	toasts: {
		add: (...args: unknown[]) => mockToastAdd(...args),
		subscribe: vi.fn()
	}
}));

function mockBook(id: number, overrides?: Partial<Book>): Book {
	return {
		id,
		title: `Book ${id}`,
		subtitle: null,
		author: `Author ${id}`,
		authors: [`Author ${id}`],
		isbn: null,
		cover_url: null,
		publisher: null,
		published_year: null,
		series: null,
		volume_number: null,
		page_count: null,
		language: null,
		tags: null,
		notes: null,
		blurb: null,
		rating: null,
		reading_status: 'want_to_read',
		acquisition_status: 'owned',
		medium: null,
		date_added: '2026-01-01T00:00:00Z',
		date_started: null,
		date_finished: null,
		...overrides
	};
}

function seedBooks(count: number) {
	mockBooksList.mockResolvedValue({
		books: Array.from({ length: count }, (_, i) => mockBook(i + 1)),
		total: count
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	seedBooks(2);
	mockTagsList.mockResolvedValue({ tags: [] });
	mockBooksIds.mockResolvedValue({ ids: [] });
	mockTagsBatch.mockResolvedValue({
		books_changed: 0,
		links_added: 0,
		links_removed: 0,
		created_tags: [],
		deleted_tags: []
	});
	mockBulkMetadata.mockResolvedValue({ updated: 2, skipped: 0, skipped_ids: [] });
});

afterEach(() => {
	cleanup();
});

/**
 * Select an option in a `bind:value` select.
 *
 * happy-dom does not support the `:checked` selector on `<option>` elements,
 * which is how Svelte 5's select binding reads the selection in its change
 * handler (see the note in AddBookModal.test.ts and the same helper in
 * src/routes/data-hygiene/page.test.ts). Shim that one query for the duration
 * of the change event, then dispatch change.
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
			? (Array.from(selectEl.options).find((option) => option.selected) ?? null)
			: original(selector)) as typeof selectEl.querySelector;
	try {
		selectEl.dispatchEvent(new Event('change', { bubbles: true }));
		await tick();
	} finally {
		selectEl.querySelector = original;
	}
}

async function renderAndWaitForTable() {
	render(TagEditorPage);
	await waitFor(() => {
		expect(screen.getByText('Book 1')).toBeInTheDocument();
	});
}

async function selectBooks(titles: string[]) {
	for (const title of titles) {
		await fireEvent.click(screen.getByLabelText(title));
	}
}

function fieldSelect(): HTMLElement {
	return screen.getByLabelText('Field to set');
}

function seriesInput(): HTMLElement {
	return screen.getByLabelText('Series name');
}

async function openSeriesDialog(titles = ['Book 1', 'Book 2'], value = 'Earthsea') {
	await selectBooks(titles);
	await selectOption(fieldSelect(), 'series');
	await fireEvent.input(seriesInput(), { target: { value } });
	await fireEvent.click(screen.getByText('Set series'));
	await waitFor(() => {
		expect(document.querySelector('dialog')).toHaveClass('modal-open');
	});
}

function dialogText(): string {
	return document.querySelector('dialog .modal-box')?.textContent ?? '';
}

/**
 * The two counted interpolations of the bulk confirmation, read apart.
 *
 * `dialogText()` cannot tell them apart: it concatenates the whole box, so a
 * title that names one count and a body that names another still contains both
 * sentences and passes. Under 'Select all N matching' that is the dangerous
 * case, because the box is the only place the user learns how many books the
 * write covers before agreeing to it. Each assertion below therefore names one
 * node.
 */
function dialogTitleText(): string {
	return document.querySelector('dialog .modal-box h3')?.textContent?.trim() ?? '';
}

function dialogBodyText(): string {
	return document.querySelector('dialog .modal-box p')?.textContent?.trim() ?? '';
}

/**
 * Select 'all N matching' and open the bulk series confirmation.
 *
 * `holdReload` keeps the list request that follows the last write pending. That
 * is the only way to see the confirmation over the moment `loadData` has
 * already emptied the selection, and it is the moment where a count read from
 * the live selection stops matching the count that was confirmed.
 */
async function openAllMatchingConfirmation(count: number, holdReload = false): Promise<number[]> {
	const many = Array.from({ length: count }, (_, i) => mockBook(i + 1));
	mockBooksList.mockResolvedValue({ books: many.slice(0, 50), total: count });
	mockBooksIds.mockResolvedValue({ ids: many.map((book) => book.id) });
	render(TagEditorPage);
	await waitFor(() => {
		expect(screen.getByText('Book 1')).toBeInTheDocument();
	});

	await fireEvent.click(screen.getByText(`Select all ${count} books matching these filters`));
	await waitFor(() => {
		expect(screen.getByText(`All ${count} matching books selected`)).toBeInTheDocument();
	});

	await selectOption(fieldSelect(), 'series');
	await fireEvent.input(seriesInput(), { target: { value: 'Earthsea' } });
	await fireEvent.click(screen.getByText('Set series'));
	await waitFor(() => {
		expect(document.querySelector('dialog')).toHaveClass('modal-open');
	});

	if (holdReload) {
		mockBooksList.mockImplementation(() => new Promise<never>(() => {}));
	}
	return many.map((book) => book.id);
}

describe('TagEditorPage bulk series control', () => {
	it('is absent while nothing is selected and appears in the action bar once something is', async () => {
		await renderAndWaitForTable();

		expect(screen.queryByLabelText('Field to set')).not.toBeInTheDocument();
		expect(screen.queryByText('Set series')).not.toBeInTheDocument();

		await selectBooks(['Book 1']);

		const select = fieldSelect();
		expect(select).toBeInTheDocument();
		// The bar is the page's own fixed action bar; the control must live in
		// it rather than in a new panel or a new tab (plan 93 8.4 and 14.10).
		expect(select.closest('.fixed.bottom-0')).not.toBeNull();
		expect(screen.getByText('Set series').closest('.fixed.bottom-0')).not.toBeNull();
		// The plan records that this page has no tabs and must not grow any.
		expect(document.querySelectorAll('[role="tab"], [role="tablist"]')).toHaveLength(0);
	});

	it('offers exactly the one bulk-settable field, series', async () => {
		await renderAndWaitForTable();
		await selectBooks(['Book 1']);

		const options = Array.from((fieldSelect() as HTMLSelectElement).options);
		// Values are pinned because the value is what reaches the endpoint,
		// texts because a swapped label key still yields a selectable pair.
		expect(options.map((o) => o.value)).toEqual(['', 'series']);
		expect(options.map((o) => o.text)).toEqual(['Select a field...', 'Series']);
	});

	it('names the affected count in the confirmation and sends nothing before it', async () => {
		await renderAndWaitForTable();
		await selectBooks(['Book 1', 'Book 2']);
		await selectOption(fieldSelect(), 'series');
		await fireEvent.input(seriesInput(), { target: { value: 'Earthsea' } });

		await fireEvent.click(screen.getByText('Set series'));
		await waitFor(() => {
			expect(document.querySelector('dialog')).toHaveClass('modal-open');
		});

		const text = dialogText();
		expect(text).toContain('Set the series on 2 books?');
		// D15: a bulk set overwrites and there is no undo, so the plain
		// replacement statement belongs in the dialog next to the count.
		expect(text).toContain('This replaces the series of all 2 selected books with "Earthsea".');
		expect(text).toContain('This cannot be undone.');
		expect(mockBulkMetadata).not.toHaveBeenCalled();
	});

	it('declines the selected count in the confirmation title', async () => {
		mockBooksList.mockResolvedValue({ books: [mockBook(1)], total: 1 });
		await renderAndWaitForTable();
		await selectBooks(['Book 1']);
		await selectOption(fieldSelect(), 'series');
		await fireEvent.input(seriesInput(), { target: { value: 'Earthsea' } });

		await fireEvent.click(screen.getByText('Set series'));
		await waitFor(() => {
			expect(document.querySelector('dialog')).toHaveClass('modal-open');
		});

		expect(dialogText()).toContain('Set the series on 1 book?');
	});

	it('sends nothing when the confirmation is cancelled', async () => {
		await renderAndWaitForTable();
		await openSeriesDialog();

		await fireEvent.click(screen.getByText('Cancel'));

		expect(mockBulkMetadata).not.toHaveBeenCalled();
		await waitFor(() => {
			expect(document.querySelector('dialog')).not.toHaveClass('modal-open');
		});
	});

	it('sends one request with the exact payload when the confirmation is accepted', async () => {
		await renderAndWaitForTable();
		await openSeriesDialog();

		await fireEvent.click(screen.getByText('Apply changes'));

		await waitFor(() => {
			expect(mockBulkMetadata).toHaveBeenCalledTimes(1);
		});
		expect(mockBulkMetadata).toHaveBeenCalledWith({
			book_ids: [1, 2],
			field: 'series',
			value: 'Earthsea'
		});
	});

	it('reports the updated and skipped counts of a successful run', async () => {
		mockBulkMetadata.mockResolvedValue({ updated: 1, skipped: 1, skipped_ids: [2] });
		await renderAndWaitForTable();
		await openSeriesDialog();

		await fireEvent.click(screen.getByText('Apply changes'));

		await waitFor(() => {
			expect(mockToastAdd).toHaveBeenCalledWith(
				'Series set on 1 book. 1 already had that series.',
				'success'
			);
		});
	});

	it('refuses an empty value and never sends null', async () => {
		await renderAndWaitForTable();
		await selectBooks(['Book 1']);
		await selectOption(fieldSelect(), 'series');

		// The lead ruling for this round: a bulk clear is irreversible across a
		// whole selection, so the control requires a non-empty value and must
		// not reach the endpoint with null. Whitespace is empty here, and the
		// dialog must not even open.
		await fireEvent.input(seriesInput(), { target: { value: '   ' } });
		await fireEvent.click(screen.getByText('Set series'));

		await waitFor(() => {
			expect(mockToastAdd).toHaveBeenCalledWith('Enter a series name to set.', 'warning');
		});
		expect(document.querySelector('dialog')).not.toHaveClass('modal-open');
		expect(mockBulkMetadata).not.toHaveBeenCalled();
	});

	it('refuses a value whose field was never chosen, and says which is missing', async () => {
		await renderAndWaitForTable();
		await selectBooks(['Book 1']);
		// The series input renders before a field is picked, so a user can type
		// a name and press the button straight away. That must not be answered
		// with "enter a series name".
		await fireEvent.input(seriesInput(), { target: { value: 'Earthsea' } });
		await fireEvent.click(screen.getByText('Set series'));

		await waitFor(() => {
			expect(mockToastAdd).toHaveBeenCalledWith('Choose which field to set.', 'warning');
		});
		expect(document.querySelector('dialog')).not.toHaveClass('modal-open');
		expect(mockBulkMetadata).not.toHaveBeenCalled();
	});

	it('surfaces the shared over-limit 422 as the localized message, not the raw detail', async () => {
		// The page chunks at CHUNK_SIZE = 500 and the input caps the value at 255
		// characters, so a live run reaches this 422 only through a race or a
		// changed server limit. The rejection is driven from the mock on purpose:
		// what this pins is that the page hands the error to localizeError, so
		// the shared detail (frontend/src/lib/errors.ts:28) is translated and
		// the server sentence never reaches the screen.
		mockBulkMetadata.mockRejectedValue(new Error('At most 500 books can be updated at once'));
		await renderAndWaitForTable();
		await openSeriesDialog();

		await fireEvent.click(screen.getByText('Apply changes'));

		await waitFor(() => {
			expect(mockToastAdd).toHaveBeenCalledWith(
				'Too many books selected. Please select at most 500 at a time.',
				'error'
			);
		});
		const rawShown = mockToastAdd.mock.calls.some(
			(call) => call[0] === 'At most 500 books can be updated at once'
		);
		expect(rawShown).toBe(false);
	});

	it('falls back to its own failure sentence when the rejection is not an Error', async () => {
		// A rejection that carries no message at all is the only shape that
		// reaches the page's own sentence: `localizeError` fails open for an
		// unmapped message and shows it verbatim (frontend/src/lib/errors.ts:75),
		// which is what the test above pins for a mapped one.
		mockBulkMetadata.mockRejectedValue('boom');
		await renderAndWaitForTable();
		await openSeriesDialog();

		await fireEvent.click(screen.getByText('Apply changes'));

		await waitFor(() => {
			const failures = mockToastAdd.mock.calls.filter((call) => call[1] === 'error');
			expect(failures.length).toBeGreaterThan(0);
			expect(failures[failures.length - 1][0]).toBe(
				'Series update failed. Series already applied are kept; retry to finish.'
			);
		});
	});

	it('takes the all matching selection, not the empty checkbox set', async () => {
		// 'Select all N matching' empties selectedIds and fills allMatchingIds,
		// so a control that read only the checkboxes would quietly send an empty
		// id list here. The tag flow reads the same pair, so this pins the bulk
		// series control to the same notion of "the selection".
		const ids = await openAllMatchingConfirmation(60);

		// The count the user agrees to must be the count the request carries.
		// Title and body are separate interpolations, so each is asserted on its
		// own node: reading the box as one string would let a title and a body
		// that disagree about the count pass.
		expect(dialogTitleText()).toBe('Set the series on 60 books?');
		expect(dialogBodyText()).toBe('This replaces the series of all 60 selected books with "Earthsea".');
		expect(dialogText()).not.toContain('on 0 books?');
		expect(dialogText()).not.toContain('all 0 selected');

		await fireEvent.click(screen.getByText('Apply changes'));

		await waitFor(() => {
			expect(mockBulkMetadata).toHaveBeenCalledTimes(1);
		});
		const payload = mockBulkMetadata.mock.calls[0][0];
		expect(payload.book_ids).toEqual(ids);
		expect(payload.field).toBe('series');
		expect(payload.value).toBe('Earthsea');
	});

	it('keeps naming the full count in the confirmation title while the write is in flight', async () => {
		// The confirmation is the D15 safety mechanism, so it has to keep naming
		// the number it named when the user said yes. A count that reads the live
		// selection instead of the confirmed snapshot still looks right at click
		// time, because the page's own selectedCount already folds in the
		// all-matching ids, and only turns into '0 books' once the reload after
		// the last request has emptied the selection. So this belongs in that
		// window, with the reload held open, and not only before the click.
		// Title and body are two interpolations, so they get two tests: one
		// failing test per mutated interpolation is what makes a mutation report
		// which node was changed.
		await openAllMatchingConfirmation(60, true);
		await fireEvent.click(screen.getByText('Apply changes'));
		await waitFor(() => {
			expect(mockBulkMetadata).toHaveBeenCalledTimes(1);
		});

		// Witness that this really is the diverging window: the action bar only
		// mounts while selectedCount is above zero, so its disappearance proves
		// the live count is 0 here. The confirmation therefore has to be naming a
		// number that cannot have come from the live selection.
		await waitFor(() => {
			expect(screen.queryByText('Field to set')).not.toBeInTheDocument();
		});
		await waitFor(() => {
			expect(dialogTitleText()).toBe('Set the series on 60 books?');
		});
	});

	it('keeps naming the full count in the confirmation body while the write is in flight', async () => {
		// The replacement statement of D15, same window as the test above.
		await openAllMatchingConfirmation(60, true);
		await fireEvent.click(screen.getByText('Apply changes'));
		await waitFor(() => {
			expect(mockBulkMetadata).toHaveBeenCalledTimes(1);
		});
		await waitFor(() => {
			expect(mockBooksList).toHaveBeenCalledTimes(2);
		});

		expect(dialogBodyText()).toBe('This replaces the series of all 60 selected books with "Earthsea".');
	});

	it('splits a selection larger than one chunk into one request per 500 books', async () => {
		mockBulkMetadata
			.mockResolvedValueOnce({ updated: 500, skipped: 0, skipped_ids: [] })
			.mockResolvedValueOnce({ updated: 250, skipped: 0, skipped_ids: [] });
		await openAllMatchingConfirmation(750);

		await fireEvent.click(screen.getByText('Apply changes'));

		await waitFor(() => {
			expect(mockBulkMetadata).toHaveBeenCalledTimes(2);
		});
		expect(mockBulkMetadata.mock.calls[0][0].book_ids).toHaveLength(500);
		expect(mockBulkMetadata.mock.calls[1][0].book_ids).toHaveLength(250);
		// The two chunks are one operation, so the user is told the total.
		await waitFor(() => {
			expect(mockToastAdd).toHaveBeenCalledWith(
				'Series set on 750 books. 0 already had that series.',
				'success'
			);
		});
	});

	it('keeps the tag flow working on its own apply button', async () => {
		// The bulk series control must not disturb the existing batch tag edit:
		// that still goes through api.tags.batch and not the new endpoint.
		await renderAndWaitForTable();
		await selectBooks(['Book 1']);
		// TagInput in list mode commits a chip on Enter only, so the tag has to
		// be committed before the apply button has any work to do.
		const addTags = screen.getByPlaceholderText('Add tags...');
		await fireEvent.input(addTags, { target: { value: 'shelf' } });
		await fireEvent.keyDown(addTags, { key: 'Enter' });
		await fireEvent.click(screen.getByText('Apply to selected'));
		await waitFor(() => {
			expect(document.querySelector('dialog')).toHaveClass('modal-open');
		});

		await fireEvent.click(screen.getByText('Apply changes'));

		await waitFor(() => {
			expect(mockTagsBatch).toHaveBeenCalledTimes(1);
		});
		expect(mockBulkMetadata).not.toHaveBeenCalled();
	});
});
