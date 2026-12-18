import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import ImportSearch from './ImportSearch.svelte';
import { api } from '#lib/api.js';
import type { BasketItem, BookImportCandidate, SearchStage } from '#lib/types.js';

const mockSearchStream = vi.fn();
const mockImportBook = vi.fn();
const mockToastsAdd = vi.fn();

vi.mock('#lib/api.js', () => ({
	api: {
		import: {
			searchStream: (...args: unknown[]) => mockSearchStream(...args),
			importBook: (...args: unknown[]) => mockImportBook(...args)
		},
		books: {
			list: vi.fn(async () => ({ books: [], total: 0 }))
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

function candidate(
	id: number,
	title: string,
	options: Partial<BookImportCandidate> = {}
): BookImportCandidate {
	return {
		title,
		subtitle: null,
		author: options.author ?? null,
		authors: options.authors ?? [],
		isbn: options.isbn ?? `978000000000${id}`,
		cover_url: options.cover_url ?? null,
		publisher: null,
		published_year: options.published_year ?? null,
		page_count: options.page_count ?? null,
		language: options.language ?? null,
		tags: null,
		blurb: null,
		source: options.source ?? 'open_library'
	};
}

function stageComplete(results: BookImportCandidate[]): SearchStage {
	return { stage: 'complete', results };
}

type StreamArgs = [unknown, unknown, unknown, AbortSignal?];

function onAbort(signal: AbortSignal | undefined, handler: () => void) {
	if (!signal) return;
	if (signal.aborted) {
		handler();
		return;
	}
	signal.addEventListener('abort', handler, { once: true });
}

function abortError(): Error {
	const err = new Error('The user aborted a request.');
	err.name = 'AbortError';
	return err;
}

function makeStream({ delay = 10_000 } = {}) {
	return async function* (_q: unknown, _t: unknown, _m: unknown, signal?: AbortSignal) {
		await new Promise<void>((resolve, reject) => {
			onAbort(signal, () => reject(abortError()));
			setTimeout(resolve, delay);
		});
		yield stageComplete([candidate(1, 'Book 0')]);
	};
}

function makeStreamWithResults(results: BookImportCandidate[]) {
	return async function* (_q: unknown, _t: unknown, _m: unknown, signal?: AbortSignal) {
		yield stageComplete(results);
		await new Promise<void>((_resolve, reject) => {
			onAbort(signal, () => reject(abortError()));
		});
	};
}

function makeStreamFinishing(results: BookImportCandidate[]) {
	return async function* (_q: unknown, _t: unknown, _m: unknown, _signal?: AbortSignal) {
		yield stageComplete(results);
	};
}

function makeStreamWithStages(stages: SearchStage[]) {
	return async function* (_q: unknown, _t: unknown, _m: unknown, _signal?: AbortSignal) {
		for (const stage of stages) yield stage;
		yield stageComplete([]);
	};
}

async function typeQueryAndSearch() {
	const input = screen.getByPlaceholderText(/Search by title or author/);
	await fireEvent.input(input, { target: { value: 'dune' } });
	await fireEvent.click(screen.getByRole('button', { name: 'Search' }));
}

describe('ImportSearch', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(api.books.list).mockResolvedValue({ books: [], total: 0 });
	});

	afterEach(() => {
		cleanup();
	});

	describe('source stage reporting', () => {
		it('renders a row per reported source with its human readable name', async () => {
			mockSearchStream.mockImplementation(
				makeStreamWithStages([
					{ stage: 'open_library', status: 'done', count: 0 },
					{ stage: 'bnf', status: 'done', count: 1 },
					{ stage: 'inventaire', status: 'done', count: 1 },
					{ stage: 'library_of_congress', status: 'error', reason: 'backend_error' },
					{ stage: 'dnb', status: 'done', count: 3 },
					{ stage: 'hardcover', status: 'skipped', reason: 'no_api_token' }
				])
			);

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('BnF - 1 result')).toBeInTheDocument();
				expect(screen.getByText('Inventaire - 1 result')).toBeInTheDocument();
				expect(screen.getByText('Open Library - 0 results')).toBeInTheDocument();
				expect(screen.getByText(/Library of Congress backend error/)).toBeInTheDocument();
				expect(screen.getByText('German National Library - 3 results')).toBeInTheDocument();
				expect(screen.getByText(/Hardcover skipped/)).toBeInTheDocument();
			});
		});

		it('shows a searching row for a source before its result arrives', async () => {
			mockSearchStream.mockImplementation(
				makeStreamWithStages([
					{ stage: 'inventaire', status: 'searching' },
					{ stage: 'inventaire', status: 'done', count: 2 }
				])
			);

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Inventaire - 2 results')).toBeInTheDocument();
			});
			// The searching row was replaced by the terminal one, not stacked on top of it.
			expect(screen.queryByText('Searching Inventaire...')).not.toBeInTheDocument();
		});

		it('does not crash on an unknown source stage', async () => {
			mockSearchStream.mockImplementation(
				makeStreamWithStages([
					{ stage: 'some_new_source', status: 'done', count: 1 } as unknown as SearchStage
				])
			);

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('some_new_source - 1 result')).toBeInTheDocument();
			});
		});

		it('never renders a raw i18n key for a searching stage', async () => {
			// The test translator falls back to the message id, so a missing key would
			// otherwise show up as "import.sourceSearching" with no visible failure.
			mockSearchStream.mockImplementation(
				makeStreamWithStages([{ stage: 'library_of_congress', status: 'searching' }])
			);

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Searching Library of Congress...')).toBeInTheDocument();
			});
			expect(screen.queryByText(/import\./)).not.toBeInTheDocument();
		});

		it('reports ISBN-only sources as skipped on a title search', async () => {
			mockSearchStream.mockImplementation(
				makeStreamWithStages([
					{ stage: 'inventaire', status: 'skipped', reason: 'title_search_unsupported' }
				])
			);

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Inventaire skipped (ISBN searches only)')).toBeInTheDocument();
			});
		});
	});

	describe('cancelable search', () => {
		it('turns the Search button into Cancel while searching', async () => {
			mockSearchStream.mockImplementation(makeStream());

			render(ImportSearch, {});
			await typeQueryAndSearch();

			expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
		});

		it('aborts the active request and resets to Search when Cancel is clicked', async () => {
			let capturedSignal: AbortSignal | undefined;
			mockSearchStream.mockImplementation(async function* (...args: StreamArgs) {
				capturedSignal = args[3];
				yield* makeStream()(...args);
			});

			render(ImportSearch, {});
			await typeQueryAndSearch();

			expect(capturedSignal).toBeDefined();
			expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

			await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

			await waitFor(() => {
				expect(screen.getByRole('button', { name: 'Search' })).toBeInTheDocument();
				expect(capturedSignal?.aborted).toBe(true);
			});
		});

		it('discards partial results when Cancel is clicked', async () => {
			const dune = candidate(1, 'Dune', { authors: ['Frank Herbert'], isbn: '9780441013593' });
			const duneMessiah = candidate(2, 'Dune Messiah', {
				authors: ['Frank Herbert'],
				isbn: '9780441013609'
			});
			mockSearchStream.mockImplementation(makeStreamWithResults([dune, duneMessiah]));

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getByText('Dune Messiah')).toBeInTheDocument();

			await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

			await waitFor(() => {
				expect(screen.queryByText('Dune')).not.toBeInTheDocument();
				expect(screen.queryByText('Dune Messiah')).not.toBeInTheDocument();
				expect(screen.getByText('No results yet')).toBeInTheDocument();
			});
		});

		it('does not show an error toast for AbortError', async () => {
			mockSearchStream.mockImplementation(makeStream());

			render(ImportSearch, {});
			await typeQueryAndSearch();
			await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

			await waitFor(() => {
				expect(mockToastsAdd).not.toHaveBeenCalled();
			});
		});

		it('starts a fresh search with a new signal after cancelling', async () => {
			const signals: AbortSignal[] = [];
			mockSearchStream.mockImplementation(async function* (...args: StreamArgs) {
				const signal = args[3];
				if (signal) signals.push(signal);
				yield* makeStream()(...args);
			});

			render(ImportSearch, {});
			await typeQueryAndSearch();
			await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
			await waitFor(() => {
				expect(screen.getByRole('button', { name: 'Search' })).toBeInTheDocument();
			});

			await typeQueryAndSearch();
			expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
			expect(signals).toHaveLength(2);
			expect(signals[0]).not.toBe(signals[1]);
		});

		it('aborts pending search on unmount', async () => {
			const abortSpy = vi.fn();
			let capturedSignal: AbortSignal | undefined;
			mockSearchStream.mockImplementation(async function* (...args: StreamArgs) {
				capturedSignal = args[3];
				onAbort(capturedSignal, abortSpy);
				yield* makeStream()(...args);
			});

			const { unmount } = render(ImportSearch, {});
			await typeQueryAndSearch();

			expect(capturedSignal).toBeDefined();
			unmount();

			expect(abortSpy).toHaveBeenCalledTimes(1);
		});
	});

	describe('grouped results', () => {
		it('groups same-ISBN candidates and shows a count badge', async () => {
			const ol = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			const hc = candidate(2, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'hardcover',
				page_count: 464
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([ol, hc]));

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getByText('2 results')).toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Show editions' })).toBeInTheDocument();
		});

		it('expands a group to reveal all variants', async () => {
			const ol = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			const hc = candidate(2, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'hardcover'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([ol, hc]));

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			await fireEvent.click(screen.getByRole('button', { name: 'Show editions' }));

			await waitFor(() => {
				expect(screen.getByText('Hardcover')).toBeInTheDocument();
				expect(screen.getAllByText('Open Library').length).toBeGreaterThanOrEqual(1);
			});
		});

		it('imports the selected variant when Add is clicked', async () => {
			const ol = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			const hc = candidate(2, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'hardcover'
			});
			mockImportBook.mockResolvedValue({ id: 1, title: 'Dune' });
			mockSearchStream.mockImplementation(makeStreamFinishing([ol, hc]));

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});

			// Select the hardcover variant and then import.
			await fireEvent.click(screen.getByRole('button', { name: 'Show editions' }));
			await waitFor(() => {
				expect(screen.getByText('Hardcover')).toBeInTheDocument();
			});
			const variantButtons = screen.getAllByRole('button').filter((b) => b.textContent?.includes('Hardcover'));
			await fireEvent.click(variantButtons[0]);

			const acquisitionSelect = screen.getByRole('combobox', { name: /Possession/i });
			await fireEvent.change(acquisitionSelect, { target: { value: 'owned' } });

			await fireEvent.click(screen.getByRole('button', { name: 'Add' }));

			await waitFor(() => {
				expect(mockImportBook).toHaveBeenCalledTimes(1);
			});
			const imported = mockImportBook.mock.calls[0][0] as BookImportCandidate;
			expect(imported.source).toBe('hardcover');
		});

		it('shows the Google supplement button when only hardcover results are returned', async () => {
			const hc = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'hardcover'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([hc]));

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getByRole('button', { name: 'Search Google Books too' })).toBeInTheDocument();
		});

		it('merges Google supplement results into existing groups', async () => {
			const ol = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			const gb = candidate(2, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'google_books',
				page_count: 480
			});
			let call = 0;
			mockSearchStream.mockImplementation(async function* (...args: StreamArgs) {
				call += 1;
				if (call === 1) {
					yield stageComplete([ol]);
					return;
				}
				yield* makeStreamFinishing([gb])(...args);
			});

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.queryByText(/result/)).not.toBeInTheDocument();
			expect(screen.queryByRole('button', { name: 'Show editions' })).not.toBeInTheDocument();

			await fireEvent.click(screen.getByRole('button', { name: 'Search Google Books too' }));

			await waitFor(() => {
				expect(screen.getByText('2 results')).toBeInTheDocument();
			});
			expect(screen.getByText('Google Books results added: 1')).toBeInTheDocument();
		});

		it('shows imported state for a group whose ISBN is already in the library', async () => {
			const existingBook = {
				id: 1,
				title: 'Dune',
				subtitle: null,
				author: 'Frank Herbert',
				authors: ['Frank Herbert'],
				isbn: '9780441013593',
				cover_url: null,
				publisher: null,
				published_year: null,
				page_count: null,
				language: null,
				tags: null,
				notes: null,
				blurb: null,
				rating: null,
				reading_status: 'want_to_read' as const,
				acquisition_status: 'owned' as const,
				medium: null,
				date_added: '2024-01-01T00:00:00Z',
				date_started: null,
				date_finished: null
			};
			vi.mocked(api.books.list).mockResolvedValue({ books: [existingBook], total: 1 });

			const ol = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			const hc = candidate(2, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'hardcover'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([ol, hc]));

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getByText('Already imported')).toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Imported' })).toBeDisabled();
		});

		it('treats an ISBN-10 library entry as imported for an ISBN-13 group', async () => {
			const existingBook = {
				id: 1,
				title: 'Dune',
				subtitle: null,
				author: 'Frank Herbert',
				authors: ['Frank Herbert'],
				isbn: '0441013597',
				cover_url: null,
				publisher: null,
				published_year: null,
				page_count: null,
				language: null,
				tags: null,
				notes: null,
				blurb: null,
				rating: null,
				reading_status: 'want_to_read' as const,
				acquisition_status: 'owned' as const,
				medium: null,
				date_added: '2024-01-01T00:00:00Z',
				date_started: null,
				date_finished: null
			};
			vi.mocked(api.books.list).mockResolvedValue({ books: [existingBook], total: 1 });

			const ol = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([ol]));

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getByRole('button', { name: 'Imported' })).toBeDisabled();
		});

		it('imports the default (first-with-cover) variant when no selection is made', async () => {
			const noCover = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			const withCover = candidate(2, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'hardcover',
				cover_url: 'https://cover.jpg'
			});
			mockImportBook.mockResolvedValue({ id: 1, title: 'Dune' });
			mockSearchStream.mockImplementation(makeStreamFinishing([noCover, withCover]));

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});

			const acquisitionSelect = screen.getByRole('combobox', { name: /Possession/i });
			await fireEvent.change(acquisitionSelect, { target: { value: 'owned' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Add' }));

			await waitFor(() => {
				expect(mockImportBook).toHaveBeenCalledTimes(1);
			});
			const imported = mockImportBook.mock.calls[0][0] as BookImportCandidate;
			expect(imported.source).toBe('hardcover');
		});

		it('keeps a manually selected variant across the Google supplement', async () => {
			const ol = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library',
				cover_url: 'https://ol.jpg'
			});
			const hc = candidate(2, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'hardcover'
			});
			const gb = candidate(3, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'google_books'
			});
			let call = 0;
			mockSearchStream.mockImplementation(async function* (...args: StreamArgs) {
				call += 1;
				if (call === 1) {
					yield stageComplete([ol, hc]);
					return;
				}
				yield* makeStreamFinishing([gb])(...args);
			});
			mockImportBook.mockResolvedValue({ id: 1, title: 'Dune' });

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('2 results')).toBeInTheDocument();
			});

			// Select the hardcover variant.
			await fireEvent.click(screen.getByRole('button', { name: 'Show editions' }));
			await waitFor(() => {
				expect(screen.getByRole('button', { name: /^Hardcover/ })).toBeInTheDocument();
			});
			const hardcoverButton = screen.getByRole('button', { name: /^Hardcover/ });
			await fireEvent.click(hardcoverButton);
			expect(hardcoverButton).toHaveAttribute('aria-pressed', 'true');
			expect(hardcoverButton).toHaveClass('border-primary', 'bg-primary/10', 'cursor-pointer');
			expect(hardcoverButton).toHaveTextContent('Selected');

			// Google supplement appends a third variant.
			await fireEvent.click(screen.getByRole('button', { name: 'Search Google Books too' }));
			await waitFor(() => {
				expect(screen.getByText('3 results')).toBeInTheDocument();
			});

			const acquisitionSelect = screen.getByRole('combobox', { name: /Possession/i });
			await fireEvent.change(acquisitionSelect, { target: { value: 'owned' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Add' }));

			await waitFor(() => {
				expect(mockImportBook).toHaveBeenCalledTimes(1);
			});
			const imported = mockImportBook.mock.calls[0][0] as BookImportCandidate;
			expect(imported.source).toBe('hardcover');
		});

		it('resets group state on a new search', async () => {
			const dune = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			const duneHc = candidate(2, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'hardcover'
			});
			const duneMessiah = candidate(3, 'Dune Messiah', {
				isbn: '9780441013609',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([dune, duneHc, duneMessiah]));

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			await fireEvent.click(screen.getByRole('button', { name: 'Show editions' }));
			expect(screen.getByRole('button', { name: 'Hide editions' })).toBeInTheDocument();

			// Second search with new results must collapse the group again.
			mockSearchStream.mockImplementation(makeStreamFinishing([duneMessiah]));
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.queryByText('Hide editions')).not.toBeInTheDocument();
				expect(screen.getByText('Dune Messiah')).toBeInTheDocument();
			});
			expect(screen.queryByText('Dune')).not.toBeInTheDocument();
		});
	});

	describe('basket', () => {
		const onAddToBasket = vi.fn();

		beforeEach(() => {
			onAddToBasket.mockClear();
		});

		function renderWithBasket(basket: BasketItem[] = []) {
			return render(ImportSearch, { props: { basket, onAddToBasket } });
		}

		it('shows an Add to Basket button per result group', async () => {
			const dune = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([dune]));

			renderWithBasket();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getAllByRole('button', { name: 'Add to Basket' })).toHaveLength(1);
		});

		it('adds the selected variant to the basket', async () => {
			const ol = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			const hc = candidate(2, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'hardcover',
				page_count: 464,
				published_year: 1965
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([ol, hc]));

			renderWithBasket();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});

			// Select the hardcover variant.
			await fireEvent.click(screen.getByRole('button', { name: 'Show editions' }));
			await waitFor(() => {
				expect(screen.getByRole('button', { name: /^Hardcover/ })).toBeInTheDocument();
			});
			await fireEvent.click(screen.getByRole('button', { name: /^Hardcover/ }));

			// Set acquisition status to enable the Add to Basket button. This
			// test only needs some possession value, not a specific one, and
			// happy-dom's select fallback resolves to the first non-disabled
			// option ('owned') because it cannot drive bind:value to an
			// arbitrary option. Non-default possession wiring is covered by
			// the bindable-prop test below instead.
			const acquisitionSelect = screen.getByRole('combobox', { name: /Possession/i });
			await fireEvent.change(acquisitionSelect, { target: { value: 'owned' } });

			await fireEvent.click(screen.getByRole('button', { name: 'Add to Basket' }));

			await waitFor(() => {
				expect(onAddToBasket).toHaveBeenCalledTimes(1);
			});
			const item = onAddToBasket.mock.calls[0][0] as BasketItem;
			expect(item.candidate.source).toBe('hardcover');
			expect(item.readingStatus).toBe('want_to_read');
			expect(item.acquisitionStatus).toBe('owned');
		});

		it('disables Add to Basket when no acquisition status is selected', async () => {
			const dune = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([dune]));

			renderWithBasket();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getByRole('button', { name: 'Add to Basket' })).toBeDisabled();
		});

		it('adds a candidate to the basket with the preset not_owned_anymore possession', async () => {
			const dune = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([dune]));

			// acquisitionStatus is $bindable, so preset it directly: happy-dom
			// cannot drive a select's bind:value to a non-first option, but a
			// preset value exercises the same state the basket handler reads.
			render(ImportSearch, {
				props: { basket: [], onAddToBasket, acquisitionStatus: 'not_owned_anymore' }
			});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			const acquisitionSelect = screen.getByRole('combobox', { name: /Possession/i }) as HTMLSelectElement;
			expect(acquisitionSelect.querySelector('option[value="not_owned_anymore"]')).not.toBeNull();
			expect(acquisitionSelect.value).toBe('not_owned_anymore');

			const addButton = screen.getByRole('button', { name: 'Add to Basket' });
			expect(addButton).not.toBeDisabled();
			await fireEvent.click(addButton);

			await waitFor(() => {
				expect(onAddToBasket).toHaveBeenCalledTimes(1);
			});
			const item = onAddToBasket.mock.calls[0][0] as BasketItem;
			expect(item.candidate.title).toBe('Dune');
			expect(item.acquisitionStatus).toBe('not_owned_anymore');
		});

		it('uses defaultStatus prop for reading status', async () => {
			const dune = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([dune]));

			render(ImportSearch, { props: { defaultStatus: 'currently_reading', basket: [], onAddToBasket } });
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			const acquisitionSelect = screen.getByRole('combobox', { name: /Possession/i });
			await fireEvent.change(acquisitionSelect, { target: { value: 'owned' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Add to Basket' }));

			await waitFor(() => {
				expect(onAddToBasket).toHaveBeenCalledTimes(1);
			});
			const item = onAddToBasket.mock.calls[0][0] as BasketItem;
			expect(item.readingStatus).toBe('currently_reading');
		});

		it('shows In basket and disables the button when already in basket', async () => {
			const dune = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([dune]));

			const existingItem: BasketItem = {
				id: 'x',
				candidate: dune,
				readingStatus: 'want_to_read',
				acquisitionStatus: 'owned',
				medium: null
			};
			renderWithBasket([existingItem]);
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			const btn = screen.getByRole('button', { name: 'In basket' });
			expect(btn).toBeDisabled();
		});

		it('still allows direct Add to import and close the dialog', async () => {
			const dune = candidate(1, 'Dune', {
				isbn: '9780441013593',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			mockImportBook.mockResolvedValue({ id: 1, title: 'Dune' });
			mockSearchStream.mockImplementation(makeStreamFinishing([dune]));
			const onImport = vi.fn();

			render(ImportSearch, { props: { basket: [], onImport } });
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			const acquisitionSelect = screen.getByRole('combobox', { name: /Possession/i });
			await fireEvent.change(acquisitionSelect, { target: { value: 'owned' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Add' }));

			await waitFor(() => {
				expect(onImport).toHaveBeenCalledTimes(1);
			});
		});
	});
});
