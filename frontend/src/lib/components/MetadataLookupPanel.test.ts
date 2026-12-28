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

	it('disables fields the candidate does not provide', async () => {
		mockSearchStream.mockImplementation(
			streamWith([candidate({ language: null, publisher: null })])
		);
		await openSearch(props());
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		expect(screen.getByRole('checkbox', { name: /Language/ })).toBeDisabled();
		expect(screen.getByRole('checkbox', { name: /Publisher/ })).toBeDisabled();
		expect(screen.getAllByText('This edition has no value for the field.')).toHaveLength(3);
		expect(screen.getByRole('checkbox', { name: /Cover/ })).toBeDisabled();
	});

	it('refuses a language code the book form cannot hold', async () => {
		const onApply = vi.fn();
		mockSearchStream.mockImplementation(streamWith([candidate({ language: 'eng', published_year: 0 })]));
		await openSearch(props({ onApply }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		expect(screen.getByRole('checkbox', { name: /Language/ })).toBeDisabled();
		expect(screen.getByRole('checkbox', { name: /Year/ })).toBeDisabled();

		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(onApply.mock.calls[0][0] as BookMetadataPatch).toEqual({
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
		// All four fields are empty in the form, so all of them arrive pre-ticked.
		// Keep the publisher only.
		for (const name of [/Year/, /Pages/, /Language/]) {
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
		await openSearch(props({ onApply, currentPublisher: 'A', currentPublishedYear: '1999', currentPageCount: '300', currentLanguage: 'DE' }));
		await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
		await fireEvent.click(screen.getByRole('radio'));

		expect(screen.getByRole('button', { name: 'Apply selected fields' })).toBeDisabled();
		await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
		expect(onApply).not.toHaveBeenCalled();
	});
});
