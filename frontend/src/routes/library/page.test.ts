import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/svelte';
import LibraryPage from './+page.svelte';
import { tick } from 'svelte';
import type { Book, LibraryStats } from '#lib/types.js';
import { formatDate } from '#lib/date.js';
import { getTimezone } from '#lib/stores/timezone.js';
import { toasts } from '#lib/toasts.js';

// SvelteKit 3 replaced the $app/stores page store with the $app/state `page`
// object, so this mock is a mutable object rather than a subscribe wrapper.
const mockPage = vi.hoisted(() => {
	const state = {
		url: new URL('http://localhost:5173/library'),
		params: {},
		route: { id: null }
	};

	return {
		state,
		setUrl(url: string) {
			state.url = new URL(url);
		}
	};
});

vi.mock('$app/state', () => ({
	page: mockPage.state,
	updated: { current: false },
	navigating: { from: null, to: null, type: null, willUnload: false, delta: undefined }
}));

const mockGoto = vi.fn();
vi.mock('$app/navigation', () => ({
	goto: (...args: unknown[]) => mockGoto(...args),
	beforeNavigate: () => {},
	afterNavigate: () => {},
	onNavigate: () => () => {}
}));

const mockBooksList = vi.fn();
const mockBooksStats = vi.fn();
const mockProgressLatest = vi.fn();
const mockTransitionStatus = vi.fn();
const mockProgressCreate = vi.fn();
vi.mock('#lib/api.js', () => ({
	api: {
		books: {
			list: (...args: unknown[]) => mockBooksList(...args),
			stats: (...args: unknown[]) => mockBooksStats(...args),
			transitionStatus: (...args: unknown[]) => mockTransitionStatus(...args),
			progress: {
				latest: (...args: unknown[]) => mockProgressLatest(...args),
				create: (...args: unknown[]) => mockProgressCreate(...args)
			}
		}
	}
}));

// Stub child components so the test isolates the page's own tab/search/sort logic
// without pulling in chartjs, barcode scanners, or dialogs that break under jsdom.
function stubComponent(tag: string) {
	return () => ({
		render: () => ({ html: `<div data-stub="${tag}"></div>`, css: { code: '', map: null }, head: '' })
	});
}
vi.mock('#lib/components/BookCard.svelte', async () => ({
	default: (await import('#lib/test/mocks/BookCardStub.svelte')).default
}));
vi.mock('#lib/components/BookListItem.svelte', async () => ({
	default: (await import('#lib/test/mocks/BookListItemStub.svelte')).default
}));
vi.mock('#lib/components/BookDetailDialog.svelte', async () => ({
	default: (await import('#lib/test/mocks/BookDetailDialogStub.svelte')).default
}));
vi.mock('#lib/components/BookDrawer.svelte', async () => ({
	default: (await import('#lib/test/mocks/BookDrawerStub.svelte')).default
}));
vi.mock('#lib/components/AddBookModal.svelte', () => ({ default: stubComponent('AddBookModal') }));
vi.mock('#lib/components/SearchBar.svelte', () => ({ default: stubComponent('SearchBar') }));
vi.mock('#lib/components/SearchHelp.svelte', () => ({ default: stubComponent('SearchHelp') }));

function createMockBook(id: number, overrides?: Partial<Book>): Book {
	return {
		id,
		title: `Book ${id}`,
		subtitle: null,
		author: 'Test Author',
		authors: ['Test Author'],
		isbn: null,
		cover_url: null,
		publisher: null,
		published_year: null,
		series: null,
		volume_number: null,
		page_count: 100,
		language: null,
		tags: null,
		notes: null,
		blurb: null,
		rating: null,
		reading_status: 'want_to_read',
		acquisition_status: 'owned',
		medium: null,
		date_added: '2025-01-01T00:00:00Z',
		date_started: null,
		date_finished: null,
		...overrides
	};
}

function createMockStats(overrides?: Partial<LibraryStats>): LibraryStats {
	return {
		total_books: 12,
		books_want_to_read: 7,
		books_reading: 1,
		books_read: 3,
		books_did_not_finish: 1,
		...overrides
	};
}

