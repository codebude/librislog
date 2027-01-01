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

const mockSessionsList = vi.fn(async (_bookId: number): Promise<unknown[]> => []);
const mockSessionsReadAgain = vi.fn(
	async (_bookId: number): Promise<{ book: Book }> => ({ book: { ...mockBook } })
);
const mockSessionsCreate = vi.fn(
	async (_bookId: number, _data: unknown): Promise<{ book: Book }> => ({ book: { ...mockBook } })
);
const mockSessionsUpdate = vi.fn(
	async (_bookId: number, _sessionId: number, _data: unknown): Promise<{ book: Book }> => ({
		book: { ...mockBook }
	})
);
const mockSessionsRemove = vi.fn(
	async (_bookId: number, _sessionId: number): Promise<Book> => ({ ...mockBook })
);

/** A progress log row with everything past the page number left uninteresting. */
function entryOf(id: number, page: number, bookId = 1): ReadingProgressEntry {
	return {
		id,
		book_id: bookId,
		page,
		created_at: '2024-03-01T00:00:00Z',
		updated_at: '2024-03-01T00:00:00Z'
	};
}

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
	mockSessionsList.mockReset().mockImplementation(async (_bookId: number) => []);
	mockSessionsReadAgain.mockReset().mockImplementation(async (_bookId: number) => ({ book: { ...mockBook } }));
	mockSessionsCreate.mockReset().mockImplementation(async (_bookId: number, _data: unknown) => ({ book: { ...mockBook } }));
	mockSessionsUpdate.mockReset().mockImplementation(async (_bookId: number, _sessionId: number, _data: unknown) => ({ book: { ...mockBook } }));
	mockSessionsRemove.mockReset().mockImplementation(async (_bookId: number, _sessionId: number) => ({ ...mockBook }));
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
			sessions: {
				list: (bookId: number) => mockSessionsList(bookId),
				readAgain: (bookId: number) => mockSessionsReadAgain(bookId),
				create: (bookId: number, data: unknown) => mockSessionsCreate(bookId, data),
				update: (bookId: number, sessionId: number, data: unknown) => mockSessionsUpdate(bookId, sessionId, data),
				remove: (bookId: number, sessionId: number) => mockSessionsRemove(bookId, sessionId)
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

	it('writes one progress entry when a page blur and a close share one gesture', async () => {
		mockProgressList.mockResolvedValue([
			{ id: 1, book_id: 1, page: 100, created_at: '2024-03-01T00:00:00Z', updated_at: '2024-03-01T00:00:00Z' }
		]);
		// Every create is parked on a promise only this test resolves, so the
		// close really lands inside the request's window instead of after it.
		// The window is the bug: an append-only log stores both sends.
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(1, 140);

		// The close half of the same gesture, with that request still open.
		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		parked.forEach((resolve) =>
			resolve({ id: 2, book_id: 1, page: 140, created_at: '2024-03-02T00:00:00Z', updated_at: '2024-03-02T00:00:00Z' })
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('sends the newest page when a save was already in flight', async () => {
		mockProgressList.mockResolvedValue([]);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await fireEvent.input(input, { target: { value: '100' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		// A newer page typed during that request starts no request of its own,
		// because it would race the one already running.
		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		// It goes out as soon as the running request settles, and it goes out as
		// the newest page: dropping it would lose what the reader just typed.
		parked.shift()?.({ id: 2, book_id: 1, page: 100, created_at: '2024-03-02T00:00:00Z', updated_at: '2024-03-02T00:00:00Z' });
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(2));
		expect(mockProgressCreate).toHaveBeenNthCalledWith(2, 1, 140);

		parked.shift()?.({ id: 3, book_id: 1, page: 140, created_at: '2024-03-03T00:00:00Z', updated_at: '2024-03-03T00:00:00Z' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(2);
	});

	it('retries a failed progress save on the next blur without duplicating the running one', async () => {
		mockProgressList.mockResolvedValue([]);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		const rejected: Array<(reason: unknown) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve, reject) => {
					parked.push(resolve);
					rejected.push(reject);
				})
		);
		const onProgress = vi.fn();
		render(BookDetailDialog, { props: { book: mockBook, open: true, onProgress } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		// The same page blurred again while the request runs is the duplicate
		// this guards against, not a second pending change.
		await fireEvent.blur(input);
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		rejected[0]?.(new Error('Network error'));
		await waitFor(() => expect(mockToastsAdd).toHaveBeenCalledWith('Network error', 'error'));

		// The failure has to leave the page pending again, or the dialog would
		// go on believing that page was stored.
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(2));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(1, 140);

		parked[1]?.({ id: 2, book_id: 1, page: 140, created_at: '2024-03-04T00:00:00Z', updated_at: '2024-03-04T00:00:00Z' });
		await waitFor(() => expect(onProgress).toHaveBeenCalledTimes(1));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(2);
	});

	it('drops the queued page when the reader reverts to the page already on the wire', async () => {
		// Stored page 100. The reader commits 120 (its send is parked), types
		// 140 so it waits in the queue, then changes their mind back to 120,
		// the very page already on its way, and closes. The queued 140 is
		// stale intent: an append-only log must never see it.
		mockProgressList.mockResolvedValue([
			{ id: 1, book_id: 1, page: 100, created_at: '2024-03-01T00:00:00Z', updated_at: '2024-03-01T00:00:00Z' }
		]);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		await fireEvent.input(input, { target: { value: '120' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(1, 120);

		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		// The reader reverts to the page already confirmed on the wire and
		// closes. Nothing new is owed beyond that send.
		await fireEvent.input(input, { target: { value: '120' } });
		await fireEvent.blur(input);
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
		await fireEvent.keyDown(window, { key: 'Escape' });

		parked.shift()?.({ id: 2, book_id: 1, page: 120, created_at: '2024-03-02T00:00:00Z', updated_at: '2024-03-02T00:00:00Z' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		// Whatever extra send a drain or a baseline chase started is released
		// too, so the settle below sees the whole buggy chain finish.
		parked.forEach((resolve) =>
			resolve({ id: 3, book_id: 1, page: 999, created_at: '2024-03-03T00:00:00Z', updated_at: '2024-03-03T00:00:00Z' })
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
		expect(mockProgressCreate.mock.calls.map(([, page]) => page)).toEqual([120]);
	});

	it('sends nothing beyond the queued retry when both progress saves fail', async () => {
		// Stored page 100. 120 is sent, 140 is queued behind it, the dialog
		// closes, and both sends fail. Two entries were attempted; a baseline
		// that claims a never-stored page was saved makes the close effect
		// post a third one nobody asked for.
		mockProgressList.mockResolvedValue([
			{ id: 1, book_id: 1, page: 100, created_at: '2024-03-01T00:00:00Z', updated_at: '2024-03-01T00:00:00Z' }
		]);
		const rejected: Array<(reason: unknown) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((_resolve, reject) => {
					rejected.push(reject);
				})
		);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		await fireEvent.input(input, { target: { value: '120' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		await fireEvent.keyDown(window, { key: 'Escape' });

		rejected[0]?.(new Error('Network error'));
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(2));
		expect(mockProgressCreate).toHaveBeenNthCalledWith(2, 1, 140);

		rejected[1]?.(new Error('Network error'));
		await waitFor(() => expect(mockToastsAdd).toHaveBeenCalledWith('Network error', 'error'));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(2);
	});

	it('keeps a stale progress reload from clobbering an in-flight page', async () => {
		// Stored page 100, POST(140) parked. The dialog closes and reopens on
		// the same book before that POST commits, so the reload answers with
		// the stale list. The reload must not move the page fields while the
		// save is still the single writer: a clobbered 100 would otherwise
		// regress the reader on the next close.
		const staleEntry: ReadingProgressEntry = {
			id: 1,
			book_id: 1,
			page: 100,
			created_at: '2024-03-01T00:00:00Z',
			updated_at: '2024-03-01T00:00:00Z'
		};
		mockProgressList.mockResolvedValue([staleEntry]);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		// Close and reopen the same book while POST(140) is still in flight.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await rerender({ open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));

		// The send lands after the stale reload was already applied. The
		// close unmounted the old field, so read the reopened one.
		parked.shift()?.({ id: 2, book_id: 1, page: 140, created_at: '2024-03-02T00:00:00Z', updated_at: '2024-03-02T00:00:00Z' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		const reopened = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		expect(reopened.value).toBe('140');

		// With field and baseline consistent, closing again owes nothing.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
		expect(mockProgressCreate).not.toHaveBeenCalledWith(1, 100);
	});

	it('carries a page queued before a reload through to the server exactly once', async () => {
		// Stored 100. 140 is committed (POST parked, it is the confirmed
		// page on the wire) and 160 waits in the queue behind it. The
		// dialog closes and reopens before the save settles, and the
		// reload lands while the save is still pending. The seed must
		// show the newest committed page, the queued 160, not the page
		// currently on the wire: with 140 in the field, a no-edit blur
		// hits the equality return, clears the queue, and 160 is never
		// stored.
		mockProgressList.mockResolvedValue([entryOf(1, 100)]);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(1, 140);

		await fireEvent.input(input, { target: { value: '160' } });
		await fireEvent.blur(input);
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		// Close and reopen while 140 is still on the wire.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await rerender({ open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));
		await new Promise((resolve) => setTimeout(resolve, 0));

		// The reopened field holds the queued page, not the one on the wire.
		const reopened = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		expect(reopened.value).toBe('160');

		// A no-edit blur re-queues the same page (an idempotent write
		// to the queue slot) rather than clearing it.
		await fireEvent.blur(reopened);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		// Closing inside the save window reads the seeded baseline (the
		// fetched top, 100) against the field, and the call it makes to
		// saveProgress only re-queues 160, sending nothing yet.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		// The wire save settles and drains the queue: 160 goes out, once.
		parked.shift()?.(entryOf(2, 140));
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(2));
		expect(mockProgressCreate).toHaveBeenNthCalledWith(2, 1, 160);

		parked.shift()?.(entryOf(3, 160));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		// Exactly two entries, both committed pages: no third for 140,
		// none for the fetched page, none for a baseline chase.
		expect(mockProgressCreate.mock.calls.map(([, page]) => page)).toEqual([140, 160]);
	});

	it('keeps a deliberately retyped stored page when the dialog closes without a blur', async () => {
		// 140's save is in flight, the dialog reopens, the pending branch
		// seeds the field to the wire page 140 and the baseline to the
		// fetched top 100. The reader then deliberately types 100 again,
		// a genuine re-log of a page the log already holds, and closes
		// without blurring. The close effect's own inequality test (100
		// against the seeded baseline 100) skipped saveProgress entirely,
		// so the choice queued nothing; the next reopen seeds the field
		// over the typed page and the deliberate re-log is lost. The
		// close must instead let saveProgress itself decide what is owed
		// against the confirmed page.
		mockProgressList.mockResolvedValue([entryOf(1, 100)]);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		// Reopen while 140 is on the wire, then retype the stored 100
		// and close without blurring.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await rerender({ open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));
		await new Promise((resolve) => setTimeout(resolve, 0));

		const reopened = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await fireEvent.input(reopened, { target: { value: '100' } });
		await fireEvent.keyDown(window, { key: 'Escape' });
		// The close queues the deliberate page; nothing has gone out yet.
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		// Reopen while the save is still on the wire: the field shows
		// the deliberate queued page, not the page on the wire.
		await rerender({ open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(3));
		await new Promise((resolve) => setTimeout(resolve, 0));
		const reseeded = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		expect(reseeded.value).toBe('100');

		// The wire save settles and drains the queue: 100 goes out, once.
		parked.shift()?.(entryOf(2, 140));
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(2));
		expect(mockProgressCreate).toHaveBeenNthCalledWith(2, 1, 100);

		parked.shift()?.(entryOf(3, 100));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls.map(([, page]) => page)).toEqual([140, 100]);

		// The other half of the same change: the close now always asks
		// saveProgress what is owed, and a close where the field still
		// equals the settled top sends nothing. Close with field 100
		// against the settled 100: no third send.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(2);
	});

	it('refuses a Read again that lands while a progress save is on its way', async () => {
		// POST(140) is in flight when the reader hits Read again. The reset
		// lands, its own reload is correctly suppressed by the pending guard,
		// and then the save settles and publishes 140 as the baseline: the
		// field sits at 0 against a 140 baseline with nothing typed, and the
		// next close files a page 0 entry nobody asked for. The reset has to
		// wait for the save; the button doing nothing for one request is the
		// accepted cost.
		mockProgressList.mockResolvedValue([entryOf(1, 100)]);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		const onProgress = vi.fn();
		render(BookDetailDialog, {
			props: { book: { ...mockBook, reading_status: 'read' as const }, open: true, onProgress }
		});
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(1, 140);

		await fireEvent.click(screen.getByRole('button', { name: 'Read again' }));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockSessionsReadAgain).not.toHaveBeenCalled();

		parked.shift()?.(entryOf(2, 140));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));

		// Closing now owes nothing: field and baseline both hold 140, and no
		// create ever carried the reset's page 0.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls.map(([, page]) => page)).toEqual([140]);
		expect(mockProgressCreate.mock.calls.map(([, page]) => page)).not.toContain(0);
	});

	it('abandons the Read again reset when a save starts during its request', async () => {
		// The reader types 140 without blurring and hits Read again, then
		// closes the dialog: the close starts 140's save while the
		// session request is still out. The reset used to land on top of
		// that save anyway: it tells the parent page 0 for a save in
		// flight, and once the save settles and publishes 140 as the
		// baseline, the field sits at 0 and the next close files a page 0
		// entry nobody asked for. The reset has to re-check for a save
		// that started mid-request and abandon itself for it.
		let listCalls = 0;
		mockProgressList.mockImplementation((bookId: number) => {
			listCalls += 1;
			if (listCalls === 1) return Promise.resolve([entryOf(1, 100)]);
			return Promise.reject(new Error('offline'));
		});
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		let releaseReadAgain: (value: { book: Book }) => void = () => {};
		mockSessionsReadAgain.mockImplementation(
			() =>
				new Promise<{ book: Book }>((resolve) => {
					releaseReadAgain = resolve;
				})
		);
		const onProgress = vi.fn();
		const { rerender } = render(BookDetailDialog, {
			props: { book: { ...mockBook, reading_status: 'read' as const }, open: true, onProgress }
		});
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		await fireEvent.input(input, { target: { value: '140' } });

		await fireEvent.click(screen.getByRole('button', { name: 'Read again' }));
		await waitFor(() => expect(mockSessionsReadAgain).toHaveBeenCalledWith(1));

		// The close, not the field, is what starts the save here.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(1, 140);

		// The session call answers while that save is still running.
		releaseReadAgain({ book: { ...mockBook, reading_status: 'read' as const } });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));

		// The reset is abandoned: the parent never gets a page 0 report
		// for a book whose save is in flight.
		expect(onProgress).not.toHaveBeenCalledWith(1, 0);

		// Reopen onto a failing reload: the abandoned state stays
		// consistent, the field still holds the in-flight page.
		await rerender({ open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));
		await new Promise((resolve) => setTimeout(resolve, 0));

		parked.shift()?.(entryOf(2, 140));
		await waitFor(() => expect(onProgress).toHaveBeenCalledWith(1, 140));
		await new Promise((resolve) => setTimeout(resolve, 0));

		// And the close files the committed page only: never the reset's
		// page 0 against the 140 baseline.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls.map(([, page]) => page)).toEqual([140]);
	});

	it('disables the page field and slider while Read again runs', async () => {
		// The window the re-check above closes is also closed at its
		// source: while the session request runs, neither the page field
		// nor the slider can commit a save for the page the reset is
		// about to zero.
		mockProgressList.mockResolvedValue([entryOf(1, 100)]);
		let releaseReadAgain: (value: { book: Book }) => void = () => {};
		mockSessionsReadAgain.mockImplementation(
			() =>
				new Promise<{ book: Book }>((resolve) => {
					releaseReadAgain = resolve;
				})
		);
		render(BookDetailDialog, {
			props: { book: { ...mockBook, reading_status: 'read' as const }, open: true }
		});
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		expect(input).toBeEnabled();
		expect(document.querySelector('input[name="progress-range"]')).toBeEnabled();

		await fireEvent.click(screen.getByRole('button', { name: 'Read again' }));
		await waitFor(() => expect(mockSessionsReadAgain).toHaveBeenCalledWith(1));

		expect(input).toBeDisabled();
		expect(document.querySelector('input[name="progress-range"]')).toBeDisabled();

		releaseReadAgain({ book: { ...mockBook, reading_status: 'read' as const } });
		await waitFor(() => {
			const field = document.querySelector('input[name="current-page"]') as HTMLInputElement | null;
			const range = document.querySelector('input[name="progress-range"]') as HTMLInputElement | null;
			expect(field?.disabled).toBe(false);
			expect(range?.disabled).toBe(false);
		});
	});

	it('reads a finished book again when no progress save is pending', async () => {
		// The guard above must not strand the feature: with the log idle, the
		// button starts the new session, zeroes the field, and reports page 0
		// to the parent. The reload behind it answers with the fresh (empty)
		// session list, which is what keeps the zeroed field from refilling.
		let listCalls = 0;
		mockProgressList.mockImplementation((bookId: number) => {
			listCalls += 1;
			return Promise.resolve(listCalls === 1 && bookId === 1 ? [entryOf(1, 100)] : []);
		});
		mockSessionsReadAgain.mockResolvedValue({
			book: { ...mockBook, reading_status: 'currently_reading' as const, date_finished: null }
		});
		const onProgress = vi.fn();
		render(BookDetailDialog, {
			props: { book: { ...mockBook, reading_status: 'read' as const }, open: true, onProgress }
		});
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		await fireEvent.click(screen.getByRole('button', { name: 'Read again' }));
		await waitFor(() => expect(mockSessionsReadAgain).toHaveBeenCalledWith(1));
		await waitFor(() => expect(input.value).toBe('0'));
		expect(onProgress).toHaveBeenCalledWith(1, 0);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).not.toHaveBeenCalled();
	});

	it('keeps another book page out of the field when reopening mid-save', async () => {
		// POST(A,140) is slow. The reader opens book B, whose load moves the
		// one shared field pair to B's page, then reopens A before A's save
		// settles. A's load skips the field moves while its save is pending,
		// and a field still showing B's number lets a plain tab-through blur
		// queue B's page into A's append-only log.
		mockProgressList.mockImplementation((bookId: number) =>
			Promise.resolve(bookId === 1 ? [entryOf(1, 100)] : [entryOf(2, 250, 2)])
		);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		const bookB = { ...mockBook, id: 2, title: 'Second Book', page_count: 400 };
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledWith(1));

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		await rerender({ book: bookB, open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledWith(2));
		const fieldB = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(fieldB.value).toBe('250'));

		// Back to A while its save is still on the wire.
		await rerender({ book: mockBook, open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(3));
		await new Promise((resolve) => setTimeout(resolve, 0));

		// Tab through A's field without typing: the blur must not hand the
		// save a page number A's log never saw.
		const fieldA = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await fireEvent.blur(fieldA);
		await new Promise((resolve) => setTimeout(resolve, 0));

		parked.shift()?.(entryOf(3, 140));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		parked.forEach((resolve) => resolve(entryOf(4, 999)));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls.map(([bookId, page]) => [bookId, page])).toEqual([[1, 140]]);
	});

	it('sends no blur save into a book whose progress load has not yet stamped the field', async () => {
		// Book A (stored 100) keeps a blurred POST(137) parked on the wire.
		// The reader opens book B: `loadSessionsAndProgress` awaits the
		// sessions list before the progress load, so there is one network
		// request of window in which the book on screen is B while the
		// field still holds A's page and the stamp still names A. The
		// loader is protected during that window, but a plain blur of the
		// still-visible field used to save the on-screen book whatever the
		// field held: A's 137, seeded against A's still-shared baseline,
		// landed in B's append-only log. A blur may only save into a book
		// the field's stamp already names.
		mockProgressList.mockImplementation((bookId: number) =>
			Promise.resolve(bookId === 1 ? [entryOf(1, 100)] : [entryOf(2, 250, 2)])
		);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		let releaseSessionsB: (sessions: unknown[]) => void = () => {};
		mockSessionsList.mockImplementation((bookId: number) =>
			bookId === 1
				? Promise.resolve([])
				: new Promise<unknown[]>((resolve) => {
						releaseSessionsB = resolve;
					})
		);
		const bookB = { ...mockBook, id: 2, title: 'Second Book', page_count: 400 };
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledWith(1));

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		await fireEvent.input(input, { target: { value: '137' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(1, 137);

		// Open B; its sessions request is still out, so the field still
		// shows A's number.
		await rerender({ book: bookB, open: true });
		await waitFor(() => expect(mockSessionsList).toHaveBeenCalledWith(2));
		const fieldDuringWindow = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		expect(fieldDuringWindow.value).toBe('137');

		// Tab through B's field inside the window: this blur must not
		// hand A's page to a save targeting B.
		await fireEvent.blur(fieldDuringWindow);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls.map(([bookId]) => bookId)).not.toContain(2);

		// Let B's load finish and A's save settle: still exactly the one
		// create A was owed.
		releaseSessionsB([]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		parked.shift()?.(entryOf(3, 137));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([[1, 137]]);
	});

	it('sends no close save into a book whose sessions load still owes the field its stamp', async () => {
		// The same window as the blur test: A's close-started POST(137) is
		// parked, the reader opens B, and closes B before B's progress load
		// lands. The close effect captures B's id, the on-screen book IS B,
		// and the field still holds A's uncommitted 137 against A's
		// baseline, so the close used to file 137 into B. The close save
		// must require the field's stamp to name the book it saves into.
		mockProgressList.mockImplementation((bookId: number) =>
			Promise.resolve(bookId === 1 ? [entryOf(1, 100)] : [entryOf(2, 250, 2)])
		);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		let releaseSessionsB: (sessions: unknown[]) => void = () => {};
		mockSessionsList.mockImplementation((bookId: number) =>
			bookId === 1
				? Promise.resolve([])
				: new Promise<unknown[]>((resolve) => {
						releaseSessionsB = resolve;
					})
		);
		const bookB = { ...mockBook, id: 2, title: 'Second Book', page_count: 400 };
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledWith(1));

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		// Type 137 without blurring and close: the close's save for A parks.
		await fireEvent.input(input, { target: { value: '137' } });
		await fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(1, 137);

		// Open B while its sessions request keeps the window open.
		await rerender({ book: bookB, open: true });
		await waitFor(() => expect(mockSessionsList).toHaveBeenCalledWith(2));

		// Close B inside the window: this close must send nothing into B.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls.map(([bookId]) => bookId)).not.toContain(2);

		releaseSessionsB([]);
		parked.shift()?.(entryOf(3, 137));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([[1, 137]]);
	});

	it('refuses to file the page of a failed save into the session promoted by a session delete', async () => {
		// Stored 100 under session 10. The reader types 60 and blurs; the
		// save fails, so 60 stays in the field as a page known unsaved,
		// stamped for this book. The reader then deletes session 10: the
		// reload behind the delete belongs to the promoted session 11, the
		// guard still sees the stamp naming the book so it keeps 60, the
		// baseline becomes the promoted session's top, and the next blur
		// filed 60 into a session it was never typed under. A session-
		// changing operation invalidates the stamp instead: the reload
		// paints the active session's top and the stale page never ships.
		const sessionOf = (id: number, isCurrent: boolean): Record<string, unknown> => ({
			id,
			book_id: 1,
			status: isCurrent ? 'currently_reading' : 'read',
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null,
			is_current: isCurrent,
			read_number: null,
			is_reread: false,
			progress_count: 1,
			last_page: 100,
			max_page: 100,
			created_at: '2024-02-01T00:00:00Z',
			updated_at: '2024-02-01T00:00:00Z'
		});
		let sessionsCalls = 0;
		mockSessionsList.mockImplementation(() => {
			sessionsCalls += 1;
			return Promise.resolve(
				sessionsCalls === 1 ? [sessionOf(10, true), sessionOf(11, false)] : [sessionOf(11, true)]
			);
		});
		mockProgressList.mockResolvedValue([entryOf(1, 100)]);
		mockProgressCreate.mockRejectedValue(new Error('Network error'));
		render(BookDetailDialog, { props: { book: { ...mockBook }, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		// Type 60 and blur: the save fails; 60 stays unsaved in the field.
		await fireEvent.input(input, { target: { value: '60' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledWith(1, 60));
		await waitFor(() => expect(mockToastsAdd).toHaveBeenCalledWith('Network error', 'error'));

		// Delete the active session (row order puts session 10 first).
		const deleteButtons = screen.getAllByRole('button', { name: 'Delete session' });
		await fireEvent.click(deleteButtons[0]);
		await fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
		await waitFor(() => expect(mockSessionsRemove).toHaveBeenCalledWith(1, 10));
		// Three reloads by now, not two: `deleteSession` assigns the updated
		// book to the bindable prop, and that re-runs the open effect's
		// reload alongside the handler's own one.
		await waitFor(() => expect(mockSessionsList).toHaveBeenCalledTimes(3));
		await new Promise((resolve) => setTimeout(resolve, 0));

		// A blur now retried 60 into the promoted session before the fix.
		// After it the field holds the active session's stored top and the
		// equality check owes nothing: exactly the one failed call ever.
		const field = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await fireEvent.blur(field);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([[1, 60]]);
	});

	it('files nothing into a session that passively took over while the dialog stayed open', async () => {
		// Stored 100 under session 10. The reader types 80 and blurs
		// nothing: the field holds a page no trigger has committed, and
		// the provenance record names this book and the then-active
		// session 10. Another device changes the reading session: no
		// session operation is issued by this dialog. The parent's list
		// refresh reassigns the same book object (same id), the open
		// effect reloads, and the second sessions answer simply reports
		// session 11 as the current one. The held 80 describes session
		// 10's position, and every progress POST the server files lands
		// under the session active at filing time, so a blur or close
		// that still ships 80 writes it into the session that took over.
		// Nothing may file it there: the close inside the window between
		// the sessions answer and the progress answer must refuse it, and
		// after the progress answer the field holds the new session's
		// stored top, so the next blur and close owe nothing.
		const sessionOf = (id: number, isCurrent: boolean): Record<string, unknown> => ({
			id,
			book_id: 1,
			status: isCurrent ? 'currently_reading' : 'read',
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null,
			is_current: isCurrent,
			read_number: null,
			is_reread: false,
			progress_count: 1,
			last_page: 100,
			max_page: 100,
			created_at: '2024-02-01T00:00:00Z',
			updated_at: '2024-02-01T00:00:00Z'
		});
		let sessionsCalls = 0;
		mockSessionsList.mockImplementation(() => {
			sessionsCalls += 1;
			return Promise.resolve(
				sessionsCalls === 1 ? [sessionOf(10, true)] : [sessionOf(10, false), sessionOf(11, true)]
			);
		});
		let progressCalls = 0;
		let releaseProgressB: (entries: ReadingProgressEntry[]) => void = () => {};
		mockProgressList.mockImplementation(() => {
			progressCalls += 1;
			if (progressCalls === 1) return Promise.resolve([entryOf(1, 100)]);
			if (progressCalls === 2) {
				return new Promise<ReadingProgressEntry[]>((resolve) => {
					releaseProgressB = resolve;
				});
			}
			return Promise.resolve([entryOf(2, 90)]);
		});
		const { rerender } = render(BookDetailDialog, { props: { book: { ...mockBook }, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		// Typed 80, never blurred: held, unproven, stamped under session 10.
		await fireEvent.input(input, { target: { value: '80' } });

		// The passive takeover: a same-id reassign reloads, and the
		// sessions answer names session 11 as current while this dialog's
		// progress answer is still out (the spinner replaces the field
		// while it runs, so the in-window trigger is a close, not a blur).
		await rerender({ book: { ...mockBook } });
		await waitFor(() => expect(mockSessionsList).toHaveBeenCalledTimes(2));
		await new Promise((resolve) => setTimeout(resolve, 0));

		// Close inside the window. Round 6: the record's book half still
		// matches, so the close filed 80 into the book whose active
		// session had just become 11.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([]);

		// The takeover's progress answer lands: it belongs to session 11
		// and paints its stored top over the orphaned 80.
		releaseProgressB([entryOf(2, 90)]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));

		// Reopen (cycle three) and blur the field. Round 6 kept the 80
		// (its guard saw only the stamp naming this book), restamped it,
		// and this blur sent it into session 11: the field must instead
		// hold session 11's stored 90, equal to the baseline, so the blur
		// and the close it leaves behind owe nothing.
		await rerender({ open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(3));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		const reopened = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		expect(reopened.value).toBe('90');
		await fireEvent.blur(reopened);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fireEvent.keyDown(window, { key: 'Escape' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([]);
	});

	it('files nothing on a blur landing between a session delete response and its sessions reload', async () => {
		// Stored 100 under session 10. The reader types 60 and blurs
		// nothing: the field holds a page no trigger has committed, and
		// the provenance record names this book and the then-active
		// session 10. The reader deletes session 10. On the server the
		// delete already promoted session 11, but the client's
		// `activeSessionId` keeps saying 10 until a sessions answer of the
		// delete's reload lands. Through that window the record's session
		// half still matches the stale client view, so no comparison at
		// the consumers can see the move, and only the delete's own
		// invalidation of the record closes it. This test drives exactly
		// that window: every post-delete sessions answer is held pending,
		// the delete response lands, and a blur inside the gap must find
		// nothing to save under. Without the invalidation this blur files
		// 60 into the session that took over, because every progress POST
		// the server files lands under the session active at filing time.
		const sessionOf = (id: number, isCurrent: boolean): Record<string, unknown> => ({
			id,
			book_id: 1,
			status: isCurrent ? 'currently_reading' : 'read',
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null,
			is_current: isCurrent,
			read_number: null,
			is_reread: false,
			progress_count: 1,
			last_page: 100,
			max_page: 100,
			created_at: '2024-02-01T00:00:00Z',
			updated_at: '2024-02-01T00:00:00Z'
		});
		let sessionsCalls = 0;
		const heldSessions: Array<(sessions: unknown[]) => void> = [];
		mockSessionsList.mockImplementation(() => {
			sessionsCalls += 1;
			if (sessionsCalls === 1) {
				return Promise.resolve([sessionOf(10, true), sessionOf(11, false)]);
			}
			return new Promise<unknown[]>((resolve) => heldSessions.push(resolve));
		});
		let progressCalls = 0;
		mockProgressList.mockImplementation(() => {
			progressCalls += 1;
			return Promise.resolve(progressCalls === 1 ? [entryOf(1, 100)] : [entryOf(2, 90)]);
		});
		let releaseRemove: (updated: Book) => void = () => {};
		mockSessionsRemove.mockImplementation(
			() => new Promise<Book>((resolve) => { releaseRemove = resolve; })
		);
		const onSave = vi.fn();
		render(BookDetailDialog, { props: { book: { ...mockBook }, open: true, onSave } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		// Typed 60, never blurred: held, unproven, stamped under session 10.
		await fireEvent.input(input, { target: { value: '60' } });

		// Delete the active session (row order puts session 10 first),
		// then let its response land while both reloads' sessions answers
		// stay pending. `onSave` is how the response landing is observable
		// from outside: `deleteSession` calls it in the same synchronous
		// block as the invalidation, and the two pending sessions requests
		// (the handler's own reload plus the open effect's, driven by the
		// reassigned book) prove the window is open.
		const deleteButtons = screen.getAllByRole('button', { name: 'Delete session' });
		await fireEvent.click(deleteButtons[0]);
		await fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
		await waitFor(() => expect(mockSessionsRemove).toHaveBeenCalledWith(1, 10));
		releaseRemove({ ...mockBook });
		await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(mockSessionsList).toHaveBeenCalledTimes(3));

		// The blur inside the window. Without the invalidation the record
		// still names session 10, `activeSessionId` still says 10, the
		// blur's provenance guard passes, and this send files 60 under
		// session 11.
		await fireEvent.blur(input);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([]);

		// The reloads' answers land: session 11 becomes active and its
		// stored top paints over the orphaned 60, so the field and the
		// baseline sit at 90 and the next blur owes nothing. The reload's
		// spinner replaces the progress block, so the field is re-queried.
		for (const resolveSessions of heldSessions) {
			resolveSessions([sessionOf(10, false), sessionOf(11, true)]);
		}
		let settled = input;
		await waitFor(() => {
			settled = document.querySelector('input[name="current-page"]') as HTMLInputElement;
			expect(settled.value).toBe('90');
		});
		await fireEvent.blur(settled);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([]);
	});

	it('files nothing on a blur landing between a session create response and its sessions reload', async () => {
		// The same window as the delete test, opened by the other session
		// operation: creating or editing a session can change which
		// session the server considers active, while the client's
		// `activeSessionId` still names the pre-operation one until the
		// reload's sessions answer lands. The reader types 60 under the
		// active session 10, then adds a past reading whose response
		// promotes session 11. Held unsaved in the field, 60 belongs to
		// session 10, and the blur inside the window must not file it
		// into the promoted session.
		const sessionOf = (id: number, isCurrent: boolean): Record<string, unknown> => ({
			id,
			book_id: 1,
			status: isCurrent ? 'currently_reading' : 'read',
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null,
			is_current: isCurrent,
			read_number: null,
			is_reread: false,
			progress_count: 1,
			last_page: 100,
			max_page: 100,
			created_at: '2024-02-01T00:00:00Z',
			updated_at: '2024-02-01T00:00:00Z'
		});
		let sessionsCalls = 0;
		const heldSessions: Array<(sessions: unknown[]) => void> = [];
		mockSessionsList.mockImplementation(() => {
			sessionsCalls += 1;
			if (sessionsCalls === 1) return Promise.resolve([sessionOf(10, true)]);
			return new Promise<unknown[]>((resolve) => heldSessions.push(resolve));
		});
		let progressCalls = 0;
		mockProgressList.mockImplementation(() => {
			progressCalls += 1;
			return Promise.resolve(progressCalls === 1 ? [entryOf(1, 100)] : [entryOf(2, 90)]);
		});
		let releaseCreate: (result: { book: Book }) => void = () => {};
		mockSessionsCreate.mockImplementation(
			() => new Promise<{ book: Book }>((resolve) => { releaseCreate = resolve; })
		);
		const onSave = vi.fn();
		render(BookDetailDialog, { props: { book: { ...mockBook }, open: true, onSave } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		// Typed 60, never blurred: held, unproven, stamped under session 10.
		await fireEvent.input(input, { target: { value: '60' } });

		// Add a past reading, then let the create response land while
		// both reloads' sessions answers stay pending.
		await fireEvent.click(screen.getByRole('button', { name: 'Add a past reading' }));
		const modal = screen.getByRole('dialog', { name: 'Add a past reading' });
		await fireEvent.click(within(modal).getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(mockSessionsCreate).toHaveBeenCalledWith(1, {
				status: 'read',
				date_started: null,
				date_finished: null
			})
		);
		releaseCreate({ book: { ...mockBook } });
		await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(mockSessionsList).toHaveBeenCalledTimes(3));

		// The blur inside the window. Without the invalidation the record
		// still names session 10, `activeSessionId` still says 10, the
		// blur's provenance guard passes, and this send files 60 under
		// the session the create promoted.
		await fireEvent.blur(input);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([]);

		// The reloads' answers land and the new session's stored top
		// replaces the orphaned 60; the next blur owes nothing. The
		// reload's spinner replaces the progress block, so the field is
		// re-queried.
		for (const resolveSessions of heldSessions) {
			resolveSessions([sessionOf(10, false), sessionOf(11, true)]);
		}
		let settled = input;
		await waitFor(() => {
			settled = document.querySelector('input[name="current-page"]') as HTMLInputElement;
			expect(settled.value).toBe('90');
		});
		await fireEvent.blur(settled);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([]);
	});

	it('keeps a page typed after a session takeover fileable when an older request answers last', async () => {
		// Two overlapping reloads of one book answer out of order. The
		// first captured the session active at issue (10); the second's
		// sessions answer promotes session 11, and its progress answer
		// lands, so the field shows session 11's stored 90 (its finally
		// also clears the spinner flag while the first request is still
		// pending, putting the field back on screen). The reader then
		// types 137: the keystroke claims the field for the session
		// active right now, 11. Now the FIRST request answers, late: its
		// guard sees the record naming this book and the active session,
		// so it keeps 137, but before the fix its stamp still ran
		// unconditionally and re-homed the field to session 10, the one
		// it had captured at issuance. Both save consumers refuse a
		// record naming a session that is no longer active, so the blur
		// below filed nothing and the next reload painted the kept page
		// out: a silently lost page whose field looked correct until
		// then. The stamp must pair with the write it proves, so this
		// blur still sends 137.
		const sessionOf = (id: number, isCurrent: boolean): Record<string, unknown> => ({
			id,
			book_id: 1,
			status: isCurrent ? 'currently_reading' : 'read',
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null,
			is_current: isCurrent,
			read_number: null,
			is_reread: false,
			progress_count: 1,
			last_page: 100,
			max_page: 100,
			created_at: '2024-02-01T00:00:00Z',
			updated_at: '2024-02-01T00:00:00Z'
		});
		let sessionsCalls = 0;
		mockSessionsList.mockImplementation(() => {
			sessionsCalls += 1;
			return Promise.resolve(
				sessionsCalls <= 2
					? [sessionOf(10, true), sessionOf(11, false)]
					: [sessionOf(10, false), sessionOf(11, true)]
			);
		});
		let progressCalls = 0;
		let releaseLate: (entries: ReadingProgressEntry[]) => void = () => {};
		mockProgressList.mockImplementation(() => {
			progressCalls += 1;
			if (progressCalls === 1) return Promise.resolve([entryOf(1, 100)]);
			if (progressCalls === 2) {
				return new Promise<ReadingProgressEntry[]>((resolve) => { releaseLate = resolve; });
			}
			return Promise.resolve([entryOf(2, 90)]);
		});
		const { rerender } = render(BookDetailDialog, { props: { book: { ...mockBook }, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const initial = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(initial.value).toBe('100'));

		// Reload one: issued under session 10, its progress answer held.
		await rerender({ book: { ...mockBook } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));

		// Reload two: its sessions answer promotes session 11 before its
		// progress request is issued, and that answer lands and paints
		// session 11's stored 90 into the field.
		await rerender({ book: { ...mockBook } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(3));
		const field = await waitFor(() => {
			const el = document.querySelector('input[name="current-page"]') as HTMLInputElement;
			expect(el.value).toBe('90');
			return el;
		});

		// The keystroke claims the field for the session active now: 11.
		await fireEvent.input(field, { target: { value: '137' } });

		// Reload one answers last: its guard keeps 137, and the stamp
		// must not move the record off session 11.
		releaseLate([entryOf(1, 100)]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		const kept = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		expect(kept.value).toBe('137');

		// And the kept page is still the blur's to file: one create.
		// Before the fix the stale stamp made this guard refuse, the page
		// was lost, and this expectation failed with no call at all.
		await fireEvent.blur(kept);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledWith(1, 137));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('files nothing on a close landing between a session delete response and its sessions reload', async () => {
		// The same window as the blur test above, entered through the
		// other consumer. A wrong implementation could pass that blur
		// test by replacing the invalidation with a blur-only flag that
		// the reload clears, yet a close landing in this same window
		// would find the record still naming session 10 while
		// `activeSessionId` still says 10, and file the held 60 into the
		// session the delete promoted. The delete's own invalidation
		// covers both triggers, so this close must save nothing.
		const sessionOf = (id: number, isCurrent: boolean): Record<string, unknown> => ({
			id,
			book_id: 1,
			status: isCurrent ? 'currently_reading' : 'read',
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null,
			is_current: isCurrent,
			read_number: null,
			is_reread: false,
			progress_count: 1,
			last_page: 100,
			max_page: 100,
			created_at: '2024-02-01T00:00:00Z',
			updated_at: '2024-02-01T00:00:00Z'
		});
		let sessionsCalls = 0;
		const heldSessions: Array<(sessions: unknown[]) => void> = [];
		mockSessionsList.mockImplementation(() => {
			sessionsCalls += 1;
			if (sessionsCalls === 1) {
				return Promise.resolve([sessionOf(10, true), sessionOf(11, false)]);
			}
			return new Promise<unknown[]>((resolve) => heldSessions.push(resolve));
		});
		let progressCalls = 0;
		mockProgressList.mockImplementation(() => {
			progressCalls += 1;
			return Promise.resolve(progressCalls === 1 ? [entryOf(1, 100)] : [entryOf(2, 90)]);
		});
		let releaseRemove: (updated: Book) => void = () => {};
		mockSessionsRemove.mockImplementation(
			() => new Promise<Book>((resolve) => { releaseRemove = resolve; })
		);
		const onSave = vi.fn();
		render(BookDetailDialog, { props: { book: { ...mockBook }, open: true, onSave } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		// Typed 60, never blurred: held, unproven, stamped under session 10.
		await fireEvent.input(input, { target: { value: '60' } });

		// Delete the active session (row order puts session 10 first)
		// and let its response land while both reloads' sessions answers
		// stay pending: the window is open (see the blur test for why
		// `onSave` marks its opening).
		const deleteButtons = screen.getAllByRole('button', { name: 'Delete session' });
		await fireEvent.click(deleteButtons[0]);
		await fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
		await waitFor(() => expect(mockSessionsRemove).toHaveBeenCalledWith(1, 10));
		releaseRemove({ ...mockBook });
		await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(mockSessionsList).toHaveBeenCalledTimes(3));

		// The close inside the window. Without the invalidation the
		// record still names session 10, the close's record check
		// passes, and this save files 60 under the session the delete
		// promoted.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([]);

		// The reloads' answers land behind the closed dialog: the close
		// consumed its record, so nothing files later either.
		for (const resolveSessions of heldSessions) {
			resolveSessions([sessionOf(10, false), sessionOf(11, true)]);
		}
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([]);
	});

	it('files nothing on a blur landing between a session edit response and its sessions reload', async () => {
		// The same window as the create test, opened through the edit
		// branch of the same handler: the session modal's Save runs
		// `saveNewSession` for edits too, and editing a past session's
		// dates can change which session the server considers active
		// exactly as a create can, so the invalidation is needed for
		// edits for the same reason: through the window between the edit
		// response and the reload's sessions answer, the record's
		// session half still matches the stale client view. An
		// implementation that invalidates only on create passes the
		// create test; here the reader edits past session 11, the
		// response promotes it, and the blur inside the window must save
		// nothing rather than file the held 60 into the promoted
		// session.
		const sessionOf = (id: number, isCurrent: boolean): Record<string, unknown> => ({
			id,
			book_id: 1,
			status: isCurrent ? 'currently_reading' : 'read',
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null,
			is_current: isCurrent,
			read_number: null,
			is_reread: false,
			progress_count: 1,
			last_page: 100,
			max_page: 100,
			created_at: '2024-02-01T00:00:00Z',
			updated_at: '2024-02-01T00:00:00Z'
		});
		let sessionsCalls = 0;
		const heldSessions: Array<(sessions: unknown[]) => void> = [];
		mockSessionsList.mockImplementation(() => {
			sessionsCalls += 1;
			if (sessionsCalls === 1) return Promise.resolve([sessionOf(10, true), sessionOf(11, false)]);
			return new Promise<unknown[]>((resolve) => heldSessions.push(resolve));
		});
		let progressCalls = 0;
		mockProgressList.mockImplementation(() => {
			progressCalls += 1;
			return Promise.resolve(progressCalls === 1 ? [entryOf(1, 100)] : [entryOf(2, 90)]);
		});
		let releaseUpdate: (result: { book: Book }) => void = () => {};
		mockSessionsUpdate.mockImplementation(
			() => new Promise<{ book: Book }>((resolve) => { releaseUpdate = resolve; })
		);
		const onSave = vi.fn();
		render(BookDetailDialog, { props: { book: { ...mockBook }, open: true, onSave } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		// Typed 60, never blurred: held, unproven, stamped under session 10.
		await fireEvent.input(input, { target: { value: '60' } });

		// Edit the past session (row order puts session 11 second) and
		// save the modal unchanged: the edit goes out through
		// `saveNewSession`'s update branch against session 11.
		const editButtons = screen.getAllByRole('button', { name: 'Edit' });
		await fireEvent.click(editButtons[1]);
		const modal = screen.getByRole('dialog', { name: 'Add a past reading' });
		await fireEvent.click(within(modal).getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(mockSessionsUpdate).toHaveBeenCalledWith(1, 11, expect.objectContaining({ status: 'read' }))
		);
		releaseUpdate({ book: { ...mockBook } });
		await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(mockSessionsList).toHaveBeenCalledTimes(3));

		// The blur inside the window. An edit-blind invalidation leaves
		// the record naming session 10, `activeSessionId` still says 10,
		// the blur's provenance guard passes, and this send files 60
		// under the session the edit promoted.
		await fireEvent.blur(input);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([]);

		// The reloads' answers land and the promoted session's stored
		// top replaces the orphaned 60; the next blur owes nothing. The
		// reload's spinner replaces the progress block, so the field is
		// re-queried.
		for (const resolveSessions of heldSessions) {
			resolveSessions([sessionOf(10, false), sessionOf(11, true)]);
		}
		let settled = input;
		await waitFor(() => {
			settled = document.querySelector('input[name="current-page"]') as HTMLInputElement;
			expect(settled.value).toBe('90');
		});
		await fireEvent.blur(settled);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([]);
	});

	it('drops a failed save\'s held page when an operation on a past session lands, as an accepted trade-off', async () => {
		// Pinned behaviour, not a bug report: the blanket
		// `pageFieldProvenance = null` in `deleteSession` (and
		// `saveNewSession`) also discards a page whose save failed and
		// whose value still sits in the field for a retry, even when the
		// operation touched only a session that was not the active one
		// and the active session never moved. Narrowing the invalidation
		// would let the blur below retry that page (the guard would
		// still match), but the client cannot know how the server
		// re-derives the active session from a session change, so
		// narrowing risks filing a page into the wrong session, and
		// dropping one is the accepted cost. This test exists so that
		// flipping the trade-off cannot pass silently: after deleting the
		// non-active session 11, the reload paints the still-active
		// session 10's stored 100 over the held 60, and neither the
		// blur nor the close may file the 60 a second time.
		const sessionOf = (id: number, isCurrent: boolean): Record<string, unknown> => ({
			id,
			book_id: 1,
			status: isCurrent ? 'currently_reading' : 'read',
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null,
			is_current: isCurrent,
			read_number: null,
			is_reread: false,
			progress_count: 1,
			last_page: 100,
			max_page: 100,
			created_at: '2024-02-01T00:00:00Z',
			updated_at: '2024-02-01T00:00:00Z'
		});
		let sessionsCalls = 0;
		mockSessionsList.mockImplementation(() => {
			sessionsCalls += 1;
			return Promise.resolve(
				sessionsCalls === 1 ? [sessionOf(10, true), sessionOf(11, false)] : [sessionOf(10, true)]
			);
		});
		mockProgressList.mockResolvedValue([entryOf(1, 100)]);
		mockProgressCreate.mockRejectedValue(new Error('Network error'));
		render(BookDetailDialog, { props: { book: { ...mockBook }, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		// Type 60 and blur: the save fails, so 60 stays in the field as
		// a retry page under the still-active session 10, with its
		// baseline rolled back to 100.
		await fireEvent.input(input, { target: { value: '60' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledWith(1, 60));
		await waitFor(() => expect(mockToastsAdd).toHaveBeenCalledWith('Network error', 'error'));

		// Delete the session that was NOT active (row order puts
		// session 11 second). The active session does not move: every
		// later answer still names session 10.
		const deleteButtons = screen.getAllByRole('button', { name: 'Delete session' });
		await fireEvent.click(deleteButtons[1]);
		await fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
		await waitFor(() => expect(mockSessionsRemove).toHaveBeenCalledWith(1, 11));
		await waitFor(() => expect(mockSessionsList).toHaveBeenCalledTimes(3));

		// The invalidation discarded the retry page: the reloads land
		// and the field sits at the active session's stored 100. The
		// reload's spinner replaces the progress block, so the field is
		// re-queried.
		const settled = await waitFor(() => {
			const el = document.querySelector('input[name="current-page"]') as HTMLInputElement;
			expect(el.value).toBe('100');
			return el;
		});

		// Neither trigger may file the discarded 60: this is the
		// trade-off, made explicit. A narrowed invalidation that lets
		// the retry through files a second [1, 60] here.
		await fireEvent.blur(settled);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([[1, 60]]);
		await fireEvent.keyDown(window, { key: 'Escape' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([[1, 60]]);
	});

	it('keeps a progress list that landed after the save settled off the log', async () => {
		// The reload issued by the reopen goes out while POST(140) is still
		// on its way, but its response only lands after that POST settled.
		// Nothing is pending any more by then, so an unguarded load assigns
		// the stale snapshot wholesale and the entry this app itself just
		// stored vanishes from the log list until the next open.
		let listCalls = 0;
		const staleResponses: Array<(entries: ReadingProgressEntry[]) => void> = [];
		mockProgressList.mockImplementation((bookId: number) => {
			listCalls += 1;
			if (listCalls === 2) {
				return new Promise<ReadingProgressEntry[]>((resolve) => {
					staleResponses.push(resolve);
				});
			}
			return Promise.resolve(listCalls === 1 ? [entryOf(1, 100)] : [entryOf(2, 140), entryOf(1, 100)]);
		});
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		// Close and reopen: the reopen's reload (call 2) is held back.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await rerender({ open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));

		// The save settles first; the stale list lands second.
		parked.shift()?.(entryOf(2, 140));
		await new Promise((resolve) => setTimeout(resolve, 0));
		staleResponses.shift()?.([entryOf(1, 100)]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));

		await fireEvent.click(screen.getByRole('button', { name: 'Progress Log' }));
		const log = await screen.findByRole('dialog', { name: 'Progress Log' });
		expect(within(log).getByText('140')).toBeInTheDocument();
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('fetches again after discarding a stale snapshot and shows the row only the refetch carried', async () => {
		// The same shape as the settled-list case, but here the retry
		// itself is what is observed: the discarded snapshot must be
		// followed by a second list request that actually goes out, and
		// a row this dialog never held (entry 7, stored elsewhere) can
		// only appear on screen from that refetch.
		let listCalls = 0;
		const staleResponses: Array<(entries: ReadingProgressEntry[]) => void> = [];
		mockProgressList.mockImplementation((bookId: number) => {
			listCalls += 1;
			if (listCalls === 2) {
				return new Promise<ReadingProgressEntry[]>((resolve) => {
					staleResponses.push(resolve);
				});
			}
			return Promise.resolve(
				listCalls === 1
					? [entryOf(1, 100)]
					: [entryOf(2, 140), entryOf(7, 145), entryOf(1, 100)]
			);
		});
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		// Close and reopen: reload 2 is held while the save runs.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await rerender({ open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));

		// The save settles first (its merge bumps the sequence), the
		// stale list lands second and must go unread.
		parked.shift()?.(entryOf(2, 140));
		await new Promise((resolve) => setTimeout(resolve, 0));
		staleResponses.shift()?.([entryOf(1, 100)]);

		// A third list request actually goes out: the retry is real.
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(3));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));

		// Entry 7, page 145, is content no earlier response and no
		// entry merge carried: it can only be on screen from the retry.
		await fireEvent.click(screen.getByRole('button', { name: 'Progress Log' }));
		const log = await screen.findByRole('dialog', { name: 'Progress Log' });
		expect(within(log).getByText('145')).toBeInTheDocument();
		expect(within(log).getByText('140')).toBeInTheDocument();
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('reports the stored page to the parent when a log entry is deleted mid-save', async () => {
		// A save for page 220 is still on its way when the reader deletes an
		// older entry from the progress log. currentPage is the uncommitted
		// 220, and handing it to the parent tells the library card a page the
		// log does not contain; if that save then fails, the wrong number
		// stays on screen until a reload. The report is the filtered list's
		// top, and the save's own report corrects it once the page is stored.
		mockProgressList.mockResolvedValue([entryOf(2, 200), entryOf(1, 100)]);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		const onProgress = vi.fn();
		render(BookDetailDialog, { props: { book: mockBook, open: true, onProgress } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('200'));
		await fireEvent.input(input, { target: { value: '220' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		await fireEvent.click(screen.getByRole('button', { name: 'Progress Log' }));
		const log = await screen.findByRole('dialog', { name: 'Progress Log' });
		// The rows read 200 then 100; delete the older one.
		await fireEvent.click(within(log).getAllByRole('button', { name: 'Delete' })[1]);
		await fireEvent.click(within(log).getByRole('button', { name: 'Confirm?' }));
		await waitFor(() => expect(mockProgressDelete).toHaveBeenCalledWith(1, 1));

		expect(onProgress).toHaveBeenCalledWith(1, 200);

		parked.shift()?.(entryOf(3, 220));
		await waitFor(() => expect(onProgress).toHaveBeenCalledWith(1, 220));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('reports the filtered list top when the newest entry is deleted mid-save', async () => {
		// The existing mid-save delete test removes an older entry, so
		// the filtered and unfiltered list tops are the same row. Here
		// the newest row goes, and the report to the parent can only be
		// right if it reads the filtered list: not 200, the top that was
		// just deleted, and not 220, the uncommitted page in flight.
		mockProgressList.mockResolvedValue([entryOf(3, 200), entryOf(2, 150)]);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		const onProgress = vi.fn();
		render(BookDetailDialog, { props: { book: mockBook, open: true, onProgress } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('200'));
		await fireEvent.input(input, { target: { value: '220' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(1, 220);

		await fireEvent.click(screen.getByRole('button', { name: 'Progress Log' }));
		const log = await screen.findByRole('dialog', { name: 'Progress Log' });
		// Rows read 200 then 150: delete the newest one.
		await fireEvent.click(within(log).getAllByRole('button', { name: 'Delete' })[0]);
		await fireEvent.click(within(log).getByRole('button', { name: 'Confirm?' }));
		await waitFor(() => expect(mockProgressDelete).toHaveBeenCalledWith(1, 3));

		const reported = onProgress.mock.calls.map(([, page]) => page);
		expect(reported).not.toContain(200);
		expect(reported).not.toContain(220);
		expect(onProgress).toHaveBeenCalledWith(1, 150);

		parked.shift()?.(entryOf(4, 220));
		await waitFor(() => expect(onProgress).toHaveBeenCalledWith(1, 220));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('ignores a progress list that arrives after the dialog moved to another book', async () => {
		// The review loader already refuses a late answer for a previous
		// book; the progress loader used to assign it straight over the
		// current book's log.
		let releaseFirst: (entries: ReadingProgressEntry[]) => void = () => {};
		let listCalls = 0;
		mockProgressList.mockImplementation((bookId: number) => {
			listCalls += 1;
			if (bookId === 1 && listCalls === 1) {
				return new Promise<ReadingProgressEntry[]>((resolve) => {
					releaseFirst = resolve;
				});
			}
			return Promise.resolve(bookId === 1 ? [entryOf(1, 900)] : [entryOf(2, 250, 2)]);
		});
		const bookB = { ...mockBook, id: 2, title: 'Second Book', page_count: 400 };
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(1));

		// Move on to book B while A's list is still out.
		rerender({ book: bookB, open: true });
		let fieldB!: HTMLInputElement;
		await waitFor(() => {
			const el = document.querySelector('input[name="current-page"]') as HTMLInputElement | null;
			expect(el?.value).toBe('250');
			fieldB = el as HTMLInputElement;
		});

		// A's stale list arrives late and belongs to a book nobody is looking
		// at: it may neither paint its rows over B's log nor move B's field.
		releaseFirst([entryOf(1, 900)]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));

		await fireEvent.click(screen.getByRole('button', { name: 'Progress Log' }));
		const log = await screen.findByRole('dialog', { name: 'Progress Log' });
		expect(within(log).queryByText('900')).not.toBeInTheDocument();
		expect(within(log).getByText('250')).toBeInTheDocument();
		expect(fieldB.value).toBe('250');
	});

	it('keeps the loading spinner for the book on screen when a left book answers late', async () => {
		// Book A's list is still out when the reader moves to book B, whose
		// own load then runs. A's late answer's finally block must not clear
		// the progressLoading flag: that flag belongs to the book on screen,
		// and a clear from the foreign response hides B's spinner mid-load
		// and puts the previous book's page field on screen under B's
		// title, where a blur or a close could file that foreign page.
		let listCalls = 0;
		let releaseA: (entries: ReadingProgressEntry[]) => void = () => {};
		let releaseB: (entries: ReadingProgressEntry[]) => void = () => {};
		mockProgressList.mockImplementation((bookId: number) => {
			listCalls += 1;
			if (listCalls === 1) {
				return new Promise<ReadingProgressEntry[]>((resolve) => {
					releaseA = resolve;
				});
			}
			return new Promise<ReadingProgressEntry[]>((resolve) => {
				releaseB = resolve;
			});
		});
		const bookB = { ...mockBook, id: 2, title: 'Second Book', page_count: 400 };
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(1));

		// Move to B while A's list is still out; B's own load starts.
		rerender({ book: bookB, open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));
		expect(document.querySelector('.loading-spinner')).not.toBeNull();
		expect(document.querySelector('input[name="current-page"]')).toBeNull();

		// A answers late for a book nobody is looking at. Its finally may
		// not clear the flag out from under B's still-running load.
		releaseA([entryOf(1, 900)]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(document.querySelector('.loading-spinner')).not.toBeNull();
		expect(document.querySelector('input[name="current-page"]')).toBeNull();

		// B's own answer finishes the load and reveals B's fields.
		releaseB([entryOf(2, 250, 2)]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		const field = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		expect(field).not.toBeNull();
		expect(field.value).toBe('250');
		expect(document.querySelector('.loading-spinner')).toBeNull();
	});

	it('seeds the log with this book rows when a reload lands during its save', async () => {
		// A save for book A is on its way while the reader opens book B,
		// whose rows replace the log list, then returns to A. A's reload
		// lands while its save is still pending: the pending branch may
		// not discard the fetched snapshot wholesale, or B's rows stay on
		// screen under A's title, and when A's save settles its merge
		// filters the foreign rows out and A's own history is missing
		// from the log and the chart until the next reopen.
		mockProgressList.mockImplementation((bookId: number) =>
			Promise.resolve(bookId === 1 ? [entryOf(1, 100)] : [entryOf(2, 250, 2)])
		);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		const bookB = { ...mockBook, id: 2, title: 'Second Book', page_count: 400 };
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledWith(1));

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		// Round trip through B, then back to A while its save runs.
		await rerender({ book: bookB, open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledWith(2));
		await rerender({ book: mockBook, open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(3));
		await new Promise((resolve) => setTimeout(resolve, 0));

		await fireEvent.click(screen.getByRole('button', { name: 'Progress Log' }));
		const log = await screen.findByRole('dialog', { name: 'Progress Log' });
		// A's own history is on screen, and none of B's rows are.
		expect(within(log).getByText('100')).toBeInTheDocument();
		expect(within(log).queryByText('250')).not.toBeInTheDocument();

		// A's save settles: its entry joins the seeded history, on top.
		parked.shift()?.(entryOf(3, 140));
		await waitFor(() => expect(within(log).getByText('140')).toBeInTheDocument());
		expect(within(log).getByText('100')).toBeInTheDocument();
		expect(within(log).queryByText('250')).not.toBeInTheDocument();

		await fireEvent.keyDown(window, { key: 'Escape' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls.map(([bookId, page]) => [bookId, page])).toEqual([[1, 140]]);
	});

	it('keeps a log delete behind a progress list that was issued before it', async () => {
		// A list request issued before this component deletes a log entry
		// can still land after the delete and put the deleted row back on
		// screen. Only the load sequence retires that snapshot: any
		// mutation of the log or the sessions from this dialog advances
		// it, not just a save.
		let listCalls = 0;
		let releaseStale: (entries: ReadingProgressEntry[]) => void = () => {};
		mockProgressList.mockImplementation((bookId: number) => {
			listCalls += 1;
			if (listCalls === 1) {
				return Promise.resolve([entryOf(2, 200), entryOf(1, 100)]);
			}
			if (listCalls === 2) {
				return new Promise<ReadingProgressEntry[]>((resolve) => {
					releaseStale = resolve;
				});
			}
			return Promise.resolve([entryOf(2, 200)]);
		});
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(1));

		await fireEvent.click(screen.getByRole('button', { name: 'Progress Log' }));
		const log = await screen.findByRole('dialog', { name: 'Progress Log' });
		expect(within(log).getByText('100')).toBeInTheDocument();

		// Issue a new list request (a book-identity change reloads) and
		// hold its pre-delete answer back.
		rerender({ book: { ...mockBook }, open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));

		// Delete the older entry while that answer is still out.
		await fireEvent.click(within(log).getAllByRole('button', { name: 'Delete' })[1]);
		await fireEvent.click(within(log).getByRole('button', { name: 'Confirm?' }));
		await waitFor(() => expect(mockProgressDelete).toHaveBeenCalledWith(1, 1));
		expect(within(log).queryByText('100')).not.toBeInTheDocument();

		// The pre-delete snapshot lands. Its rows may not replace the
		// post-delete list.
		releaseStale([entryOf(2, 200), entryOf(1, 100)]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(within(log).queryByText('100')).not.toBeInTheDocument();
		expect(within(log).getByText('200')).toBeInTheDocument();
	});

	it('keeps the page fields and the log through a failed progress reload during a save', async () => {
		// Close and reopen while POST(140) is on its way, and the reopen's
		// list request fails. The failure must not zero the fields that save
		// owns, and must not wipe the log list its entry still belongs to.
		let listCalls = 0;
		mockProgressList.mockImplementation((bookId: number) => {
			listCalls += 1;
			if (listCalls === 1) return Promise.resolve([entryOf(1, 100)]);
			return Promise.reject(new Error('offline'));
		});
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		await fireEvent.keyDown(window, { key: 'Escape' });
		await rerender({ open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));

		const reopened = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		expect(reopened.value).toBe('140');

		await fireEvent.click(screen.getByRole('button', { name: 'Progress Log' }));
		const log = await screen.findByRole('dialog', { name: 'Progress Log' });
		expect(within(log).getByText('100')).toBeInTheDocument();

		parked.shift()?.(entryOf(2, 140));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('sends a third page typed after a revert once the running save settles', async () => {
		// Stored 100. 120 goes out (parked), 140 queues behind it, a revert
		// back to 120 clears that queue, and 160 is then a newer intent than
		// the page on the wire: it must take the queue slot and reach the log.
		mockProgressList.mockResolvedValue([entryOf(1, 100)]);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		await fireEvent.input(input, { target: { value: '120' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		await fireEvent.input(input, { target: { value: '120' } });
		await fireEvent.blur(input);
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		await fireEvent.input(input, { target: { value: '160' } });
		await fireEvent.blur(input);
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		parked.shift()?.(entryOf(2, 120));
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(2));
		expect(mockProgressCreate).toHaveBeenNthCalledWith(2, 1, 160);

		parked.shift()?.(entryOf(3, 160));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls.map(([, page]) => page)).toEqual([120, 160]);
	});

	it('drops the queued page when a revert reaches the save only through the close', async () => {
		// Stored 100. 120 goes out (parked) and 140 queues behind it. The
		// reader types 120 back without blurring and closes: the close effect
		// is the only trigger, and its page equals the one already on the
		// wire, so the queued 140 is stale intent and must not drain.
		mockProgressList.mockResolvedValue([entryOf(1, 100)]);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		await fireEvent.input(input, { target: { value: '120' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		await fireEvent.input(input, { target: { value: '140' } });
		await fireEvent.blur(input);
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		await fireEvent.input(input, { target: { value: '120' } });
		await fireEvent.keyDown(window, { key: 'Escape' });

		parked.shift()?.(entryOf(2, 120));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		parked.forEach((resolve) => resolve(entryOf(3, 999)));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls.map(([, page]) => page)).toEqual([120]);
	});

	it('does not duplicate the page when a close-only save is followed by a second close', async () => {
		// A page saved by closing (no blur) is stored, the dialog reopens on
		// the fresh list, and a second close must find field and baseline
		// equal and owe nothing.
		let listCalls = 0;
		mockProgressList.mockImplementation((bookId: number) => {
			listCalls += 1;
			return Promise.resolve(listCalls === 1 ? [entryOf(1, 100)] : [entryOf(9, 137)]);
		});
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		await fireEvent.input(input, { target: { value: '137' } });
		await fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledWith(1, 137));

		await rerender({ open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));
		const reopened = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(reopened.value).toBe('137'));

		await fireEvent.keyDown(window, { key: 'Escape' });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('shows the stored page on the reopen after a settled close-only save', async () => {
		// The same close-only save as above: once it has settled, the reopen
		// is a clean load, and its fields must come from the stored list,
		// not from a save state this instance no longer has to consult.
		let listCalls = 0;
		mockProgressList.mockImplementation((bookId: number) => {
			listCalls += 1;
			return Promise.resolve(listCalls === 1 ? [entryOf(1, 100)] : [entryOf(9, 137)]);
		});
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		await fireEvent.input(input, { target: { value: '137' } });
		await fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		await rerender({ open: true });
		const reopened = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(reopened.value).toBe('137'));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('saves a typed page when the dialog closes without a blur', async () => {
		// The close effect is the only thing that saves a page the reader
		// typed but never blurred. Nothing else in the suite covers it.
		mockProgressList.mockResolvedValue([
			{ id: 1, book_id: 1, page: 100, created_at: '2024-03-01T00:00:00Z', updated_at: '2024-03-01T00:00:00Z' }
		]);
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		// No blur at all: Escape closes with the typed page still pending.
		await fireEvent.input(input, { target: { value: '137' } });
		await fireEvent.keyDown(window, { key: 'Escape' });

		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		expect(mockProgressCreate).toHaveBeenCalledWith(1, 137);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('sends no progress save when a book with a dirty page field is deleted', async () => {
		// Reachable today: deleteBook closes the dialog while the parents
		// except statistics leave the book prop pointing at the deleted
		// book, and the close save was level-triggered, so that stale prop
		// kept satisfying `!open && book`. The typed-but-never-blurred 137
		// then rode a create onto a book id the server no longer has, right
		// after a successful delete. Asserted on the create mock, not on
		// the failure toast the doomed request drags along.
		mockProgressList.mockResolvedValue([entryOf(1, 100)]);
		mockBooksDelete.mockResolvedValue(undefined);
		const onDelete = vi.fn();
		render(BookDetailDialog, { props: { book: { ...mockBook }, open: true, onDelete } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		// Dirty field, no blur: the close save is what would carry this page.
		await fireEvent.input(input, { target: { value: '137' } });

		// The real delete flow: arm the confirmation, then confirm.
		await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
		await waitFor(() => expect(mockBooksDelete).toHaveBeenCalledWith(1));
		await waitFor(() => expect(onDelete).toHaveBeenCalledWith(1));
		// The delete itself must close the view: an implementation that
		// dropped `open = false` from deleteBook would otherwise slip
		// through on the create mock alone.
		await waitFor(() => expect(screen.queryByText('Test Book')).not.toBeInTheDocument());
		// Let the close transition's effect flush, twice: a doomed create,
		// if one starts at all, starts inside it.
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).not.toHaveBeenCalled();
	});

	it('does not retry a close-started save when the same book is assigned while closed', async () => {
		// Reachable today: a parent that reassigns the updated book object
		// for the same id after the close, the drawer save path, re-ran the
		// level-triggered close effect, so a close save that had already
		// failed retried itself with nobody asking. That contradicts the
		// guarantee that a save started by closing the dialog is not
		// retried on its own.
		mockProgressList.mockResolvedValue([entryOf(1, 100)]);
		mockProgressCreate.mockRejectedValue(new Error('Network error'));
		const { rerender } = render(BookDetailDialog, { props: { book: { ...mockBook }, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		await fireEvent.input(input, { target: { value: '137' } });

		// The close owns the only save that is owed. It fails, and stays
		// failed: the page is known unsaved.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(mockToastsAdd).toHaveBeenCalledWith('Network error', 'error'));

		// The parent hands over a fresh object for the same book while the
		// dialog sits closed. The page was already tried once; nothing new
		// is owed, so nothing may go out.
		await rerender({ book: { ...mockBook }, open: false });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('saves a newly typed page on a second open and close cycle in the same instance', async () => {
		// Refutes a one-shot-per-instance save flag: the close record must
		// re-arm on every open, so the close of a second cycle in the SAME
		// component instance still owes and still sends the page typed in
		// that cycle. The tests above only ever pin one close per instance,
		// under which such a flag would pass.
		let listCalls = 0;
		mockProgressList.mockImplementation((bookId: number) => {
			listCalls += 1;
			return Promise.resolve(listCalls === 1 ? [entryOf(1, 100)] : [entryOf(9, 137)]);
		});
		const { rerender } = render(BookDetailDialog, { props: { book: mockBook, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		await fireEvent.input(input, { target: { value: '137' } });
		await fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledWith(1, 137));

		// Second cycle in the same instance: reopen, type a different page,
		// close again. That close owes its own create.
		await rerender({ open: true });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));
		const reopened = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(reopened.value).toBe('137'));
		await fireEvent.input(reopened, { target: { value: '250' } });
		await fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledWith(1, 250));
		expect(mockProgressCreate).toHaveBeenCalledTimes(2);
	});

	it('keeps a typed page on the reload a same-id book reassign triggers', async () => {
		// Reachable: the library page deliberately reassigns the updated
		// book object (same id) for the book whose quick mark-read just
		// finished while its detail view sits open, and its requestedBookId
		// effect reassigns the selected book on a list refresh. That prop
		// change re-runs the open branch's reload, and the non-pending
		// apply branch must not paint the stored top over a page the
		// reader typed and has not committed: erased here, the later close
		// would find field and stored page equal and owe nothing, losing
		// the page outright.
		mockProgressList.mockResolvedValue([entryOf(1, 100)]);
		const { rerender } = render(BookDetailDialog, { props: { book: { ...mockBook }, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		// Typed, never blurred: nothing committed, nothing in flight.
		await fireEvent.input(input, { target: { value: '137' } });

		// The parent hands over a fresh object for the SAME book id while
		// the dialog stays open: a reload fires against the stored list.
		await rerender({ book: { ...mockBook } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));
		// Let the answer apply: the erasure this test hunts happens when
		// the fetched list lands, not when the request goes out.
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(input.value).toBe('137');

		// And the kept page is still the close's to save: one create.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledWith(1, 137));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('keeps a typed page of zero through a failed reload and its successful answer', async () => {
		// Stored 100. The reader types 0, a legal page: field (0) and
		// baseline (100) disagree, so the guard reads it as the reader's
		// own. A same-id reassign reloads and the list request fails: the
		// catch may zero the baseline only on the path that also zeroed the
		// field. Zeroing it while keeping a typed 0 leaves 0 against a
		// baseline of 0, which the next successful reload reads as a
		// committed page, and the stored 100 is painted back over the
		// reader's 0 before any close can save it. Page 0 is legal on both
		// sides of every comparison here, so all of them stay strict.
		let listCalls = 0;
		mockProgressList.mockImplementation(() => {
			listCalls += 1;
			if (listCalls === 2) return Promise.reject(new Error('offline'));
			return Promise.resolve([entryOf(1, 100)]);
		});
		const { rerender } = render(BookDetailDialog, { props: { book: { ...mockBook }, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));

		// Typed 0, never blurred: nothing committed.
		await fireEvent.input(input, { target: { value: '0' } });

		// Reload one fails. The kept page must keep its baseline with it.
		// The field is re-queried after each reload: while the request runs
		// the spinner replaces the input, so an element captured earlier
		// goes stale.
		await rerender({ book: { ...mockBook } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(2));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect((document.querySelector('input[name="current-page"]') as HTMLInputElement).value).toBe('0');

		// Reload two succeeds with the stored 100: the 0 must survive.
		await rerender({ book: { ...mockBook } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalledTimes(3));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect((document.querySelector('input[name="current-page"]') as HTMLInputElement).value).toBe('0');

		// And the close still owes the reader's 0: one create with page 0.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledWith(1, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('keeps a consumed close record consumed across a mismatched swap and a same-id reassign while closed', async () => {
		// The close consumes the record before the id match decides
		// anything. Close a dialog so the consumption lands on the
		// mismatch path (the on-screen book is no longer the recorded
		// one), save nothing, then hand the recorded book back to the
		// still-closed dialog: a record that had survived the mismatched
		// close would fire a save from it here, with the field's stale
		// value. Consumed is consumed.
		mockProgressList.mockResolvedValue([entryOf(1, 100)]);
		const bookB = { ...mockBook, id: 2, title: 'Other Book' };
		const { rerender } = render(BookDetailDialog, { props: { book: { ...mockBook }, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		// Dirty field, nothing committed: the record is armed for book 1.
		await fireEvent.input(input, { target: { value: '137' } });

		// Close and swap in one parent update: the close consumes the
		// record against book 2, the mismatch path, and saves nothing.
		await rerender({ book: bookB, open: false });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).not.toHaveBeenCalled();

		// Book 1 returns to the prop of the closed dialog. A record
		// consumed only on an id match is still armed with 1 here, and
		// this assignment would let it fire.
		await rerender({ book: { ...mockBook }, open: false });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).not.toHaveBeenCalled();
	});

	it('files nothing onto a book that replaces the prop of a closed dialog (structural pin)', async () => {
		// Structural pin, not a reproduced user path: every parent that
		// mounts this dialog installs a different book only together with
		// opening the dialog, so no user can today put one book's typed
		// page into another book's log. This test pins the structure so a
		// future parent refactor that swaps the book of a closed dialog
		// cannot silently reopen the hole. Book 1's field holds 137, typed,
		// blurred, and parked on the wire; book 2 then replaces the prop
		// while the dialog stays closed. The create mock must never carry
		// book 2's id.
		mockProgressList.mockResolvedValue([entryOf(1, 100)]);
		const parked: Array<(entry: ReadingProgressEntry) => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<ReadingProgressEntry>((resolve) => {
					parked.push(resolve);
				})
		);
		const { rerender } = render(BookDetailDialog, { props: { book: { ...mockBook }, open: true } });
		await waitFor(() => expect(mockProgressList).toHaveBeenCalled());

		const input = document.querySelector('input[name="current-page"]') as HTMLInputElement;
		await waitFor(() => expect(input.value).toBe('100'));
		await fireEvent.input(input, { target: { value: '137' } });
		await fireEvent.blur(input);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(1, 137);

		await fireEvent.keyDown(window, { key: 'Escape' });

		// The swap no parent performs: another book, dialog still closed,
		// the field still holding book 1's page.
		const bookB = { ...mockBook, id: 2, title: 'Second Book' };
		await rerender({ book: bookB, open: false });
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls.map(([bookId]) => bookId)).not.toContain(2);

		parked.shift()?.(entryOf(2, 137));
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate.mock.calls).toEqual([[1, 137]]);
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
