import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import { writable } from 'svelte/store';
import AddBookModal from './AddBookModal.svelte';
import type { BookImportCandidate, SearchStage } from '#lib/types.js';

// Mock api
const mockBooksCreate = vi.fn();
const mockBooksList = vi.fn(async (): Promise<{ books: unknown[]; total: number }> => ({ books: [], total: 0 }));
const mockSearchStream = vi.fn();
const mockImportBook = vi.fn();

vi.mock('#lib/api.js', () => ({
	api: {
		books: {
			create: (...args: unknown[]) => mockBooksCreate(...args),
			list: () => mockBooksList()
		},
		import: {
			searchStream: (...args: unknown[]) => mockSearchStream(...args),
			importBook: (...args: unknown[]) => mockImportBook(...args)
		}
	}
}));

// Mock toasts
const mockToastsAdd = vi.fn();

vi.mock('#lib/toasts.js', () => ({
	toasts: {
		add: (...args: unknown[]) => mockToastsAdd(...args),
		remove: vi.fn(),
		subscribe: writable([]).subscribe
	}
}));

// Mock html5-qrcode subpath imports for BarcodeScanner
vi.mock('html5-qrcode/esm/core', () => {
	const BaseLoggger = class {
		log() {} warn() {} logError() {} logErrors() {}
	};
	return {
		Html5QrcodeSupportedFormats: {
			EAN_13: 9, EAN_8: 10, UPC_A: 14, UPC_E: 15, CODE_128: 5, QR_CODE: 0
		},
		BaseLoggger
	};
});

vi.mock('html5-qrcode/esm/code-decoder', () => {
	const Html5QrcodeShim = class {
		decodeAsync: () => Promise<{ text: string }>;
		constructor() {
			this.decodeAsync = function () { return Promise.resolve({ text: '' }); };
		}
	};
	return { Html5QrcodeShim };
});