describe('LibraryPage', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockPage.setUrl('http://localhost:5173/library');
		mockBooksStats.mockResolvedValue(createMockStats());
		mockBooksList.mockResolvedValue({ total: 0, books: [] });
		mockProgressLatest.mockResolvedValue([]);
	});

	afterEach(() => {
		cleanup();
		// Failure-safe: a failed assertion must not leak stubbed globals (for
		// example the fake IntersectionObserver) into later tests.
		vi.unstubAllGlobals();
	});

	it('renders all five tabs including All Books with total count', async () => {
		render(LibraryPage);

		await waitFor(() => {
			expect(screen.getByRole('tab', { name: 'Want to Read (7)' })).toBeInTheDocument();
		});
		expect(screen.getByRole('tab', { name: 'Currently Reading (1)' })).toBeInTheDocument();
		expect(screen.getByRole('tab', { name: 'Read (3)' })).toBeInTheDocument();
		expect(screen.getByRole('tab', { name: 'Did Not Finish (1)' })).toBeInTheDocument();
		expect(screen.getByRole('tab', { name: 'All Books (12)' })).toBeInTheDocument();
	});

	it('fetches books without a status filter when status=all', async () => {
		mockPage.setUrl('http://localhost:5173/library?status=all');
		mockBooksList.mockResolvedValue({
			total: 2,
			books: [createMockBook(1, { reading_status: 'read' }), createMockBook(2, { reading_status: 'want_to_read' })]
		});

		render(LibraryPage);

		await waitFor(() => {
			expect(mockBooksList).toHaveBeenCalled();
		});
		const params = mockBooksList.mock.calls[0][0];
		expect(params.status).toBeUndefined();
		expect(screen.getByRole('heading', { name: 'All Books' })).toBeInTheDocument();
	});

	it('fetches books with a status filter on a status tab', async () => {
		mockPage.setUrl('http://localhost:5173/library?status=want_to_read');

		render(LibraryPage);

		await waitFor(() => {
			expect(mockBooksList).toHaveBeenCalled();
		});
		const params = mockBooksList.mock.calls[0][0];
		expect(params.status).toBe('want_to_read');
	});

	it('clicking the All Books tab navigates to status=all', async () => {
		render(LibraryPage);

		const allTab = await screen.findByRole('tab', { name: /All Books/ });
		await fireEvent.click(allTab);

		expect(mockGoto).toHaveBeenCalledWith('/library?status=all');
	});

	it('hides smart sort and keeps sort selects enabled on the All tab', async () => {
		mockPage.setUrl('http://localhost:5173/library?status=all');

		const { container } = render(LibraryPage);

		await waitFor(() => {
			expect(mockBooksList).toHaveBeenCalled();
		});
		expect(container.querySelector('input[name="smart-sort"]')).toBeNull();
		const sortField = container.querySelector('select[name="sort-field"]') as HTMLSelectElement;
		const sortOrder = container.querySelector('select[name="sort-order"]') as HTMLSelectElement;
		expect(sortField.disabled).toBe(false);
		expect(sortOrder.disabled).toBe(false);
	});

	it('offers every sort field in the sort select, in order, with a label', async () => {
		mockPage.setUrl('http://localhost:5173/library?status=all');

		const { container } = render(LibraryPage);

		await waitFor(() => {
			expect(mockBooksList).toHaveBeenCalled();
		});

		const options = Array.from(
			(
				container.querySelector('select[name="sort-field"]') as HTMLSelectElement
			).querySelectorAll('option')
		);
		// Written out rather than derived from SortField: the option values are
		// the wire values the endpoint receives, and the union type is erased at
		// runtime, so this list is the only runtime copy of them. A silently
		// dropped option has to fail here.
		expect(options.map((o) => o.value)).toEqual([
			'date_added',
			'title',
			'date_started',
			'date_finished',
			'rating',
			'series'
		]);
		// The labels are pinned next to the values because each option takes its
		// text from a different translation key, so a swapped key has to be caught.
		expect(options.map((o) => o.textContent?.trim())).toEqual([
			'Date added',
			'Title',
			'Date started',
			'Date finished',
			'Rating',
			'Series'
		]);
	});

	it('shows the possession filter on the Read tab', async () => {
		mockPage.setUrl('http://localhost:5173/library?status=read');

		const { container } = render(LibraryPage);

		await waitFor(() => {
			expect(mockBooksList).toHaveBeenCalled();
		});
		// The possession filter used to render only on the Want to Read tab. It is
		// now shown on every tab; happy-dom cannot drive Svelte bind:value on a
		// select (see the ImportSearch tests), so the actual selection and its
		// request parameter are verified by the Playwright library-browsing suite.
		const select = container.querySelector('select[name="acquisition_filter"]') as HTMLSelectElement;
		expect(select).not.toBeNull();
		expect(select.querySelector('option[value="not_owned_anymore"]')).not.toBeNull();

		const params = mockBooksList.mock.calls[0][0] as Record<string, unknown>;
		expect(params.status).toBe('read');
		expect(params.acquisition_status).toBeUndefined();
	});

	it('renders the possession and medium filter options in the expected order with the expected labels', async () => {
		mockPage.setUrl('http://localhost:5173/library');

		const { container } = render(LibraryPage);

		await waitFor(() => {
			expect(mockBooksList).toHaveBeenCalled();
		});

		const options = (name: string) =>
			Array.from(
				(container.querySelector(`select[name="${name}"]`) as HTMLSelectElement).querySelectorAll('option')
			);

		// Written out rather than derived from the value arrays: comparing the
		// DOM against the same array the component maps over only proves the
		// page and the array agree, not that either has the right order. The
		// leading ''/All option belongs to the filter, the rest is the shared
		// table. Texts are pinned next to values because selectOption and the
		// backend both go by value, so a swapped label key has to be caught
		// here (same reasoning as the data-hygiene medium select test).
		expect(options('acquisition_filter').map((option) => option.value)).toEqual([
			'',
			'owned',
			'borrowed',
			'digital_access',
			'to_acquire',
			'not_owned_anymore'
		]);
		expect(options('acquisition_filter').map((option) => option.text)).toEqual([
			'All',
			'Owned',
			'Borrowed',
			'Digital access',
			'Needs to be acquired',
			'Not owned anymore'
		]);
		expect(options('medium_filter').map((option) => option.value)).toEqual([
			'',
			'Print',
			'eBook',
			'Audiobook',
			'Comic / Graphic Novel',
			'Magazine / Newspaper'
		]);
		expect(options('medium_filter').map((option) => option.text)).toEqual([
			'All',
			'Print',
			'eBook',
			'Audiobook',
			'Comic / Graphic Novel',
			'Magazine / Newspaper'
		]);
	});

	it('does not leave load-more blocked when a filter change supersedes an in-flight load-more', async () => {
		// Deferred list responses let the test drive the exact completion order:
		// an in-flight load-more from version 1 finishes after fetchBooks for
		// version 2 has already started (and restarted load-more).
		type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
		function deferred<T>(): Deferred<T> {
			let resolve!: (value: T) => void;
			const promise = new Promise<T>((res) => {
				resolve = res;
			});
			return { promise, resolve };
		}
		const pending: Deferred<{ total: number; books: Book[] }>[] = [];
		mockBooksList.mockImplementation(() => {
			const d = deferred<{ total: number; books: Book[] }>();
			pending.push(d);
			return d.promise;
		});
		const pageOfBooks = (startId: number, count = 40) => ({
			total: 200,
			books: Array.from({ length: count }, (_, i) => createMockBook(startId + i))
		});
		// The viewport prefill in fetchBooks cannot start a load-more (the
		// loading flag is still set at that point), so in the browser the
		// IntersectionObserver on the list anchor is the real load-more
		// trigger. Stub it and fire it manually for deterministic timing.
		type IOCallback = (entries: { isIntersecting: boolean }[]) => void;
		let ioCallback: IOCallback | null = null;
		let observed = false;
		class FakeIntersectionObserver {
			constructor(callback: IOCallback) {
				ioCallback = callback;
			}
			observe() {
				observed = true;
			}
			unobserve() {}
			disconnect() {}
		}
		vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
		const fireLoadMore = () => ioCallback?.([{ isIntersecting: true }]);

		const { container } = render(LibraryPage);
		const spinner = () => container.querySelector('.loading-spinner');

		// Initial fetch (call 1) resolves with a full page; firing the observer
		// then starts a load-more (call 2) that stays in flight. Wait until the
		// initial load has finished (loading spinner gone, anchor observed) so
		// the load-more guard does not bounce the fire.
		await waitFor(() => {
			expect(pending).toHaveLength(1);
		});
		pending[0].resolve(pageOfBooks(1));
		await waitFor(() => {
			expect(ioCallback).not.toBeNull();
			expect(observed).toBe(true);
			expect(container.querySelector('.loading-lg')).toBeNull();
		});
		fireLoadMore();
		await waitFor(() => {
			expect(pending).toHaveLength(2);
		});
		expect(spinner()).not.toBeNull();

		// Toggling smart sort triggers fetchBooks for a new version (call 3).
		const smartSort = container.querySelector('input[name="smart-sort"]') as HTMLInputElement;
		expect(smartSort).not.toBeNull();
		await fireEvent.click(smartSort);
		await waitFor(() => {
			expect(pending).toHaveLength(3);
		});
		pending[2].resolve(pageOfBooks(101));
		await waitFor(() => {
			expect(spinner()).toBeNull();
		});
		fireLoadMore();

		// Regression assertion: the new version must be able to start its own
		// load-more (call 4). Without the loadingMore reset in fetchBooks, the
		// stale flag from call 2 would block this forever.
		await waitFor(() => {
			expect(pending).toHaveLength(4);
		});
		expect(spinner()).not.toBeNull();

		// The stale load-more (call 2) now completes. Its finally block is
		// version-guarded, so it must not clear the newer load-more's flag:
		// the spinner (call 4 still in flight) stays, and no new call starts.
		pending[1].resolve(pageOfBooks(41));
		await tick();
		await tick();
		expect(pending).toHaveLength(4);
		expect(spinner()).not.toBeNull();

		// The current load-more (call 4) completes with a full page; firing the
		// observer again starts one more load-more (call 5), proving load-more
		// behavior is not blocked.
		pending[3].resolve(pageOfBooks(201));
		await waitFor(() => {
			expect(spinner()).toBeNull();
		});
		fireLoadMore();
		await waitFor(() => {
			expect(pending).toHaveLength(5);
		});
		expect(spinner()).not.toBeNull();

		// A short final page ends pagination and clears the spinner.
		pending[4].resolve(pageOfBooks(301, 10));
		await waitFor(() => {
			expect(spinner()).toBeNull();
		});
	});

	it('does not let a stale initial fetch clear loading while a newer fetch is in flight', async () => {
		type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
		function deferred<T>(): Deferred<T> {
			let resolve!: (value: T) => void;
			const promise = new Promise<T>((res) => {
				resolve = res;
			});
			return { promise, resolve };
		}
		const pending: Deferred<{ total: number; books: Book[] }>[] = [];
		mockBooksList.mockImplementation(() => {
			const d = deferred<{ total: number; books: Book[] }>();
			pending.push(d);
			return d.promise;
		});
		const twoBooks = (startId: number) => ({
			total: 2,
			books: [createMockBook(startId), createMockBook(startId + 1)]
		});

		const { container } = render(LibraryPage);
		const loadingSpinner = () => container.querySelector('.loading-lg');

		// First fetch in flight: the full-list loading spinner is shown.
		await waitFor(() => {
			expect(pending).toHaveLength(1);
		});
		expect(loadingSpinner()).not.toBeNull();

		// A filter-ish change (smart sort toggle) starts a second fetch while
		// the first is still pending.
		const smartSort = container.querySelector('input[name="smart-sort"]') as HTMLInputElement;
		expect(smartSort).not.toBeNull();
		await fireEvent.click(smartSort);
		await waitFor(() => {
			expect(pending).toHaveLength(2);
		});

		// The stale first fetch now completes and is discarded by the version
		// guard. Its finally block must not clear loading, because the newer
		// fetch is still in flight.
		pending[0].resolve(twoBooks(1));
		await tick();
		await tick();
		expect(loadingSpinner()).not.toBeNull();

		// The newer fetch completes normally and renders its books.
		pending[1].resolve(twoBooks(101));
		await waitFor(() => {
			expect(loadingSpinner()).toBeNull();
		});
		// (BookCard is stubbed without rendered titles in this harness, so the
		// loading-spinner assertions above are the observable signal here.)
	});

	describe('quick mark as read', () => {
		function collectToasts() {
			const seen: { message: string; level: string; action?: unknown }[] = [];
			const unsubscribe = toasts.subscribe((value) => {
				seen.length = 0;
				seen.push(...value);
			});
			return { seen, unsubscribe };
		}

		function stubTransition(book: Book) {
			mockTransitionStatus.mockResolvedValue({
				book: { ...book, reading_status: 'read' },
				date_conflict: null
			});
		}

		it('transitions to read, then logs 100% progress, and removes the card from the tab', async () => {
			const book = createMockBook(1, { title: 'Quick Book', page_count: 300 });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			stubTransition(book);
			mockProgressCreate.mockResolvedValue({ id: 9, book_id: 1, page: 300 });

			render(LibraryPage);
			const quickButton = await screen.findByTestId('quick-mark-read-1');
			await fireEvent.click(quickButton);

			await waitFor(() => {
				expect(screen.queryByText(/Quick Book/)).toBeNull();
			});
			expect(mockTransitionStatus).toHaveBeenCalledWith(1, { new_status: 'read' });
			expect(mockProgressCreate).toHaveBeenCalledWith(1, 300);
			expect(mockTransitionStatus.mock.invocationCallOrder[0]).toBeLessThan(
				mockProgressCreate.mock.invocationCallOrder[0]
			);
		});

		it('skips the progress entry when progress is already complete', async () => {
			const book = createMockBook(1, { title: 'Done Book', page_count: 300 });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			mockProgressLatest.mockResolvedValue([{ book_id: 1, current_page: 300 }]);
			stubTransition(book);

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));

			await waitFor(() => {
				expect(screen.queryByText(/Done Book/)).toBeNull();
			});
			expect(mockProgressCreate).not.toHaveBeenCalled();
		});

		it('marks read without a progress entry when the page count is unknown', async () => {
			const { seen, unsubscribe } = collectToasts();
			const book = createMockBook(1, { title: 'No Pages Book', page_count: 0 });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			stubTransition(book);

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));

			await waitFor(() => {
				expect(screen.queryByText(/No Pages Book/)).toBeNull();
			});
			expect(mockProgressCreate).not.toHaveBeenCalled();
			expect(seen.some((t) => t.message.includes('No Pages Book') && t.message.includes('no page count'))).toBe(true);
			unsubscribe();
		});

		it('falls back without mutating the list when the transition reports a date conflict', async () => {
			const book = createMockBook(1, { title: 'Conflict Book', page_count: 300 });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			// The conflict response carries a copy whose status differs from
			// the stored book: the server mutates nothing on a conflict, so
			// an implementation that applied this payload to the list anyway
			// would visibly rewrite (or drop) the card, which the row
			// assertion below then catches. Returning the same object here
			// would make the "without mutating" claim undetectable.
			mockTransitionStatus.mockResolvedValue({
				book: { ...book, reading_status: 'read' },
				date_conflict: {
					field: 'date_finished',
					existing_date: '2025-01-01T00:00:00Z',
					suggested_date: '2026-01-01T00:00:00Z'
				}
			});

			const { container } = render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));

			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenCalled();
			});
			expect(mockProgressCreate).not.toHaveBeenCalled();
			// The list still shows the original want_to_read book (not the
			// mutated copy the response carried back), the pending state on
			// the acted button is cleared, and the detail dialog opened for
			// the conflicted book.
			const row = container.querySelector(
				'[data-stub="BookCard"], [data-stub="BookListItem"]'
			);
			expect(row?.textContent).toContain('Conflict Book (want_to_read)');
			expect(row?.textContent).not.toContain('Conflict Book (read)');
			await waitFor(() => {
				expect(screen.getByTestId('quick-mark-read-1')).toBeEnabled();
			});
			expect(screen.getByTestId('book-detail-dialog')).toHaveTextContent('Conflict Book');
		});

		it('still applies the status and warns when progress creation fails', async () => {
			const { seen, unsubscribe } = collectToasts();
			const book = createMockBook(1, { title: 'Partial Book', page_count: 300 });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			stubTransition(book);
			mockProgressCreate.mockRejectedValue(new Error('boom'));

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));

			await waitFor(() => {
				expect(screen.queryByText(/Partial Book/)).toBeNull();
			});
			expect(seen.some((t) => t.level === 'warning' && t.message.includes('Partial Book'))).toBe(true);
			unsubscribe();
		});

		it('ignores duplicate activations while a mark-read is pending', async () => {
			const book = createMockBook(1, { title: 'Slow Book', page_count: 300 });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			let resolveTransition!: (value: unknown) => void;
			mockTransitionStatus.mockImplementation(
				() =>
					new Promise((resolve) => {
						resolveTransition = resolve;
					})
			);
			mockProgressCreate.mockResolvedValue({ id: 9, book_id: 1, page: 300 });

			render(LibraryPage);
			const quickButton = await screen.findByTestId('quick-mark-read-1');
			await fireEvent.click(quickButton);
			await fireEvent.click(quickButton);

			expect(mockTransitionStatus).toHaveBeenCalledTimes(1);
			resolveTransition({ book: { ...book, reading_status: 'read' }, date_conflict: null });
			await waitFor(() => {
				expect(screen.queryByText(/Slow Book/)).toBeNull();
			});
			expect(mockTransitionStatus).toHaveBeenCalledTimes(1);
		});
		it('moves focus to the next eligible card trigger after removal', async () => {
			const books = [
				createMockBook(1, { title: 'First Book' }),
				createMockBook(2, { title: 'Middle Book' }),
				createMockBook(3, { title: 'Third Book' })
			];
			mockBooksList.mockResolvedValue({ total: 3, books });
			stubTransition(books[1]);
			mockProgressCreate.mockResolvedValue({ id: 9, book_id: 2, page: 100 });

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-2'));

			await waitFor(() => {
				expect(screen.queryByText(/Middle Book/)).toBeNull();
			});
			await waitFor(() => {
				expect(document.activeElement?.getAttribute('data-overflow-trigger')).toBe('3');
			});
		});

		it('moves focus to the previous eligible card trigger when the last book is removed', async () => {
			const books = [
				createMockBook(1, { title: 'First Book' }),
				createMockBook(2, { title: 'Last Book' })
			];
			mockBooksList.mockResolvedValue({ total: 2, books });
			stubTransition(books[1]);
			mockProgressCreate.mockResolvedValue({ id: 9, book_id: 2, page: 100 });

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-2'));

			await waitFor(() => {
				expect(screen.queryByText(/Last Book/)).toBeNull();
			});
			await waitFor(() => {
				expect(document.activeElement?.getAttribute('data-overflow-trigger')).toBe('1');
			});
		});

		it('moves focus to the results heading when no eligible card remains', async () => {
			const book = createMockBook(1, { title: 'Only Book' });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			stubTransition(book);
			mockProgressCreate.mockResolvedValue({ id: 9, book_id: 1, page: 100 });

			const { container } = render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));

			await waitFor(() => {
				expect(screen.queryByText(/Only Book/)).toBeNull();
			});
			await waitFor(() => {
				expect(document.activeElement?.id).toBe('library-results-heading');
			});
			expect(container.querySelector('#library-results-heading')).not.toBeNull();
		});

		it('does not steal focus that was deliberately moved elsewhere', async () => {
			const books = [
				createMockBook(1, { title: 'First Book' }),
				createMockBook(2, { title: 'Second Book' })
			];
			mockBooksList.mockResolvedValue({ total: 2, books });
			let resolveTransition!: (value: unknown) => void;
			mockTransitionStatus.mockImplementation(
				() =>
					new Promise((resolve) => {
						resolveTransition = resolve;
					})
			);
			mockProgressCreate.mockResolvedValue({ id: 9, book_id: 1, page: 100 });

			const { container } = render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));

			const heading = container.querySelector('#library-results-heading') as HTMLElement;
			expect(heading).not.toBeNull();
			heading.focus();
			expect(document.activeElement).toBe(heading);

			resolveTransition({ book: { ...books[0], reading_status: 'read' }, date_conflict: null });
			await waitFor(() => {
				expect(screen.queryByText(/First Book/)).toBeNull();
			});
			expect(document.activeElement).toBe(heading);
		});
		it('does not rewrite or close a detail dialog opened for another book while pending', async () => {
			const first = createMockBook(1, { title: 'First Book', page_count: 100 });
			const second = createMockBook(2, { title: 'Second Book', page_count: 100 });
			mockBooksList.mockResolvedValue({ total: 2, books: [first, second] });
			let resolveTransition!: (value: unknown) => void;
			mockTransitionStatus.mockImplementation(
				() =>
					new Promise((resolve) => {
						resolveTransition = resolve;
					})
			);
			mockProgressCreate.mockResolvedValue({ id: 9, book_id: 1, page: 100 });

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));
			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenCalledTimes(1);
			});

			// While book 1's quick action is in flight, open book 2's detail.
			await fireEvent.click(screen.getByText(/Second Book/));
			expect(await screen.findByTestId('book-detail-dialog')).toHaveTextContent('Second Book');

			resolveTransition({ book: { ...first, reading_status: 'read' }, date_conflict: null });
			await waitFor(() => {
				expect(screen.queryByText(/First Book/)).toBeNull();
			});

			// Book 2's dialog and selected state are untouched by book 1's completion.
			expect(screen.getByTestId('book-detail-dialog')).toHaveTextContent('Second Book');
		});

		it('restores focus to the trigger after a failed transition', async () => {
			const book = createMockBook(1, { title: 'Retry Book', page_count: 100 });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			let rejectTransition!: (reason: unknown) => void;
			mockTransitionStatus.mockImplementation(
				() =>
					new Promise((_resolve, reject) => {
						rejectTransition = reject;
					})
			);

			render(LibraryPage);
			const trigger = await screen.findByTestId('quick-mark-read-1');
			await fireEvent.click(trigger);
			await waitFor(() => {
				expect(trigger).toBeDisabled();
			});

			rejectTransition(new Error('network down'));
			await waitFor(() => {
				expect(trigger).not.toBeDisabled();
			});
			await waitFor(() => {
				expect(document.activeElement?.getAttribute('data-overflow-trigger')).toBe('1');
			});
			// The book is unchanged and still listed.
			expect(screen.getByText(/Retry Book/)).toBeInTheDocument();
		});

		it('looks up real progress before deciding when the cache has no entry', async () => {
			const book = createMockBook(1, { title: 'Loaded Later Book', page_count: 300 });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			// Batch load (first call) finds nothing; the pre-transition lookup
			// (second call) finds the book already complete.
			mockProgressLatest
				.mockResolvedValueOnce([])
				.mockResolvedValueOnce([{ book_id: 1, current_page: 300 }]);
			stubTransition(book);

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));

			await waitFor(() => {
				expect(screen.queryByText(/Loaded Later Book/)).toBeNull();
			});
			expect(mockProgressCreate).not.toHaveBeenCalled();
		});

		it('aborts without mutating status when the progress lookup fails', async () => {
			const { seen, unsubscribe } = collectToasts();
			const book = createMockBook(1, { title: 'Lookup Fail Book', page_count: 300 });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			mockProgressLatest
				.mockResolvedValueOnce([])
				.mockRejectedValueOnce(new Error('lookup down'));
			stubTransition(book);

			render(LibraryPage);
			const trigger = await screen.findByTestId('quick-mark-read-1');
			await fireEvent.click(trigger);

			await waitFor(() => {
				expect(seen.some((t) => t.level === 'error')).toBe(true);
			});
			expect(mockTransitionStatus).not.toHaveBeenCalled();
			expect(screen.getByText(/Lookup Fail Book/)).toBeInTheDocument();
			await waitFor(() => {
				expect(document.activeElement?.getAttribute('data-overflow-trigger')).toBe('1');
			});
			unsubscribe();
		});

		it('updates the book in place on the All Books tab and removes its menu', async () => {
			mockPage.setUrl('http://localhost:5173/library?status=all');
			const book = createMockBook(1, { title: 'Staying Book', page_count: 300 });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			stubTransition(book);
			mockProgressCreate.mockResolvedValue({ id: 9, book_id: 1, page: 300 });

			render(LibraryPage);
			await screen.findByTestId('quick-mark-read-1');
			const statsCallsBefore = mockBooksStats.mock.calls.length;
			await fireEvent.click(screen.getByTestId('quick-mark-read-1'));

			// Card stays (All tab), now showing read status and 100% progress,
			// its quick action is gone, and status counts were refreshed.
			await waitFor(() => {
				expect(screen.getByText(/Staying Book \(read\) 300/)).toBeInTheDocument();
			});
			expect(screen.queryByTestId('quick-mark-read-1')).toBeNull();
			await waitFor(() => {
				expect(mockBooksStats.mock.calls.length).toBeGreaterThan(statsCallsBefore);
			});
		});

		it('does not override focus deliberately moved to another card trigger', async () => {
			const books = [
				createMockBook(1, { title: 'First Book', page_count: 100 }),
				createMockBook(2, { title: 'Second Book', page_count: 100 }),
				createMockBook(3, { title: 'Third Book', page_count: 100 })
			];
			mockBooksList.mockResolvedValue({ total: 3, books });
			let resolveTransition!: (value: unknown) => void;
			mockTransitionStatus.mockImplementation(
				() =>
					new Promise((resolve) => {
						resolveTransition = resolve;
					})
			);
			mockProgressCreate.mockResolvedValue({ id: 9, book_id: 1, page: 100 });

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));
			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenCalledTimes(1);
			});
			const thirdTrigger = await screen.findByTestId('quick-mark-read-3');
			thirdTrigger.focus();
			expect(document.activeElement).toBe(thirdTrigger);

			resolveTransition({ book: { ...books[0], reading_status: 'read' }, date_conflict: null });
			await waitFor(() => {
				expect(screen.queryByText(/First Book/)).toBeNull();
			});
			expect(document.activeElement).toBe(thirdTrigger);
		});

		it('skips disabled candidate triggers when moving focus', async () => {
			const books = [
				createMockBook(1, { title: 'First Book', page_count: 100 }),
				createMockBook(2, { title: 'Second Book', page_count: 100 }),
				createMockBook(3, { title: 'Third Book', page_count: 100 })
			];
			mockBooksList.mockResolvedValue({ total: 3, books });
			const resolvers = new Map<number, (value: unknown) => void>();
			mockTransitionStatus.mockImplementation(
				(id: number) =>
					new Promise((resolve) => {
						resolvers.set(id, resolve);
					})
			);
			mockProgressCreate.mockResolvedValue({ id: 9, book_id: 1, page: 100 });

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));
			await fireEvent.click(await screen.findByTestId('quick-mark-read-2'));
			await waitFor(() => {
				expect(screen.getByTestId('quick-mark-read-2')).toBeDisabled();
			});

			resolvers.get(1)!({ book: { ...books[0], reading_status: 'read' }, date_conflict: null });
			await waitFor(() => {
				expect(screen.queryByText(/First Book/)).toBeNull();
			});
			// Book 2's trigger is disabled (its action is pending), so focus
			// lands on book 3's trigger instead.
			await waitFor(() => {
				expect(document.activeElement?.getAttribute('data-overflow-trigger')).toBe('3');
			});

			resolvers.get(2)!({ book: { ...books[1], reading_status: 'read' }, date_conflict: null });
			await waitFor(() => {
				expect(screen.queryByText(/Second Book/)).toBeNull();
			});
		});

		it('refreshes the same book detail dialog opened while its quick action is pending', async () => {
			const first = createMockBook(1, { title: 'First Book', page_count: 100 });
			mockBooksList.mockResolvedValue({ total: 1, books: [first] });
			let resolveTransition!: (value: unknown) => void;
			mockTransitionStatus.mockImplementation(
				() =>
					new Promise((resolve) => {
						resolveTransition = resolve;
					})
			);
			mockProgressCreate.mockResolvedValue({ id: 9, book_id: 1, page: 100 });

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));
			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenCalledTimes(1);
			});

			// Open the same book's detail dialog while the action is pending.
			await fireEvent.click(screen.getByText(/First Book \(want_to_read\)/));
			expect(await screen.findByTestId('book-detail-dialog')).toHaveTextContent(
				'First Book (want_to_read)'
			);

			resolveTransition({ book: { ...first, reading_status: 'read' }, date_conflict: null });

			// The open dialog refreshes to the returned book and stays open,
			// even though the card leaves the Want to Read list.
			await waitFor(() => {
				expect(screen.getByTestId('book-detail-dialog')).toHaveTextContent(
					'First Book (read)'
				);
			});
		});

		it('does not overwrite an open edit drawer for the same book', async () => {
			const first = createMockBook(1, { title: 'First Book', page_count: 100 });
			mockBooksList.mockResolvedValue({ total: 1, books: [first] });
			let resolveTransition!: (value: unknown) => void;
			mockTransitionStatus.mockImplementation(
				() =>
					new Promise((resolve) => {
						resolveTransition = resolve;
					})
			);
			mockProgressCreate.mockResolvedValue({ id: 9, book_id: 1, page: 100 });

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));
			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenCalledTimes(1);
			});
			await fireEvent.click(screen.getByText(/First Book \(want_to_read\)/));
			await fireEvent.click(await screen.findByTestId('open-drawer'));
			expect(await screen.findByTestId('book-drawer')).toHaveTextContent(
				'First Book (want_to_read)'
			);

			resolveTransition({ book: { ...first, reading_status: 'read' }, date_conflict: null });
			await waitFor(() => {
				expect(screen.queryByText(/First Book \(want_to_read\) 0/)).toBeNull();
			});

			// Drawer state (including its unsaved snapshot of the book) is
			// untouched by the completed quick action.
			expect(screen.getByTestId('book-drawer')).toHaveTextContent('First Book (want_to_read)');
		});

		it('keeps another book dialog untouched on conflict and targets the action at the conflicted book', async () => {
			const { seen, unsubscribe } = collectToasts();
			const first = createMockBook(1, { title: 'Conflict Book', page_count: 100 });
			const second = createMockBook(2, { title: 'Other Book', page_count: 100 });
			mockBooksList.mockResolvedValue({ total: 2, books: [first, second] });
			mockTransitionStatus.mockResolvedValue({
				book: first,
				date_conflict: {
					field: 'date_finished',
					existing_date: '2025-01-01T00:00:00Z',
					suggested_date: '2026-01-01T00:00:00Z'
				}
			});

			render(LibraryPage);
			// Open book 2's detail first.
			await fireEvent.click(await screen.findByText(/Other Book \(want_to_read\)/));
			expect(await screen.findByTestId('book-detail-dialog')).toHaveTextContent('Other Book');

			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));

			// The conflict toast targets book 1 via its Details action, and
			// book 2's open dialog is left unchanged until the user acts.
			await waitFor(() => {
				expect(seen.some((t) => t.message.includes('Conflict Book'))).toBe(true);
			});
			expect(screen.getByTestId('book-detail-dialog')).toHaveTextContent('Other Book');
			const conflictToast = seen.find(
				(t) => t.message.includes('Conflict Book') && t.action
			);
			const action = (conflictToast as { action?: { label: string; onClick: () => void } })
				?.action;
			expect(action?.label).toBeTruthy();
			action!.onClick();
			await waitFor(() => {
				expect(screen.getByTestId('book-detail-dialog')).toHaveTextContent('Conflict Book');
			});
			unsubscribe();
		});

		it('fetches fresh progress even when the cache holds a stale value', async () => {
			const book = createMockBook(1, { title: 'Stale Cache Book', page_count: 300 });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			// Batch load caches a stale 10; the pre-transition lookup finds 300.
			mockProgressLatest
				.mockResolvedValueOnce([{ book_id: 1, current_page: 10 }])
				.mockResolvedValueOnce([{ book_id: 1, current_page: 300 }]);
			stubTransition(book);

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));

			await waitFor(() => {
				expect(screen.queryByText(/Stale Cache Book/)).toBeNull();
			});
			expect(mockProgressLatest.mock.calls.length).toBeGreaterThanOrEqual(2);
			expect(mockProgressCreate).not.toHaveBeenCalled();
		});

		it('keeps an Infinity-duration toast until dismissed', () => {
			vi.useFakeTimers();
			try {
				let seen: { id: number; message: string }[] = [];
				const unsubscribe = toasts.subscribe((value) => {
					seen = value;
				});
				toasts.add('sticky message', 'info', Infinity);
				vi.advanceTimersByTime(120_000);
				const sticky = seen.find((t) => t.message === 'sticky message');
				expect(sticky).toBeTruthy();
				toasts.remove(sticky!.id);
				expect(seen.some((t) => t.message === 'sticky message')).toBe(false);
				unsubscribe();
			} finally {
				vi.useRealTimers();
			}
		});
		it('removes its sticky conflict toast on unmount without touching unrelated toasts', async () => {
			const { seen, unsubscribe } = collectToasts();
			toasts.add('unrelated message', 'info', 60000);

			const first = createMockBook(1, { title: 'Sticky Conflict Book', page_count: 100 });
			const second = createMockBook(2, { title: 'Other Book', page_count: 100 });
			mockBooksList.mockResolvedValue({ total: 2, books: [first, second] });
			mockTransitionStatus.mockResolvedValue({
				book: first,
				date_conflict: {
					field: 'date_finished',
					existing_date: '2025-01-01T00:00:00Z',
					suggested_date: '2026-01-01T00:00:00Z'
				}
			});

			const { unmount } = render(LibraryPage);
			await fireEvent.click(await screen.findByText(/Other Book \(want_to_read\)/));
			expect(await screen.findByTestId('book-detail-dialog')).toHaveTextContent('Other Book');
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));

			await waitFor(() => {
				expect(
					seen.some((t) => t.message.includes('Sticky Conflict Book') && t.action)
				).toBe(true);
			});

			unmount();
			await waitFor(() => {
				expect(seen.some((t) => t.message.includes('Sticky Conflict Book'))).toBe(false);
			});
			expect(seen.some((t) => t.message === 'unrelated message')).toBe(true);
			unsubscribe();
		});

		it('does not stack duplicate sticky conflict toasts for the same book', async () => {
			const { seen, unsubscribe } = collectToasts();
			const first = createMockBook(1, { title: 'Sticky Dup Book', page_count: 100 });
			const second = createMockBook(2, { title: 'Other Book', page_count: 100 });
			mockBooksList.mockResolvedValue({ total: 2, books: [first, second] });
			mockTransitionStatus.mockResolvedValue({
				book: first,
				date_conflict: {
					field: 'date_finished',
					existing_date: '2025-01-01T00:00:00Z',
					suggested_date: '2026-01-01T00:00:00Z'
				}
			});

			render(LibraryPage);
			await fireEvent.click(await screen.findByText(/Other Book \(want_to_read\)/));
			expect(await screen.findByTestId('book-detail-dialog')).toHaveTextContent('Other Book');

			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));
			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenCalledTimes(1);
			});
			await fireEvent.click(await screen.findByTestId('quick-mark-read-1'));
			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenCalledTimes(2);
			});
			await waitFor(() => {
				expect(seen.some((t) => t.message.includes('Sticky Dup Book'))).toBe(true);
			});
			expect(seen.filter((t) => t.message.includes('Sticky Dup Book'))).toHaveLength(1);
			unsubscribe();
		});
	});

	describe('quick mark as currently reading', () => {
		const EXISTING = '2025-01-01T00:00:00Z';
		const SUGGESTED = '2026-01-01T00:00:00Z';

		function collectToasts() {
			const seen: { message: string; level: string; action?: unknown }[] = [];
			const unsubscribe = toasts.subscribe((value) => {
				seen.length = 0;
				seen.push(...value);
			});
			return { seen, unsubscribe };
		}

		function okTransition(book: Book): { book: Book; date_conflict: null } {
			return {
				book: { ...book, reading_status: 'currently_reading' },
				date_conflict: null
			};
		}

		function conflictTransition(
			book: Book,
			field: 'date_started' | 'started_after_finished'
		): { book: Book; date_conflict: Record<string, string> } {
			return {
				book,
				date_conflict: {
					field,
					existing_date: EXISTING,
					suggested_date: SUGGESTED
				}
			};
		}

		it('sends only the new status on the happy path and updates the list', async () => {
			const { seen, unsubscribe } = collectToasts();
			const book = createMockBook(1, { title: 'Now Reading Book' });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			mockTransitionStatus.mockResolvedValue(okTransition(book));

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));

			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenCalledWith(1, {
					new_status: 'currently_reading'
				});
			});
			// The want_to_read tab drops the card once its status changed.
			await waitFor(() => {
				expect(screen.queryByTestId('quick-mark-reading-1')).toBeNull();
			});
			// Unlike mark-read, this transition never touches progress records.
			expect(mockProgressCreate).not.toHaveBeenCalled();
			await waitFor(() => {
				expect(
					seen.some(
						(t) => t.level === 'success' && t.message.includes('Now Reading Book')
					)
				).toBe(true);
			});
			unsubscribe();
		});

		it('opens the shared date conflict dialog without mutating the list', async () => {
			const book = createMockBook(1, { title: 'Conflict Now Book' });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			// Tripwire, same shape as the mark-read conflict test: the
			// conflict response carries a copy whose status differs from
			// the stored book (the server mutates nothing on a conflict),
			// so a page that applied it to the list anyway would visibly
			// rewrite the row, which the assertions below catch.
			mockTransitionStatus.mockResolvedValue(
				conflictTransition({ ...book, reading_status: 'read' }, 'date_started')
			);

			const { container } = render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));

			expect(await screen.findByText('Start date already set')).toBeInTheDocument();
			expect(mockTransitionStatus).toHaveBeenCalledTimes(1);
			expect(screen.getByTestId('quick-mark-reading-1')).toBeInTheDocument();
			// The list still shows the pre-conflict want_to_read book, not
			// the mutated copy the response carried back.
			const row = container.querySelector(
				'[data-stub="BookCard"], [data-stub="BookListItem"]'
			);
			expect(row?.textContent).toContain('Conflict Now Book (want_to_read)');
			expect(row?.textContent).not.toContain('Conflict Now Book (read)');
		});

		it('does not offer the start-a-new-read button in the quick conflict dialog', async () => {
			// rereadAvailable is false on purpose: the backend read-again
			// endpoint (backend/app/routers/sessions.py) 422s a book whose
			// status is not read or did_not_finish, and a quick-conflicted
			// book here is always want_to_read.
			const book = createMockBook(1, { title: 'No Reread Book' });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			mockTransitionStatus.mockResolvedValue(conflictTransition(book, 'date_started'));

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));
			const dialog = (await screen.findByText('Start date already set')).closest(
				'.modal'
			) as HTMLElement;
			expect(
				within(dialog).queryByRole('button', { name: /Start a new read/ })
			).toBeNull();
		});

		it('shows the existing date and the suggested date in the right places in the dialog', async () => {
			// The fixtures format to distinct strings so a swap of the
			// existingDate and suggestedDate props is visible.
			const existingShown = formatDate(EXISTING, getTimezone());
			const suggestedShown = formatDate(SUGGESTED, getTimezone());
			expect(existingShown).not.toBe(suggestedShown);

			const book = createMockBook(1, { title: 'Dated Conflict Book' });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			mockTransitionStatus.mockResolvedValue(conflictTransition(book, 'date_started'));

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));
			const dialog = (await screen.findByText('Start date already set')).closest(
				'.modal'
			) as HTMLElement;

			// The message reads "keep {existing} or set {suggested}".
			const message = dialog.querySelector('p')!.textContent!;
			expect(message).toContain(existingShown);
			expect(message).toContain(suggestedShown);
			expect(message.indexOf(existingShown)).toBeLessThan(message.indexOf(suggestedShown));
			// The keep button names the existing date, the use button the
			// suggested one.
			expect(within(dialog).getByRole('button', { name: /^Keep/ })).toHaveTextContent(
				existingShown
			);
			expect(within(dialog).getByRole('button', { name: /^Use/ })).toHaveTextContent(
				suggestedShown
			);
		});

		it('shows an error toast and clears the pending state when the transition rejects', async () => {
			const { seen, unsubscribe } = collectToasts();
			const book = createMockBook(1, { title: 'Rejected Now Book' });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			mockTransitionStatus.mockRejectedValue(new Error('Transition exploded'));

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));

			await waitFor(() => {
				expect(
					seen.some(
						(t) => t.level === 'error' && t.message.includes('Transition exploded')
					)
				).toBe(true);
			});
			expect(screen.queryByText('Start date already set')).toBeNull();
			await waitFor(() => {
				expect(screen.getByTestId('quick-mark-reading-1')).toBeEnabled();
			});
			unsubscribe();
		});

		it('keeps both quick action buttons of the acting card disabled while the dialog is open', async () => {
			const book = createMockBook(1, { title: 'Pending While Dialog Book' });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			mockTransitionStatus.mockResolvedValue(conflictTransition(book, 'date_started'));

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));
			await screen.findByText('Start date already set');

			expect(screen.getByTestId('quick-mark-reading-1')).toBeDisabled();
			expect(screen.getByTestId('quick-mark-read-1')).toBeDisabled();
		});

		it('date_started keep re-sends with force_date_started set to the existing date', async () => {
			const book = createMockBook(1, { title: 'Keep Started Book' });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			mockTransitionStatus
				.mockResolvedValueOnce(conflictTransition(book, 'date_started'))
				.mockResolvedValueOnce(okTransition(book));

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));
			const dialog = (await screen.findByText('Start date already set')).closest(
				'.modal'
			) as HTMLElement;
			await fireEvent.click(within(dialog).getByRole('button', { name: /^Keep/ }));

			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenNthCalledWith(2, 1, {
					new_status: 'currently_reading',
					force_date_started: EXISTING
				});
			});
		});

		it('date_started use-suggested re-sends with force_date_started set to the suggested date', async () => {
			const book = createMockBook(1, { title: 'Use Started Book' });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			mockTransitionStatus
				.mockResolvedValueOnce(conflictTransition(book, 'date_started'))
				.mockResolvedValueOnce(okTransition(book));

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));
			const dialog = (await screen.findByText('Start date already set')).closest(
				'.modal'
			) as HTMLElement;
			await fireEvent.click(within(dialog).getByRole('button', { name: /^Use/ }));

			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenNthCalledWith(2, 1, {
					new_status: 'currently_reading',
					force_date_started: SUGGESTED
				});
			});
		});

		it('started_after_finished keep re-sends skipping and clearing the start date', async () => {
			const book = createMockBook(1, { title: 'Keep Finished Book' });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			mockTransitionStatus
				.mockResolvedValueOnce(conflictTransition(book, 'started_after_finished'))
				.mockResolvedValueOnce(okTransition(book));

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));
			const dialog = (await screen.findByText('Book was already finished')).closest(
				'.modal'
			) as HTMLElement;
			await fireEvent.click(within(dialog).getByRole('button', { name: /Keep finish date/ }));

			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenNthCalledWith(2, 1, {
					new_status: 'currently_reading',
					skip_auto_date_started: true,
					clear_date_started: true
				});
			});
		});

		it('started_after_finished use-suggested forces the suggested start date and skips auto fill', async () => {
			const book = createMockBook(1, { title: 'Clear Finished Book' });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			mockTransitionStatus
				.mockResolvedValueOnce(conflictTransition(book, 'started_after_finished'))
				.mockResolvedValueOnce(okTransition(book));

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));
			const dialog = (await screen.findByText('Book was already finished')).closest(
				'.modal'
			) as HTMLElement;
			await fireEvent.click(
				within(dialog).getByRole('button', { name: /Clear finish date & start today/ })
			);

			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenNthCalledWith(2, 1, {
					new_status: 'currently_reading',
					force_date_started: SUGGESTED,
					skip_auto_date_started: true
				});
			});
		});

		it('cancel closes the dialog without a second request or a list change', async () => {
			const book = createMockBook(1, { title: 'Cancelled Now Book' });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			mockTransitionStatus.mockResolvedValue(conflictTransition(book, 'date_started'));

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));
			const dialog = (await screen.findByText('Start date already set')).closest(
				'.modal'
			) as HTMLElement;
			await fireEvent.click(within(dialog).getByRole('button', { name: /^Cancel$/ }));

			await waitFor(() => {
				expect(screen.queryByText('Start date already set')).toBeNull();
			});
			expect(mockTransitionStatus).toHaveBeenCalledTimes(1);
			expect(screen.getByTestId('quick-mark-reading-1')).toBeInTheDocument();
			// Left usable, not just present: the cancel path clears the
			// pending state, so both of the acted card's quick buttons are
			// re-enabled.
			await waitFor(() => {
				expect(screen.getByTestId('quick-mark-reading-1')).toBeEnabled();
			});
			expect(screen.getByTestId('quick-mark-read-1')).toBeEnabled();
		});

		it('reopens the dialog with the new conflict when a resolution re-issues one', async () => {
			const book = createMockBook(1, { title: 'Second Conflict Book' });
			mockBooksList.mockResolvedValue({ total: 1, books: [book] });
			mockTransitionStatus
				.mockResolvedValueOnce(conflictTransition(book, 'date_started'))
				.mockResolvedValueOnce(conflictTransition(book, 'started_after_finished'))
				.mockResolvedValueOnce(okTransition(book));

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));
			const firstDialog = (await screen.findByText('Start date already set')).closest(
				'.modal'
			) as HTMLElement;
			await fireEvent.click(within(firstDialog).getByRole('button', { name: /^Keep/ }));

			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenNthCalledWith(2, 1, {
					new_status: 'currently_reading',
					force_date_started: EXISTING
				});
			});
			const secondDialog = (await screen.findByText('Book was already finished')).closest(
				'.modal'
			) as HTMLElement;

			await fireEvent.click(
				within(secondDialog).getByRole('button', { name: /Keep finish date/ })
			);
			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenNthCalledWith(3, 1, {
					new_status: 'currently_reading',
					skip_auto_date_started: true,
					clear_date_started: true
				});
			});
			await waitFor(() => {
				expect(screen.queryByTestId('quick-mark-reading-1')).toBeNull();
			});
		});

		it('refuses a second book action while the first book conflict dialog is open', async () => {
			const { seen, unsubscribe } = collectToasts();
			const first = createMockBook(1, { title: 'First Conflict Book' });
			const second = createMockBook(2, { title: 'Second Conflict Book' });
			mockBooksList.mockResolvedValue({ total: 2, books: [first, second] });
			// Both books would report a date conflict if their transition
			// ran. Without the page-level single flight, the second action
			// overwrites quickConflictResolve, orphaning the first book's
			// promise so its card stays pending forever.
			mockTransitionStatus.mockImplementation((id: number) =>
				Promise.resolve(conflictTransition(id === 1 ? first : second, 'date_started'))
			);

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));
			const dialog = (await screen.findByText('Start date already set')).closest(
				'.modal'
			) as HTMLElement;

			// Book 2's action must be refused while book 1's action (and
			// its dialog) is in flight: no second request may start.
			await fireEvent.click(screen.getByTestId('quick-mark-reading-2'));
			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenCalledTimes(1);
			});
			expect(mockTransitionStatus).toHaveBeenNthCalledWith(1, 1, {
				new_status: 'currently_reading'
			});
			// The refused action starts nothing: book 2's card stays
			// enabled, no pending state on either of its buttons.
			expect(screen.getByTestId('quick-mark-reading-2')).toBeEnabled();
			expect(screen.getByTestId('quick-mark-read-2')).toBeEnabled();

			// Book 1's dialog is still book 1's: resolving it completes
			// book 1's action and clears its pending state.
			mockTransitionStatus.mockResolvedValueOnce(okTransition(first));
			await fireEvent.click(within(dialog).getByRole('button', { name: /^Keep/ }));
			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenCalledTimes(2);
			});
			expect(mockTransitionStatus).toHaveBeenNthCalledWith(2, 1, {
				new_status: 'currently_reading',
				force_date_started: EXISTING
			});
			// Book 1 left the want_to_read list; book 2 is untouched.
			await waitFor(() => {
				expect(screen.queryByTestId('quick-mark-reading-1')).toBeNull();
			});
			expect(screen.getByTestId('quick-mark-reading-2')).toBeEnabled();
			await waitFor(() => {
				expect(
					seen.some(
						(t) =>
							t.level === 'success' && t.message.includes('First Conflict Book')
					)
				).toBe(true);
			});
			unsubscribe();
		});

		it('refuses a second book action while the first book transition is still in flight', async () => {
			// The window the dialog-open refusal test cannot reach: book 1's
			// first request has not resolved yet, so no conflict dialog has
			// opened and quickConflictResolve is still null. Guarding on the
			// resolver would let book 2 start here and orphan book 1's
			// resolver; only quickConflictInFlight, set synchronously before
			// the first await, covers this window.
			const { seen, unsubscribe } = collectToasts();
			const first = createMockBook(1, { title: 'In Flight First' });
			const second = createMockBook(2, { title: 'In Flight Second' });
			mockBooksList.mockResolvedValue({ total: 2, books: [first, second] });
			let resolveFirstTransition!: (value: unknown) => void;
			mockTransitionStatus.mockImplementation((id: number) =>
				id === 1
					? new Promise((resolve) => {
							resolveFirstTransition = resolve;
						})
					: Promise.resolve(okTransition(second))
			);

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));
			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenCalledTimes(1);
			});

			// Book 1's dialog cannot be open yet (its request has not
			// resolved), so this click lands strictly inside the
			// pre-dialog, in-flight window.
			expect(screen.queryByText('Start date already set')).toBeNull();
			await fireEvent.click(screen.getByTestId('quick-mark-reading-2'));

			// Book 2's action is refused: still exactly one request, and
			// book 2 is entirely untouched, no pending state on either of
			// its buttons and no dialog state of its own.
			expect(mockTransitionStatus).toHaveBeenCalledTimes(1);
			expect(screen.getByTestId('quick-mark-reading-2')).toBeEnabled();
			expect(screen.getByTestId('quick-mark-read-2')).toBeEnabled();
			expect(screen.queryByText('Start date already set')).toBeNull();

			// Resolve book 1 so its handler runs to completion (no leaked
			// pending promise), and prove the refusal was transient: with
			// the flight over, book 2's action starts normally.
			resolveFirstTransition(okTransition(first));
			await waitFor(() => {
				expect(
					seen.some(
						(t) => t.level === 'success' && t.message.includes('In Flight First')
					)
				).toBe(true);
			});
			await fireEvent.click(screen.getByTestId('quick-mark-reading-2'));
			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenCalledTimes(2);
			});
			expect(mockTransitionStatus).toHaveBeenNthCalledWith(2, 2, {
				new_status: 'currently_reading'
			});
			await waitFor(() => {
				expect(
					seen.some(
						(t) => t.level === 'success' && t.message.includes('In Flight Second')
					)
				).toBe(true);
			});
			unsubscribe();
		});

		it('allows a second book action on the same page after the first one completes', async () => {
			// Pins the single-flight reset: the finally that clears
			// quickConflictInFlight must run, or every later quick
			// currently-reading action on this page instance is silently
			// refused. Every other test renders a fresh page, where the
			// flag starts false, so nothing else can see a missing clear.
			const { seen, unsubscribe } = collectToasts();
			const first = createMockBook(1, { title: 'Done First Book' });
			const second = createMockBook(2, { title: 'Done Second Book' });
			mockBooksList.mockResolvedValue({ total: 2, books: [first, second] });
			mockTransitionStatus.mockImplementation((id: number) =>
				Promise.resolve(okTransition(id === 1 ? first : second))
			);

			render(LibraryPage);
			await fireEvent.click(await screen.findByTestId('quick-mark-reading-1'));
			// The success toast is the last statement of book 1's try
			// block, so when it is visible the finally (flag clear
			// included) has already run in the same task.
			await waitFor(() => {
				expect(
					seen.some((t) => t.level === 'success' && t.message.includes('Done First Book'))
				).toBe(true);
			});
			expect(mockTransitionStatus).toHaveBeenCalledTimes(1);

			await fireEvent.click(screen.getByTestId('quick-mark-reading-2'));
			await waitFor(() => {
				expect(mockTransitionStatus).toHaveBeenCalledTimes(2);
			});
			expect(mockTransitionStatus).toHaveBeenNthCalledWith(2, 2, {
				new_status: 'currently_reading'
			});
			unsubscribe();
		});
	});

	it('shows smart sort on a status tab', async () => {
		render(LibraryPage);

		const { container } = render(LibraryPage);
		await waitFor(() => {
			expect(mockBooksList).toHaveBeenCalled();
		});
		expect(container.querySelector('input[name="smart-sort"]')).not.toBeNull();
	});
});
