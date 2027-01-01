import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import DataImport from '#lib/components/DataImport.svelte';
import type { DataImportEvent, DataImportParseResponse } from '#lib/types.js';

const mockParseImportFile = vi.fn(
	async (_file: File): Promise<DataImportParseResponse> => ({
		file_id: 'test-file-123',
		format: 'csv',
		source_fields: ['Book Title', 'Author Name', 'Cover URL'],
		sample_rows: [{ 'Book Title': 'Dune', 'Author Name': 'Frank Herbert', 'Cover URL': 'https://example.com/c.jpg' }],
		row_count: 3
	})
);
const mockSuggestMapping = vi.fn(async (_fileId: string) => ({
	suggested_mapping: { title: 'Book Title', authors: 'Author Name', cover_url: 'Cover URL' },
	db_fields: ['title', 'authors', 'cover_url']
}));
const mockValidateImport = vi.fn(async (_params: unknown) => ({ valid: true, row_count: 3, warnings: [], errors: [] }));
const mockListMappings = vi.fn(async () => []);
const mockExecuteImport = vi.fn(async function* (_params: unknown): AsyncGenerator<DataImportEvent> {
	yield { event: 'start', total_rows: 3 };
	yield {
		event: 'complete',
		imported: 3,
		failed: 0,
		failures: [],
		covers_skipped: 0,
		cover_warnings: [],
		cover_warnings_omitted: 0
	};
});

vi.mock('#lib/api.js', () => ({
	api: {
		data: {
			parseImportFile: (file: File) => mockParseImportFile(file),
			suggestMapping: (fileId: string) => mockSuggestMapping(fileId),
			validateImport: (params: unknown) => mockValidateImport(params),
			executeImport: (params: unknown) => mockExecuteImport(params),
			listMappings: () => mockListMappings(),
			saveMapping: vi.fn(),
			getMapping: vi.fn(),
			deleteMapping: vi.fn()
		}
	}
}));

vi.mock('#lib/toasts.js', () => ({
	toasts: {
		add: vi.fn(),
		remove: vi.fn(),
		subscribe: vi.fn()
	}
}));

/** Drives the component to the completion result for one completion event. */
async function runToCompletion(complete: Record<string, unknown>): Promise<void> {
	mockExecuteImport.mockImplementation(
		async function* (): AsyncGenerator<DataImportEvent> {
			yield { event: 'start', total_rows: 3 };
			yield complete as unknown as DataImportEvent;
		}
	);
	render(DataImport);
	const input = document.querySelector('input[type="file"]') as HTMLInputElement;
	await fireEvent.change(input, { target: { files: [new File(['test'], 'books.csv', { type: 'text/csv' })] } });
	await fireEvent.click(screen.getByRole('button', { name: 'Parse file' }));
	await waitFor(() => expect(mockParseImportFile).toHaveBeenCalled());

	// The card button only opens the confirmation modal; its confirm button lives
	// in a closed <dialog>, which the accessibility queries skip, so reach it directly.
	await fireEvent.click(screen.getByRole('button', { name: 'Import now' }));
	const confirm = Array.from(document.querySelectorAll('dialog button')).filter((button) =>
		button.textContent?.includes('Import now')
	);
	expect(confirm).toHaveLength(1);
	await fireEvent.click(confirm[0] as HTMLButtonElement);
	await waitFor(() => expect(mockExecuteImport).toHaveBeenCalled());
}

