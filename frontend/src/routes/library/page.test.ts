import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import LibraryPage from './+page.svelte';
import { tick } from 'svelte';
import type { Book, LibraryStats } from '#lib/types.js';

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
vi.mock('#lib/api.js', () => ({
	api: {
		books: {
			list: (...args: unknown[]) => mockBooksList(...args),
			stats: (...args: unknown[]) => mockBooksStats(...args),
			progress: { latest: (...args: unknown[]) => mockProgressLatest(...args) }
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
vi.mock('#lib/components/BookCard.svelte', () => ({ default: stubComponent('BookCard') }));
vi.mock('#lib/components/BookListItem.svelte', () => ({ default: stubComponent('BookListItem') }));
vi.mock('#lib/components/BookDetailDialog.svelte', () => ({ default: stubComponent('BookDetailDialog') }));
vi.mock('#lib/components/BookDrawer.svelte', () => ({ default: stubComponent('BookDrawer') }));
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

	it('shows smart sort on a status tab', async () => {
		render(LibraryPage);

		const { container } = render(LibraryPage);
		await waitFor(() => {
			expect(mockBooksList).toHaveBeenCalled();
		});
		expect(container.querySelector('input[name="smart-sort"]')).not.toBeNull();
	});
});
