import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/svelte';
import { writable } from 'svelte/store';
import BookDetailDialog from './BookDetailDialog.svelte';
import { setTimezone } from '#lib/stores/timezone.js';
import type { Book, ReadingProgressEntry } from '#lib/types.js';

vi.mock('svelte-chartjs', () => ({
	Line: vi.fn().mockImplementation(() => ({ default: {} })),
}));

/**
 * The answers the dialog's API calls give when a test says nothing. They live
 * here because `beforeEach` resets the mocks completely, which clears the
 * implementation as well as the recorded calls.
 */
const apiDefaults = {
	progressList: async (_bookId: number): Promise<ReadingProgressEntry[]> => [],
	progressCreate: async (bookId: number, page: number): Promise<ReadingProgressEntry> => ({ id: 1, book_id: bookId, page, created_at: '2024-01-01T00:00:00Z', updated_at: '2024-01-01T00:00:00Z' }),
	progressUpdate: async (bookId: number, entryId: number, data: { created_at: string }): Promise<ReadingProgressEntry> => ({ id: entryId, book_id: bookId, page: 150, created_at: data.created_at, updated_at: data.created_at }),
	progressDelete: async (_bookId: number, _entryId: number): Promise<void> => {},
	booksDelete: async (_id: number): Promise<void> => {},
	booksUpdate: async (id: number, data: Partial<Book>) => ({ ...mockBook, ...data, id }),
	toastsAdd: (..._args: unknown[]): void => {},
	reviewGet: async (_bookId: number): Promise<unknown> => null,
	reviewUpsert: async (_bookId: number, _data: unknown): Promise<unknown> => undefined,
	reviewDelete: async (_bookId: number): Promise<void> => {}
};

const mockProgressList = vi.fn(apiDefaults.progressList);
const mockProgressCreate = vi.fn(apiDefaults.progressCreate);
const mockProgressUpdate = vi.fn(apiDefaults.progressUpdate);
const mockProgressDelete = vi.fn(apiDefaults.progressDelete);
const mockBooksDelete = vi.fn(apiDefaults.booksDelete);
const mockBooksUpdate = vi.fn(apiDefaults.booksUpdate);
const mockToastsAdd = vi.fn(apiDefaults.toastsAdd);

const mockReviewGet = vi.fn(apiDefaults.reviewGet);
const mockReviewUpsert = vi.fn(apiDefaults.reviewUpsert);
const mockReviewDelete = vi.fn(apiDefaults.reviewDelete);

/** Back to the answers above, with every recorded call forgotten. */
function resetApiMocks(): void {
	mockProgressList.mockReset().mockImplementation(apiDefaults.progressList);
	mockProgressCreate.mockReset().mockImplementation(apiDefaults.progressCreate);
	mockProgressUpdate.mockReset().mockImplementation(apiDefaults.progressUpdate);
	mockProgressDelete.mockReset().mockImplementation(apiDefaults.progressDelete);
	mockBooksDelete.mockReset().mockImplementation(apiDefaults.booksDelete);
	mockBooksUpdate.mockReset().mockImplementation(apiDefaults.booksUpdate);
	mockToastsAdd.mockReset().mockImplementation(apiDefaults.toastsAdd);
	mockReviewGet.mockReset().mockImplementation(apiDefaults.reviewGet);
	mockReviewUpsert.mockReset().mockImplementation(apiDefaults.reviewUpsert);
	mockReviewDelete.mockReset().mockImplementation(apiDefaults.reviewDelete);
}

vi.mock('#lib/api.js', () => ({
	api: {
		books: {
			update: (id: number, data: Partial<Book>) => mockBooksUpdate(id, data),
			review: {
				get: (bookId: number) => mockReviewGet(bookId),
				upsert: (bookId: number, data: unknown) => mockReviewUpsert(bookId, data),
				delete: (bookId: number) => mockReviewDelete(bookId)
			},
			progress: {
				list: (bookId: number) => mockProgressList(bookId),
				create: (bookId: number, page: number) => mockProgressCreate(bookId, page),
				update: (bookId: number, entryId: number, data: { created_at: string }) => mockProgressUpdate(bookId, entryId, data),
				delete: (bookId: number, entryId: number) => mockProgressDelete(bookId, entryId)
			},
			delete: (id: number) => mockBooksDelete(id)
		}
	}
}));

