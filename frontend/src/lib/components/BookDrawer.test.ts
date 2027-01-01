import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import { writable } from 'svelte/store';
import BookDrawer from './BookDrawer.svelte';

const mockBooksUpdate = vi.fn(async (_id: number, _data: unknown) => ({ id: 1, title: 'Updated' }));
const mockTransitionStatus = vi.fn(async (_id: number, _data: unknown) => ({ book: { id: 1, title: 'Updated' }, date_conflict: null }));
const mockSuggestionsAuthors = vi.fn(async (_q: string) => ['Author 1']);
const mockSuggestionsPublishers = vi.fn(async (_q: string) => ['Publisher 1']);
const mockSuggestionsTags = vi.fn(async (_q: string) => ['Tag 1']);
const mockSearchStream = vi.fn();
const mockCoverImportFromUrl = vi.fn(async (_url: string) => '/api/covers/applied.jpg');
const mockProgressLatest = vi.fn(async (_bookIds: number[]) => [] as unknown[]);
const mockProgressCreate = vi.fn(async (_id: number, _page: number) => undefined);
const mockGetSettings = vi.fn(async () => ({
	auto_set_date_started: true,
	auto_set_date_finished: true,
	date_input_auto_advance: false
}));
const mockToastsAdd = vi.fn();

vi.mock('#lib/api.js', () => ({
	api: {
		books: {
			update: (id: number, data: unknown) => mockBooksUpdate(id, data),
			transitionStatus: (id: number, data: unknown) => mockTransitionStatus(id, data),
			progress: {
				latest: (bookIds: number[]) => mockProgressLatest(bookIds),
				create: (id: number, page: number) => mockProgressCreate(id, page)
			},
			suggestions: {
				authors: (q: string) => mockSuggestionsAuthors(q),
				publishers: (q: string) => mockSuggestionsPublishers(q),
				tags: (q: string) => mockSuggestionsTags(q)
			}
		},
		covers: {
			importFromUrl: (url: string) => mockCoverImportFromUrl(url)
		},
		import: {
			searchStream: (...args: unknown[]) => mockSearchStream(...args)
		},
		profile: {
			getSettings: () => mockGetSettings()
		}
	}
}));

vi.mock('html5-qrcode/esm/core', () => ({
	Html5QrcodeSupportedFormats: {
		EAN_13: 9, EAN_8: 10, UPC_A: 14, UPC_E: 15, CODE_128: 5, QR_CODE: 0
	},
	BaseLoggger: class { log() {} warn() {} logError() {} logErrors() {} }
}));

vi.mock('html5-qrcode/esm/code-decoder', () => {
	const Html5QrcodeShim = class {
		decodeAsync: () => Promise<{ text: string }>;
		constructor() {
			this.decodeAsync = function () { return Promise.resolve({ text: '' }); };
		}
	};
	return { Html5QrcodeShim };
});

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
	subtitle: 'Subtitle',
	author: 'Author Name',
	authors: ['Author Name'],
	isbn: '9781234567890',
	publisher: 'Publisher',
	published_year: 2024,
	series: null,
	volume_number: null,
	page_count: 300,
	language: 'en',
	tags: 'fiction',
	notes: '',
	blurb: '',
	rating: 4,
	reading_status: 'want_to_read' as const,
	acquisition_status: 'owned' as const,
	medium: null,
	date_added: '2024-01-01T00:00:00Z',
	date_started: null,
	date_finished: null,
	cover_url: null
};

