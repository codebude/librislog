import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import ImportSearch from './ImportSearch.svelte';
import { api } from '#lib/api.js';
import type { BasketItem, Book, BookImportCandidate, SearchStage } from '#lib/types.js';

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
		series: options.series ?? null,
		volume_number: options.volume_number ?? null,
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

		it('renders a distinct message for a rate limited source', async () => {
			mockSearchStream.mockImplementation(
				makeStreamWithStages([
					{ stage: 'bnf', status: 'error', reason: 'rate_limited' }
				])
			);

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('BnF rate limited the search (try again later)')).toBeInTheDocument();
			});
		});

		it('renders a distinct message for an unreachable source', async () => {
			mockSearchStream.mockImplementation(
				makeStreamWithStages([
					{ stage: 'bnf', status: 'error', reason: 'unreachable' }
				])
			);

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('BnF could not be reached (connection failed)')).toBeInTheDocument();
			});
		});

		it('renders a distinct message for an unexpected source response', async () => {
			mockSearchStream.mockImplementation(
				makeStreamWithStages([
					{ stage: 'bnf', status: 'error', reason: 'unexpected_response' }
				])
			);

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('BnF returned an unexpected response')).toBeInTheDocument();
			});
		});

		it('keeps an empty result as a zero count instead of an error', async () => {
			mockSearchStream.mockImplementation(
				makeStreamWithStages([
					{ stage: 'open_library', status: 'done', count: 0 }
				])
			);

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Open Library - 0 results')).toBeInTheDocument();
			});
			expect(screen.queryByText(/Open Library.*(?:rate limited|could not be reached|unexpected response)/)).not.toBeInTheDocument();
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

	describe('series line on a result', () => {
		it('shows the series name and its volume beside the published year', async () => {
			mockSearchStream.mockImplementation(
				makeStreamFinishing([
					candidate(1, 'The Name of the Wind', {
						published_year: 2007,
						series: 'The Kingkiller Chronicle',
						volume_number: 1
					})
				])
			);

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('The Name of the Wind')).toBeInTheDocument();
			});
			expect(screen.getByText('The Kingkiller Chronicle')).toBeInTheDocument();
			expect(screen.getByText('Volume 1')).toBeInTheDocument();
			// The year chip the series line joins is still there.
			expect(screen.getByText('2007')).toBeInTheDocument();
		});

		it('shows a volume of zero, which is a place in a series', async () => {
			// D8 allows volume 0, and the component tests the number against null
			// and undefined rather than truthiness. This is the pin that keeps a
			// future tidy-up from swapping in `{#if selected.volume_number}` and
			// silently hiding the one valid volume that a truthy check rejects.
			mockSearchStream.mockImplementation(
				makeStreamFinishing([
					candidate(1, 'Stage Fright', {
						series: 'Hannibal Books',
						volume_number: 0
					})
				])
			);

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Stage Fright')).toBeInTheDocument();
			});
			expect(screen.getByText('Hannibal Books')).toBeInTheDocument();
			expect(screen.getByText('Volume 0')).toBeInTheDocument();
		});

		it('shows a series whose source named no volume', async () => {
			mockSearchStream.mockImplementation(
				makeStreamFinishing([candidate(1, 'A Wind Upon the Sky', { series: 'The Kingkiller Chronicle' })])
			);

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('The Kingkiller Chronicle')).toBeInTheDocument();
			});
			expect(screen.queryByText(/^Volume /)).not.toBeInTheDocument();
		});

		it('shows no series line when the source reports no series', async () => {
			mockSearchStream.mockImplementation(
				makeStreamFinishing([candidate(1, 'A Lone Book', { published_year: 2007 })])
			);

			render(ImportSearch, {});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('A Lone Book')).toBeInTheDocument();
			});
			expect(screen.queryByText(/^Volume /)).not.toBeInTheDocument();
			// Nothing shifts the year chip out of the meta row either.
			expect(screen.getByText('2007')).toBeInTheDocument();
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
				series: null,
				volume_number: null,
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
				series: null,
				volume_number: null,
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

	describe('already imported marker, issue #154 verdict tiers', () => {
		// Only a canonical ISBN match hard-blocks. An exact-string ISBN match is
		// what the backend refuses with a 409; the UI also hard-blocks canonical
		// cross-form (ISBN-10 vs ISBN-13) matches, stricter than that plain-text
		// check. A title-and-author match alone is an advisory warning with
		// enabled buttons, restoring the rule .plan/14 specified.
		const LIBRARY_ISBN = '9780441013593';

		function libraryBook(isbn: string | null): Book {
			return {
				id: 1,
				title: 'Dune',
				subtitle: null,
				author: 'Frank Herbert',
				authors: ['Frank Herbert'],
				isbn,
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
				reading_status: 'want_to_read' as const,
				acquisition_status: 'owned' as const,
				medium: null,
				date_added: '2024-01-01T00:00:00Z',
				date_started: null,
				date_finished: null
			};
		}

		beforeEach(() => {
			vi.mocked(api.books.list).mockResolvedValue({
				books: [libraryBook(LIBRARY_ISBN)],
				total: 1
			});
		});

		function renderEnabled() {
			// Preset possession so enabled/disabled states reflect the verdict only;
			// happy-dom cannot drive bind:value on the select (see basket tests).
			return render(ImportSearch, { props: { basket: [], acquisitionStatus: 'owned' } });
		}

		it('soft badges a candidate with a new ISBN whose title and authors match the library', async () => {
			// The reporter's tome 4: its own ISBN, same series title and author.
			const tome4 = candidate(1, 'Dune', {
				isbn: '9780441019999',
				authors: ['Frank Herbert']
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([tome4]));

			renderEnabled();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getByText('Possibly already imported')).toBeInTheDocument();
			expect(screen.queryByText('Already imported')).not.toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
			expect(screen.getByRole('button', { name: 'Add to Basket' })).toBeEnabled();
		});

		it('soft badges an ISBN-less candidate whose title and authors match the library', async () => {
			const noIsbn = candidate(1, 'Dune', { isbn: null, authors: ['Frank Herbert'] });
			mockSearchStream.mockImplementation(makeStreamFinishing([noIsbn]));

			renderEnabled();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getByText('Possibly already imported')).toBeInTheDocument();
			expect(screen.queryByText('Already imported')).not.toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
			expect(screen.getByRole('button', { name: 'Add to Basket' })).toBeEnabled();
		});

		it('soft badges a candidate with a new ISBN while the library book has no ISBN', async () => {
			// Mixed case: the library row was catalogued without an ISBN. Plan 14
			// Edge Case 3 decided the UI must not block it; only a warning may show.
			vi.mocked(api.books.list).mockResolvedValue({
				books: [libraryBook(null)],
				total: 1
			});
			const tome = candidate(1, 'Dune', { isbn: '9780441019999', authors: ['Frank Herbert'] });
			mockSearchStream.mockImplementation(makeStreamFinishing([tome]));

			renderEnabled();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getByText('Possibly already imported')).toBeInTheDocument();
			expect(screen.queryByText('Already imported')).not.toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
		});

		it('hard blocks a candidate whose canonical ISBN is in the library', async () => {
			const match = candidate(1, 'Dune', { isbn: LIBRARY_ISBN, authors: ['Frank Herbert'] });
			mockSearchStream.mockImplementation(makeStreamFinishing([match]));

			renderEnabled();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getByText('Already imported')).toBeInTheDocument();
			expect(screen.queryByText('Possibly already imported')).not.toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Imported' })).toBeDisabled();
			expect(screen.getByRole('button', { name: 'Add to Basket' })).toBeDisabled();
		});

		it('hard blocks an ISBN-10 candidate against an ISBN-13 library entry', async () => {
			const match = candidate(1, 'Dune', { isbn: '0441013597', authors: ['Frank Herbert'] });
			mockSearchStream.mockImplementation(makeStreamFinishing([match]));

			renderEnabled();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getByText('Already imported')).toBeInTheDocument();
			expect(screen.queryByText('Possibly already imported')).not.toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Imported' })).toBeDisabled();
		});

		it('does not badge the same title by a different author', async () => {
			const other = candidate(1, 'Dune', {
				isbn: '9780441019999',
				authors: ['Patrick Leary']
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([other]));

			renderEnabled();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.queryByText('Already imported')).not.toBeInTheDocument();
			expect(screen.queryByText('Possibly already imported')).not.toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
			expect(screen.getByRole('button', { name: 'Add to Basket' })).toBeEnabled();
		});

		it('gives identical title and authors with different subtitles the identical verdict', async () => {
			// Anti-drift pin for issue #154: subtitle is not part of any duplicate
			// rule. Two same-title same-author candidates with unrelated subtitles
			// must land on the same tier, and that tier must be the advisory one.
			const tome2 = {
				...candidate(1, 'Dune', { isbn: '9780441019991', authors: ['Frank Herbert'] }),
				subtitle: 'The Tenant'
			};
			const tome4 = {
				...candidate(2, 'Dune', { isbn: '9780441019992', authors: ['Frank Herbert'] }),
				subtitle: 'The Vanished'
			};
			mockSearchStream.mockImplementation(makeStreamFinishing([tome2, tome4]));

			renderEnabled();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getAllByText('Dune')).toHaveLength(2);
			});
			expect(screen.getAllByText('Possibly already imported')).toHaveLength(2);
			expect(screen.queryByText('Already imported')).not.toBeInTheDocument();
		});

		it('flips the imported ISBN group to hard while a third-ISBN twin stays advisory', async () => {
			// markAsImported must feed the new verdict: importing the tome with the
			// new ISBN hard-blocks its own group at once, and only its own group.
			vi.mocked(api.books.list).mockResolvedValue({
				books: [libraryBook('9780441013590')],
				total: 1
			});
			const tome2 = candidate(1, 'Dune', { isbn: '9780441019999', authors: ['Frank Herbert'] });
			const tome2hc = candidate(2, 'Dune', {
				isbn: '9780441019999',
				authors: ['Frank Herbert'],
				source: 'hardcover'
			});
			const tome3 = candidate(3, 'Dune', { isbn: '9780441019998', authors: ['Frank Herbert'] });
			mockImportBook.mockResolvedValue({
				...libraryBook('9780441019999'),
				id: 2
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([tome2, tome2hc, tome3]));

			renderEnabled();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getAllByText('Dune')).toHaveLength(2);
			});
			expect(screen.getAllByText('Possibly already imported')).toHaveLength(2);
			expect(screen.queryByText('Already imported')).not.toBeInTheDocument();

			await fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0]);
			await waitFor(() => {
				expect(mockImportBook).toHaveBeenCalledTimes(1);
			});

			await waitFor(() => {
				expect(screen.getByText('Already imported')).toBeInTheDocument();
			});
			expect(screen.getByRole('button', { name: 'Imported' })).toBeDisabled();
			expect(screen.getAllByText('Possibly already imported')).toHaveLength(1);
			expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
		});

		it('keeps the In basket state working for an advisory ISBN-less candidate', async () => {
			// basketCandidateKey is untouched, so an ISBN-less candidate shares the
			// ta: key with the library book's candidate and dedups in the basket.
			const noIsbn = candidate(1, 'Dune', { isbn: null, authors: ['Frank Herbert'] });
			mockSearchStream.mockImplementation(makeStreamFinishing([noIsbn]));
			const existingItem: BasketItem = {
				id: 'x',
				candidate: noIsbn,
				readingStatus: 'want_to_read',
				acquisitionStatus: 'owned',
				medium: null
			};

			render(ImportSearch, {
				props: { basket: [existingItem], acquisitionStatus: 'owned' }
			});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			const basketButton = screen.getByRole('button', { name: 'In basket' });
			expect(basketButton).toBeDisabled();
			expect(screen.getByText('Possibly already imported')).toBeInTheDocument();
			// The warning does not disable Import: the advisory tier is clickable.
			expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
		});

		it('keeps two same-title different-ISBN candidates independently marked in the basket', async () => {
			const a = candidate(1, 'Dune', { isbn: '9780441019991', authors: ['Frank Herbert'] });
			const b = candidate(2, 'Dune', { isbn: '9780441019992', authors: ['Frank Herbert'] });
			mockSearchStream.mockImplementation(makeStreamFinishing([a, b]));
			const basket: BasketItem[] = [
				{ id: 'x1', candidate: a, readingStatus: 'want_to_read', acquisitionStatus: 'owned', medium: null },
				{ id: 'x2', candidate: b, readingStatus: 'want_to_read', acquisitionStatus: 'owned', medium: null }
			];

			render(ImportSearch, { props: { basket, acquisitionStatus: 'owned' } });
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getAllByText('Dune')).toHaveLength(2);
			});
			expect(screen.getAllByRole('button', { name: 'In basket' })).toHaveLength(2);
		});

		it('badges the expanded variant rows of an advisory group', async () => {
			// The expanded edition rows carry their own tier badges; they had no
			// coverage at all before this test.
			const ol = candidate(1, 'Dune', {
				isbn: '9780441019999',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			const hc = candidate(2, 'Dune', {
				isbn: '9780441019999',
				authors: ['Frank Herbert'],
				source: 'hardcover'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([ol, hc]));

			renderEnabled();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('2 results')).toBeInTheDocument();
			});
			await fireEvent.click(screen.getByRole('button', { name: 'Show editions' }));
			await waitFor(() => {
				expect(screen.getByRole('button', { name: /^Hardcover/ })).toBeInTheDocument();
			});

			expect(screen.getByRole('button', { name: /^Open Library/ })).toHaveTextContent('Possibly already imported');
			expect(screen.getByRole('button', { name: /^Hardcover/ })).toHaveTextContent('Possibly already imported');
			expect(screen.queryByText('Already imported')).not.toBeInTheDocument();
		});

		it('badges both editions of an ISBN group when only one variant matches the library', async () => {
			// Issue #154 probe (ISBN 9782221285695): two providers describe one
			// book with the same ISBN, but only the volume title matches the
			// library while the series-title variant matches nothing. An edition
			// group is one book, so the shared group verdict must badge every
			// edition row, not just the variant whose own key hits.
			const matching = candidate(1, 'Dune', {
				isbn: '9780441019999',
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			const foreign = candidate(2, 'Les Mystères d\'Eversand', {
				isbn: '9780441019999',
				authors: ['Dixen, Victor'],
				source: 'hardcover'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([matching, foreign]));

			renderEnabled();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('2 results')).toBeInTheDocument();
			});
			// Group badge only, before expanding.
			expect(screen.getAllByText('Possibly already imported')).toHaveLength(1);
			expect(screen.queryByText('Already imported')).not.toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
			expect(screen.getByRole('button', { name: 'Add to Basket' })).toBeEnabled();

			await fireEvent.click(screen.getByRole('button', { name: 'Show editions' }));
			await waitFor(() => {
				expect(screen.getByRole('button', { name: /^Hardcover/ })).toBeInTheDocument();
			});
			expect(screen.getByRole('button', { name: /^Open Library/ })).toHaveTextContent('Possibly already imported');
			expect(screen.getByRole('button', { name: /^Hardcover/ })).toHaveTextContent('Possibly already imported');
			// One group badge plus both edition rows, and never a hard badge.
			expect(screen.getAllByText('Possibly already imported')).toHaveLength(3);
			expect(screen.queryByText('Already imported')).not.toBeInTheDocument();
		});

		it('badges both editions regardless of which variant position matches the library', async () => {
			// Mirror of the pair above with the non-matching variant first in the
			// stream array, so the assertions cannot depend on order.
			const foreign = candidate(1, 'Les Mystères d\'Eversand', {
				isbn: '9780441019999',
				authors: ['Dixen, Victor'],
				source: 'open_library'
			});
			const matching = candidate(2, 'Dune', {
				isbn: '9780441019999',
				authors: ['Frank Herbert'],
				source: 'hardcover'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([foreign, matching]));

			renderEnabled();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('2 results')).toBeInTheDocument();
			});
			expect(screen.getAllByText('Possibly already imported')).toHaveLength(1);

			await fireEvent.click(screen.getByRole('button', { name: 'Show editions' }));
			await waitFor(() => {
				expect(screen.getByRole('button', { name: /^Hardcover/ })).toBeInTheDocument();
			});
			expect(screen.getByRole('button', { name: /^Open Library/ })).toHaveTextContent('Possibly already imported');
			expect(screen.getByRole('button', { name: /^Hardcover/ })).toHaveTextContent('Possibly already imported');
			expect(screen.getAllByText('Possibly already imported')).toHaveLength(3);
			expect(screen.queryByText('Already imported')).not.toBeInTheDocument();
		});

		it('hard-badges every variant of a group whose ISBN is in the library, whatever the titles say', async () => {
			// Group-level tier order (hard half): once the shared canonical ISBN is
			// in the library, imported wins over every softer verdict, on the group
			// and on each variant row.
			const matching = candidate(1, 'Dune', {
				isbn: LIBRARY_ISBN,
				authors: ['Frank Herbert'],
				source: 'open_library'
			});
			const foreign = candidate(2, 'Der Wüstenplanet', {
				isbn: LIBRARY_ISBN,
				authors: ['Frank Herbert'],
				source: 'hardcover'
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([matching, foreign]));

			renderEnabled();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('2 results')).toBeInTheDocument();
			});
			expect(screen.getByText('Already imported')).toBeInTheDocument();
			expect(screen.queryByText('Possibly already imported')).not.toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Imported' })).toBeDisabled();
			expect(screen.getByRole('button', { name: 'Add to Basket' })).toBeDisabled();

			await fireEvent.click(screen.getByRole('button', { name: 'Show editions' }));
			await waitFor(() => {
				expect(screen.getByRole('button', { name: /^Hardcover/ })).toBeInTheDocument();
			});
			expect(screen.getByRole('button', { name: /^Open Library/ })).toHaveTextContent('Already imported');
			expect(screen.getByRole('button', { name: /^Hardcover/ })).toHaveTextContent('Already imported');
		});

		it('stamps the group verdict on the basket item when the selected variant matches nothing', async () => {
			// Regression pin for the group-to-basket stamp in addSelectedToBasket:
			// the item carries the group's verdict, not the selected variant's own.
			// Reverting the stamp to the selected candidate's own verdict fails
			// this test, which no other basket test can: they all use
			// single-variant groups where the two verdicts coincide.
			const foreign = candidate(1, 'Les Mystères d\'Eversand', {
				isbn: '9780441019999',
				authors: ['Dixen, Victor'],
				source: 'open_library'
			});
			const matching = candidate(2, 'Dune', {
				isbn: '9780441019999',
				authors: ['Frank Herbert'],
				source: 'hardcover'
			});
			const added: BasketItem[] = [];
			mockSearchStream.mockImplementation(makeStreamFinishing([foreign, matching]));

			render(ImportSearch, {
				props: {
					basket: [],
					acquisitionStatus: 'owned',
					onAddToBasket: (item: BasketItem) => added.push(item)
				}
			});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('2 results')).toBeInTheDocument();
			});
			await fireEvent.click(screen.getByRole('button', { name: 'Show editions' }));
			await waitFor(() => {
				expect(screen.getByRole('button', { name: /^Open Library/ })).toBeInTheDocument();
			});
			// Select the variant whose own title and authors match nothing.
			await fireEvent.click(screen.getByRole('button', { name: /^Open Library/ }));
			await fireEvent.click(screen.getByRole('button', { name: 'Add to Basket' }));

			expect(added).toHaveLength(1);
			expect(added[0].candidate.title).toBe('Les Mystères d\'Eversand');
			expect(added[0].possiblyAlreadyImported).toBe(true);
		});

		it('stamps possiblyAlreadyImported false for a group that matches nothing', async () => {
			const unrelated = candidate(1, 'Foundation', {
				isbn: '9780441019998',
				authors: ['Isaac Asimov']
			});
			const added: BasketItem[] = [];
			mockSearchStream.mockImplementation(makeStreamFinishing([unrelated]));

			render(ImportSearch, {
				props: {
					basket: [],
					acquisitionStatus: 'owned',
					onAddToBasket: (item: BasketItem) => added.push(item)
				}
			});
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getByText('Foundation')).toBeInTheDocument();
			});
			await fireEvent.click(screen.getByRole('button', { name: 'Add to Basket' }));

			expect(added).toHaveLength(1);
			expect(added[0].possiblyAlreadyImported).toBe(false);
		});

		it('flips only the imported ISBN group to hard when the library started empty', async () => {
			// Empty-library markAsImported: the title-author half of the sets must
			// feed only the advisory tier; the hard tier is reserved for the exact
			// ISBN, so the third-ISBN twin moves from clear to soft, never hard.
			vi.mocked(api.books.list).mockResolvedValue({ books: [], total: 0 });
			const tome2 = candidate(1, 'Dune', { isbn: '9780441019999', authors: ['Frank Herbert'] });
			const tome2hc = candidate(2, 'Dune', {
				isbn: '9780441019999',
				authors: ['Frank Herbert'],
				source: 'hardcover'
			});
			const tome3 = candidate(3, 'Dune', { isbn: '9780441019998', authors: ['Frank Herbert'] });
			mockImportBook.mockResolvedValue({
				...libraryBook('9780441019999'),
				id: 1
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([tome2, tome2hc, tome3]));

			renderEnabled();
			await typeQueryAndSearch();

			await waitFor(() => {
				expect(screen.getAllByText('Dune')).toHaveLength(2);
			});
			expect(screen.queryByText('Already imported')).not.toBeInTheDocument();
			expect(screen.queryByText('Possibly already imported')).not.toBeInTheDocument();

			await fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0]);
			await waitFor(() => {
				expect(mockImportBook).toHaveBeenCalledTimes(1);
			});

			await waitFor(() => {
				expect(screen.getByText('Already imported')).toBeInTheDocument();
			});
			expect(screen.getByRole('button', { name: 'Imported' })).toBeDisabled();
			expect(screen.getAllByText('Possibly already imported')).toHaveLength(1);
			expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
		});
	});

	describe('import conflict and failure toasts', () => {
		// Mocks carry real backend detail strings (api.ts copies `detail` into
		// Error.message verbatim); the old mocks used the literal
		// 'error.isbnAlreadyExists', a shape the API can never produce.
		// The German half of this lives in ImportSearchErrorLocale.test.ts.
		beforeEach(() => {
			vi.mocked(api.books.list).mockResolvedValue({ books: [], total: 0 });
		});

		afterEach(() => {
			cleanup();
		});

		async function clickAddUntilToast(err: Error, expected: unknown) {
			mockSearchStream.mockImplementation(makeStreamFinishing([candidate(1, 'Dune')]));
			mockImportBook.mockRejectedValue(err);
			render(ImportSearch, { props: { basket: [], acquisitionStatus: 'owned' } });
			await typeQueryAndSearch();
			await waitFor(() => {
				expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
			});
			await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
			await waitFor(() => {
				expect(mockToastsAdd).toHaveBeenCalledWith(expected, 'error');
			});
		}

		it('toasts the plain conflict sentence through the shared catalogue entry', async () => {
			// The plain backend sentence (app/routers/_integrity.py) is
			// byte-identical to the English catalogue string; this is honest
			// coverage, not the red proof. The rich shape below is.
			await clickAddUntilToast(
				new Error('This ISBN is already used by another book.'),
				'This ISBN is already used by another book.'
			);
		});

		it('maps the rich import conflict sentence to the shared catalogue entry', async () => {
			await clickAddUntilToast(
				new Error('A book with ISBN 9780441013593 already exists (id=42).'),
				'This ISBN is already used by another book.'
			);
		});

		it('keeps the raw message for unrelated errors', async () => {
			await clickAddUntilToast(new Error('HTTP 500'), 'HTTP 500');
		});

		it('falls back to the import-failed message for an array-shaped detail', async () => {
			// Pydantic validation errors carry an array `detail`; api.ts assigns
			// it verbatim, so Error.message is not a string.
			const err = new Error('HTTP 422');
			err.message = [{ loc: ['body', 'isbn'], msg: 'value is not a valid string' }] as unknown as string;
			await clickAddUntilToast(err, 'Import failed');
		});
	});

	describe('duplicate lookups refresh at search start', () => {
		function makeBook(isbn: string | null): Book {
			return {
				id: 1,
				title: 'Dune',
				subtitle: null,
				author: 'Frank Herbert',
				authors: ['Frank Herbert'],
				isbn,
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
				reading_status: 'want_to_read' as const,
				acquisition_status: 'owned' as const,
				medium: null,
				date_added: '2024-01-01T00:00:00Z',
				date_started: null,
				date_finished: null
			};
		}

		function bookTome(): BookImportCandidate {
			return candidate(1, 'Dune', {
				isbn: '9780441019999',
				authors: ['Frank Herbert']
			});
		}

		beforeEach(() => {
			vi.mocked(api.books.list).mockResolvedValue({ books: [], total: 0 });
		});

		afterEach(() => {
			cleanup();
		});

		it('badges a book that appeared in the library since the dialog opened', async () => {
			// A book added by another client or tab while the dialog stays open:
			// the next search must see it without a remount. Red before the fix,
			// because lookups were only built in onMount.
			let libraryBooks: Book[] = [];
			vi.mocked(api.books.list).mockImplementation(async () => ({
				books: libraryBooks,
				total: libraryBooks.length
			}));
			mockSearchStream.mockImplementation(makeStreamFinishing([bookTome()]));

			render(ImportSearch, { props: { basket: [], acquisitionStatus: 'owned' } });
			await typeQueryAndSearch();
			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.queryByText('Already imported')).not.toBeInTheDocument();

			libraryBooks = [makeBook('9780441019999')];
			await fireEvent.click(screen.getByRole('button', { name: 'Search' }));

			await waitFor(() => {
				expect(screen.getByText('Already imported')).toBeInTheDocument();
			});
			expect(screen.getByRole('button', { name: 'Imported' })).toBeDisabled();
		});

		it('keeps the previously loaded badges when a refresh fails', async () => {
			let fail = false;
			vi.mocked(api.books.list).mockImplementation(async () => {
				if (fail) throw new Error('offline');
				return { books: [makeBook('9780441019999')], total: 1 };
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([bookTome()]));

			render(ImportSearch, { props: { basket: [], acquisitionStatus: 'owned' } });
			await typeQueryAndSearch();
			await waitFor(() => {
				expect(screen.getByText('Already imported')).toBeInTheDocument();
			});

			fail = true;
			await fireEvent.click(screen.getByRole('button', { name: 'Search' }));
			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getByText('Already imported')).toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Imported' })).toBeDisabled();
			// A lookup has succeeded before, so the failure stays silent.
			expect(
				screen.queryByText('The already-imported check could not be loaded.')
			).not.toBeInTheDocument();
		});

		it('discards an out-of-order refresh completion instead of overwriting the newer set', async () => {
			let resolveStale: ((value: { books: Book[]; total: number }) => void) | undefined;
			let calls = 0;
			vi.mocked(api.books.list).mockImplementation(() => {
				calls += 1;
				if (calls === 1) return Promise.resolve({ books: [], total: 0 }); // mount
				if (calls === 2)
					return new Promise((resolve) => {
						resolveStale = resolve;
					}); // first search refresh, slow
				return Promise.resolve({ books: [makeBook('9780441019999')], total: 1 }); // second, fast
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([bookTome()]));

			render(ImportSearch, { props: { basket: [], acquisitionStatus: 'owned' } });
			await typeQueryAndSearch();
			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			await fireEvent.click(screen.getByRole('button', { name: 'Search' }));
			await waitFor(() => {
				expect(screen.getByText('Already imported')).toBeInTheDocument();
			});

			// The stale first refresh lands last with an empty set; it must not
			// clear the badges the newer refresh produced.
			resolveStale?.({ books: [], total: 0 });
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(screen.getByText('Already imported')).toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Imported' })).toBeDisabled();
			expect(calls).toBe(3);
		});

		it('shows the notice only when no lookup has ever succeeded', async () => {
			// Nothing ever loaded: the list reads as a clean library, so say so.
			vi.mocked(api.books.list).mockRejectedValue(new Error('offline'));
			mockSearchStream.mockImplementation(makeStreamFinishing([bookTome()]));

			render(ImportSearch, { props: { basket: [], acquisitionStatus: 'owned' } });
			await typeQueryAndSearch();
			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(
				await screen.findByText('The already-imported check could not be loaded.')
			).toBeInTheDocument();
			cleanup();

			// A good load followed by a failure stays silent and keeps the badges.
			let fail = false;
			vi.mocked(api.books.list).mockImplementation(async () => {
				if (fail) throw new Error('offline');
				return { books: [makeBook('9780441019999')], total: 1 };
			});
			render(ImportSearch, { props: { basket: [], acquisitionStatus: 'owned' } });
			await typeQueryAndSearch();
			await waitFor(() => {
				expect(screen.getByText('Already imported')).toBeInTheDocument();
			});
			fail = true;
			await fireEvent.click(screen.getByRole('button', { name: 'Search' }));
			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(
				screen.queryByText('The already-imported check could not be loaded.')
			).not.toBeInTheDocument();
		});

		it('keeps the notice after an import when no lookup ever loaded', async () => {
			// An import adds one book and says nothing about the rest of the
			// library: only a successful list load may clear the notice, or a
			// component that never read the library would present itself as
			// healthy right after importing. Red before the fix, which set the
			// loaded flag from markAsImported.
			vi.mocked(api.books.list).mockRejectedValue(new Error('offline'));
			mockSearchStream.mockImplementation(makeStreamFinishing([bookTome()]));
			mockImportBook.mockResolvedValue(makeBook('9780441019999'));

			render(ImportSearch, { props: { basket: [], acquisitionStatus: 'owned' } });
			await typeQueryAndSearch();
			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(
				await screen.findByText('The already-imported check could not be loaded.')
			).toBeInTheDocument();

			await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
			await waitFor(() => {
				expect(mockImportBook).toHaveBeenCalledTimes(1);
			});

			// The imported book gets its badge from the incremental merge...
			expect(screen.getByText('Already imported')).toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Imported' })).toBeDisabled();
			// ...but the notice stays: the library was still never read.
			expect(screen.getByText('The already-imported check could not be loaded.')).toBeInTheDocument();

			// And it survives another search whose refresh also fails.
			await fireEvent.click(screen.getByRole('button', { name: 'Search' }));
			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			expect(screen.getByText('The already-imported check could not be loaded.')).toBeInTheDocument();
			expect(screen.getByText('Already imported')).toBeInTheDocument();
		});

		it('does not let a slow failed refresh set the notice after a newer load succeeded', async () => {
			// Generation guard on the failure path: an earlier search's refresh
			// must not raise the notice after a later refresh has loaded.
			let rejectStale: ((reason: Error) => void) | undefined;
			let calls = 0;
			vi.mocked(api.books.list).mockImplementation(() => {
				calls += 1;
				if (calls === 1) return Promise.resolve({ books: [], total: 0 }); // mount
				if (calls === 2)
					return new Promise((_resolve, reject) => {
						rejectStale = reject;
					}); // first search refresh, slow failure
				return Promise.resolve({ books: [makeBook('9780441019999')], total: 1 }); // second, fast, good
			});
			mockSearchStream.mockImplementation(makeStreamFinishing([bookTome()]));

			render(ImportSearch, { props: { basket: [], acquisitionStatus: 'owned' } });
			await typeQueryAndSearch();
			await waitFor(() => {
				expect(screen.getByText('Dune')).toBeInTheDocument();
			});
			await fireEvent.click(screen.getByRole('button', { name: 'Search' }));
			await waitFor(() => {
				expect(screen.getByText('Already imported')).toBeInTheDocument();
			});

			// The stale first refresh fails last; its failure is superseded and
			// must not set the notice nor clear the newer badges.
			rejectStale?.(new Error('offline'));
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(
				screen.queryByText('The already-imported check could not be loaded.')
			).not.toBeInTheDocument();
			expect(screen.getByText('Already imported')).toBeInTheDocument();
			expect(calls).toBe(3);
		});
	});
});