vi.mock('#lib/toasts.js', () => ({
	toasts: {
		add: (...args: unknown[]) => mockToastsAdd(...args),
		remove: vi.fn(),
		subscribe: vi.fn()
	}
}));

const mockBook = {
	id: 1,
	title: 'Test Book',
	subtitle: 'A subtitle',
	author: 'Test Author',
	authors: ['Test Author'],
	isbn: '9781234567890',
	publisher: 'Test Publisher',
	published_year: 2024,
	series: null,
	volume_number: null,
	page_count: 300,
	language: 'en',
	tags: 'fiction,classic',
	notes: 'Some notes',
	blurb: 'A long description that exceeds three hundred characters for testing truncation logic in the component. '.repeat(5),
	rating: 4,
	reading_status: 'currently_reading' as const,
	acquisition_status: 'owned' as const,
	medium: null,
	date_added: '2024-01-01T00:00:00Z',
	date_started: '2024-02-01T00:00:00Z',
	date_finished: null,
	cover_url: 'http://example.com/cover.jpg'
};

describe('BookDetailDialog', () => {
	beforeEach(() => {
		// Reset, not clear: a test that replaced an answer must not leak it into
		// the next one. The defaults above are what the mocks go back to.
		resetApiMocks();
		setTimezone('UTC');
	});

	afterEach(() => {
		cleanup();
		setTimezone('UTC');
	});

	it('shows the not owned anymore label for a formerly owned book', async () => {
		render(BookDetailDialog, {
			props: { book: { ...mockBook, reading_status: 'read', acquisition_status: 'not_owned_anymore' }, open: true }
		});
		await waitFor(() => {
			expect(screen.getByText('Not owned anymore')).toBeInTheDocument();
		});
	});

	it('does not render when closed', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: false } });
		expect(screen.queryByText('Test Book')).not.toBeInTheDocument();
	});

	it('renders book details when open', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		expect(screen.getByText('Test Book')).toBeInTheDocument();
		expect(screen.getByText('Test Author')).toBeInTheDocument();
	});

	it('shows cover image', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		const img = screen.getByAltText('Cover of Test Book');
		expect(img).toHaveAttribute('src', 'http://example.com/cover.jpg');
	});

	it('shows reading status badge', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		expect(screen.getByText('Currently Reading')).toBeInTheDocument();
	});

	it('shows ISBN', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		expect(screen.getByText('9781234567890')).toBeInTheDocument();
	});

	it('shows rating with StarRating component', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		expect(screen.getByRole('slider', { name: 'Rating' })).toBeInTheDocument();
	});

	function mockSliderRect(slider: HTMLElement) {
		Element.prototype.setPointerCapture = vi.fn();
		vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
			x: 0, y: 0, left: 0, top: 0, width: 1000, height: 20, right: 1000, bottom: 20, toJSON: () => ({})
		} as DOMRect);
	}

	it('updates rating and shows toast when star is clicked', async () => {
		mockBooksUpdate.mockResolvedValue({ ...mockBook, rating: 3 });
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		const slider = screen.getByRole('slider', { name: 'Rating' });
		mockSliderRect(slider);
		await fireEvent.pointerDown(slider, { clientX: 550, pointerId: 1, button: 0, isPrimary: true }); // right half of star 3
		await fireEvent.pointerUp(slider, { clientX: 550, pointerId: 1, button: 0, isPrimary: true });
		await waitFor(() => {
			expect(mockBooksUpdate).toHaveBeenCalledWith(1, { rating: 3 });
			expect(mockToastsAdd).toHaveBeenCalledWith('Rating saved', 'success', 2000);
		});
	});

	it('shows error toast on rating update failure', async () => {
		mockBooksUpdate.mockRejectedValue(new Error('Network error'));
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		const slider = screen.getByRole('slider', { name: 'Rating' });
		mockSliderRect(slider);
		await fireEvent.pointerDown(slider, { clientX: 950, pointerId: 1, button: 0, isPrimary: true }); // right half of star 5
		await fireEvent.pointerUp(slider, { clientX: 950, pointerId: 1, button: 0, isPrimary: true });
		await waitFor(() => {
			expect(mockToastsAdd).toHaveBeenCalledWith('Network error', 'error');
		});
	});

	it('reverts the displayed rating to the last confirmed value when a save fails', async () => {
		const book = { ...mockBook, rating: 4 };
		let rejectSave!: (reason: unknown) => void;
		mockBooksUpdate.mockImplementation(
			() =>
				new Promise((_resolve, reject) => {
					rejectSave = reject;
				})
		);
		render(BookDetailDialog, { props: { book, open: true } });
		const slider = screen.getByRole('slider', { name: 'Rating' });

		await fireEvent.keyDown(slider, { key: 'ArrowRight' });
		// Optimistically applied to the dialog book object first...
		expect(book.rating).toBe(4.1);
		rejectSave(new Error('Network error'));
		// ...then rolled back to the confirmed 4 after the failure toast.
		await waitFor(() => {
			expect(mockToastsAdd).toHaveBeenCalledWith('Network error', 'error');
		});
		await waitFor(() => {
			expect(book.rating).toBe(4);
		});
	});

	it('coalesces rapid rating saves into first plus latest only', async () => {
		const book = { ...mockBook, rating: 4 };
		const resolvers: ((value: unknown) => void)[] = [];
		mockBooksUpdate.mockImplementation(
			(_id: number, data: Partial<Book>) =>
				new Promise<Book>((resolve) => {
					resolvers.push(() => resolve({ ...book, rating: data.rating ?? null }));
				})
		);
		const { rerender } = render(BookDetailDialog, { props: { book, open: true } });
		const slider = screen.getByRole('slider', { name: 'Rating' });

		await fireEvent.keyDown(slider, { key: 'ArrowRight' });
		await rerender({ book, open: true });
		await fireEvent.keyDown(slider, { key: 'ArrowRight' });
		await rerender({ book, open: true });
		await fireEvent.keyDown(slider, { key: 'ArrowRight' });

		// Only the first PATCH is in flight; 4.2 was coalesced away, 4.3 queued.
		expect(mockBooksUpdate).toHaveBeenCalledTimes(1);
		expect(mockBooksUpdate).toHaveBeenCalledWith(1, { rating: 4.1 });
		expect(book.rating).toBe(4.3);

		resolvers[0](undefined);
		await waitFor(() => {
			expect(mockBooksUpdate).toHaveBeenCalledTimes(2);
		});
		expect(mockBooksUpdate).toHaveBeenLastCalledWith(1, { rating: 4.3 });

		resolvers[1](undefined);
		await waitFor(() => {
			expect(book.rating).toBe(4.3);
		});
		expect(mockBooksUpdate).toHaveBeenCalledTimes(2);

		// A subsequent failed save rolls back to the coalesced confirmed 4.3,
		// not to any intermediate value.
		const bookAfter = { ...book };
		await rerender({ book: bookAfter, open: true });
		let rejectSave!: (reason: unknown) => void;
		mockBooksUpdate.mockImplementationOnce(
			() =>
				new Promise((_resolve, reject) => {
					rejectSave = reject;
				})
		);
		await fireEvent.keyDown(slider, { key: 'ArrowRight' });
		expect(bookAfter.rating).toBe(4.4);
		rejectSave(new Error('Network error'));
		await waitFor(() => {
			expect(bookAfter.rating).toBe(4.3);
			expect(mockToastsAdd).toHaveBeenCalledWith('Network error', 'error');
		});
	});

	it('does not write a completed save into a different book opened mid-save', async () => {
		const bookA = { ...mockBook, rating: 4 };
		let resolveSave!: (value: Book) => void;
		mockBooksUpdate.mockImplementation(
			() =>
				new Promise<Book>((resolve) => {
					resolveSave = resolve;
				})
		);
		const bookB = { ...mockBook, id: 2, title: 'Other Book', rating: 2 };
		const { rerender } = render(BookDetailDialog, { props: { book: bookA, open: true } });
		const slider = screen.getByRole('slider', { name: 'Rating' });

		await fireEvent.keyDown(slider, { key: 'ArrowRight' });
		expect(bookA.rating).toBe(4.1);

		// Switch the dialog to another book while the save is in flight.
		await rerender({ book: bookB, open: true });
		const sliderB = screen.getByRole('slider', { name: 'Rating' });
		expect(sliderB).toHaveAttribute('aria-valuenow', '2');

		resolveSave({ ...bookA, rating: 4.1 });
		await waitFor(() => {
			expect(mockBooksUpdate).toHaveBeenCalledTimes(1);
		});
		// Book B's displayed rating is untouched by book A's late response.
		expect(sliderB).toHaveAttribute('aria-valuenow', '2');
		expect(bookB.rating).toBe(2);
	});

	it('shows book metadata fields', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		expect(screen.getByText('English')).toBeInTheDocument();
		expect(screen.getByText('Test Publisher')).toBeInTheDocument();
		expect(screen.getByText('2024')).toBeInTheDocument();
		expect(screen.getByText('300')).toBeInTheDocument();
	});

	/**
	 * Reads one cell of the details grid: the dialog writes each cell as a small
	 * label line above a value line, both inside one div, and every cell of the
	 * grid lives in the same `div.grid` container.
	 */
	function detailsCell(labelText: string): { grid: Element | null; value: string | null } {
		const label = screen.getByText(labelText);
		const cell = label.parentElement as HTMLElement;
		return { grid: label.closest('div.grid'), value: cell.lastElementChild?.textContent ?? null };
	}

	/**
	 * The same read for a cell the dialog may leave out of the grid entirely,
	 * which is how an unset series or volume now renders: it returns null when
	 * the label is nowhere in the dialog. Kept apart from `detailsCell` so a
	 * missing cell still fails loudly in the tests that require one.
	 */
	function detailsCellOrNull(
		labelText: string
	): { grid: Element | null; value: string | null } | null {
		const label = screen.queryByText(labelText);
		if (!label) return null;
		const cell = label.parentElement as HTMLElement;
		return { grid: label.closest('div.grid'), value: cell.lastElementChild?.textContent ?? null };
	}

	it('shows series and volume as cells of the details grid (D16)', () => {
		const book = { ...mockBook, series: 'Earthsea', volume_number: 3 };
		render(BookDetailDialog, { props: { book, open: true } });
		const series = detailsCell('Series');
		const volume = detailsCell('Volume');
		expect(series.value).toBe('Earthsea');
		expect(volume.value).toBe('3');
		// No new section and no new heading: they sit in the very grid that holds
		// publisher, year and pages, so a reader finds the two fields where the
		// other book facts already are.
		const publisherGrid = screen.getByText('Test Publisher').closest('div.grid');
		expect(publisherGrid).not.toBeNull();
		expect(series.grid).toBe(publisherGrid);
		expect(volume.grid).toBe(publisherGrid);
	});

	it('shows no series and no volume cell when the book carries neither value', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		// mockBook carries no series and no volume number. An unset value of
		// either gets no cell at all, the way an unset medium already does, so the
		// label is absent rather than a cell full of a dash. The rest of the grid
		// keeps the fields that do have a value.
		expect(detailsCellOrNull('Series')).toBeNull();
		expect(detailsCellOrNull('Volume')).toBeNull();
		expect(screen.queryByText('Test Publisher')).not.toBeNull();
	});

	it('shows a series with no volume number as one cell and no volume cell', () => {
		const book = { ...mockBook, series: 'Earthsea', volume_number: null };
		render(BookDetailDialog, { props: { book, open: true } });
		// The two fields are independent: a name is worth showing on its own.
		expect(detailsCellOrNull('Series')?.value).toBe('Earthsea');
		expect(detailsCellOrNull('Volume')).toBeNull();
	});

	it('shows a volume number of zero as 0 beside its series', () => {
		const book = { ...mockBook, series: 'Earthsea', volume_number: 0 };
		render(BookDetailDialog, { props: { book, open: true } });
		// Zero is a real position in a series (plan 93 D8), so it renders. The
		// cell condition has to be a null check for this to survive.
		expect(detailsCellOrNull('Volume')?.value).toBe('0');
		expect(detailsCellOrNull('Series')?.value).toBe('Earthsea');
	});

	it('shows no series cell for a series that is only whitespace', () => {
		const book = { ...mockBook, series: '   ', volume_number: 2 };
		render(BookDetailDialog, { props: { book, open: true } });
		// The backend trims a name and stores NULL for a blank one, so this should
		// not arrive from the API. The cell does not depend on that promise.
		expect(detailsCellOrNull('Series')).toBeNull();
		expect(detailsCellOrNull('Volume')?.value).toBe('2');
	});

	it('shows dates', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		expect(screen.getByText('2024-02-01')).toBeInTheDocument();
	});

	it('shows no tags cell and no bare dash for a book with no tags', () => {
		const book = { ...mockBook, tags: null };
		render(BookDetailDialog, { props: { book, open: true } });
		// The whole cell goes, label included, the way the medium cell beside it
		// already goes. What is left in the grid is exactly the seven cells that
		// always render, and that list is also the proof that no dash-only cell
		// stands where the tags value used to print one.
		expect(detailsCellOrNull('Tags')).toBeNull();
		const grid = screen.getByText('Possession').closest('div.grid') as HTMLElement;
		const labels = Array.from(grid.querySelectorAll(':scope > div > div:first-child')).map((line) =>
			(line.textContent ?? '').trim()
		);
		expect(labels).toEqual([
			'Language',
			'Publisher',
			'Year',
			'Pages',
			'Date started',
			'Date finished',
			'Possession'
		]);
		const valueOnlyDashes = Array.from(grid.querySelectorAll(':scope > div')).filter(
			(cell) => (cell.textContent ?? '').trim() === '-'
		);
		expect(valueOnlyDashes).toHaveLength(0);
	});

	it('shows tags', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		expect(screen.getByText('fiction')).toBeInTheDocument();
		expect(screen.getByText('classic')).toBeInTheDocument();
	});

	it('shows notes', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		expect(screen.getByText('Some notes')).toBeInTheDocument();
	});

	it('truncates long blurb with read more button', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		const readMoreBtn = screen.getByRole('button', { name: 'Read more' });
		expect(readMoreBtn).toBeInTheDocument();
	});

	it('expands blurb when read more clicked', async () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		const readMoreBtn = screen.getByRole('button', { name: 'Read more' });
		await fireEvent.click(readMoreBtn);
		expect(screen.getByRole('button', { name: 'Read less' })).toBeInTheDocument();
	});

	it('calls onEdit when edit button clicked', async () => {
		const onEdit = vi.fn();
		render(BookDetailDialog, { props: { book: mockBook, open: true, onEdit } });
		const editBtn = screen.getByRole('button', { name: 'Edit' });
		await fireEvent.click(editBtn);
		expect(onEdit).toHaveBeenCalledWith(mockBook);
	});

	it('shows delete confirmation flow', async () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		const deleteBtn = screen.getByRole('button', { name: 'Delete' });
		await fireEvent.click(deleteBtn);
		expect(screen.getByRole('button', { name: 'Confirm?' })).toBeInTheDocument();
	});

	it('calls onDelete and closes on confirmed delete', async () => {
		mockBooksDelete.mockResolvedValue(undefined);
		const onDelete = vi.fn();
		render(BookDetailDialog, { props: { book: mockBook, open: true, onDelete } });

		await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));

		await waitFor(() => {
			expect(mockBooksDelete).toHaveBeenCalledWith(1);
			expect(onDelete).toHaveBeenCalledWith(1);
		});
	});

	it('shows progress section when page_count is set', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		expect(screen.getByText('Reading Progress')).toBeInTheDocument();
	});

	it('shows message when no page_count', () => {
		render(BookDetailDialog, { props: { book: { ...mockBook, page_count: null }, open: true } });
		expect(screen.getByText('Please set total pages first.')).toBeInTheDocument();
	});

	it('loads progress on open', async () => {
		mockProgressList.mockResolvedValue([{ id: 1, book_id: 1, page: 150, created_at: '2024-03-01T00:00:00Z', updated_at: '2024-03-01T00:00:00Z' }]);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });

		await waitFor(() => {
			expect(mockProgressList).toHaveBeenCalledWith(1);
		});
	});

	it('opens progress log modal', async () => {
		mockProgressList.mockResolvedValue([]);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const logBtn = screen.getByRole('button', { name: 'Progress Log' });
		await fireEvent.click(logBtn);

		expect(screen.getByRole('dialog', { name: 'Progress Log' })).toBeInTheDocument();
	});

	it('closes when X button clicked', async () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		const closeBtn = screen.getByRole('button', { name: 'Close' });
		await fireEvent.click(closeBtn);
		expect(screen.queryByText('Test Book')).not.toBeInTheDocument();
	});

	it('closes on Escape', async () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(screen.queryByText('Test Book')).not.toBeInTheDocument();
	});

	it('does not close when backdrop is clicked', async () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		const dialog = screen.getByRole('dialog');
		const backdrop = dialog.previousElementSibling;
		expect(backdrop).toBeTruthy();
		await fireEvent.click(backdrop as Element);
		expect(screen.getByText('Test Book')).toBeInTheDocument();
	});

	it('closes nested progress log on Escape before closing the dialog', async () => {
		mockProgressList.mockResolvedValue([]);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		await fireEvent.click(screen.getByRole('button', { name: 'Progress Log' }));
		expect(screen.getByRole('dialog', { name: 'Progress Log' })).toBeInTheDocument();

		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(screen.queryByRole('dialog', { name: 'Progress Log' })).not.toBeInTheDocument();
		expect(screen.getByText('Test Book')).toBeInTheDocument();

		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(screen.queryByText('Test Book')).not.toBeInTheDocument();
	});

	it('selects the whole current-page value on focus and click', async () => {
		mockProgressList.mockResolvedValue([
			{ id: 1, book_id: 1, page: 150, created_at: '2024-03-01T00:00:00Z', updated_at: '2024-03-01T00:00:00Z' }
		]);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => {
			expect(input.value).toBe('150');
		});

		await fireEvent.focus(input);
		expect(input.selectionStart).toBe(0);
		expect(input.selectionEnd).toBe(3);

		// A click first collapses the selection to a caret; the click handler
		// re-selects the whole contents so typing replaces the value.
		input.setSelectionRange(2, 2);
		await fireEvent.click(input);
		expect(input.selectionStart).toBe(0);
		expect(input.selectionEnd).toBe(3);
	});

	it('does not commit empty or alphabetic current-page input and restores it on blur', async () => {
		mockProgressList.mockResolvedValue([
			{ id: 1, book_id: 1, page: 150, created_at: '2024-03-01T00:00:00Z', updated_at: '2024-03-01T00:00:00Z' }
		]);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		const slider = document.querySelector('input[name="progress-range"]') as HTMLInputElement;
		await waitFor(() => {
			expect(input.value).toBe('150');
		});

		// Alphabetic text stays transient in the DOM only: the committed
		// value and the slider are unchanged, and blur restores the display
		// without creating a progress entry.
		await fireEvent.input(input, { target: { value: 'abc' } });
		expect(slider.value).toBe('150');
		await fireEvent.blur(input);
		expect(input.value).toBe('150');
		expect(mockProgressCreate).not.toHaveBeenCalled();

		// Empty behaves the same way.
		await fireEvent.input(input, { target: { value: '' } });
		expect(slider.value).toBe('150');
		await fireEvent.blur(input);
		expect(input.value).toBe('150');
		expect(mockProgressCreate).not.toHaveBeenCalled();
	});

	it('reverts only the saved book when its save rejects after switching books', async () => {
		const bookA = { ...mockBook, rating: 4 };
		const bookB = { ...mockBook, id: 2, title: 'Other Book', rating: 2 };
		let rejectSave!: (reason: unknown) => void;
		mockBooksUpdate.mockImplementation(
			() =>
				new Promise((_resolve, reject) => {
					rejectSave = reject;
				})
		);
		const { rerender } = render(BookDetailDialog, { props: { book: bookA, open: true } });
		const sliderA = screen.getByRole('slider', { name: 'Rating' });

		await fireEvent.keyDown(sliderA, { key: 'ArrowRight' });
		expect(bookA.rating).toBe(4.1);

		// Switch to book B while A's save is still in flight, then fail it.
		await rerender({ book: bookB, open: true });
		const sliderB = screen.getByRole('slider', { name: 'Rating' });
		expect(sliderB).toHaveAttribute('aria-valuenow', '2');

		rejectSave(new Error('Network error'));
		await waitFor(() => {
			expect(mockToastsAdd).toHaveBeenCalledWith('Network error', 'error');
		});

		// A's shared object reverts to A's own confirmed value; B untouched.
		expect(bookA.rating).toBe(4);
		expect(bookB.rating).toBe(2);
		expect(sliderB).toHaveAttribute('aria-valuenow', '2');
	});

	it('clamps current page input while typing', async () => {
		mockProgressList.mockResolvedValue([]);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });

		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		expect(input).toBeInTheDocument();

		await fireEvent.input(input, { target: { value: '999' } });
		expect(input.value).toBe('300');

		await fireEvent.input(input, { target: { value: '150' } });
		expect(input.value).toBe('150');

		await fireEvent.input(input, { target: { value: '-10' } });
		expect(input.value).toBe('0');
	});

	it('edits progress entry dates in the configured timezone', async () => {
		// Use a timezone well ahead of UTC so any browser-local interpretation
		// would shift the day.
		setTimezone('Asia/Tokyo');
		mockProgressList.mockResolvedValue([
			{ id: 1, book_id: 1, page: 150, created_at: '2026-09-08T15:00:00.000Z', updated_at: '2026-09-08T15:00:00.000Z' }
		]);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });

		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());
		await fireEvent.click(screen.getByRole('button', { name: 'Progress Log' }));
		const logDialog = await screen.findByRole('dialog', { name: 'Progress Log' });
		expect(logDialog).toBeInTheDocument();

		await fireEvent.click(within(logDialog).getByRole('button', { name: 'Edit' }));

		const input = within(logDialog).getByDisplayValue('2026-09-09T00:00') as HTMLInputElement;
		expect(input).toBeInTheDocument();

		// Shift by one minute and save. The new UTC instant must map back to
		// the same profile-timezone minute, proving the edit uses tz, not
		// browser-local time.
		await fireEvent.input(input, { target: { value: '2026-09-09T00:01' } });
		await fireEvent.click(within(logDialog).getByRole('button', { name: 'Save' }));

		await waitFor(() => {
			expect(mockProgressUpdate).toHaveBeenCalledWith(1, 1, { created_at: '2026-09-08T15:01:00.000Z' });
		});
	});

	describe('review section', () => {
		const storedReview = {
			id: 7,
			book_id: 1,
			title: 'Cold start',
			body: 'A **classic** with a cold opening.',
			quote: 'The sky above the port...',
			contains_spoiler: false,
			created_at: '2026-01-01T00:00:00Z',
			updated_at: '2026-01-02T00:00:00Z'
		};

		function section(): HTMLElement {
			const heading = screen.getByText('Review');
			const container = heading.parentElement?.parentElement;
			if (!(container instanceof HTMLElement)) throw new Error('review section not found');
			return container;
		}

		it('offers to write a review when the book has none', async () => {
			mockReviewGet.mockResolvedValue(null);
			render(BookDetailDialog, { props: { book: mockBook, open: true } });

			await waitFor(() => expect(mockReviewGet).toHaveBeenCalledWith(1));
			expect(section()).toHaveTextContent('No review yet.');
			expect(within(section()).getByRole('button', { name: 'Write review' })).toBeInTheDocument();
		});

		it('shows the stored review with its title, body and quote', async () => {
			mockReviewGet.mockResolvedValue(storedReview);
			render(BookDetailDialog, { props: { book: mockBook, open: true } });

			await waitFor(() => expect(section()).toHaveTextContent('A classic with a cold opening.'));
			expect(section()).toHaveTextContent('Cold start');
			expect(section()).toHaveTextContent('The sky above the port...');
			expect(section()).toHaveTextContent('Updated 2026-01-02');
			// The markdown marker became an element rather than literal stars.
			expect(section().querySelector('strong')?.textContent).toBe('classic');
		});

		it('keeps a failed review fetch from claiming the book has no review', async () => {
			mockReviewGet.mockRejectedValue(new Error('offline'));
			render(BookDetailDialog, { props: { book: mockBook, open: true } });

			await waitFor(() => expect(section()).toHaveTextContent('Could not load the review.'));
			// The empty state would be a lie, and offering to write a review over
			// one that is merely unreachable would lose it on the next save.
			expect(section()).not.toHaveTextContent('No review yet.');
			expect(within(section()).queryByRole('button', { name: 'Write review' })).toBeNull();
			expect(within(section()).queryByRole('button', { name: 'Edit review' })).toBeNull();
			expect(within(section()).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
		});

		it('reads the review again when the reader retries', async () => {
			mockReviewGet.mockRejectedValueOnce(new Error('offline'));
			render(BookDetailDialog, { props: { book: mockBook, open: true } });

			await waitFor(() => expect(section()).toHaveTextContent('Could not load the review.'));
			await fireEvent.click(within(section()).getByRole('button', { name: 'Retry' }));

			await waitFor(() => expect(section()).toHaveTextContent('No review yet.'));
			expect(within(section()).getByRole('button', { name: 'Write review' })).toBeInTheDocument();
			expect(mockReviewGet).toHaveBeenCalledTimes(2);
		});

		it('ignores a review that arrives after the dialog moved to another book', async () => {
			let releaseFirst: (value: unknown) => void = () => {};
			mockReviewGet.mockImplementation((bookId: number) =>
				bookId === 1
					? new Promise((resolve) => {
							releaseFirst = resolve;
						})
					: Promise.resolve({ ...storedReview, id: 8, book_id: 2, title: 'Second Book Review' })
			);

			const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
			await waitFor(() => expect(mockReviewGet).toHaveBeenCalledWith(1));

			// The dialog moves on while the answer for the first book is out.
			rerender({ book: { ...mockBook, id: 2, title: 'Second Book' }, open: true });
			await waitFor(() => expect(section()).toHaveTextContent('Second Book Review'));

			// The late answer belongs to a book nobody is looking at.
			releaseFirst({ ...storedReview, book_id: 1, title: 'Stale First Review' });
			await waitFor(() => expect(mockReviewGet).toHaveBeenCalledTimes(2));
			expect(section()).not.toHaveTextContent('Stale First Review');
			expect(section()).toHaveTextContent('Second Book Review');
		});

		it('truncates a long review and expands it on demand', async () => {
			mockReviewGet.mockResolvedValue({ ...storedReview, body: 'x'.repeat(400) });
			render(BookDetailDialog, { props: { book: mockBook, open: true } });

			await waitFor(() => expect(section()).toHaveTextContent('Read more'));
			expect(section().textContent).not.toContain('x'.repeat(400));

			await fireEvent.click(within(section()).getByRole('button', { name: 'Read more' }));
			expect(section().textContent).toContain('x'.repeat(400));
			expect(within(section()).getByRole('button', { name: 'Read less' })).toBeInTheDocument();
		});

		it('keeps a flagged review behind the spoiler gate', async () => {
			mockReviewGet.mockResolvedValue({ ...storedReview, contains_spoiler: true });
			render(BookDetailDialog, { props: { book: mockBook, open: true } });

			await waitFor(() => expect(section()).toHaveTextContent('Contains spoilers'));
			expect(section()).not.toHaveTextContent('A classic with a cold opening.');

			await fireEvent.click(within(section()).getByRole('button', { name: 'Show review' }));
			expect(section()).toHaveTextContent('A classic with a cold opening.');
		});

		it('saves a new review from the editor and shows it in place', async () => {
			mockReviewGet.mockResolvedValue(null);
			mockReviewUpsert.mockResolvedValue({ ...storedReview, body: 'Fresh thoughts' });
			render(BookDetailDialog, { props: { book: mockBook, open: true } });

			await waitFor(() => expect(mockReviewGet).toHaveBeenCalledWith(1));
			await fireEvent.click(within(section()).getByRole('button', { name: 'Write review' }));

			const modal = await screen.findByRole('dialog', { name: 'Write review' });
			await fireEvent.input(within(modal).getByRole('textbox', { name: 'Review' }), {
				target: { value: 'Fresh thoughts' }
			});
			await fireEvent.click(within(modal).getByRole('button', { name: 'Save' }));

			await waitFor(() => expect(mockReviewUpsert).toHaveBeenCalledWith(1, {
				body: 'Fresh thoughts',
				title: null,
				quote: null,
				contains_spoiler: false
			}));
			await waitFor(() => expect(section()).toHaveTextContent('Fresh thoughts'));
			// The review belongs to the book, so it is fetched once per open.
			expect(mockReviewGet).toHaveBeenCalledTimes(1);
		});

		it('removes a review from the editor and falls back to the empty state', async () => {
			mockReviewGet.mockResolvedValue(storedReview);
			render(BookDetailDialog, { props: { book: mockBook, open: true } });

			await waitFor(() => expect(section()).toHaveTextContent('Cold start'));
			await fireEvent.click(within(section()).getByRole('button', { name: 'Edit review' }));

			const modal = await screen.findByRole('dialog', { name: 'Edit review' });
			await fireEvent.click(within(modal).getByRole('button', { name: 'Delete review' }));
			await fireEvent.click(within(modal).getByRole('button', { name: 'Confirm?' }));

			await waitFor(() => expect(mockReviewDelete).toHaveBeenCalledWith(1));
			await waitFor(() => expect(section()).toHaveTextContent('No review yet.'));
		});

		it('closes the editor with Escape before the book dialog', async () => {
			mockReviewGet.mockResolvedValue(storedReview);
			render(BookDetailDialog, { props: { book: mockBook, open: true } });

			await waitFor(() => expect(section()).toHaveTextContent('Cold start'));
			await fireEvent.click(within(section()).getByRole('button', { name: 'Edit review' }));
			await screen.findByRole('dialog', { name: 'Edit review' });

			await fireEvent.keyDown(window, { key: 'Escape' });
			// One press, one layer: the editor is gone, the book is still open.
			expect(screen.queryByRole('dialog', { name: 'Edit review' })).toBeNull();
			expect(screen.getByText('Test Book')).toBeInTheDocument();
		});
	});
});