describe('BookDrawer', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// clearAllMocks forgets recorded calls but keeps implementations, so
		// the parked promises the prompt tests install would survive into
		// every later test. Back to the defaults declared above, the way
		// BookDetailDialog.test.ts resets its progress mocks.
		mockProgressLatest.mockReset().mockResolvedValue([]);
		mockProgressCreate.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		cleanup();
	});

	it('does not render when closed', () => {
		render(BookDrawer, { props: { book: mockBook, open: false } });
		expect(screen.queryByText('Test Book')).not.toBeInTheDocument();
	});

	it('renders when open with book', () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		expect(screen.getByText('Test Book')).toBeInTheDocument();
	});

	it('renders form fields', () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		expect(screen.getByLabelText(/Title/)).toBeInTheDocument();
		expect(screen.getByRole('textbox', { name: /ISBN/ })).toBeInTheDocument();
		expect(screen.getByRole('spinbutton', { name: /^Year$/ })).toBeInTheDocument();
		expect(screen.getByRole('spinbutton', { name: /Pages/ })).toBeInTheDocument();
		expect(screen.getByLabelText(/Language/)).toBeInTheDocument();
		expect(screen.getByLabelText(/Status/)).toBeInTheDocument();
		expect(screen.getByLabelText(/Notes/)).toBeInTheDocument();
		expect(screen.getByLabelText(/Description/)).toBeInTheDocument();
	});

	it('populates form with book data', () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		const titleInput = screen.getByLabelText(/Title/) as HTMLInputElement;
		expect(titleInput.value).toBe('Test Book');
	});

	it('shows and saves not_owned_anymore possession for a read book', async () => {
		const soldBook = { ...mockBook, reading_status: 'read' as const, acquisition_status: 'not_owned_anymore' as const };
		mockBooksUpdate.mockResolvedValue({ ...soldBook, title: 'Updated Title' });
		const onSave = vi.fn();

		render(BookDrawer, { props: { book: soldBook, open: true, onSave } });

		const possessionSelect = screen.getByLabelText(/Possession/) as HTMLSelectElement;
		expect(possessionSelect.value).toBe('not_owned_anymore');

		const titleInput = screen.getByLabelText(/Title/);
		await fireEvent.input(titleInput, { target: { value: 'Updated Title' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() => {
			expect(mockBooksUpdate).toHaveBeenCalledWith(
				1,
				expect.objectContaining({ acquisition_status: 'not_owned_anymore', title: 'Updated Title' })
			);
		});
	});

	it('has save button', () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
	});

	it('has cancel button', () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
	});

	it('calls onSave after successful update', async () => {
		mockBooksUpdate.mockResolvedValue({ ...mockBook, title: 'Updated Title' });
		const onSave = vi.fn();

		render(BookDrawer, { props: { book: mockBook, open: true, onSave } });

		const titleInput = screen.getByLabelText(/Title/);
		await fireEvent.input(titleInput, { target: { value: 'Updated Title' } });

		const saveBtn = screen.getByRole('button', { name: 'Save' });
		await fireEvent.click(saveBtn);

		await waitFor(() => {
			expect(onSave).toHaveBeenCalled();
		});
	});

	it('sends one progress entry when the completion prompt is confirmed twice', async () => {
		// The prompt only appears for a book that became Read with a finish date
		// it did not have and progress below its page count.
		const reading = {
			...mockBook,
			reading_status: 'currently_reading' as const,
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null
		};
		const finished = { ...reading, reading_status: 'read' as const, date_finished: '2024-05-01T00:00:00Z' };
		mockTransitionStatus.mockResolvedValue({ book: finished, date_conflict: null });
		mockBooksUpdate.mockResolvedValue(finished);
		mockProgressLatest.mockResolvedValue([]);
		// The entry request is parked, so the second tap lands while the first is
		// still running, which is what a fast double tap does on a phone.
		const parked: Array<() => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<undefined>((resolve) => {
					parked.push(() => resolve(undefined));
				})
		);

		render(BookDrawer, { props: { book: reading, open: true } });
		const statusSelect = screen.getByLabelText(/Status/) as HTMLSelectElement;
		await fireEvent.change(statusSelect, { target: { value: 'read' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		const confirm = await screen.findByRole('button', { name: 'Set to 100%' });
		await fireEvent.click(confirm);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		expect(mockProgressCreate).toHaveBeenCalledWith(1, 300);

		// The button refuses the repeat taps while the request runs.
		expect(confirm).toBeDisabled();
		await fireEvent.click(confirm);
		await fireEvent.click(confirm);
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);

		parked.forEach((release) => release());
		await waitFor(() => {
			expect(screen.queryByRole('button', { name: 'Set to 100%' })).not.toBeInTheDocument();
		});
		expect(mockProgressCreate).toHaveBeenCalledTimes(1);
	});

	it('does not let a parked progress save for one book hold the prompt of another', async () => {
		// Book A's "Set to 100%" request is parked; its prompt is then
		// dismissed with Escape while the request still runs. Book B's prompt
		// opens afterwards must not inherit A's saving flag, and A's late
		// continuation must not act on B's prompt or drawer.
		const readingA = {
			...mockBook,
			reading_status: 'currently_reading' as const,
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null
		};
		const finishedA = { ...readingA, reading_status: 'read' as const, date_finished: '2024-05-01T00:00:00Z' };
		const readingB = {
			...mockBook,
			id: 2,
			title: 'Second Book',
			page_count: 250,
			reading_status: 'currently_reading' as const,
			date_started: '2024-03-01T00:00:00Z',
			date_finished: null
		};
		const finishedB = { ...readingB, reading_status: 'read' as const, date_finished: '2024-06-01T00:00:00Z' };
		mockTransitionStatus.mockImplementation(async (id: number) => ({
			book: id === 1 ? finishedA : finishedB,
			date_conflict: null
		}));
		mockBooksUpdate.mockImplementation(async (id: number) => (id === 1 ? finishedA : finishedB));
		mockProgressLatest.mockResolvedValue([]);
		const parked: Array<() => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<undefined>((resolve) => {
					parked.push(() => resolve(undefined));
				})
		);

		const onSave = vi.fn();
		const { rerender } = render(BookDrawer, { props: { book: readingA, open: true, onSave } });

		// Trigger A's prompt and start its entry request.
		await fireEvent.change(screen.getByLabelText(/Status/), { target: { value: 'read' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		const confirmA = await screen.findByRole('button', { name: 'Set to 100%' });
		await fireEvent.click(confirmA);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(1, 300);

		// Dismiss A's prompt while its request is still parked. Escape saves
		// nothing, so onSave must still be untouched.
		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(screen.queryByRole('button', { name: 'Set to 100%' })).not.toBeInTheDocument();
		expect(onSave).not.toHaveBeenCalled();

		// Open B and raise its prompt while A's request runs.
		await rerender({ book: readingB, open: true, onSave });
		await fireEvent.change(screen.getByLabelText(/Status/), { target: { value: 'read' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		const confirmB = await screen.findByRole('button', { name: 'Set to 100%' });

		// B's button belongs to B: A's parked request must not disable it.
		expect(confirmB).toBeEnabled();
		await fireEvent.click(confirmB);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(2));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(2, 250);

		// A lands late. It must not call onSave for A nor close B's prompt.
		parked.shift()?.();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(onSave).not.toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
		expect(screen.getByRole('button', { name: 'Set to 100%' })).toBeInTheDocument();

		// Let B's own request settle: its continuation still works.
		parked.forEach((release) => release());
		await waitFor(() => {
			expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }));
		});
	});

	it('does not strand the completion prompt button when its save was dismissed', async () => {
		// The reader taps Set to 100% and then dismisses the prompt with
		// Escape while the entry request is still running. The saving flag
		// must go with the prompt it belongs to: a prompt for the same book
		// opened later would otherwise show a disabled button whose flag
		// nothing but the hung request itself can ever clear.
		const readingA = {
			...mockBook,
			reading_status: 'currently_reading' as const,
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null
		};
		const finishedA = { ...readingA, reading_status: 'read' as const, date_finished: '2024-05-01T00:00:00Z' };
		// A second finished copy: a prompt object is per save, so reopening
		// the prompt for the same book hands out a fresh one.
		const finishedA2 = { ...finishedA, notes: 'second prompt' };
		let transitionCount = 0;
		let updateCount = 0;
		mockTransitionStatus.mockImplementation(async () => {
			transitionCount += 1;
			return { book: transitionCount === 1 ? finishedA : finishedA2, date_conflict: null };
		});
		mockBooksUpdate.mockImplementation(async () => {
			updateCount += 1;
			return updateCount === 1 ? finishedA : finishedA2;
		});
		mockProgressLatest.mockResolvedValue([]);
		const parked: Array<() => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<undefined>((resolve) => {
					parked.push(() => resolve(undefined));
				})
		);

		const onSave = vi.fn();
		const { rerender } = render(BookDrawer, { props: { book: readingA, open: true, onSave } });

		await fireEvent.change(screen.getByLabelText(/Status/), { target: { value: 'read' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		const confirmA = await screen.findByRole('button', { name: 'Set to 100%' });
		await fireEvent.click(confirmA);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		// Dismiss the prompt while its own request still runs.
		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(screen.queryByRole('button', { name: 'Set to 100%' })).not.toBeInTheDocument();

		// A fresh copy of the same book opens a new prompt.
		await rerender({ book: { ...readingA }, open: true, onSave });
		await fireEvent.change(screen.getByLabelText(/Status/), { target: { value: 'read' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		const confirmA2 = await screen.findByRole('button', { name: 'Set to 100%' });
		expect(confirmA2).toBeEnabled();

		await fireEvent.click(confirmA2);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(2));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(1, 300);

		parked.forEach((release) => release());
		await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ id: 1 })));
	});

	it('keeps a late save from acting on a reopened prompt for the same book', async () => {
		// Same flow as the stranded-button case: the prompt for book A is
		// dismissed mid-save and reopened, and only then does the first
		// request land. Its continuation belongs to the prompt object it was
		// clicked from, and the book id alone cannot tell that prompt from a
		// fresher one of the same book: acting through the id would close the
		// new prompt and fire onSave with the stale book object.
		const readingA = {
			...mockBook,
			reading_status: 'currently_reading' as const,
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null
		};
		const finishedA = { ...readingA, reading_status: 'read' as const, date_finished: '2024-05-01T00:00:00Z' };
		const finishedA2 = { ...finishedA, notes: 'second prompt' };
		let transitionCount = 0;
		let updateCount = 0;
		mockTransitionStatus.mockImplementation(async () => {
			transitionCount += 1;
			return { book: transitionCount === 1 ? finishedA : finishedA2, date_conflict: null };
		});
		mockBooksUpdate.mockImplementation(async () => {
			updateCount += 1;
			return updateCount === 1 ? finishedA : finishedA2;
		});
		mockProgressLatest.mockResolvedValue([]);
		const parked: Array<() => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<undefined>((resolve) => {
					parked.push(() => resolve(undefined));
				})
		);

		const onSave = vi.fn();
		const { rerender } = render(BookDrawer, { props: { book: readingA, open: true, onSave } });

		await fireEvent.change(screen.getByLabelText(/Status/), { target: { value: 'read' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		const confirmA = await screen.findByRole('button', { name: 'Set to 100%' });
		await fireEvent.click(confirmA);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		await fireEvent.keyDown(window, { key: 'Escape' });

		await rerender({ book: { ...readingA }, open: true, onSave });
		await fireEvent.change(screen.getByLabelText(/Status/), { target: { value: 'read' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await screen.findByRole('button', { name: 'Set to 100%' });

		// Only the first save lands, late. It must not call onSave for the
		// book nor close the prompt that is open now.
		parked.shift()?.();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(onSave).not.toHaveBeenCalled();
		expect(screen.getByRole('button', { name: 'Set to 100%' })).toBeInTheDocument();

		// The reopened prompt still works on its own terms.
		await fireEvent.click(screen.getByRole('button', { name: 'Set to 100%' }));
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(2));
		parked.forEach((release) => release());
		await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ notes: 'second prompt' }));
	});

	it('keeps book B save state intact when book A settles late during it', async () => {
		// Book A's request is parked and its prompt dismissed; book B's own
		// prompt is opened and tapped, so the flag now holds B. A's late
		// settle must neither clear B's flag (which would re-enable B's
		// button mid-save) nor act on B's prompt.
		const readingA = {
			...mockBook,
			reading_status: 'currently_reading' as const,
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null
		};
		const finishedA = { ...readingA, reading_status: 'read' as const, date_finished: '2024-05-01T00:00:00Z' };
		const readingB = {
			...mockBook,
			id: 2,
			title: 'Second Book',
			page_count: 250,
			reading_status: 'currently_reading' as const,
			date_started: '2024-03-01T00:00:00Z',
			date_finished: null
		};
		const finishedB = { ...readingB, reading_status: 'read' as const, date_finished: '2024-06-01T00:00:00Z' };
		mockTransitionStatus.mockImplementation(async (id: number) => ({
			book: id === 1 ? finishedA : finishedB,
			date_conflict: null
		}));
		mockBooksUpdate.mockImplementation(async (id: number) => (id === 1 ? finishedA : finishedB));
		mockProgressLatest.mockResolvedValue([]);
		const parked: Array<() => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<undefined>((resolve) => {
					parked.push(() => resolve(undefined));
				})
		);

		const onSave = vi.fn();
		const { rerender } = render(BookDrawer, { props: { book: readingA, open: true, onSave } });

		await fireEvent.change(screen.getByLabelText(/Status/), { target: { value: 'read' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		const confirmA = await screen.findByRole('button', { name: 'Set to 100%' });
		await fireEvent.click(confirmA);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));

		// Dismiss A's prompt, then open and tap B's prompt.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await rerender({ book: readingB, open: true, onSave });
		await fireEvent.change(screen.getByLabelText(/Status/), { target: { value: 'read' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		const confirmB = await screen.findByRole('button', { name: 'Set to 100%' });
		await fireEvent.click(confirmB);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(2));
		expect(mockProgressCreate).toHaveBeenLastCalledWith(2, 250);

		// A's save lands late, while B's own save is still running.
		parked.shift()?.();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));

		// B's button stays disabled: a second tap is refused, and A's late
		// continuation neither stores nor reports anything.
		expect(confirmB).toBeDisabled();
		await fireEvent.click(confirmB);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(2);
		expect(onSave).not.toHaveBeenCalled();

		parked.forEach((release) => release());
		await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ id: 2 })));
		expect(onSave).toHaveBeenCalledTimes(1);
	});

	it('keeps the reopened prompt disabled when the first prompt request settles late', async () => {
		// The saving flag must belong to the prompt instance that set it,
		// not to the book id. Book A's first prompt is tapped (request 1
		// parked) and dismissed, releasing the flag. A second prompt for
		// the same book opens and is tapped, so the flag now guards
		// request 2. When request 1 finally settles, an id-keyed release
		// sees the id match and clears the flag that belongs to request 2:
		// the live button re-enables mid-save and one more tap appends
		// the same page to the append-only log again.
		const readingA = {
			...mockBook,
			reading_status: 'currently_reading' as const,
			date_started: '2024-02-01T00:00:00Z',
			date_finished: null
		};
		const finishedA = { ...readingA, reading_status: 'read' as const, date_finished: '2024-05-01T00:00:00Z' };
		const finishedA2 = { ...finishedA, notes: 'second prompt' };
		let transitionCount = 0;
		let updateCount = 0;
		mockTransitionStatus.mockImplementation(async () => {
			transitionCount += 1;
			return { book: transitionCount === 1 ? finishedA : finishedA2, date_conflict: null };
		});
		mockBooksUpdate.mockImplementation(async () => {
			updateCount += 1;
			return updateCount === 1 ? finishedA : finishedA2;
		});
		mockProgressLatest.mockResolvedValue([]);
		const parked: Array<() => void> = [];
		mockProgressCreate.mockImplementation(
			() =>
				new Promise<undefined>((resolve) => {
					parked.push(() => resolve(undefined));
				})
		);

		const onSave = vi.fn();
		const { rerender } = render(BookDrawer, { props: { book: readingA, open: true, onSave } });

		// Prompt 1: tap Set, park its request, dismiss the prompt.
		await fireEvent.change(screen.getByLabelText(/Status/), { target: { value: 'read' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		const confirmA = await screen.findByRole('button', { name: 'Set to 100%' });
		await fireEvent.click(confirmA);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(1));
		await fireEvent.keyDown(window, { key: 'Escape' });

		// Prompt 2 for the same book: tap Set, so its request now owns
		// the saving flag.
		await rerender({ book: { ...readingA }, open: true, onSave });
		await fireEvent.change(screen.getByLabelText(/Status/), { target: { value: 'read' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		const confirmA2 = await screen.findByRole('button', { name: 'Set to 100%' });
		await fireEvent.click(confirmA2);
		await waitFor(() => expect(mockProgressCreate).toHaveBeenCalledTimes(2));

		// Request 1 lands late. Its release may only clear the flag of
		// the prompt it belongs to, so the live button stays disabled.
		parked.shift()?.();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(screen.getByRole('button', { name: 'Set to 100%' })).toBeDisabled();

		// The refused repeat tap: no third entry for the same page.
		await fireEvent.click(screen.getByRole('button', { name: 'Set to 100%' }));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mockProgressCreate).toHaveBeenCalledTimes(2);

		parked.forEach((release) => release());
		await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
		expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ notes: 'second prompt' }));
	});

	it('toasts the shared conflict sentence when the update hits a duplicate ISBN', async () => {
		// Real backend detail from app/routers/_integrity.py; identical to the
		// English catalogue string, so this is honest coverage, not a red proof.
		mockBooksUpdate.mockRejectedValue(new Error('This ISBN is already used by another book.'));

		render(BookDrawer, { props: { book: mockBook, open: true } });
		await fireEvent.input(screen.getByLabelText(/Title/), { target: { value: 'Conflict' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() => {
			expect(mockToastsAdd).toHaveBeenCalledWith(
				'This ISBN is already used by another book.',
				'error'
			);
		});
	});

	it('toasts the date-in-future sentence when the backend rejects the date', async () => {
		// Real backend detail; the English catalogue string is identical, so the
		// German half of this mapping lives with the shared errors test.
		mockBooksUpdate.mockRejectedValue(new Error('Date cannot be in the future.'));

		render(BookDrawer, { props: { book: mockBook, open: true } });
		await fireEvent.input(screen.getByLabelText(/Title/), { target: { value: 'Dated' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() => {
			expect(mockToastsAdd).toHaveBeenCalledWith('Date cannot be in the future.', 'error');
		});
	});

	it('falls back to the save-failed message for an array-shaped detail', async () => {
		// Pydantic validation errors carry an array `detail`; api.ts assigns it
		// verbatim, so Error.message is not a string.
		const err = new Error('HTTP 422');
		err.message = [{ loc: ['body', 'date_finished'], msg: 'invalid date' }] as unknown as string;
		mockBooksUpdate.mockRejectedValue(err);

		render(BookDrawer, { props: { book: mockBook, open: true } });
		await fireEvent.input(screen.getByLabelText(/Title/), { target: { value: 'Broken' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() => {
			expect(mockToastsAdd).toHaveBeenCalledWith('Save failed', 'error');
		});
	});

	it('closes drawer when cancel clicked', async () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		const cancelBtn = screen.getByRole('button', { name: 'Cancel' });
		await fireEvent.click(cancelBtn);
		expect(screen.queryByText('Test Book')).not.toBeInTheDocument();
	});

	it('closes on Escape', async () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(screen.queryByText('Test Book')).not.toBeInTheDocument();
	});

	it('does not close when backdrop is clicked', async () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		const panel = document.querySelector('.fixed.top-0.right-0.h-full.w-full.max-w-md');
		const backdrop = panel?.previousElementSibling;
		expect(backdrop).toBeTruthy();
		await fireEvent.click(backdrop as Element);
		expect(screen.getByText('Test Book')).toBeInTheDocument();
	});

	it('has close button', () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		// Close button uses aria-label="Close" with ✕ as text
		expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
	});

	it('shows date inputs', () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		expect(document.querySelector('input[name="date_started"]')).toBeInTheDocument();
		expect(document.querySelector('input[name="date_finished"]')).toBeInTheDocument();
	});

	it('has rating selector', () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		expect(screen.getByRole('slider')).toBeInTheDocument();
	});

	it('has cover picker', () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		expect(screen.getByText('Cover')).toBeInTheDocument();
	});

	it('has google covers link', () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		const link = screen.getByRole('link', { name: 'Google covers' });
		expect(link).toHaveAttribute('href', expect.stringContaining('google.com'));
	});

	it('has auto-search button disabled when no ISBN', () => {
		render(BookDrawer, { props: { book: { ...mockBook, isbn: '' }, open: true } });
		const autoSearchBtn = screen.getByRole('button', { name: 'Auto-search covers' });
		expect(autoSearchBtn).toBeDisabled();
	});

	it('has auto-search button enabled when ISBN present', () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });
		const autoSearchBtn = screen.getByRole('button', { name: 'Auto-search covers' });
		expect(autoSearchBtn).not.toBeDisabled();
	});

	it('blocks save and shows error when date_started is invalid', async () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });

		const day = screen.getByLabelText('Date started') as HTMLInputElement;
		await fireEvent.input(day, { target: { value: '31' } });
		await fireEvent.blur(day);

		const saveBtn = screen.getByRole('button', { name: 'Save' });
		await fireEvent.click(saveBtn);

		expect(mockBooksUpdate).not.toHaveBeenCalled();
		expect(mockTransitionStatus).not.toHaveBeenCalled();
		expect(mockToastsAdd).toHaveBeenCalledWith('Please enter a valid date.', 'error');
	});

	it('shows inline helper text when date_started is invalid', async () => {
		render(BookDrawer, { props: { book: mockBook, open: true } });

		const day = screen.getByLabelText('Date started') as HTMLInputElement;
		await fireEvent.input(day, { target: { value: '31' } });
		await fireEvent.blur(day);

		expect(screen.getByText('Please enter a valid date.')).toBeInTheDocument();
	});

	describe('metadata lookup', () => {
		function metadataCandidate() {
			return {
				title: 'Test Book',
				subtitle: null,
				author: 'Author Name',
				authors: ['Author Name'],
				isbn: '9781234567890',
				cover_url: 'https://covers.test/book.jpg',
				publisher: 'Found Press',
				published_year: 1998,
				page_count: 421,
				language: 'EN',
				tags: null,
				blurb: null,
				source: 'open_library'
			};
		}

		function streamWith(results: unknown[]) {
			return async function* () {
				yield { stage: 'complete', results };
			};
		}

		// A book with nothing known about its metadata. `page_count` is 0 rather
		// than null because that is what the API stores and the form shows for "not
		// known", which is also the state the panel is meant to offer to fill.
		const sparseBook = {
			...mockBook,
			publisher: null,
			published_year: null,
			page_count: 0,
			language: null,
			cover_url: null
		};

		it('disables the metadata action when the book has no ISBN', () => {
			render(BookDrawer, { props: { book: { ...mockBook, isbn: '' }, open: true } });
			expect(screen.getByRole('button', { name: 'Find missing metadata' })).toBeDisabled();
		});

		it('enables the metadata action when the book has an ISBN', () => {
			render(BookDrawer, { props: { book: mockBook, open: true } });
			expect(screen.getByRole('button', { name: 'Find missing metadata' })).toBeEnabled();
		});

		it('applies duplicate candidate authors as one chip and saves each author once', async () => {
			// The Open Library and Google Books mappers can hand back the same
			// author twice. Chip lists are keyed by name, so a duplicate would
			// break the drawer render; the applied list must already be deduped.
			mockSearchStream.mockImplementation(
				streamWith([
					metadataCandidate(),
					{ ...metadataCandidate(), authors: ['Frank Herbert', 'Frank Herbert'] }
				])
			);
			mockBooksUpdate.mockResolvedValue({ id: 1, title: 'Updated' });
			const onSave = vi.fn();
			render(BookDrawer, { props: { book: sparseBook, open: true, onSave } });

			await fireEvent.click(screen.getByRole('button', { name: 'Find missing metadata' }));
			await waitFor(() => expect(screen.getAllByRole('radio').length).toBeGreaterThan(0));
			// Choose the duplicate-author edition (the second listing).
			await fireEvent.click(screen.getAllByRole('radio')[1]);
			// The book already holds an author, so the authors row starts
			// offered unticked: tick it to make the apply carry the list.
			await fireEvent.click(screen.getByRole('checkbox', { name: /Author/ }));

			await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

			// The drawer survived the apply and shows exactly one author chip.
			expect(await screen.findByText('Frank Herbert')).toBeInTheDocument();
			await waitFor(() => {
				const authorInput = document.querySelector('input[name="author"]') as HTMLInputElement;
				expect(document.querySelectorAll('input[name="author"]')).toHaveLength(1);
				expect(authorInput).toBeTruthy();
			});
			// Chips are the spans wrapping the author text before the free-text
			// input in the same box: locate them structurally, via the input.
			const authorInput = document.querySelector('input[name="author"]') as HTMLInputElement;
			expect(authorInput).toBeTruthy();
			const chipTexts = Array.from(authorInput.parentElement?.querySelectorAll('span') ?? []).filter(
				(el) => el.textContent?.trim() === 'Frank Herbert'
			);
			expect(chipTexts).toHaveLength(1);

			await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
			await waitFor(() => {
				expect(mockBooksUpdate).toHaveBeenCalledWith(
					1,
					expect.objectContaining({ authors: ['Frank Herbert'] })
				);
			});
		});

		function gate<T>(value: T) {
			let resolve!: (value: T) => void;
			const promise = new Promise<T>((res) => {
				resolve = res;
			});
			return { promise, resolve };
		}

		function settle() {
			return new Promise((resolve) => setTimeout(resolve, 0));
		}

		it('keeps Save and Cancel idle while an apply is importing a cover', async () => {
			const loading = gate('/api/covers/applied.jpg');
			mockSearchStream.mockImplementation(streamWith([metadataCandidate()]));
			mockCoverImportFromUrl.mockImplementation(() => loading.promise);
			const onSave = vi.fn();
			render(BookDrawer, { props: { book: sparseBook, open: true, onSave } });

			await fireEvent.click(screen.getByRole('button', { name: 'Find missing metadata' }));
			await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
			await fireEvent.click(screen.getByRole('radio'));
			await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
			await waitFor(() => expect(mockCoverImportFromUrl).toHaveBeenCalledTimes(1));

			expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
			expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();

			// Escape must not cut a running apply short, either.
			await fireEvent.keyDown(window, { key: 'Escape' });
			expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

			// Implicit form submission, which is the path that never touches the
			// disabled Save button, is refused by the same guard.
			await fireEvent.submit(document.querySelector('form') as HTMLFormElement);
			expect(mockBooksUpdate).not.toHaveBeenCalled();

			// The cover controls stay out of the way, since cover_url belongs to the
			// apply that is still writing.
			expect(screen.getByRole('button', { name: 'Auto-search covers' })).toBeDisabled();
			expect(document.querySelector('input[name="cover-url"]')).toBeDisabled();
			expect(screen.getByRole('button', { name: /Drag & drop an image/ })).toHaveAttribute(
				'aria-disabled',
				'true'
			);

			loading.resolve('/api/covers/applied.jpg');
			await settle();
			await settle();

			expect(mockBooksUpdate).not.toHaveBeenCalled();
			expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
			expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
			expect(screen.getByRole('button', { name: 'Auto-search covers' })).toBeEnabled();
			expect(screen.getByRole('img', { name: 'Cover preview' })).toBeInTheDocument();

			await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
			await waitFor(() =>
				expect(mockBooksUpdate).toHaveBeenCalledWith(
					1,
					expect.objectContaining({ cover_url: '/api/covers/applied.jpg' })
				)
			);
		});

		it('refuses browser back while an apply is importing a cover', async () => {
			const loading = gate('/api/covers/applied.jpg');
			mockSearchStream.mockImplementation(streamWith([metadataCandidate()]));
			mockCoverImportFromUrl.mockImplementation(() => loading.promise);
			const push = vi.spyOn(history, 'pushState');
			const pushesAtOpen = push.mock.calls.length;
			render(BookDrawer, { props: { book: sparseBook, open: true, onSave: vi.fn() } });

			await fireEvent.click(screen.getByRole('button', { name: 'Find missing metadata' }));
			await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
			await fireEvent.click(screen.getByRole('radio'));
			await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
			await waitFor(() => expect(mockCoverImportFromUrl).toHaveBeenCalledTimes(1));

			// Opening the drawer pushed its single history guard entry.
			expect(push.mock.calls.length - pushesAtOpen).toBe(1);

			await fireEvent(window, new PopStateEvent('popstate'));

			// Back is refused while the apply writes, and the entry the press consumed
			// is replaced, so the next press closes the drawer rather than leaving the
			// page and throwing the form away.
			expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
			expect(push.mock.calls.length - pushesAtOpen).toBe(2);

			loading.resolve('/api/covers/applied.jpg');
			await settle();
			await settle();

			await fireEvent(window, new PopStateEvent('popstate'));
			await waitFor(() =>
				expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
			);
			push.mockRestore();
		});

		it('collapses the metadata panel before Escape closes the drawer', async () => {
			mockSearchStream.mockImplementation(streamWith([metadataCandidate()]));
			render(BookDrawer, { props: { book: sparseBook, open: true } });

			await fireEvent.click(screen.getByRole('button', { name: 'Find missing metadata' }));
			await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));

			await fireEvent.keyDown(window, { key: 'Escape' });
			expect(screen.queryByText('Suggested metadata')).not.toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

			await fireEvent.keyDown(window, { key: 'Escape' });
			await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument());
		});

		it('treats a stored page count of 0 as unknown and offers to fill it', async () => {
			mockSearchStream.mockImplementation(streamWith([metadataCandidate()]));
			render(BookDrawer, { props: { book: sparseBook, open: true } });

			// 0 is what the API stores and the form shows for "not known", so the
			// panel has to read it as empty rather than as a value to keep.
			const pages = () => document.querySelector('input[name="page_count"]') as HTMLInputElement;
			expect(pages().value).toBe('0');

			await fireEvent.click(screen.getByRole('button', { name: 'Find missing metadata' }));
			await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
			await fireEvent.click(screen.getByRole('radio'));

			expect(screen.getByRole('checkbox', { name: /Pages/ })).toBeChecked();

			await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));
			await waitFor(() => expect(pages().value).toBe('421'));
		});

		it('fills the form from a chosen edition and only saves on Save', async () => {
			mockSearchStream.mockImplementation(streamWith([metadataCandidate()]));
			const onSave = vi.fn();
			render(BookDrawer, { props: { book: sparseBook, open: true, onSave } });

			await fireEvent.click(screen.getByRole('button', { name: 'Find missing metadata' }));
			await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
			await fireEvent.click(screen.getByRole('radio'));
			await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

			await waitFor(() => expect(mockCoverImportFromUrl).toHaveBeenCalledWith('https://covers.test/book.jpg'));
			expect(mockBooksUpdate).not.toHaveBeenCalled();

			const value = (name: string) =>
				(document.querySelector(`input[name="${name}"]`) as HTMLInputElement | null)?.value;
			expect(value('publisher')).toBe('Found Press');
			expect(value('published_year')).toBe('1998');
			expect(value('page_count')).toBe('421');
			expect(value('language')).toBe('EN');

			await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

			await waitFor(() =>
				expect(mockBooksUpdate).toHaveBeenCalledWith(
					1,
					expect.objectContaining({
						publisher: 'Found Press',
						published_year: 1998,
						page_count: 421,
						language: 'EN',
						cover_url: '/api/covers/applied.jpg'
					})
				)
			);
		});

		it('leaves fields the user unticked untouched', async () => {
			mockSearchStream.mockImplementation(streamWith([metadataCandidate()]));
			render(BookDrawer, { props: { book: sparseBook, open: true, onSave: vi.fn() } });

			await fireEvent.click(screen.getByRole('button', { name: 'Find missing metadata' }));
			await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
			await fireEvent.click(screen.getByRole('radio'));

			for (const name of [/Publisher/, /Year/, /Pages/, /Cover/]) {
				await fireEvent.click(screen.getByRole('checkbox', { name }));
			}
			await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

			await waitFor(() => expect(screen.getByText(/Metadata applied/)).toBeInTheDocument());
			expect(mockCoverImportFromUrl).not.toHaveBeenCalled();

			const value = (name: string) =>
				(document.querySelector(`input[name="${name}"]`) as HTMLInputElement | null)?.value;
			expect(value('publisher')).toBe('');
			expect(value('language')).toBe('EN');
		});

		it('fills series and volume from a candidate that carries them and saves both', async () => {
			// No source mapper fills a candidate series or volume yet, so the
			// values arrive by fixture: this pins the whole drawer half of the
			// wiring, the two props into the panel and the two patch members
			// back into the form and the save payload.
			mockSearchStream.mockImplementation(
				streamWith([
					{
						...metadataCandidate(),
						cover_url: null,
						series: 'Discworld',
						volume_number: 8
					}
				])
			);
			mockBooksUpdate.mockResolvedValue({ id: 1, title: 'Updated' });
			const onSave = vi.fn();
			render(BookDrawer, { props: { book: sparseBook, open: true, onSave } });

			await fireEvent.click(screen.getByRole('button', { name: 'Find missing metadata' }));
			await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
			await fireEvent.click(screen.getByRole('radio'));

			// The book holds neither value, so both offered rows start ticked.
			expect(screen.getByRole('checkbox', { name: /Series/ })).toBeChecked();
			expect(screen.getByRole('checkbox', { name: /Volume/ })).toBeChecked();

			await fireEvent.click(screen.getByRole('button', { name: 'Apply selected fields' }));

			const value = (name: string) =>
				(document.querySelector(`input[name="${name}"]`) as HTMLInputElement | null)?.value;
			await waitFor(() => expect(value('series')).toBe('Discworld'));
			expect(value('volume_number')).toBe('8');

			await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
			await waitFor(() =>
				expect(mockBooksUpdate).toHaveBeenCalledWith(
					1,
					expect.objectContaining({ series: 'Discworld', volume_number: 8 })
				)
			);
		});

		it('offers no series and volume row for a book that already holds both', async () => {
			// The drawer has to hand its own values to the panel, or the panel
			// compares against nothing and offers to overwrite them.
			mockSearchStream.mockImplementation(
				streamWith([{ ...metadataCandidate(), cover_url: null, series: 'Discworld', volume_number: 8 }])
			);
			render(BookDrawer, {
				props: { book: { ...sparseBook, series: 'Discworld', volume_number: 8 }, open: true }
			});

			await fireEvent.click(screen.getByRole('button', { name: 'Find missing metadata' }));
			await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1));
			await fireEvent.click(screen.getByRole('radio'));

			expect(screen.queryByRole('checkbox', { name: /Series/ })).not.toBeInTheDocument();
			expect(screen.queryByRole('checkbox', { name: /Volume/ })).not.toBeInTheDocument();
		});
	});

	describe('series and volume number', () => {
		const value = (name: string) =>
			(document.querySelector(`input[name="${name}"]`) as HTMLInputElement | null)?.value;

		it('sends the filled series and volume pair in the update payload', async () => {
			mockBooksUpdate.mockResolvedValue(mockBook);
			render(BookDrawer, { props: { book: mockBook, open: true, onSave: vi.fn() } });

			await fireEvent.input(screen.getByLabelText(/^Series$/), { target: { value: 'Discworld' } });
			await fireEvent.input(screen.getByLabelText(/^Volume$/), { target: { value: '8' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

			await waitFor(() =>
				expect(mockBooksUpdate).toHaveBeenCalledWith(
					1,
					expect.objectContaining({ series: 'Discworld', volume_number: 8 })
				)
			);
		});

		it('preloads the stored series and volume when the drawer opens', () => {
			render(BookDrawer, {
				props: { book: { ...mockBook, series: 'Discworld', volume_number: 8 }, open: true }
			});
			expect(value('series')).toBe('Discworld');
			expect(value('volume_number')).toBe('8');
		});

		it('sends null for both when the user clears the series and volume inputs', async () => {
			mockBooksUpdate.mockResolvedValue(mockBook);
			render(BookDrawer, {
				props: { book: { ...mockBook, series: 'Discworld', volume_number: 8 }, open: true, onSave: vi.fn() }
			});
			expect(value('series')).toBe('Discworld');
			expect(value('volume_number')).toBe('8');

			await fireEvent.input(screen.getByLabelText(/^Series$/), { target: { value: '' } });
			await fireEvent.input(screen.getByLabelText(/^Volume$/), { target: { value: '' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

			await waitFor(() =>
				expect(mockBooksUpdate).toHaveBeenCalledWith(
					1,
					expect.objectContaining({ series: null, volume_number: null })
				)
			);
		});

		it('sends null when the user clears the volume input', async () => {
			mockBooksUpdate.mockResolvedValue(mockBook);
			render(BookDrawer, {
				props: { book: { ...mockBook, series: 'Discworld', volume_number: 8 }, open: true, onSave: vi.fn() }
			});

			// Clear only the volume; the series keeps its value.
			await fireEvent.input(screen.getByLabelText(/^Volume$/), { target: { value: '' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

			await waitFor(() => expect(mockBooksUpdate).toHaveBeenCalled());
			const payload = mockBooksUpdate.mock.calls[0][1] as Record<string, unknown>;
			expect(payload.volume_number).toBeNull();
			expect(payload.series).toBe('Discworld');
		});

		it('sends volume_number 0 when the user types 0 into the volume input', async () => {
			mockBooksUpdate.mockResolvedValue(mockBook);
			render(BookDrawer, {
				props: { book: { ...mockBook, series: 'Discworld', volume_number: 8 }, open: true, onSave: vi.fn() }
			});

			await fireEvent.input(screen.getByLabelText(/^Volume$/), { target: { value: '0' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

			await waitFor(() => expect(mockBooksUpdate).toHaveBeenCalled());
			const payload = mockBooksUpdate.mock.calls[0][1] as Record<string, unknown>;
			expect(payload.volume_number).toBe(0);
		});

		it('keeps a stored volume_number of 0 when saving after editing only the publisher', async () => {
			mockBooksUpdate.mockResolvedValue(mockBook);
			render(BookDrawer, {
				props: { book: { ...mockBook, volume_number: 0 }, open: true, onSave: vi.fn() }
			});
			expect(value('volume_number')).toBe('0');

			const publisherInput = document.querySelector('input[name="publisher"]') as HTMLInputElement;
			await fireEvent.input(publisherInput, { target: { value: 'New Publisher' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

			await waitFor(() => expect(mockBooksUpdate).toHaveBeenCalled());
			const payload = mockBooksUpdate.mock.calls[0][1] as Record<string, unknown>;
			expect(payload.volume_number).toBe(0);
		});

		it('caps the series input at the server limit of 255 characters', () => {
			render(BookDrawer, { props: { book: mockBook, open: true } });
			const seriesInput = screen.getByLabelText(/^Series$/) as HTMLInputElement;
			expect(seriesInput.maxLength).toBe(255);
		});

		it('gives the volume input a minimum of zero', () => {
			render(BookDrawer, { props: { book: mockBook, open: true } });
			const volumeInput = screen.getByLabelText(/^Volume$/) as HTMLInputElement;
			expect(volumeInput.min).toBe('0');
		});

		it('refuses to save a negative volume number and leaves the typed value visible', async () => {
			mockBooksUpdate.mockResolvedValue(mockBook);
			render(BookDrawer, {
				props: { book: { ...mockBook, series: 'Discworld', volume_number: 8 }, open: true, onSave: vi.fn() }
			});
			const volumeInput = screen.getByLabelText(/^Volume$/) as HTMLInputElement;

			await fireEvent.input(volumeInput, { target: { value: '-1' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

			// jsdom enforces the range: the form never submits, so no update call.
			await waitFor(() => expect(volumeInput.validity.rangeUnderflow).toBe(true));
			expect(mockBooksUpdate).not.toHaveBeenCalled();
			// No clamping: the rejected value is still on screen for the user to fix.
			expect(value('volume_number')).toBe('-1');
		});

		it('still saves a volume number of zero', async () => {
			mockBooksUpdate.mockResolvedValue(mockBook);
			render(BookDrawer, { props: { book: mockBook, open: true, onSave: vi.fn() } });

			await fireEvent.input(screen.getByLabelText(/^Volume$/), { target: { value: '0' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

			await waitFor(() => expect(mockBooksUpdate).toHaveBeenCalled());
			const payload = mockBooksUpdate.mock.calls[0][1] as Record<string, unknown>;
			expect(payload.volume_number).toBe(0);
		});

		it('places series and volume in the existing metadata grid without adding a second grid', () => {
			render(BookDrawer, { props: { book: mockBook, open: true } });
			const grid = (document.querySelector('input[name="publisher"]') as HTMLElement)
				.closest('div.grid')!;
			for (const name of ['series', 'volume_number', 'published_year', 'page_count', 'language']) {
				expect(grid.querySelector(`input[name="${name}"]`)).not.toBeNull();
			}
			// The slim-dialog rule: the form stays one metadata grid, not two.
			expect(document.querySelectorAll('form div.grid')).toHaveLength(1);
			// The grid holds exactly the six expected cells, in this order.
			const cellInputs = Array.from(grid.children).map(
				(cell) => (cell.querySelector('input[name]') as HTMLInputElement | null)?.name ?? null
			);
			expect(cellInputs).toEqual([
				'publisher',
				'published_year',
				'series',
				'volume_number',
				'page_count',
				'language'
			]);
		});
	});
});
