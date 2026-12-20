import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/svelte';
import { writable } from 'svelte/store';
import BookDetailDialog from './BookDetailDialog.svelte';
import { setTimezone } from '#lib/stores/timezone.js';
import type { Book, ReadingProgressEntry } from '#lib/types.js';

vi.mock('svelte-chartjs', () => ({
	Line: vi.fn().mockImplementation(() => ({ default: {} })),
}));

const mockProgressList = vi.fn(async (_bookId: number): Promise<ReadingProgressEntry[]> => []);
const mockProgressCreate = vi.fn(async (_bookId: number, _page: number): Promise<ReadingProgressEntry> => ({ id: 1, book_id: _bookId, page: _page, created_at: '2024-01-01T00:00:00Z', updated_at: '2024-01-01T00:00:00Z' }));
const mockProgressUpdate = vi.fn(async (_bookId: number, _entryId: number, _data: { created_at: string }): Promise<ReadingProgressEntry> => ({ id: _entryId, book_id: _bookId, page: 150, created_at: _data.created_at, updated_at: _data.created_at }));
const mockProgressDelete = vi.fn(async (_bookId: number, _entryId: number) => {});
const mockBooksDelete = vi.fn(async (_id: number) => {});
const mockBooksUpdate = vi.fn(async (_id: number, _data: Partial<Book>) => ({ ...mockBook, ..._data, id: _id }));
const mockToastsAdd = vi.fn();

vi.mock('#lib/api.js', () => ({
	api: {
		books: {
			update: (id: number, data: Partial<Book>) => mockBooksUpdate(id, data),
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
		vi.clearAllMocks();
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

	it('shows dates', () => {
		render(BookDetailDialog, { props: { book: mockBook, open: true } });
		expect(screen.getByText('2024-02-01')).toBeInTheDocument();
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
});