describe('AddBookModal', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		cleanup();
	});

	it('does not render when open is false', () => {
		render(AddBookModal, { props: { open: false } });
		expect(screen.queryByRole('heading', { name: 'Add Book' })).not.toBeInTheDocument();
	});

	it('renders when open is true', () => {
		render(AddBookModal, { props: { open: true } });
		expect(screen.getByRole('heading', { name: 'Add Book' })).toBeInTheDocument();
	});

	it('shows correct title', () => {
		render(AddBookModal, { props: { open: true } });
		expect(screen.getByRole('heading', { name: 'Add Book' })).toBeInTheDocument();
	});

	it('has manual and import tabs', () => {
		render(AddBookModal, { props: { open: true } });
		expect(screen.getByRole('tab', { name: 'Manual' })).toBeInTheDocument();
		expect(screen.getByRole('tab', { name: 'Search & Import' })).toBeInTheDocument();
	});

	it('defaults to manual tab', () => {
		render(AddBookModal, { props: { open: true } });
		const manualTab = screen.getByRole('tab', { name: 'Manual' });
		expect(manualTab).toHaveClass('tab-active');
	});

	it('switches to import tab when clicked', async () => {
		render(AddBookModal, { props: { open: true } });
		const importTab = screen.getByRole('tab', { name: 'Search & Import' });
		await fireEvent.click(importTab);
		expect(importTab).toHaveClass('tab-active');
	});

	it('can open multiple independent search panels', async () => {
		render(AddBookModal, { props: { open: true } });
		await fireEvent.click(screen.getByRole('tab', { name: 'Search & Import' }));
		await fireEvent.click(screen.getByRole('button', { name: 'New parallel search' }));

		expect(screen.getAllByPlaceholderText(/Search by title or author/)).toHaveLength(2);
		expect(screen.getByRole('heading', { name: 'Search 1' })).toBeInTheDocument();
		expect(screen.getByRole('heading', { name: 'Search 2' })).toBeInTheDocument();
		expect(screen.getAllByRole('heading', { name: /Search [12]/ }).map((heading) => heading.textContent)).toEqual([
			'Search 2',
			'Search 1'
		]);
		await waitFor(() => expect(document.activeElement).toBe(screen.getAllByPlaceholderText(/Search by title or author/)[0]));
	});

	it('starts searches in separate panels without waiting for each other', async () => {
		mockSearchStream.mockImplementation(async function* (query: string) {
			yield { stage: 'complete', results: [] } as SearchStage;
		});
		render(AddBookModal, { props: { open: true } });
		await fireEvent.click(screen.getByRole('tab', { name: 'Search & Import' }));
		await fireEvent.click(screen.getByRole('button', { name: 'New parallel search' }));

		const inputs = screen.getAllByPlaceholderText(/Search by title or author/);
		await fireEvent.input(inputs[0], { target: { value: 'Dune' } });
		await fireEvent.input(inputs[1], { target: { value: 'Foundation' } });
		const searchButtons = screen.getAllByRole('button', { name: 'Search' });
		await fireEvent.click(searchButtons[0]);
		await fireEvent.click(searchButtons[1]);

		await waitFor(() => expect(mockSearchStream).toHaveBeenCalledTimes(2));
		expect(mockSearchStream.mock.calls.map((call) => call[0])).toEqual(['Dune', 'Foundation']);
	});

	it('closes modal when close button clicked', async () => {
		render(AddBookModal, { props: { open: true } });
		const closeBtn = screen.getByRole('button', { name: /close/i });
		await fireEvent.click(closeBtn);
		expect(screen.queryByRole('heading', { name: 'Add Book' })).not.toBeInTheDocument();
	});

	it('renders form fields on manual tab', () => {
		render(AddBookModal, { props: { open: true } });
		expect(screen.getByLabelText(/Title/)).toBeInTheDocument();
		expect(screen.getByLabelText(/Subtitle/)).toBeInTheDocument();
		expect(screen.getByText(/Author/)).toBeInTheDocument();
		expect(screen.getByRole('textbox', { name: 'ISBN' })).toBeInTheDocument();
		expect(screen.getByText(/Publisher/)).toBeInTheDocument();
		expect(screen.getByLabelText(/Year/)).toBeInTheDocument();
		expect(screen.getByLabelText(/Pages/)).toBeInTheDocument();
		expect(screen.getByLabelText(/Language/)).toBeInTheDocument();
		expect(screen.getByLabelText(/Rating/)).toBeInTheDocument();
		expect(screen.getByLabelText(/Status/)).toBeInTheDocument();
		expect(screen.getByLabelText(/Notes/)).toBeInTheDocument();
		expect(screen.getByLabelText(/Description/)).toBeInTheDocument();
	});

	it('keeps the manual form a flat ordered field list with series and volume in place', () => {
		// The slim-form rule made testable. This dialog is one flat list of
		// labelled fields and no sections, and the way it grows is someone
		// adding a labelled block of their own. Pinning the whole field set in
		// document order catches both ways it can drift: a reorder changes the
		// list, and so does an added section. Labels come from the
		// .label-text span every field here uses, with the required marker
		// stripped; the controls are pinned by tag and name as well, so an
		// unlabelled extra input cannot slip in between the labels. The lists
		// are those of a freshly opened dialog with no cover chosen: the one
		// conditional field block is the cover picker, which swaps its file
		// input for a preview once a cover is set, and this test never sets one.
		render(AddBookModal, { props: { open: true } });
		const form = document.querySelector('form') as HTMLElement;

		const labelOrder = Array.from(form.querySelectorAll('span.label-text')).map(
			(el) => (el.textContent ?? '').replace(/\s+/g, ' ').replace(/\s*\*\s*$/, '').trim()
		);
		expect(labelOrder).toStrictEqual([
			'Title',
			'Subtitle',
			'Author(s)',
			'ISBN',
			'Publisher',
			'Year',
			'Series',
			'Volume',
			'Pages',
			'Language',
			'Rating',
			'Tags',
			'Status',
			'Medium',
			'Possession',
			'Notes',
			'Description',
			'Cover'
		]);

		const controlOrder = Array.from(form.querySelectorAll('input, select, textarea')).map(
			(el) => `${el.tagName.toLowerCase()}:${(el as HTMLInputElement).getAttribute('name')}`
		);
		expect(controlOrder).toStrictEqual([
			'input:title',
			'input:subtitle',
			'input:author',
			'input:isbn',
			'input:publisher',
			'input:published_year',
			'input:series',
			'input:volume_number',
			'input:page_count',
			'input:language',
			'input:tags',
			'select:status',
			'select:medium',
			'select:acquisition_status',
			'textarea:notes',
			'textarea:blurb',
			'input:cover-file',
			'input:cover-url'
		]);

		// The only heading in the dialog is its title, in the modal header
		// outside the form, so the form itself must hold none.
		expect(form.querySelectorAll('h1, h2, h3, h4, h5, h6')).toHaveLength(0);
	});

	it('has status options in dropdown', () => {
		render(AddBookModal, { props: { open: true } });
		const select = screen.getByLabelText(/Status/);
		expect(select).toBeInTheDocument();
	});

	function fillAuthorAndPages(value: string) {
		const authorInput = screen.getByLabelText(/Author/);
		fireEvent.input(authorInput, { target: { value } });
		fireEvent.keyDown(authorInput, { key: 'Enter' });
		const pagesInput = screen.getByLabelText(/Pages/);
		fireEvent.input(pagesInput, { target: { value: '412' } });
		fireEvent.change(screen.getByRole('combobox', { name: /Possession/ }), { target: { value: 'owned' } });
	}

	it('submits form and calls api.books.create', async () => {
		mockBooksCreate.mockResolvedValue({ id: 1, title: 'Test Book' });
		const onAdded = vi.fn();

		render(AddBookModal, { props: { open: true, onAdded } });

		const titleInput = screen.getByLabelText(/Title/);
		await fireEvent.input(titleInput, { target: { value: 'Test Book' } });
		fillAuthorAndPages('Frank Herbert');

		const submitBtn = screen.getByRole('button', { name: 'Add Book' });
		await fireEvent.click(submitBtn);

		await waitFor(() => {
			expect(mockBooksCreate).toHaveBeenCalledWith(
				expect.objectContaining({
					title: 'Test Book',
					authors: ['Frank Herbert'],
					page_count: 412,
					reading_status: 'want_to_read'
				})
			);
		});
	});

	it('calls onAdded and closes modal on successful submit', async () => {
		const book = { id: 1, title: 'Test Book' };
		mockBooksCreate.mockResolvedValue(book);
		const onAdded = vi.fn();

		render(AddBookModal, { props: { open: true, onAdded } });

		const titleInput = screen.getByLabelText(/Title/);
		await fireEvent.input(titleInput, { target: { value: 'Test Book' } });
		fillAuthorAndPages('Frank Herbert');

		const submitBtn = screen.getByRole('button', { name: 'Add Book' });
		await fireEvent.click(submitBtn);

		await waitFor(() => {
			expect(onAdded).toHaveBeenCalledWith(book);
		});
		expect(screen.queryByRole('heading', { name: 'Add Book' })).not.toBeInTheDocument();
	});

	it('shows error toast when api.books.create fails', async () => {
		mockBooksCreate.mockRejectedValue(new Error('Network error'));

		render(AddBookModal, { props: { open: true } });

		const titleInput = screen.getByLabelText(/Title/);
		await fireEvent.input(titleInput, { target: { value: 'Test Book' } });
		fillAuthorAndPages('Frank Herbert');

		const submitBtn = screen.getByRole('button', { name: 'Add Book' });
		await fireEvent.click(submitBtn);

		await waitFor(() => {
			expect(mockToastsAdd).toHaveBeenCalledWith('Network error', 'error');
		});
	});

	it('shows specific error toast for duplicate ISBN', async () => {
		// The real backend detail (app/routers/_integrity.py); api.ts copies it
		// into Error.message verbatim, so the mock must carry that shape.
		mockBooksCreate.mockRejectedValue(new Error('This ISBN is already used by another book.'));

		render(AddBookModal, { props: { open: true } });

		const titleInput = screen.getByLabelText(/Title/);
		await fireEvent.input(titleInput, { target: { value: 'Test Book' } });
		fillAuthorAndPages('Frank Herbert');

		const submitBtn = screen.getByRole('button', { name: 'Add Book' });
		await fireEvent.click(submitBtn);

		await waitFor(() => {
			expect(mockToastsAdd).toHaveBeenCalledWith(
				'This ISBN is already used by another book.',
				'error'
			);
		});
	});

	it('does not submit when title is empty', async () => {
		render(AddBookModal, { props: { open: true } });

		const submitBtn = screen.getByRole('button', { name: 'Add Book' });
		await fireEvent.click(submitBtn);

		expect(mockBooksCreate).not.toHaveBeenCalled();
	});

	it('submits with the preselected Owned possession when the user never touches it', async () => {
		// Replaces the old "does not submit when availability is not selected":
		// with the remembered-defaults feature a fresh dialog always carries a
		// possession (owned, or the last choice), so that scenario is gone.
		mockBooksCreate.mockResolvedValue({ id: 1, title: 'Test Book' });
		render(AddBookModal, { props: { open: true } });

		const titleInput = screen.getByLabelText(/Title/);
		await fireEvent.input(titleInput, { target: { value: 'Test Book' } });
		const authorInput = screen.getByLabelText(/Author/);
		await fireEvent.input(authorInput, { target: { value: 'Author' } });
		await fireEvent.keyDown(authorInput, { key: 'Enter' });
		const pagesInput = screen.getByLabelText(/Pages/);
		await fireEvent.input(pagesInput, { target: { value: '412' } });

		const submitBtn = screen.getByRole('button', { name: 'Add Book' });
		await fireEvent.click(submitBtn);

		await waitFor(() => {
			expect(mockBooksCreate).toHaveBeenCalledWith(
				expect.objectContaining({ acquisition_status: 'owned' })
			);
		});
	});

	describe('remembered defaults', () => {
		// Literal key names on purpose: the stored contract is part of the
		// observable behaviour and must not drift with the constant.
		const ACQ_KEY = 'librislog_addbook_acquisition_status';
		const MED_KEY = 'librislog_addbook_medium';

		beforeEach(() => {
			localStorage.clear();
		});

		function possessionSelect(): HTMLSelectElement {
			return screen.getByRole('combobox', { name: /Possession/ }) as HTMLSelectElement;
		}

		function mediumSelect(): HTMLSelectElement {
			return screen.getByLabelText(/Medium/) as HTMLSelectElement;
		}

		function basketCandidate(id: number, title: string): BookImportCandidate {
			return {
				title,
				subtitle: null,
				author: 'Iain M. Banks',
				authors: ['Iain M. Banks'],
				isbn: `978000000000${id}`,
				cover_url: null,
				publisher: null,
				published_year: null,
				page_count: null,
				language: null,
				tags: null,
				blurb: null,
				source: 'open_library'
			};
		}

		it('preselects Owned for possession and leaves the medium unselected when nothing is stored', () => {
			render(AddBookModal, { props: { open: true } });

			expect(possessionSelect().value).toBe('owned');
			expect(mediumSelect().value).toBe('');
		});

		it('does not gate Add to Basket behind a possession choice on a fresh dialog', async () => {
			mockSearchStream.mockImplementation(async function* () {
				yield { stage: 'complete', results: [basketCandidate(1, 'Use The Life')] } as unknown as SearchStage;
			});
			render(AddBookModal, { props: { open: true } });

			await fireEvent.click(screen.getByRole('tab', { name: 'Search & Import' }));
			const input = screen.getByPlaceholderText(/Search by title or author/);
			await fireEvent.input(input, { target: { value: 'Use the Life' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Search' }));
			await waitFor(() => {
				expect(screen.getByText('Use The Life')).toBeInTheDocument();
			});

			// The user has not touched the possession select; the remembered
			// preselection must already satisfy the guard, so the affordance
			// is enabled before any interaction.
			expect(screen.getByRole('button', { name: 'Add to Basket' })).toBeEnabled();
		});

		it('restores the stored possession and medium pair when the dialog opens', () => {
			localStorage.setItem(ACQ_KEY, 'borrowed');
			localStorage.setItem(MED_KEY, 'Comic / Graphic Novel');

			render(AddBookModal, { props: { open: true } });

			expect(possessionSelect().value).toBe('borrowed');
			expect(mediumSelect().value).toBe('Comic / Graphic Novel');
		});

		it('a fresh untouched dialog stores nothing, even after it is opened and closed', async () => {
			// Persistence must record choices, not component mounts: the
			// library page and the layout both mount this component on every
			// page load, so a page view that never opened the dialog may not
			// leave any stored preference behind.
			render(AddBookModal, { props: { open: true } });
			expect(localStorage.getItem(ACQ_KEY)).toBeNull();
			expect(localStorage.getItem(MED_KEY)).toBeNull();

			await fireEvent.click(screen.getByRole('button', { name: /close/i }));

			expect(localStorage.getItem(ACQ_KEY)).toBeNull();
			expect(localStorage.getItem(MED_KEY)).toBeNull();
		});

		it('choosing a possession and a medium stores both before anything is submitted', async () => {
			render(AddBookModal, { props: { open: true } });

			await fireEvent.change(possessionSelect(), { target: { value: 'borrowed' } });
			await fireEvent.change(mediumSelect(), { target: { value: 'Audiobook' } });

			// An abandoned dialog still informs the next one: both values are
			// stored at selection time, with no import or add involved.
			expect(localStorage.getItem(ACQ_KEY)).toBe('borrowed');
			expect(localStorage.getItem(MED_KEY)).toBe('Audiobook');

			// The next open (modelled by a fresh mount; the library page keeps
			// the component mounted and only toggles `open`) preselects both.
			cleanup();
			render(AddBookModal, { props: { open: true } });
			expect(possessionSelect().value).toBe('borrowed');
			expect(mediumSelect().value).toBe('Audiobook');
		});

		it('a deliberately cleared medium is remembered as no medium for the next open', async () => {
			render(AddBookModal, { props: { open: true } });

			await fireEvent.change(mediumSelect(), { target: { value: 'Audiobook' } });
			expect(localStorage.getItem(MED_KEY)).toBe('Audiobook');

			// Picking the empty Medium option is a selection too, so it must
			// erase the remembered medium instead of keeping it alive.
			await fireEvent.change(mediumSelect(), { target: { value: '' } });
			expect(localStorage.getItem(MED_KEY)).toBe('');

			cleanup();
			render(AddBookModal, { props: { open: true } });
			expect(mediumSelect().value).toBe('');
		});

		it('Clear Form restores the remembered possession and medium instead of blanking them', async () => {
			localStorage.setItem(ACQ_KEY, 'borrowed');
			localStorage.setItem(MED_KEY, 'Audiobook');

			render(AddBookModal, { props: { open: true } });
			expect(possessionSelect().value).toBe('borrowed');
			expect(mediumSelect().value).toBe('Audiobook');

			await fireEvent.input(screen.getByLabelText(/Title/), { target: { value: 'Scratch Title' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Clear Form' }));

			// The text fields are wiped; the remembered possession and medium
			// are restored, exactly what a fresh dialog open shows.
			expect(screen.getByLabelText(/Title/)).toHaveValue('');
			expect(possessionSelect().value).toBe('borrowed');
			expect(mediumSelect().value).toBe('Audiobook');
		});
	});

	it('submits acquisition_status in payload', async () => {
		mockBooksCreate.mockResolvedValue({ id: 1, title: 'Test Book' });
		render(AddBookModal, { props: { open: true } });

		const titleInput = screen.getByLabelText(/Title/);
		await fireEvent.input(titleInput, { target: { value: 'Test Book' } });
		fillAuthorAndPages('Frank Herbert');

		const submitBtn = screen.getByRole('button', { name: 'Add Book' });
		await fireEvent.click(submitBtn);

		await waitFor(() => {
			expect(mockBooksCreate).toHaveBeenCalledWith(
				expect.objectContaining({ acquisition_status: 'owned' })
			);
		});
	});

	it('submits a decimal rating set by keyboard on the star slider', async () => {
		mockBooksCreate.mockResolvedValue({ id: 3, title: 'Decimal Book' });
		render(AddBookModal, { props: { open: true } });

		const titleInput = screen.getByLabelText(/Title/);
		await fireEvent.input(titleInput, { target: { value: 'Decimal Book' } });
		fillAuthorAndPages('Frank Herbert');

		const slider = screen.getByRole('slider');
		await fireEvent.keyDown(slider, { key: 'Home' });
		await fireEvent.keyDown(slider, { key: 'ArrowRight' });
		await fireEvent.keyDown(slider, { key: 'ArrowRight' });
		await fireEvent.keyDown(slider, { key: 'ArrowRight' });

		await fireEvent.click(screen.getByRole('button', { name: 'Add Book' }));
		await waitFor(() => {
			expect(mockBooksCreate).toHaveBeenCalledWith(
				expect.objectContaining({ rating: 1.3 })
			);
		});
	});

	it('does not clear the rating when the Rating label text is clicked', async () => {
		render(AddBookModal, { props: { open: true } });
		const slider = screen.getByRole('slider', { name: 'Rating' });
		await fireEvent.keyDown(slider, { key: 'Home' });
		expect(slider).toHaveAttribute('aria-valuenow', '1');

		// The label text must not forward the click to the widget's clear
		// button (the reason the wrapper is a div, not a label).
		await fireEvent.click(screen.getByText('Rating'));
		expect(slider).toHaveAttribute('aria-valuenow', '1');
		expect(screen.getByLabelText('Clear rating')).toBeInTheDocument();
	});

	it('offers the not_owned_anymore possession option', () => {
		// happy-dom cannot drive bind:value to a non-first option; submitting a
		// selected not_owned_anymore value is covered by Playwright test 3.5 in
		// e2e/specs/03-library-browsing.spec.ts.
		render(AddBookModal, { props: { open: true } });

		const possessionSelect = screen.getByRole('combobox', { name: /Possession/ }) as HTMLSelectElement;
		expect(possessionSelect.querySelector('option[value="not_owned_anymore"]')).not.toBeNull();
	});

	it('sets default status from prop', () => {
		render(AddBookModal, {
			props: { open: true, defaultStatus: 'currently_reading' }
		});

		const select = screen.getByLabelText(/Status/) as HTMLSelectElement;
		expect(select.value).toBe('currently_reading');
	});

	it('reset button clears form fields', async () => {
		render(AddBookModal, { props: { open: true } });

		const titleInput = screen.getByLabelText(/Title/);
		await fireEvent.input(titleInput, { target: { value: 'Some Title' } });

		const resetBtn = screen.getByRole('button', { name: 'Clear Form' });
		await fireEvent.click(resetBtn);

		expect(titleInput).toHaveValue('');
	});

	describe('series and volume number', () => {
		const value = (name: string) =>
			(document.querySelector(`input[name="${name}"]`) as HTMLInputElement | null)?.value;

		// Shared helper: the three guards a manual add has to clear before
		// submitManual sends anything (title, authors, page_count).
		async function fillRequired() {
			await fireEvent.input(screen.getByLabelText(/Title/), { target: { value: 'A Wizard of Earthsea' } });
			fillAuthorAndPages('Ursula K. Le Guin');
		}

		it('sends the filled series and volume pair in the create payload', async () => {
			mockBooksCreate.mockResolvedValue({ id: 1, title: 'A Wizard of Earthsea' });
			render(AddBookModal, { props: { open: true } });

			await fillRequired();
			await fireEvent.input(screen.getByLabelText(/^Series$/), { target: { value: 'Earthsea' } });
			await fireEvent.input(screen.getByLabelText(/^Volume$/), { target: { value: '1' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Add Book' }));

			await waitFor(() =>
				expect(mockBooksCreate).toHaveBeenCalledWith(
					expect.objectContaining({ series: 'Earthsea', volume_number: 1 })
				)
			);
		});

		it('sends null for both when the inputs are left empty', async () => {
			// The component's convention for an empty optional field is an
			// explicit null in the payload, the same as subtitle, publisher and
			// language above, never an omitted key.
			mockBooksCreate.mockResolvedValue({ id: 1, title: 'A Wizard of Earthsea' });
			render(AddBookModal, { props: { open: true } });

			await fillRequired();
			await fireEvent.click(screen.getByRole('button', { name: 'Add Book' }));

			await waitFor(() => expect(mockBooksCreate).toHaveBeenCalled());
			const payload = mockBooksCreate.mock.calls[0][0] as Record<string, unknown>;
			expect('series' in payload).toBe(true);
			expect('volume_number' in payload).toBe(true);
			expect(payload.series).toBeNull();
			expect(payload.volume_number).toBeNull();
		});

		it('sends volume_number 0 when the user types 0 into the volume input', async () => {
			// Zero is a legal stored volume, so the guard is emptiness, not
			// falsiness: a 0 must reach the payload as the number 0.
			mockBooksCreate.mockResolvedValue({ id: 1, title: 'A Wizard of Earthsea' });
			render(AddBookModal, { props: { open: true } });

			await fillRequired();
			await fireEvent.input(screen.getByLabelText(/^Series$/), { target: { value: 'Earthsea' } });
			await fireEvent.input(screen.getByLabelText(/^Volume$/), { target: { value: '0' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Add Book' }));

			await waitFor(() => expect(mockBooksCreate).toHaveBeenCalled());
			const payload = mockBooksCreate.mock.calls[0][0] as Record<string, unknown>;
			expect(payload.volume_number).toBe(0);
			expect(payload.series).toBe('Earthsea');
		});

		it('limits the series input to 255 characters and the volume input to zero or higher', () => {
			// Mirrors what the API accepts on create (max_length 255 on series)
			// and the owner rule that a volume is never negative, the same
			// bound the drawer's volume input carries.
			render(AddBookModal, { props: { open: true } });

			const seriesInput = document.querySelector('input[name="series"]') as HTMLInputElement | null;
			const volumeInput = document.querySelector('input[name="volume_number"]') as HTMLInputElement | null;
			expect(seriesInput).not.toBeNull();
			expect(volumeInput).not.toBeNull();
			expect(seriesInput?.getAttribute('maxlength')).toBe('255');
			expect(volumeInput?.getAttribute('min')).toBe('0');
		});

		it('Clear Form wipes the series and volume inputs', async () => {
			render(AddBookModal, { props: { open: true } });

			await fireEvent.input(screen.getByLabelText(/^Series$/), { target: { value: 'Earthsea' } });
			await fireEvent.input(screen.getByLabelText(/^Volume$/), { target: { value: '3' } });
			expect(value('series')).toBe('Earthsea');
			expect(value('volume_number')).toBe('3');

			await fireEvent.click(screen.getByRole('button', { name: 'Clear Form' }));

			expect(value('series')).toBe('');
			expect(value('volume_number')).toBe('');
		});
	});

	describe('basket', () => {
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
				cover_url: null,
				publisher: null,
				published_year: options.published_year ?? null,
				page_count: null,
				language: null,
				tags: null,
				blurb: null,
				source: options.source ?? 'open_library'
			};
		}

		async function searchAndAddToBasket(title: string, id: number, expectedCount: number) {
			const book = candidate(id, title);
			mockSearchStream.mockImplementation(async function* () {
				yield { stage: 'complete', results: [book] } as SearchStage;
			});
			const importTab = screen.getByRole('tab', { name: 'Search & Import' });
			await fireEvent.click(importTab);
			const input = screen.getByPlaceholderText(/Search by title or author/);
			await fireEvent.input(input, { target: { value: title } });
			await fireEvent.click(screen.getByRole('button', { name: 'Search' }));
			await waitFor(() => {
				expect(screen.getByText(title)).toBeInTheDocument();
			});
			const acquisitionSelect = screen.getByRole('combobox', { name: /Possession/i });
			// happy-dom does not implement :checked for <option>, so Svelte 5's
			// bind_select_value cannot react to fireEvent.change on selects here.
			// We still drive the acquisitionStatus wiring; the metadata override
			// is verified via Playwright E2E, not unit tests.
			await fireEvent.change(acquisitionSelect, { target: { value: 'owned' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Add to Basket' }));
			await waitFor(() => {
				expect(screen.getByRole('tab', { name: /Basket/ }).textContent).toContain(String(expectedCount));
			});
		}

		beforeEach(() => {
			vi.clearAllMocks();
			mockBooksList.mockResolvedValue({ books: [], total: 0 });
			mockImportBook.mockResolvedValue({ id: 1, title: 'Test' });
		});

		it('shows a Basket tab with the added item count', async () => {
			render(AddBookModal, { props: { open: true, defaultStatus: 'want_to_read' } });
			await searchAndAddToBasket('Dune', 1, 1);

			const basketTab = screen.getByRole('tab', { name: /Basket/ });
			expect(basketTab.textContent).toContain('1');
		});

		it('does not show a badge when the basket is empty', () => {
			render(AddBookModal, { props: { open: true } });
			const basketTab = screen.getByRole('tab', { name: /Basket/ });
			expect(basketTab.querySelector('.badge')).toBeNull();
		});

		it('switches to the Basket tab and lists basket items', async () => {
			render(AddBookModal, { props: { open: true } });
			await searchAndAddToBasket('Dune', 1, 1);

			const basketTab = screen.getByRole('tab', { name: /Basket/ });
			await fireEvent.click(basketTab);

			expect(screen.getByText('Dune')).toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Import Basket' })).toBeInTheDocument();
		});

		it('carries the advisory warning onto the basket row before Import Basket', async () => {
			// The Basket tab is where a soft-flagged book is actually committed, and
			// the search list is unmounted by then, so the warning must travel with
			// the BasketItem itself. Regression guard for issue #154 follow-up.
			mockBooksList.mockResolvedValue({
				books: [
					{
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
						reading_status: 'want_to_read',
						acquisition_status: 'owned',
						medium: null,
						date_added: '2024-01-01T00:00:00Z',
						date_started: null,
						date_finished: null
					}
				],
				total: 1
			});
			const tome = candidate(1, 'Dune', {
				isbn: '9780441019999',
				authors: ['Frank Herbert']
			});
			mockSearchStream.mockImplementation(async function* () {
				yield { stage: 'complete', results: [tome] } as SearchStage;
			});

			render(AddBookModal, { props: { open: true } });
			await fireEvent.click(screen.getByRole('tab', { name: 'Search & Import' }));
			const input = screen.getByPlaceholderText(/Search by title or author/);
			await fireEvent.input(input, { target: { value: 'Dune' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Search' }));
			await waitFor(() => {
				expect(screen.getByText('Possibly already imported')).toBeInTheDocument();
			});

			const acquisitionSelect = screen.getByRole('combobox', { name: /Possession/i });
			await fireEvent.change(acquisitionSelect, { target: { value: 'owned' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Add to Basket' }));
			await waitFor(() => {
				expect(screen.getByRole('tab', { name: /Basket/ }).textContent).toContain('1');
			});

			await fireEvent.click(screen.getByRole('tab', { name: /Basket/ }));

			// The warning is on the row, and Import Basket has not been pressed yet.
			expect(screen.getByText('Dune')).toBeInTheDocument();
			expect(screen.getByText('Possibly already imported')).toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Import Basket' })).toBeInTheDocument();
			expect(mockImportBook).not.toHaveBeenCalled();
		});

		it('removes an item from the basket', async () => {
			render(AddBookModal, { props: { open: true } });
			await searchAndAddToBasket('Dune', 1, 1);

			const basketTab = screen.getByRole('tab', { name: /Basket/ });
			await fireEvent.click(basketTab);

			const removeBtn = screen.getByRole('button', { name: /remove/i });
			await fireEvent.click(removeBtn);

			await waitFor(() => {
				expect(screen.getByRole('tab', { name: /Basket/ }).querySelector('.badge')).toBeNull();
			});
			expect(screen.queryByText('Dune')).not.toBeInTheDocument();
			expect(screen.getByText(/basket is empty/i)).toBeInTheDocument();
		});

		it('imports each basket item via api.import.importBook', async () => {
			const onAdded = vi.fn();
			render(AddBookModal, { props: { open: true, onAdded } });

			await searchAndAddToBasket('Dune', 1, 1);
			await searchAndAddToBasket('Dune Messiah', 2, 2);

			const basketTab = screen.getByRole('tab', { name: /Basket/ });
			await fireEvent.click(basketTab);
			await fireEvent.click(screen.getByRole('button', { name: 'Import Basket' }));

			await waitFor(() => {
				expect(mockImportBook).toHaveBeenCalledTimes(2);
			});
			const firstCall = mockImportBook.mock.calls[0];
			expect(firstCall[0]).toMatchObject({ title: 'Dune' });
			expect(firstCall[1]).toBe('want_to_read');
			expect(firstCall[2]).toBe('owned');

			await waitFor(() => {
				expect(onAdded).toHaveBeenCalledTimes(2);
			});
		});

		it('maps the rich import conflict sentence to the shared catalogue entry', async () => {
		// The import pre-check (app/routers/import_.py) embeds the ISBN and the
		// internal row id; both are dropped in favour of the shared sentence.
		// This drives the basket import path, where that sentence originates.
		mockImportBook.mockRejectedValue(
			new Error('A book with ISBN 9780441013593 already exists (id=42).')
		);

		const onAdded = vi.fn();
		render(AddBookModal, { props: { open: true, onAdded } });

		await searchAndAddToBasket('Dune', 1, 1);
		const basketTab = screen.getByRole('tab', { name: /Basket/ });
		await fireEvent.click(basketTab);
		await fireEvent.click(screen.getByRole('button', { name: 'Import Basket' }));

		await waitFor(() => {
			expect(mockToastsAdd).toHaveBeenCalledWith(
				'This ISBN is already used by another book.',
				'error'
			);
		});
	});

		it('keeps failed items in the basket on partial failure', async () => {
			mockImportBook
				.mockResolvedValueOnce({ id: 1, title: 'Dune' })
				.mockRejectedValueOnce(new Error('This ISBN is already used by another book.'));

			const onAdded = vi.fn();
			render(AddBookModal, { props: { open: true, onAdded } });

			await searchAndAddToBasket('Dune', 1, 1);
			await searchAndAddToBasket('Dune Messiah', 2, 2);

			const basketTab = screen.getByRole('tab', { name: /Basket/ });
			await fireEvent.click(basketTab);
			await fireEvent.click(screen.getByRole('button', { name: 'Import Basket' }));

			await waitFor(() => {
				expect(onAdded).toHaveBeenCalledTimes(1);
			});
			await waitFor(() => {
				expect(screen.getByText('Dune Messiah')).toBeInTheDocument();
			});
			expect(screen.queryByText('Dune')).not.toBeInTheDocument();
		});

		it('closes the dialog on full basket import success', async () => {
			const onAdded = vi.fn();
			render(AddBookModal, { props: { open: true, onAdded } });

			await searchAndAddToBasket('Dune', 1, 1);

			const basketTab = screen.getByRole('tab', { name: /Basket/ });
			await fireEvent.click(basketTab);
			await fireEvent.click(screen.getByRole('button', { name: 'Import Basket' }));

			await waitFor(() => {
				expect(onAdded).toHaveBeenCalledTimes(1);
			});
			await waitFor(() => {
				expect(screen.queryByRole('heading', { name: 'Add Book' })).not.toBeInTheDocument();
			});
		});
	});
});