describe('DataImport skipped cover result', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		cleanup();
	});

	it('shows no skipped cover section when the run skipped none', async () => {
		await runToCompletion({ event: 'complete', imported: 3, failed: 0, failures: [] });

		await waitFor(() => expect(screen.getByText(/Import complete/)).toBeInTheDocument());
		expect(screen.queryByText(/Covers skipped/)).not.toBeInTheDocument();
	});

	it('reports how many covers were skipped, apart from the failed count', async () => {
		await runToCompletion({
			event: 'complete',
			imported: 3,
			failed: 0,
			failures: [],
			covers_skipped: 2,
			cover_warnings: [
				{ row: 1, reason: 'unsafe_address', url: 'http://192.168.1.20/cover.jpg' },
				{ row: 3, reason: 'fetch_failed', url: 'https://covers.example.com/gone.jpg' }
			],
			cover_warnings_omitted: 0
		});

		await waitFor(() => expect(screen.getByText('Covers skipped: 2')).toBeInTheDocument());
		expect(screen.getByText(/Import complete\. Imported: 3, failed: 0/)).toBeInTheDocument();
		expect(screen.getByText('Row 1')).toBeInTheDocument();
		expect(screen.getByText('Row 3')).toBeInTheDocument();
	});

	it('names the category of each skipped cover', async () => {
		await runToCompletion({
			event: 'complete',
			imported: 1,
			failed: 0,
			failures: [],
			covers_skipped: 2,
			cover_warnings: [
				{ row: 1, reason: 'unsupported_scheme', url: 'ftp://covers.example.com/c.jpg' },
				{ row: 2, reason: 'redirect_refused', url: 'https://covers.example.com/loop.jpg' }
			],
			cover_warnings_omitted: 0
		});

		await waitFor(() => expect(screen.getByText(/Not an HTTP\(S\) URL/)).toBeInTheDocument());
		expect(screen.getByText(/Redirected to an address this server will not follow/)).toBeInTheDocument();
	});

	it('shows the cover value the user submitted for each skipped row', async () => {
		await runToCompletion({
			event: 'complete',
			imported: 1,
			failed: 0,
			failures: [],
			covers_skipped: 1,
			cover_warnings: [{ row: 7, reason: 'not_an_image', url: 'https://example.com/not-an-image' }],
			cover_warnings_omitted: 0
		});

		await waitFor(() => expect(screen.getByText('https://example.com/not-an-image')).toBeInTheDocument());
	});

	it('says how many skipped covers the capped list leaves out', async () => {
		await runToCompletion({
			event: 'complete',
			imported: 50_000,
			failed: 0,
			failures: [],
			covers_skipped: 50_000,
			cover_warnings: [{ row: 1, reason: 'unsafe_address', url: 'http://10.0.0.1/c.jpg' }],
			cover_warnings_omitted: 49_999
		});

		await waitFor(() => expect(screen.getByText('Covers skipped: 50000')).toBeInTheDocument());
		expect(screen.getByText('49999 further skipped covers are not listed.')).toBeInTheDocument();
	});

	it('lists only eight skipped covers until asked for more', async () => {
		await runToCompletion({
			event: 'complete',
			imported: 12,
			failed: 0,
			failures: [],
			covers_skipped: 12,
			cover_warnings: Array.from({ length: 12 }, (_, index) => ({
				row: index + 1,
				reason: 'fetch_failed',
				url: `https://covers.example.com/${index + 1}.jpg`
			})),
			cover_warnings_omitted: 0
		});

		await waitFor(() => expect(screen.getByText('Covers skipped: 12')).toBeInTheDocument());
		expect(screen.queryByText('https://covers.example.com/9.jpg')).not.toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Show all skipped covers (12)' }));
		expect(screen.getByText('https://covers.example.com/9.jpg')).toBeInTheDocument();
	});

	it('keeps the cover section out of the failed row list', async () => {
		await runToCompletion({
			event: 'complete',
			imported: 1,
			failed: 1,
			failures: [{ row: 4, error: 'Invalid value for page_count' }],
			covers_skipped: 1,
			cover_warnings: [{ row: 2, reason: 'unencodable_url', url: 'https://example.com/bad-encodable' }],
			cover_warnings_omitted: 0
		});

		await waitFor(() => expect(screen.getByText(/Invalid value for page_count/)).toBeInTheDocument());
		expect(screen.getByText('Covers skipped: 1')).toBeInTheDocument();
		expect(screen.getByText('Contains characters this server cannot process.')).toBeInTheDocument();
	});

	it('labels an unknown reason generically instead of printing a raw key', async () => {
		await runToCompletion({
			event: 'complete',
			imported: 1,
			failed: 0,
			failures: [],
			covers_skipped: 1,
			cover_warnings: [{ row: 1, reason: 'server_exploded', url: 'https://example.com/x.jpg' }],
			cover_warnings_omitted: 0
		});

		await waitFor(() => expect(screen.getByText('The cover could not be loaded.')).toBeInTheDocument());
		expect(screen.queryByText(/data\.import\.coverReasons/)).not.toBeInTheDocument();
	});

	it('renders a cover value that contains markup as escaped text, not as an element', async () => {
		const markupUrl = '<img src=x onerror="document.title=\'pwned\'">';
		await runToCompletion({
			event: 'complete',
			imported: 1,
			failed: 0,
			failures: [],
			covers_skipped: 1,
			cover_warnings: [{ row: 1, reason: 'not_an_image', url: markupUrl }],
			cover_warnings_omitted: 0
		});

		// The value is untrusted spreadsheet content: it reaches the screen as the
		// text it is, so no element is built from it and nothing of theirs runs.
		await waitFor(() => expect(screen.getByText(markupUrl)).toBeInTheDocument());
		const rendered = document.querySelector('img[src="x"]');
		expect(rendered).toBeNull();
		expect(document.querySelectorAll('img[onerror]')).toHaveLength(0);
		expect(document.title).not.toBe('pwned');
		// The row and its reason still render around the inert value.
		expect(screen.getByText('Row 1')).toBeInTheDocument();
		expect(screen.getByText(/Did not return a usable image/)).toBeInTheDocument();
	});
});
