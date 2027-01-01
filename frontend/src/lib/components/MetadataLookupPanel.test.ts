import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import MetadataLookupPanel from './MetadataLookupPanel.svelte';
import type { BookImportCandidate, BookMetadataPatch, SearchStage } from '#lib/types.js';

const mockSearchStream = vi.fn();
const mockImportFromUrl = vi.fn();
const mockBooksUpdate = vi.fn();
const mockToastsAdd = vi.fn();

vi.mock('#lib/api.js', () => ({
	api: {
		import: {
			searchStream: (...args: unknown[]) => mockSearchStream(...args)
		},
		covers: {
			importFromUrl: (...args: unknown[]) => mockImportFromUrl(...args)
		},
		books: {
			update: (...args: unknown[]) => mockBooksUpdate(...args)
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

function candidate(overrides: Partial<BookImportCandidate> = {}): BookImportCandidate {
	return {
		title: 'Dune',
		subtitle: null,
		author: 'Frank Herbert',
		authors: ['Frank Herbert'],
		isbn: '9780441013593',
		cover_url: null,
		publisher: 'Pygmalion',
		published_year: 1990,
		page_count: 512,
		language: 'EN',
		tags: null,
		blurb: null,
		source: 'open_library',
		...overrides
	};
}

function abortError(): Error {
	const err = new Error('The user aborted a request.');
	err.name = 'AbortError';
	return err;
}

function onAbort(signal: AbortSignal | undefined, handler: () => void) {
	if (!signal) return;
	if (signal.aborted) {
		handler();
		return;
	}
	signal.addEventListener('abort', handler, { once: true });
}

/** A stream that reports one source and finishes with the given results. */
/**
 * A spent edition only appears once its counted control is opened. Tests that
 * work with such an edition must reveal it first.
 */
async function revealSpentEditions() {
	await waitFor(() =>
		expect(screen.getByRole('button', { name: /with nothing new/ })).toBeInTheDocument()
	);
	await fireEvent.click(screen.getByRole('button', { name: /with nothing new/ }));
	await waitFor(() => expect(screen.getAllByRole('radio').length).toBeGreaterThan(0));
}

function streamWith(results: BookImportCandidate[]) {
	return async function* (
		_q: unknown,
		_t: unknown,
		_m: unknown,
		signal?: AbortSignal
	): AsyncGenerator<SearchStage> {
		yield { stage: 'open_library', status: 'searching' };
		await new Promise<void>((resolve, reject) => {
			onAbort(signal, () => reject(abortError()));
			setTimeout(resolve, 0);
		});
		if (results.length > 0) {
			yield { stage: 'open_library', status: 'done', count: results.length };
			yield { stage: 'complete', results };
		}
	};
}

/** A stream that keeps searching until it is cancelled. */
function streamThatHangs() {
	return async function* (
		_q: unknown,
		_t: unknown,
		_m: unknown,
		signal?: AbortSignal
	): AsyncGenerator<SearchStage> {
		yield { stage: 'open_library', status: 'searching' };
		await new Promise<void>((_resolve, reject) => {
			onAbort(signal, () => reject(abortError()));
		});
		yield { stage: 'complete', results: [] };
	};
}

function streamThatFails(message: string) {
	return async function* (): AsyncGenerator<SearchStage> {
		yield { stage: 'open_library', status: 'searching' };
		throw new Error(message);
	};
}

/** The backend also reports a failed lookup as a stream event instead of throwing. */
function streamWithErrorEvent(message: string) {
	return async function* (): AsyncGenerator<SearchStage> {
		yield { stage: 'open_library', status: 'searching' };
		yield { stage: 'error', message };
	};
}

/**
 * A stream that ignores the abort signal, like a reader that is already inside a
 * chunk when the lookup is cancelled. Used to prove that a superseded stream can
 * never write into the panel of the search that replaced it.
 */
function streamIgnoringAbort(results: BookImportCandidate[], delayMs: number) {
	return async function* (): AsyncGenerator<SearchStage> {
		await new Promise((resolve) => setTimeout(resolve, delayMs));
		if (results.length > 0) {
			yield { stage: 'open_library', status: 'done', count: results.length };
			yield { stage: 'complete', results };
		}
	};
}

/** A promise the test resolves by hand, to hold an import open. */
function gate<T>(value: T) {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

/** Lets every pending continuation settle, without relying on a component timer. */
function settle() {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

/** A stream that reports the given source stages and then finishes. */
function streamWithStages(reported: SearchStage[]) {
	return async function* (): AsyncGenerator<SearchStage> {
		for (const stage of reported) yield stage;
	};
}

/**
 * A per source failure with an arbitrary reason string, for the case of a reason
 * the frontend does not know. The union in types.ts cannot express it.
 */
function sourceFailure(stage: string, reason: string): SearchStage {
	return { stage, status: 'error', reason } as unknown as SearchStage;
}

const EMPTY_FORM = {
	isbn: '9780441013593',
	currentPublisher: '',
	currentPublishedYear: '',
	currentPageCount: '',
	currentLanguage: '',
	currentCoverUrl: null as string | null
};

function props(extra: Record<string, unknown> = {}) {
	return { ...EMPTY_FORM, onApply: vi.fn(), ...extra };
}

async function openSearch(panelProps: Record<string, unknown>) {
	const utils = render(MetadataLookupPanel, { props: panelProps });
	await fireEvent.click(screen.getByRole('button', { name: 'Find missing metadata' }));
	return utils;
}

/** The offered field rows in the order they are rendered, by row label. */
function rowLabelOrder(): string[] {
	return screen.getAllByRole('checkbox').map((box) => {
		const label = box.closest('label')?.querySelector('.font-medium');
		return (label?.textContent ?? '').trim();
	});
}

describe('MetadataLookupPanel', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		cleanup();
	});

	it('disables the action while the form ISBN is blank', () => {
		render(MetadataLookupPanel, { props: props({ isbn: '' }) });
		expect(screen.getByRole('button', { name: 'Find missing metadata' })).toBeDisabled();
	});

	it('enables the action when the form ISBN is filled', () => {
		render(MetadataLookupPanel, { props: props() });
		expect(screen.getByRole('button', { name: 'Find missing metadata' })).toBeEnabled();
	});

	it('searches by ISBN through the import lookup', async () => {
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		await openSearch(props());

		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		expect(mockSearchStream).toHaveBeenCalledWith(
			'9780441013593',
			'isbn',
			'auto',
			expect.any(AbortSignal)
		);
		expect(screen.getByText('Choose an edition')).toBeInTheDocument();
		expect(screen.getByText(/Pygmalion/)).toBeInTheDocument();
	});

	it('shows the no result state', async () => {
		mockSearchStream.mockImplementation(streamWith([]));
		await openSearch(props());

		await waitFor(() =>
			expect(screen.getByText('No editions found for this ISBN.')).toBeInTheDocument()
		);
		expect(screen.queryByRole('radio')).not.toBeInTheDocument();
	});

	it('shows the error state and reports the failure', async () => {
		mockSearchStream.mockImplementation(streamThatFails('HTTP 502'));
		await openSearch(props());

		await waitFor(() => expect(screen.getByText('Metadata search failed.')).toBeInTheDocument());
		expect(mockToastsAdd).toHaveBeenCalledWith('HTTP 502', 'error');
	});

	describe('source failure reporting', () => {
		it('renders a distinct message for a rate limited source', async () => {
			mockSearchStream.mockImplementation(
				streamWithStages([{ stage: 'bnf', status: 'error', reason: 'rate_limited' }])
			);
			await openSearch(props());

			await waitFor(() =>
				expect(
					screen.getByText('BnF rate limited the search (try again later)')
				).toBeInTheDocument()
			);
			expect(screen.queryByText(/BnF backend error/)).not.toBeInTheDocument();
		});

		it('renders a distinct message for an unreachable source', async () => {
			mockSearchStream.mockImplementation(
				streamWithStages([{ stage: 'bnf', status: 'error', reason: 'unreachable' }])
			);
			await openSearch(props());

			await waitFor(() =>
				expect(
					screen.getByText('BnF could not be reached (connection failed)')
				).toBeInTheDocument()
			);
			expect(screen.queryByText(/BnF backend error/)).not.toBeInTheDocument();
		});

		it('renders a distinct message for an unexpected source response', async () => {
			mockSearchStream.mockImplementation(
				streamWithStages([{ stage: 'bnf', status: 'error', reason: 'unexpected_response' }])
			);
			await openSearch(props());

			await waitFor(() =>
				expect(screen.getByText('BnF returned an unexpected response')).toBeInTheDocument()
			);
			expect(screen.queryByText(/BnF backend error/)).not.toBeInTheDocument();
		});

		it('keeps the generic backend error for a reason it does not know', async () => {
			mockSearchStream.mockImplementation(
				streamWithStages([
					sourceFailure('bnf', 'dns_failure'),
					sourceFailure('dnb', 'backend_error')
				])
			);
			await openSearch(props());

			await waitFor(() => {
				expect(screen.getByText('BnF backend error (check backend logs)')).toBeInTheDocument();
				expect(
					screen.getByText('German National Library backend error (check backend logs)')
				).toBeInTheDocument();
			});
			expect(
				screen.queryByText(/rate limited the search|could not be reached|returned an unexpected response/)
			).not.toBeInTheDocument();
		});
	});

	it('cancels a running search', async () => {
		mockSearchStream.mockImplementation(streamThatHangs());
		await openSearch(props());

		const signal = mockSearchStream.mock.calls[0][3] as AbortSignal;
		await waitFor(() => expect(screen.getByText('Searching sources...')).toBeInTheDocument());

		await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

		await waitFor(() => expect(signal.aborted).toBe(true));
		await waitFor(() =>
			expect(screen.queryByText('Suggested metadata')).not.toBeInTheDocument()
		);
	});

	it('clears stale results when the ISBN changes', async () => {
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		const { rerender } = await openSearch(props());
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));

		await rerender({ isbn: '9780441171800' });

		await waitFor(() => expect(screen.queryByText('Suggested metadata')).not.toBeInTheDocument());
		expect(screen.queryByRole('button', { name: 'Apply selected fields' })).not.toBeInTheDocument();
	});

	it('does not show fields before an edition is chosen', async () => {
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		await openSearch(props());
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));

		expect(screen.queryByRole('button', { name: 'Apply selected fields' })).not.toBeInTheDocument();
		expect(screen.getByText('Select an edition to see its values.')).toBeInTheDocument();
	});

	it('preselects only the fields that are still empty', async () => {
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		await openSearch(props({ currentPublisher: 'Existing Press' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));

		await fireEvent.click(screen.getByRole('radio'));

		expect(screen.getByRole('checkbox', { name: /Publisher/ })).not.toBeChecked();
		expect(screen.getByRole('checkbox', { name: /Publisher/ })).toBeEnabled();
		expect(screen.getByRole('checkbox', { name: /Year/ })).toBeChecked();
		expect(screen.getByRole('checkbox', { name: /Pages/ })).toBeChecked();
		expect(screen.getByRole('checkbox', { name: /Language/ })).toBeChecked();
		expect(screen.getByText('This field already has a value, so replacing it is opt-in.')).toBeInTheDocument();
	});

	it('treats a zero page count as missing', async () => {
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		await openSearch(props({ currentPageCount: '0' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		expect(screen.getByRole('checkbox', { name: /Pages/ })).toBeChecked();
	});

	it('hides fields the candidate does not provide', async () => {
		mockSearchStream.mockImplementation(
			streamWith([candidate({ language: null, publisher: null })])
		);
		await openSearch(props({ currentLanguage: 'DE', currentPublisher: 'Some Press' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// A value the edition lacks is no longer offered as a dimmed row, and a
		// cover the edition lacks takes its row with it.
		expect(screen.queryByRole('checkbox', { name: /Language/ })).not.toBeInTheDocument();
		expect(screen.queryByRole('checkbox', { name: /Publisher/ })).not.toBeInTheDocument();
		expect(screen.queryByRole('checkbox', { name: /Cover/ })).not.toBeInTheDocument();
	});

	it('refuses a language code the book form cannot hold', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate({ language: 'eng', published_year: 0 })]));
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// Values the form cannot hold are not offered at all.
		expect(screen.queryByRole('checkbox', { name: /Language/ })).not.toBeInTheDocument();
		expect(screen.queryByRole('checkbox', { name: /Year/ })).not.toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({
			title: 'Dune',
			authors: ['Frank Herbert'],
			publisher: 'Pygmalion',
			page_count: 512
		});
	});

	it('applies the ticked fields to the form without saving the book', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

		await waitFor(() =>
			expect(onApply).toHaveBeenCalledWith({
				title: 'Dune',
				authors: ['Frank Herbert'],
				publisher: 'Pygmalion',
				published_year: 1990,
				page_count: 512,
				language: 'EN'
			} satisfies BookMetadataPatch)
		);
		expect(mockBooksUpdate).not.toHaveBeenCalled();
		expect(screen.getByText('Metadata applied to the form. Check the fields and save.')).toBeInTheDocument();
	});

	it('applies only the fields the user ticks', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([
				candidate(),
				candidate({ isbn: '9780000000001', publisher: 'Gollancz', published_year: 2019 })
			])
		);
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(2));

		await fireEvent.click(screen.getAllByRole('radio')[1]);
		// All offered fields are empty in the form, so all of them arrive
		// pre-ticked. Keep the publisher only.
		for (const name of [/Title/, /Author\(s\)/, /Year/, /Pages/, /Language/]) {
			const box = screen.getByRole('checkbox', { name }) as HTMLInputElement;
			if (box.checked) await fireEvent.click(box);
		}

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply).toHaveBeenCalledWith({ publisher: 'Gollancz' });
	});

	it('imports a ticked cover through the cover import endpoint', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate({ cover_url: 'https://covers.test/dune.jpg' })]));
		mockImportFromUrl.mockResolvedValue('/api/covers/local-dune.jpg');
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		expect(screen.getByRole('checkbox', { name: /Cover/ })).toBeChecked();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

		await waitFor(() => expect(mockImportFromUrl).toHaveBeenCalledWith('https://covers.test/dune.jpg'));
		await waitFor(() =>
			expect(onApply).toHaveBeenCalledWith(
				expect.objectContaining({ cover_url: '/api/covers/local-dune.jpg' })
			)
		);
	});

	it('leaves the form alone when the cover import fails', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate({ cover_url: 'https://covers.test/broken.jpg' })]));
		mockImportFromUrl.mockRejectedValue(new Error('Cover download failed'));
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

		await waitFor(() => expect(mockToastsAdd).toHaveBeenCalledWith('Cover download failed', 'error'));
		expect(onApply).not.toHaveBeenCalled();
	});

	it('requires an explicit tick to replace an existing cover', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate({ cover_url: 'https://covers.test/dune.jpg' })]));
		mockImportFromUrl.mockResolvedValue('/api/covers/local-dune.jpg');
		await openSearch(props({ onApply, currentCoverUrl: '/api/covers/old.jpg' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		const coverBox = screen.getByRole('checkbox', { name: /Cover/ });
		expect(coverBox).not.toBeChecked();
		expect(screen.getByText('A cover image is already set')).toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(mockImportFromUrl).not.toHaveBeenCalled();
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).not.toHaveProperty('cover_url');
	});

	it('treats a top level error event as a failed search', async () => {
		mockSearchStream.mockImplementation(streamWithErrorEvent('Open Library is unreachable'));
		await openSearch(props());

		await waitFor(() => expect(screen.getByText('Metadata search failed.')).toBeInTheDocument());
		expect(screen.getByText('Search failed: Open Library is unreachable')).toBeInTheDocument();
		expect(screen.queryByText('No editions found for this ISBN.')).not.toBeInTheDocument();
	});

	it('ignores a cancelled stream that keeps producing after a newer search', async () => {
		mockSearchStream
			.mockImplementationOnce(streamIgnoringAbort([candidate({ title: 'Stale Volume' })], 40))
			.mockImplementationOnce(streamWith([candidate({ title: 'Fresh Volume' })]));
		render(MetadataLookupPanel, { props: props() });

		await fireEvent.click(screen.getByRole('button', { name: 'Find missing metadata' }));
		await waitFor(() => expect(screen.getByText('Searching sources...')).toBeInTheDocument());
		await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Find missing metadata' }));

		await waitFor(() => expect(screen.getByText('Fresh Volume')).toBeInTheDocument());
		// The old stream finishes after the new one: its events must be dropped.
		await settle();
		await settle();
		expect(screen.queryByText('Stale Volume')).not.toBeInTheDocument();
		expect(screen.getAllByRole('radio')).toHaveLength(1);
	});

	it('normalises a lowercase language code to the stored uppercase form', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate({ language: 'en' })]));
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toHaveProperty('language', 'EN');
	});

	it('drops an apply whose edition changed while its cover was loading', async () => {
		const onApply = vi.fn();
		const loading = gate('/api/covers/local-dune.jpg');
		mockSearchStream.mockImplementation(
			streamWith([
				candidate({ title: 'Dune', cover_url: 'https://covers.test/dune.jpg' }),
				candidate({
					title: 'Dune Collector Edition',
					isbn: '9780000000001',
					publisher: 'Gollancz',
					cover_url: 'https://covers.test/dune-2.jpg'
				})
			])
		);
		mockImportFromUrl.mockImplementation(() => loading.promise);
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(2));
		await fireEvent.click(screen.getAllByRole('radio')[0]);

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(mockImportFromUrl).toHaveBeenCalledTimes(1));

		await fireEvent.click(screen.getAllByRole('radio')[1]);
		loading.resolve('/api/covers/local-dune.jpg');

		await waitFor(() =>
			expect(
				screen.getByText('The selection changed while the cover was loading, so nothing was applied.')
			).toBeInTheDocument()
		);
		expect(onApply).not.toHaveBeenCalled();
		expect(screen.queryByText('Metadata applied to the form. Check the fields and save.')).not.toBeInTheDocument();
	});

	it('drops an apply whose field ticks changed while its cover was loading', async () => {
		const onApply = vi.fn();
		const loading = gate('/api/covers/local-dune.jpg');
		mockSearchStream.mockImplementation(
			streamWith([candidate({ cover_url: 'https://covers.test/dune.jpg' })])
		);
		mockImportFromUrl.mockImplementation(() => loading.promise);
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(mockImportFromUrl).toHaveBeenCalledTimes(1));

		await fireEvent.click(screen.getByRole('checkbox', { name: /Publisher/ }));
		loading.resolve('/api/covers/local-dune.jpg');

		await waitFor(() =>
			expect(
				screen.getByText('The selection changed while the cover was loading, so nothing was applied.')
			).toBeInTheDocument()
		);
		expect(onApply).not.toHaveBeenCalled();
	});

	it('drops an apply when the ISBN is edited while its cover was loading', async () => {
		const onApply = vi.fn();
		const loading = gate('/api/covers/local-dune.jpg');
		mockSearchStream.mockImplementation(
			streamWith([candidate({ cover_url: 'https://covers.test/dune.jpg' })])
		);
		mockImportFromUrl.mockImplementation(() => loading.promise);
		const { rerender } = await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(mockImportFromUrl).toHaveBeenCalledTimes(1));

		await rerender({ isbn: '9780441171800' });
		loading.resolve('/api/covers/local-dune.jpg');
		await settle();
		await settle();

		expect(onApply).not.toHaveBeenCalled();
	});

	it('locks the lookup action and the apply button while a cover is loading', async () => {
		const loading = gate('/api/covers/local-dune.jpg');
		mockSearchStream.mockImplementation(
			streamWith([candidate({ cover_url: 'https://covers.test/dune.jpg' })])
		);
		mockImportFromUrl.mockImplementation(() => loading.promise);
		await openSearch(props());
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(mockImportFromUrl).toHaveBeenCalledTimes(1));

		expect(screen.getByRole('button', { name: 'Apply selected fields' })).toBeDisabled();
		expect(screen.getByRole('button', { name: 'Find missing metadata' })).toBeDisabled();
		expect(screen.getByText('Importing cover image...')).toBeInTheDocument();

		loading.resolve('/api/covers/local-dune.jpg');
		await settle();
	});

	it('does not apply anything when no field is ticked', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		await openSearch(props({ onApply, currentTitle: 'Dune', currentAuthors: ['Frank Herbert'], currentPublisher: 'A', currentPublishedYear: '1999', currentPageCount: '300', currentLanguage: 'DE' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// Title and authors match the edition exactly, so they are not even offered.
		expect(screen.queryByRole('checkbox', { name: /Title/ })).not.toBeInTheDocument();
		expect(screen.queryByRole('checkbox', { name: /Author\(s\)/ })).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Apply selected fields' })).toBeDisabled();
		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		expect(onApply).not.toHaveBeenCalled();
	});

	// --- Extended fields: title, subtitle, authors, description -------------

	it('offers title, subtitle, authors and description rows when the edition differs', async () => {
		mockSearchStream.mockImplementation(
			streamWith([
				candidate({
					subtitle: 'The Great Desert',
					blurb: 'A desert epic of politics and prophecy.',
					authors: ['Frank Herbert', 'Brian Herbert']
				})
			])
		);
		await openSearch(props());
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// Every extended field is empty on the form, so each offered row starts ticked.
		expect(screen.getByRole('checkbox', { name: /Title/ })).toBeChecked();
		expect(screen.getByRole('checkbox', { name: /Subtitle/ })).toBeChecked();
		expect(screen.getByRole('checkbox', { name: /Author\(s\)/ })).toBeChecked();
		expect(screen.getByRole('checkbox', { name: /Description/ })).toBeChecked();
		expect(screen.getByText(/A desert epic of politics and prophecy\./)).toBeInTheDocument();
	});

	it('preselects only the still-empty extended fields when the book already holds a title', async () => {
		mockSearchStream.mockImplementation(
			streamWith([candidate({ subtitle: 'The Great Desert', blurb: 'A desert epic.' })])
		);
		await openSearch(props({ currentTitle: 'Dune', currentAuthors: ['Frank Herbert'] }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// Title and authors already match the edition exactly, so they are not offered.
		expect(screen.queryByRole('checkbox', { name: /Title/ })).not.toBeInTheDocument();
		expect(screen.queryByRole('checkbox', { name: /Author\(s\)/ })).not.toBeInTheDocument();
		// The empty fields are offered and pre-ticked.
		expect(screen.getByRole('checkbox', { name: /Subtitle/ })).toBeChecked();
		expect(screen.getByRole('checkbox', { name: /Description/ })).toBeChecked();
	});

	it('applies title, subtitle, blurb and authors in the patch', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([
				candidate({
					subtitle: 'The Great Desert',
					blurb: 'A desert epic of politics and prophecy.',
					authors: ['Frank Herbert', 'Brian Herbert']
				})
			])
		);
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toMatchObject({
			title: 'Dune',
			subtitle: 'The Great Desert',
			blurb: 'A desert epic of politics and prophecy.',
			authors: ['Frank Herbert', 'Brian Herbert']
		});
	});

	it('replaces the whole author list when the authors field is applied', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([candidate({ authors: ['Frank Herbert', 'Brian Herbert'] })])
		);
		await openSearch(props({ onApply, currentAuthors: ['Someone Else'] }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// The book already holds an author, so overwriting is opt-in.
		const authorsBox = screen.getByRole('checkbox', { name: /Author\(s\)/ });
		expect(authorsBox).not.toBeChecked();
		await fireEvent.click(authorsBox);

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toHaveProperty('authors', [
			'Frank Herbert',
			'Brian Herbert'
		]);
	});

	it('falls back to the deprecated singular author', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([candidate({ authors: null, author: '  Frank Herbert  ' })])
		);
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		expect(screen.getByRole('checkbox', { name: /Author\(s\)/ })).toBeChecked();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toHaveProperty('authors', [
			'Frank Herbert'
		]);
	});

	it('offers no authors row and no authors patch member when the candidate has no usable author', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([candidate({ authors: ['   ', ''], author: '  ' })])
		);
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// The panel is otherwise offering its extended fields, so the missing
		// authors row is a decision rather than an absent feature.
		expect(screen.getByRole('checkbox', { name: /Title/ })).toBeChecked();
		expect(screen.queryByRole('checkbox', { name: /Author\(s\)/ })).not.toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).not.toHaveProperty('authors');
	});

	// --- Only differing fields are offered ----------------------------------

	it('hides rows whose edition value equals the current value', async () => {
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		await openSearch(
			props({
				currentTitle: '  dune  ',
				currentAuthors: ['FRANK   HERBERT'],
				currentPublisher: 'pygmalion',
				currentPublishedYear: '1990',
				currentPageCount: '512',
				currentLanguage: 'en'
			})
		);
		await revealSpentEditions();
		await fireEvent.click(screen.getByRole('radio'));

		for (const name of [/Title/, /Author\(s\)/, /Publisher/, /Year/, /Pages/, /Language/]) {
			expect(screen.queryByRole('checkbox', { name })).not.toBeInTheDocument();
		}
	});

	it('hides rows the edition does not report', async () => {
		mockSearchStream.mockImplementation(
			streamWith([
				candidate({
					subtitle: null,
					blurb: null,
					publisher: null,
					language: null,
					published_year: null,
					page_count: null,
					authors: null,
					author: null,
					cover_url: null
				})
			])
		);
		await openSearch(
			props({
				currentTitle: 'Dune',
				currentSubtitle: 'Old Subtitle',
				currentAuthors: ['Frank Herbert'],
				currentPublisher: 'Old Press',
				currentPublishedYear: '1999',
				currentPageCount: '300',
				currentLanguage: 'DE',
				currentBlurb: 'Old blurb'
			})
		);
		await revealSpentEditions();
		await fireEvent.click(screen.getByRole('radio'));

		for (const name of [/Title/, /Subtitle/, /Author\(s\)/, /Publisher/, /Year/, /Pages/, /Language/, /Description/, /Cover/]) {
			expect(screen.queryByRole('checkbox', { name })).not.toBeInTheDocument();
		}
	});

	it('hides the authors row when only the order of the same authors differs', async () => {
		mockSearchStream.mockImplementation(
			streamWith([
				candidate({ authors: ['Frank Herbert', 'Brian Herbert'], subtitle: 'The Great Desert' })
			])
		);
		await openSearch(props({ currentAuthors: ['Brian Herbert', 'Frank Herbert'] }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// Another differing field is offered, so the hidden authors row is a
		// deliberate diff result rather than a missing feature.
		expect(screen.getByRole('checkbox', { name: /Subtitle/ })).toBeInTheDocument();
		expect(screen.queryByRole('checkbox', { name: /Author\(s\)/ })).not.toBeInTheDocument();
	});

	it('replaces the field list with a note when the edition already matches', async () => {
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		await openSearch(
			props({
				currentTitle: 'Dune',
				currentAuthors: ['Frank Herbert'],
				currentPublisher: 'Pygmalion',
				currentPublishedYear: '1990',
				currentPageCount: '512',
				currentLanguage: 'EN'
			})
		);
		await revealSpentEditions();
		await fireEvent.click(screen.getByRole('radio'));

		expect(
			screen.getByText('This edition has nothing new to offer for this book.')
		).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Apply selected fields' })).toBeDisabled();
	});

	it('shows the cover-only note and keeps Apply available for the cover', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([candidate({ cover_url: 'https://covers.test/dune.jpg' })])
		);
		mockImportFromUrl.mockResolvedValue('/api/covers/local-dune.jpg');
		await openSearch(
			props({
				onApply,
				currentTitle: 'Dune',
				currentAuthors: ['Frank Herbert'],
				currentPublisher: 'Pygmalion',
				currentPublishedYear: '1990',
				currentPageCount: '512',
				currentLanguage: 'EN'
			})
		);
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		expect(
			screen.getByText('This edition offers nothing else. Only its cover can be taken from it.')
		).toBeInTheDocument();
		// The book has no cover, so the offered cover starts ticked.
		expect(screen.getByRole('checkbox', { name: /Cover/ })).toBeChecked();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		const patch = onApply.mock.calls[0][0] as BookMetadataPatch;
		expect(patch).toHaveProperty('cover_url', '/api/covers/local-dune.jpg');
		expect(patch).not.toHaveProperty('title');
		expect(patch).not.toHaveProperty('publisher');
	});

	// --- Fix 5: the note must be true for omitted and unusable values too ---

	it('shows the nothing-new note when the edition only omits fields the book holds', async () => {
		mockSearchStream.mockImplementation(
			streamWith([
				candidate({
					subtitle: null,
					blurb: null,
					publisher: null,
					language: null,
					published_year: null,
					page_count: null,
					authors: null,
					author: null,
					cover_url: null
				})
			])
		);
		await openSearch(
			props({
				currentTitle: 'Dune',
				currentSubtitle: 'Held Subtitle',
				currentAuthors: ['Frank Herbert'],
				currentPublisher: 'Held Press',
				currentPublishedYear: '1999',
				currentPageCount: '300',
				currentLanguage: 'DE',
				currentBlurb: 'Held blurb'
			})
		);
		await revealSpentEditions();
		await fireEvent.click(screen.getByRole('radio'));

		// Nothing was reported for the fields the book holds, so the note may
		// only say there is nothing to offer, never that the values match.
		expect(
			screen.getByText('This edition has nothing new to offer for this book.')
		).toBeInTheDocument();
	});

	it('shows the nothing-new note when the candidate values are unusable', async () => {
		mockSearchStream.mockImplementation(
			streamWith([
				candidate({
					language: 'eng',
					published_year: 0,
					page_count: 0,
					publisher: null,
					authors: null,
					author: null,
					subtitle: null,
					blurb: null,
					cover_url: null
				})
			])
		);
		await openSearch(
			props({
				currentTitle: 'Dune',
				currentAuthors: ['Frank Herbert'],
				currentLanguage: 'DE'
			})
		);
		await revealSpentEditions();
		await fireEvent.click(screen.getByRole('radio'));

		expect(
			screen.getByText('This edition has nothing new to offer for this book.')
		).toBeInTheDocument();
	});

	it('offers a cover over an already-set cover unticked and needs an explicit tick', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([candidate({ cover_url: 'https://covers.test/dune.jpg' })])
		);
		mockImportFromUrl.mockResolvedValue('/api/covers/local-dune.jpg');
		await openSearch(
			props({
				onApply,
				currentCoverUrl: '/api/covers/old.jpg',
				currentTitle: 'Dune',
				currentAuthors: ['Frank Herbert'],
				currentPublisher: 'Pygmalion',
				currentPublishedYear: '1990',
				currentPageCount: '512',
				currentLanguage: 'EN'
			})
		);
		await revealSpentEditions();
		await fireEvent.click(screen.getByRole('radio'));

		expect(
			screen.getByText('This edition offers nothing else. Only its cover can be taken from it.')
		).toBeInTheDocument();
		const coverBox = screen.getByRole('checkbox', { name: /Cover/ });
		expect(coverBox).not.toBeChecked();
		expect(screen.getByRole('button', { name: 'Apply selected fields' })).toBeDisabled();

		await fireEvent.click(coverBox);
		expect(screen.getByRole('button', { name: 'Apply selected fields' })).toBeEnabled();
		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toHaveProperty(
			'cover_url',
			'/api/covers/local-dune.jpg'
		);
	});

	// --- Fix 1: a field that is not offered never reaches the patch ---------

	it('drops a still-ticked field from the patch once it is no longer offered', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		const { rerender } = await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// Language starts pre-ticked against an empty form...
		expect(screen.getByRole('checkbox', { name: /Language/ })).toBeChecked();
		// ...and then the user's own language input happens to equal the edition.
		await rerender({ currentLanguage: 'EN' });
		expect(screen.queryByRole('checkbox', { name: /Language/ })).not.toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		// The row is gone, so its stale tick must never write into the patch.
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).not.toHaveProperty('language');
	});

	// --- Fix 2: defaults follow the form; explicit ticks survive -------------

	it('un-ticks a pre-ticked row when the user fills that field by hand', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		const { rerender } = await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// Publisher was pre-ticked against the empty form.
		expect(screen.getByRole('checkbox', { name: /Publisher/ })).toBeChecked();
		// The user types a publisher while the panel is open. It differs from
		// the edition, so the row stays offered but must follow the form now.
		await rerender({ currentPublisher: 'Harper' });
		expect(screen.getByRole('checkbox', { name: /Publisher/ })).not.toBeChecked();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).not.toHaveProperty('publisher');
	});

	it('keeps a hand-typed title out of the patch and lets another row apply', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		const { rerender } = await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// Title started pre-ticked against the empty form; the user types one.
		await rerender({ currentTitle: 'My Own Title' });
		expect(screen.getByRole('checkbox', { name: /Title/ })).not.toBeChecked();

		// Tick another row explicitly and apply.
		const pagesBox = screen.getByRole('checkbox', { name: /Pages/ });
		if (!(pagesBox as HTMLInputElement).checked) await fireEvent.click(pagesBox);
		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		const patch = onApply.mock.calls[0][0] as BookMetadataPatch;
		expect(patch).not.toHaveProperty('title');
		expect(patch).toHaveProperty('page_count', 512);
	});

	it('keeps an explicit tick across later form edits', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		const { rerender } = await openSearch(props({ onApply, currentPublisher: 'Old Press' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// Offered and, with a value held, unticked by default: tick it myself.
		const publisherBox = screen.getByRole('checkbox', { name: /Publisher/ });
		expect(publisherBox).not.toBeChecked();
		await fireEvent.click(publisherBox);

		// The user then edits the publisher themselves; the explicit tick stays.
		await rerender({ currentPublisher: 'Edited Press' });
		expect(screen.getByRole('checkbox', { name: /Publisher/ })).toBeChecked();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toHaveProperty('publisher', 'Pygmalion');
	});

	it('clears explicit ticks when another edition is chosen', async () => {
		mockSearchStream.mockImplementation(
			streamWith([
				candidate(),
				candidate({ isbn: '9780000000001', publisher: 'Gollancz' })
			])
		);
		await openSearch(props({ currentPublisher: 'A' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(2));
		await fireEvent.click(screen.getAllByRole('radio')[0]);

		const publisherBox = screen.getByRole('checkbox', { name: /Publisher/ });
		expect(publisherBox).not.toBeChecked();
		await fireEvent.click(publisherBox);
		expect(publisherBox).toBeChecked();

		// The next edition starts from its own defaults: no carried-over ticks.
		await fireEvent.click(screen.getAllByRole('radio')[1]);
		expect(screen.getByRole('checkbox', { name: /Publisher/ })).not.toBeChecked();
	});

	it('recomputes ticks and the patch when the current values move under the panel', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		const { rerender } = await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// The user fills title and authors with the edition's own values and
		// publisher with something else, all while the panel stays open.
		await rerender({
			currentTitle: 'Dune',
			currentAuthors: ['Frank Herbert'],
			currentPublisher: 'Different Press'
		});

		// Title and authors are now equal: not offered, hence not ticked.
		expect(screen.queryByRole('checkbox', { name: /Title/ })).not.toBeInTheDocument();
		expect(screen.queryByRole('checkbox', { name: /Author\(s\)/ })).not.toBeInTheDocument();
		// Publisher still differs but now holds a value: offered, unticked.
		expect(screen.getByRole('checkbox', { name: /Publisher/ })).not.toBeChecked();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({
			published_year: 1990,
			page_count: 512,
			language: 'EN'
		});
	});

	// --- Fix 3: applied authors are deduplicated ----------------------------

	it('deduplicates candidate authors in the applied patch', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([candidate({ authors: ['Frank Herbert', ' frank   HERBERT ', 'Frank Herbert'] })])
		);
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toHaveProperty('authors', [
			'Frank Herbert'
		]);
	});

	// --- Fix 4: the applied single-line value equals the preview -------------

	it('applies title, subtitle and publisher with their whitespace collapsed as previewed', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([
				candidate({
					title: 'Dune\nMessiah',
					subtitle: 'The\tGreat Desert',
					publisher: 'Harper \n Voyager'
				})
			])
		);
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		const patch = onApply.mock.calls[0][0] as BookMetadataPatch;
		expect(patch).toHaveProperty('title', 'Dune Messiah');
		expect(patch).toHaveProperty('subtitle', 'The Great Desert');
		expect(patch).toHaveProperty('publisher', 'Harper Voyager');
	});

	it('keeps internal line breaks of a blurb, which lands in a textarea', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([candidate({ blurb: 'Line one\nLine two  spaced' })])
		);
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toHaveProperty(
			'blurb',
			'Line one\nLine two  spaced'
		);
	});

	// --- Fix 6: the live region exists before an edition is chosen -----------

	it('renders the apply status region before any edition is selected', async () => {
		mockSearchStream.mockImplementation(streamWith([candidate()]));
		await openSearch(props());
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));

		// The status element must already be in the DOM so the first note that
		// appears next to it is announced by assistive tech.
		expect(document.getElementById('book-metadata-apply-status')).not.toBeNull();
		expect(
			document.getElementById('book-metadata-search-status')?.getAttribute('aria-label')
		).toBeTruthy();
		expect(
			document.getElementById('book-metadata-apply-status')?.getAttribute('aria-label')
		).toBeTruthy();
	});

	// --- Fix 7: language pre-tick follows the stored code, not any text ------

	it('pre-ticks a language row whose stored current value is no code', async () => {
		mockSearchStream.mockImplementation(streamWith([candidate({ language: 'EN' })]));
		await openSearch(props({ currentLanguage: 'eng' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		expect(screen.getByRole('checkbox', { name: /Language/ })).toBeChecked();
	});

	it('offers a different real language unticked', async () => {
		mockSearchStream.mockImplementation(streamWith([candidate({ language: 'EN' })]));
		await openSearch(props({ currentLanguage: 'DE' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		expect(screen.getByRole('checkbox', { name: /Language/ })).not.toBeChecked();
	});

	// --- Fix 8: a manual form edit during a cover import supersedes ----------

	it('drops an apply when the form is edited while its cover was loading', async () => {
		const onApply = vi.fn();
		const loading = gate('/api/covers/local-dune.jpg');
		mockSearchStream.mockImplementation(
			streamWith([candidate({ cover_url: 'https://covers.test/dune.jpg' })])
		);
		mockImportFromUrl.mockImplementation(() => loading.promise);
		const { rerender } = await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(mockImportFromUrl).toHaveBeenCalledTimes(1));

		// The user types into the title while the cover is on its way.
		await rerender({ currentTitle: 'Half-Typed Title' });
		loading.resolve('/api/covers/local-dune.jpg');
		await settle();
		await settle();

		expect(onApply).not.toHaveBeenCalled();
		expect(
			screen.getByText('The selection changed while the cover was loading, so nothing was applied.')
		).toBeInTheDocument();
	});

	// --- Series and volume number rows (plan 93 D12, D13, D24) --------------
	//
	// Open Library and Hardcover fill a candidate `series` and `volume_number`,
	// but most docs carry neither, so these cases feed the values by fixture:
	// what is under test is the wiring from a candidate that carries them to a
	// ticked row and into the patch, not what a source returns.

	/** Props that leave every existing panel field equal to `candidate()`. */
	const EQUAL_FORM = {
		currentTitle: 'Dune',
		currentSubtitle: '',
		currentAuthors: ['Frank Herbert'],
		currentPublisher: 'Pygmalion',
		currentPublishedYear: '1990',
		currentPageCount: '512',
		currentBlurb: ''
	};

	it('offers a differing series pre-ticked and puts the ticked row in the patch', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate({ series: 'Discworld' })]));
		await openSearch(props({ onApply, ...EQUAL_FORM, currentLanguage: 'EN' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// The book holds no series, so the only offered row starts ticked.
		expect(screen.getByRole('checkbox', { name: /Series/ })).toBeChecked();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({ series: 'Discworld' });
	});

	it('collapses a differing series to one spaces-and-case-equal row offer', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([candidate({ series: '  Discworld\nFiles  ' })])
		);
		await openSearch(
			props({ onApply, ...EQUAL_FORM, currentLanguage: '', currentSeries: 'discworld files' })
		);
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// Same text after trimming, folding, and case folding: no row at all.
		expect(screen.queryByRole('checkbox', { name: /Series/ })).not.toBeInTheDocument();
		// Only the language differs, so the exact patch has no series member.
		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({ language: 'EN' });
	});

	it('drops an unticked series row from the patch while another row survives', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([candidate({ series: 'Discworld', blurb: 'A desert epic.' })])
		);
		await openSearch(props({ onApply, ...EQUAL_FORM, currentLanguage: 'EN' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		const seriesBox = screen.getByRole('checkbox', { name: /Series/ });
		expect(seriesBox).toBeChecked();
		await fireEvent.click(seriesBox);

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({ blurb: 'A desert epic.' });
	});

	it('offers no series row for a candidate without a series and keeps the stored value', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate({ series: null })]));
		await openSearch(
			props({ onApply, ...EQUAL_FORM, currentLanguage: '', currentSeries: 'Discworld' })
		);
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// The edition reports nothing: no row, so nothing can clear the series.
		expect(screen.queryByRole('checkbox', { name: /Series/ })).not.toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		// The patch holds only the differing language: a series member would
		// have overwritten the stored 'Discworld' with nothing.
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({ language: 'EN' });
	});

	it('offers a differing volume pre-ticked and puts the ticked row in the patch', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate({ volume_number: 8 })]));
		await openSearch(props({ onApply, ...EQUAL_FORM, currentLanguage: 'EN' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		expect(screen.getByRole('checkbox', { name: /Volume/ })).toBeChecked();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({ volume_number: 8 });
	});

	it('offers no volume row when the form already holds that number as text', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate({ volume_number: 8 })]));
		await openSearch(
			props({ onApply, ...EQUAL_FORM, currentLanguage: '', currentVolumeNumber: '8' })
		);
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// The drawer keeps numbers in string state, like year and page count.
		expect(screen.queryByRole('checkbox', { name: /Volume/ })).not.toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({ language: 'EN' });
	});

	it('drops an unticked volume row from the patch while another row survives', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([candidate({ series: 'Discworld', volume_number: 8 })])
		);
		await openSearch(props({ onApply, ...EQUAL_FORM, currentLanguage: 'EN' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		const volumeBox = screen.getByRole('checkbox', { name: /Volume/ });
		expect(volumeBox).toBeChecked();
		await fireEvent.click(volumeBox);

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({ series: 'Discworld' });
	});

	it('offers no volume row for a candidate that reports no number and keeps the stored one', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(
			streamWith([candidate({ volume_number: null })])
		);
		await openSearch(
			props({ onApply, ...EQUAL_FORM, currentLanguage: '', currentVolumeNumber: '8' })
		);
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		expect(screen.queryByRole('checkbox', { name: /Volume/ })).not.toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		// No volume member: the stored 8 survives an edition that knows nothing.
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({ language: 'EN' });
	});

	it('offers no volume row for a candidate volume that is not a number at all', async () => {
		const onApply = vi.fn();
		// A negative is not a volume number: the backend refuses one on every
		// write path, so the panel must not offer to store one either. (Zero, by
		// contrast, is a value, and the next test in this file pins that.)
		mockSearchStream.mockImplementation(streamWith([candidate({ volume_number: -1 })]));
		await openSearch(props({ onApply, ...EQUAL_FORM, currentLanguage: '' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		expect(screen.queryByRole('checkbox', { name: /Volume/ })).not.toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({ language: 'EN' });
	});

	it('offers a zero volume number as a value, and puts it in the patch', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate({ volume_number: 0 })]));
		await openSearch(props({ onApply, ...EQUAL_FORM, currentLanguage: 'EN' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// D8: a volume number is zero or higher, so zero is a place in a series.
		// Reading it as "no value" here would hide a real volume from the panel
		// and drop it from the apply.
		const box = screen.getByRole('checkbox', { name: /Volume/ });
		expect(box).toBeChecked();
		expect(box.closest('label')?.textContent).toContain('0');

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({ volume_number: 0 });
	});

	it('offers a differing volume over a stored zero rather than treating it as empty', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate({ volume_number: 7 })]));
		await openSearch(
			props({ onApply, ...EQUAL_FORM, currentLanguage: 'EN', currentVolumeNumber: '0' })
		);
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// The stored 0 is a value, so it is shown as the current one and the row
		// is not pre-ticked: the book does have a volume, just a different one.
		const box = screen.getByRole('checkbox', { name: /Volume/ });
		expect(box).not.toBeChecked();
		expect(box.closest('label')?.textContent).toContain('0');

		await fireEvent.click(box);
		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({ volume_number: 7 });
	});

	it('offers no volume row when the book already holds zero and so does the edition', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate({ volume_number: 0 })]));
		// The language is the one field left differing, so the edition still has a
		// row: an edition with nothing at all to offer is collapsed instead.
		await openSearch(
			props({ onApply, ...EQUAL_FORM, currentLanguage: '', currentVolumeNumber: '0' })
		);
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		expect(screen.queryByRole('checkbox', { name: /Volume/ })).not.toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		// No volume member: applying the language must not rewrite the stored 0,
		// and must not clear it either.
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({ language: 'EN' });
	});

	it('lists the series row and then the volume row after the publisher and year pair', async () => {
		mockSearchStream.mockImplementation(
			streamWith([
				candidate({
					subtitle: 'The Great Desert',
					blurb: 'A desert epic.',
					series: 'Discworld',
					volume_number: 8
				})
			])
		);
		await openSearch(props());
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		// D24: the row order mirrors the edit drawer's grid order.
		expect(rowLabelOrder()).toEqual([
			'Title',
			'Subtitle',
			'Author(s)',
			'Publisher',
			'Year',
			'Series',
			'Volume',
			'Pages',
			'Language',
			'Description'
		]);
	});

	for (const typed of [
		{ name: 'series', props: { currentSeries: 'Half-Typed Series' } },
		{ name: 'volume', props: { currentVolumeNumber: '3' } }
	]) {
		it(`drops an apply when the ${typed.name} is typed into while its cover was loading`, async () => {
			const onApply = vi.fn();
			const loading = gate('/api/covers/local-dune.jpg');
			mockSearchStream.mockImplementation(
				streamWith([candidate({ cover_url: 'https://covers.test/dune.jpg' })])
			);
			mockImportFromUrl.mockImplementation(() => loading.promise);
			const { rerender } = await openSearch(props({ onApply }));
			await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
			await fireEvent.click(screen.getByRole('radio'));

			await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
			await waitFor(() => expect(mockImportFromUrl).toHaveBeenCalledTimes(1));

			// The user types into one of the fields an apply can write.
			await rerender(typed.props);
			loading.resolve('/api/covers/local-dune.jpg');
			await settle();
			await settle();

			expect(onApply).not.toHaveBeenCalled();
			expect(
				screen.getByText('The selection changed while the cover was loading, so nothing was applied.')
			).toBeInTheDocument();
		});
	}

	// --- Editions with nothing new collapse behind a count -------------------

	/**
	 * An edition that reports nothing the empty form does not already hold:
	 * no title, no authors, no publisher, no numbers, no language, no blurb,
	 * no cover. Exhausted against the default props.
	 */
	function spent(overrides: Partial<BookImportCandidate> = {}): BookImportCandidate {
		return candidate({
			title: '',
			subtitle: null,
			author: null,
			authors: null,
			publisher: null,
			published_year: 0,
			page_count: 0,
			language: null,
			blurb: null,
			cover_url: null,
			...overrides
		});
	}

	it('collapses editions with nothing new behind a counted control', async () => {
		mockSearchStream.mockImplementation(
			streamWith([candidate(), spent(), spent({ source: 'google_books' })])
		);
		await openSearch(props());
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));

		const control = screen.getByRole('button', { name: '2 editions with nothing new' });
		expect(control).toHaveAttribute('aria-expanded', 'false');
		// Collapsed rows leave no radio in the DOM: the count is the only
		// trace of them, and the main group holds exactly the offering row.
		expect(screen.getAllByRole('radio')).toHaveLength(1);
	});

	it('renders the collapsed editions when expanded, and they stay selectable', async () => {
		mockSearchStream.mockImplementation(
			streamWith([candidate(), spent(), spent({ source: 'google_books' })])
		);
		await openSearch(props());
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));

		const control = screen.getByRole('button', { name: '2 editions with nothing new' });
		await fireEvent.click(control);
		expect(control).toHaveAttribute('aria-expanded', 'true');
		expect(screen.getAllByRole('radio')).toHaveLength(3);

		// Choosing a collapsed edition still works and still answers with the
		// per-edition nothing-new note in the status region.
		await fireEvent.click(screen.getAllByRole('radio')[1]);
		expect(
			screen.getByText('This edition has nothing new to offer for this book.')
		).toBeInTheDocument();
	});

	it('counts a cover the book already has as nothing new, and a missing cover as an offer', async () => {
		// The edition's only extra is a cover.
		mockSearchStream.mockImplementation(
			streamWith([spent({ cover_url: 'https://covers.test/dune.jpg' })])
		);
		const { rerender } = await openSearch(props({ currentCoverUrl: '/api/covers/old.jpg' }));
		await waitFor(() =>
			expect(screen.getByRole('button', { name: '1 edition with nothing new' })).toBeInTheDocument()
		);
		expect(screen.queryAllByRole('radio')).toHaveLength(0);
		expect(
			screen.getByText('None of the editions found has anything new to offer for this book.')
		).toBeInTheDocument();

		// The same edition against a book without a cover offers that cover.
		await rerender({ currentCoverUrl: null });
		expect(screen.getAllByRole('radio')).toHaveLength(1);
		expect(
			screen.queryByRole('button', { name: /with nothing new/ })
		).not.toBeInTheDocument();
	});

	it('says no edition has anything new when all are exhausted, counting every one', async () => {
		mockSearchStream.mockImplementation(streamWith([spent(), spent({ source: 'google_books' })]));
		await openSearch(props());
		await waitFor(() =>
			expect(
				screen.getByText('None of the editions found has anything new to offer for this book.')
			).toBeInTheDocument()
		);

		const control = screen.getByRole('button', { name: '2 editions with nothing new' });
		expect(screen.queryAllByRole('radio')).toHaveLength(0);

		// Nothing is silently dropped from the total: expanding shows both.
		await fireEvent.click(control);
		expect(screen.getAllByRole('radio')).toHaveLength(2);
	});

	it('keeps a spent selection in the main list and out of the collapsed count', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate(), spent()]));
		const { rerender } = await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));
		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));

		// The drawer wrote the patch into the form: the edition in use is now
		// exhausted itself, like the other one.
		await rerender({
			currentTitle: 'Dune',
			currentAuthors: ['Frank Herbert'],
			currentPublisher: 'Pygmalion',
			currentPublishedYear: '1990',
			currentPageCount: '512',
			currentLanguage: 'EN'
		});

		// The edition being worked with keeps its radio in the main list...
		expect(screen.getAllByRole('radio')).toHaveLength(1);
		// ...and the collapsed count holds only the row actually inside it.
		expect(screen.getByRole('button', { name: '1 edition with nothing new' })).toBeInTheDocument();
	});

	it('moves an edition the user matched by hand into the collapsed section', async () => {
		const publisherOnly = spent({ publisher: 'Press X' });
		mockSearchStream.mockImplementation(streamWith([candidate(), publisherOnly]));
		const { rerender } = await openSearch(props());
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(2));
		expect(screen.queryByRole('button', { name: /with nothing new/ })).not.toBeInTheDocument();

		// The user types that edition's only value themselves: it has nothing
		// left to offer and belongs behind the count now.
		await rerender({ currentPublisher: 'Press X' });
		expect(screen.getAllByRole('radio')).toHaveLength(1);
		expect(screen.getByRole('button', { name: '1 edition with nothing new' })).toBeInTheDocument();
	});
});
