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

// One holder so a single test can hand the shim a barcode text to decode;
// every other test keeps the default empty text, which the scanner's
// normalizeIsbn drops, so the scanner never reports a detection.
const SCANNER_DECODE_TEXT = { value: '' };

vi.mock('html5-qrcode/esm/code-decoder', () => {
	const Html5QrcodeShim = class {
		decodeAsync: () => Promise<{ text: string }>;
		constructor() {
			this.decodeAsync = function () { return Promise.resolve({ text: '' }); };
			// The default stays the empty text (which normalizeIsbn drops, so
			// the scanner never reports a detection). One holder lets a test
			// hand the shim a barcode text without changing that default.
			const base = this.decodeAsync;
			this.decodeAsync = () =>
				SCANNER_DECODE_TEXT.value
					? Promise.resolve({ text: SCANNER_DECODE_TEXT.value })
					: base();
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

	// The dialog opens on the Search & Import tab (pinned by its own test
	// below), so every test that drives the manual form must select the
	// Manual tab first. One helper so the reason is stated once.
	async function selectManualTab() {
		await fireEvent.click(screen.getByRole('tab', { name: 'Manual' }));
	}

	it('opens on the Search & Import tab with the import panel and no manual form', () => {
		render(AddBookModal, { props: { open: true } });
		const importTab = screen.getByRole('tab', { name: 'Search & Import' });
		expect(importTab).toHaveClass('tab-active');
		expect(screen.getByRole('tab', { name: 'Manual' })).not.toHaveClass('tab-active');
		expect(screen.getByPlaceholderText(/Search by title or author/)).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'New parallel search' })).toBeInTheDocument();
		expect(screen.queryByLabelText(/Title/)).not.toBeInTheDocument();
		expect(document.querySelector('form')).toBeNull();
	});

	// With the dialog opening on Search & Import, clicking that tab from
	// its own tab proves nothing; the click that matters from the open
	// state is Manual. The manual-to-import direction is exercised by the
	// reopen test below, which is the only place a Search & Import click
	// starts from a different tab.
	it('switches to the manual tab when clicked', async () => {
		render(AddBookModal, { props: { open: true } });
		const manualTab = screen.getByRole('tab', { name: 'Manual' });
		expect(manualTab).not.toHaveClass('tab-active');
		await fireEvent.click(manualTab);
		expect(manualTab).toHaveClass('tab-active');
	});

	// Accessibility wiring for the tab bar. Assistive tech reads the
	// selected tab from aria-selected, not from the tab-active class, and
	// the tab/panel association from aria-controls plus aria-labelledby.
	// The dialog opens on Search & Import, so that is the tab reporting
	// itself selected here.
	it('marks the Search & Import tab as the selected tab on open', () => {
		render(AddBookModal, { props: { open: true } });
		expect(screen.getByRole('tab', { name: 'Search & Import' })).toHaveAttribute(
			'aria-selected',
			'true'
		);
		// "the selected tab" means the only one: on open the other two
		// tabs must report false, or a wiring that reports every tab
		// selected would pass this test on the positive assertion alone.
		expect(screen.getByRole('tab', { name: 'Manual' })).toHaveAttribute('aria-selected', 'false');
		expect(screen.getByRole('tab', { name: /Basket/ })).toHaveAttribute('aria-selected', 'false');
	});

	// The selected state must follow activeTab, not sit pinned on any
	// button: after clicking Manual, Manual reports true and the tab that
	// was selected on open reports false.
	it('moves aria-selected to the Manual tab when Manual is clicked', async () => {
		render(AddBookModal, { props: { open: true } });
		await fireEvent.click(screen.getByRole('tab', { name: 'Manual' }));
		expect(screen.getByRole('tab', { name: 'Manual' })).toHaveAttribute('aria-selected', 'true');
		expect(screen.getByRole('tab', { name: 'Search & Import' })).toHaveAttribute(
			'aria-selected',
			'false'
		);
	});

	// The tab block is an {#if} chain, so exactly one panel is in the DOM
	// at a time and only the selected tab carries aria-controls (pointing
	// at an unrendered panel would be a dangling reference). The honest
	// pairing is therefore asserted from the visible panel outward: its
	// aria-labelledby names a real tab, that tab reports itself selected,
	// and its aria-controls names the panel back.
	it('pairs the visible tab panel with the tab reporting itself selected', () => {
		render(AddBookModal, { props: { open: true } });
		const panel = document.querySelector('[role="tabpanel"]');
		expect(panel).not.toBeNull();
		const labelledBy = panel!.getAttribute('aria-labelledby');
		const labelledTab = screen
			.getAllByRole('tab')
			.find((tab) => tab.id === labelledBy);
		expect(labelledTab).toBeDefined();
		expect(labelledTab!.getAttribute('aria-selected')).toBe('true');
		expect(labelledTab!.getAttribute('aria-controls')).toBe(panel!.id);
	});

	// The tab block comment in AddBookModal.svelte claims that an
	// aria-controls on an unselected tab would point at a panel that is not
	// in the DOM, so the component sets the attribute only on the selected
	// tab. That claim is a one-ternary deletion away from being false, so
	// pin the invariant itself rather than one instance of it: at every tab
	// state, each aria-controls value present on a tab in the tablist
	// resolves to an element that exists in the document, and no tab
	// reporting aria-selected="false" carries an aria-controls at all. The
	// dialog opens on Search & Import and the clicks walk it through Manual
	// and Basket, so all three tabs are checked in both roles.
	it('keeps every aria-controls on a tab resolving to a real panel in all tab states', async () => {
		render(AddBookModal, { props: { open: true } });

		function expectHonestAriaControls() {
			const tabs = screen.getAllByRole('tab');
			expect(tabs).toHaveLength(3);
			for (const tab of tabs) {
				const controls = tab.getAttribute('aria-controls');
				if (tab.getAttribute('aria-selected') === 'false') {
					expect(controls).toBeNull();
				}
				if (controls !== null) {
					expect(document.getElementById(controls)).not.toBeNull();
				}
			}
		}

		// The three panels hand-type their id and aria-labelledby at three
		// separate places in the template, so the pairing itself is pinned
		// here as well, in both directions and in every tab state: exactly
		// one tab reports itself selected, its aria-controls names a
		// tabpanel in the DOM, and that panel's aria-labelledby names the
		// selected tab back. expectHonestAriaControls alone would survive a
		// panel that exists but labels itself under the wrong tab.
		function expectSelectedPanelPairing(state: string) {
			const selected = screen
				.getAllByRole('tab')
				.filter((tab) => tab.getAttribute('aria-selected') === 'true');
			expect(selected, `${state}: exactly one tab reports itself selected`).toHaveLength(1);
			const tab = selected[0];
			const panelId = tab.getAttribute('aria-controls');
			expect(
				panelId,
				`${state}: the selected tab must carry an aria-controls`
			).not.toBeNull();
			const panel = panelId === null ? null : document.getElementById(panelId);
			expect(
				panel,
				`${state}: the selected tab's aria-controls must name a panel in the DOM`
			).not.toBeNull();
			expect(
				panel!.getAttribute('role'),
				`${state}: the panel the selected tab controls is a tabpanel`
			).toBe('tabpanel');
			expect(
				panel!.getAttribute('aria-labelledby'),
				`${state}: the live panel's aria-labelledby must name the tab reporting itself selected`
			).toBe(tab.id);
		}

		// Opening state: Search & Import selected.
		expectHonestAriaControls();
		expectSelectedPanelPairing('Search & Import state');

		// Manual selected.
		await fireEvent.click(screen.getByRole('tab', { name: 'Manual' }));
		expectHonestAriaControls();
		expectSelectedPanelPairing('Manual state');

		// Basket selected.
		await fireEvent.click(screen.getByRole('tab', { name: /Basket/ }));
		expectHonestAriaControls();
		expectSelectedPanelPairing('Basket state');
	});

	// This exists for the open effect in AddBookModal.svelte that resets
	// activeTab to 'import' whenever `open` turns true. The library page and
	// the layout keep the component mounted across opens and only toggle
	// `open`, so the initial state never runs again and only that effect
	// keeps a reopen on Search & Import. Without it the dialog silently
	// remembers the last tab, the behaviour the owner rejected twice. Driven
	// through the component's real input surface, the `open` prop, the same
	// rerender mechanism the other dialog tests use.
	it('reopens on the Search & Import tab even after the manual tab was used', async () => {
		const { rerender } = render(AddBookModal, { props: { open: true } });
		expect(screen.getByRole('tab', { name: 'Search & Import' })).toHaveClass('tab-active');

		await fireEvent.click(screen.getByRole('tab', { name: 'Manual' }));
		expect(screen.getByRole('tab', { name: 'Manual' })).toHaveClass('tab-active');

		// Every other click on the Search & Import tab in this file starts
		// from its default state, so it proves nothing about the handler.
		// This is the one that switches, checked before closing so the
		// reopen below still starts from a tab other than import.
		await fireEvent.click(screen.getByRole('tab', { name: 'Search & Import' }));
		expect(screen.getByRole('tab', { name: 'Search & Import' })).toHaveClass('tab-active');

		await fireEvent.click(screen.getByRole('tab', { name: 'Manual' }));
		expect(screen.getByRole('tab', { name: 'Manual' })).toHaveClass('tab-active');

		await rerender({ open: false });
		await waitFor(() =>
			expect(screen.queryByRole('heading', { name: 'Add Book' })).not.toBeInTheDocument()
		);

		await rerender({ open: true });
		expect(screen.getByRole('tab', { name: 'Search & Import' })).toHaveClass('tab-active');
		expect(screen.getByRole('tab', { name: 'Manual' })).not.toHaveClass('tab-active');
	});

	describe('barcode scan residue across a close', () => {
		// The BarcodeScanner runs for real here (it is not mocked in this
		// file); only its browser APIs are faked, in the same shape
		// BarcodeScanner.test.ts fakes them.
		const ORIG_MEDIA_DEVICES = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
		const ORIG_SECURE_CONTEXT = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
		const ORIG_SRC_OBJECT = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject');
		const ORIG_VIDEO_WIDTH = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'videoWidth');
		const ORIG_VIDEO_HEIGHT = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'videoHeight');
		let playSpy: ReturnType<typeof vi.spyOn> | undefined;
		let getContextSpy: ReturnType<typeof vi.spyOn> | undefined;

		afterEach(() => {
			SCANNER_DECODE_TEXT.value = '';
			playSpy?.mockRestore();
			getContextSpy?.mockRestore();
			if (ORIG_MEDIA_DEVICES) Object.defineProperty(navigator, 'mediaDevices', ORIG_MEDIA_DEVICES);
			if (ORIG_SECURE_CONTEXT)
				Object.defineProperty(window, 'isSecureContext', ORIG_SECURE_CONTEXT);
			// happy-dom's real srcObject setter rejects a non-MediaStream, so
			// the test replaces it with a plain slot; put the original back.
			if (ORIG_SRC_OBJECT)
				Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', ORIG_SRC_OBJECT);
			else delete (HTMLMediaElement.prototype as unknown as Record<string, unknown>).srcObject;
			// happy-dom defines no videoWidth/videoHeight accessor at all.
			if (ORIG_VIDEO_WIDTH) Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', ORIG_VIDEO_WIDTH);
			else delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>).videoWidth;
			if (ORIG_VIDEO_HEIGHT)
				Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', ORIG_VIDEO_HEIGHT);
			else delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>).videoHeight;
		});

		it('does not search or toast for a stale barcode scan when the dialog reopens', async () => {
			Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
			const track = {
				deviceId: 'cam-rear',
				stop: vi.fn(),
				getCapabilities: () => ({}),
				applyConstraints: vi.fn().mockResolvedValue(undefined)
			};
			const mediaStream = { getTracks: () => [track], getVideoTracks: () => [track] };
			Object.defineProperty(navigator, 'mediaDevices', {
				configurable: true,
				value: {
					enumerateDevices: vi.fn().mockResolvedValue([
						{ kind: 'videoinput', deviceId: 'cam-rear', label: 'Rear Camera', groupId: 'g1' }
					]),
					getUserMedia: vi.fn().mockResolvedValue(mediaStream)
				}
			});
			playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
			// happy-dom's srcObject setter refuses a plain object; store it in
			// a slot instead, as BarcodeScanner.test.ts does.
			Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
				configurable: true,
				get(this: HTMLMediaElement) {
					return (this as HTMLMediaElement & { _srcObject?: unknown })._srcObject ?? null;
				},
				set(this: HTMLMediaElement, value: unknown) {
					(this as HTMLMediaElement & { _srcObject?: unknown })._srcObject = value;
				}
			});
			// scanFrame bails without a 2d context; happy-dom hands back null
			// without the node canvas package, so the draw target is faked.
			getContextSpy = vi
				.spyOn(HTMLCanvasElement.prototype, 'getContext')
				.mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
			Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {
				configurable: true,
				get: () => 640
			});
			Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {
				configurable: true,
				get: () => 480
			});
			SCANNER_DECODE_TEXT.value = '9780441013593';
			mockSearchStream.mockImplementation(async function* () {
				yield { stage: 'complete', results: [] } as SearchStage;
			});

			const { rerender } = render(AddBookModal, { props: { open: true } });
			await selectManualTab();
			await fireEvent.click(screen.getByRole('button', { name: 'Scan ISBN barcode' }));

			// The real BarcodeScanner detects the barcode through its faked
			// camera stack and hands the ISBN to the modal's onDetected.
			await waitFor(() =>
				expect(screen.getByRole('textbox', { name: 'ISBN' })).toHaveValue('9780441013593')
			);

			// Dismiss the dialog with the close button, then reopen it.
			await fireEvent.click(screen.getByRole('button', { name: /close/i }));
			await waitFor(() =>
				expect(screen.queryByRole('heading', { name: 'Add Book' })).not.toBeInTheDocument()
			);
			mockSearchStream.mockClear();
			mockToastsAdd.mockClear();

			await rerender({ open: true });
			await new Promise((resolve) => setTimeout(resolve, 0));

			// The scan belongs to a closed dialog: reopening on the import
			// tab must not search for it or toast about it unasked.
			expect(mockSearchStream).not.toHaveBeenCalled();
			expect(mockToastsAdd).not.toHaveBeenCalledWith('Scanned ISBN: 9780441013593', 'success');
		});

		// Fake the camera and canvas stack the real BarcodeScanner needs, in
		// the same shape the reopen test above drives it, so the Clear Form
		// test below detects a barcode through the same code path. The
		// describe's afterEach restores everything this replaces.
		function armFakeCameraStack() {
			Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
			const track = {
				deviceId: 'cam-rear',
				stop: vi.fn(),
				getCapabilities: () => ({}),
				applyConstraints: vi.fn().mockResolvedValue(undefined)
			};
			const mediaStream = { getTracks: () => [track], getVideoTracks: () => [track] };
			Object.defineProperty(navigator, 'mediaDevices', {
				configurable: true,
				value: {
					enumerateDevices: vi.fn().mockResolvedValue([
						{ kind: 'videoinput', deviceId: 'cam-rear', label: 'Rear Camera', groupId: 'g1' }
					]),
					getUserMedia: vi.fn().mockResolvedValue(mediaStream)
				}
			});
			playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
			// happy-dom's srcObject setter refuses a plain object; store it in
			// a slot instead, as BarcodeScanner.test.ts does.
			Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
				configurable: true,
				get(this: HTMLMediaElement) {
					return (this as HTMLMediaElement & { _srcObject?: unknown })._srcObject ?? null;
				},
				set(this: HTMLMediaElement, value: unknown) {
					(this as HTMLMediaElement & { _srcObject?: unknown })._srcObject = value;
				}
			});
			// scanFrame bails without a 2d context; happy-dom hands back null
			// without the node canvas package, so the draw target is faked.
			getContextSpy = vi
				.spyOn(HTMLCanvasElement.prototype, 'getContext')
				.mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
			Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {
				configurable: true,
				get: () => 640
			});
			Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {
				configurable: true,
				get: () => 480
			});
		}

		// The other test above pins the dismiss clear in the open effect.
		// This one pins the clear inside reset(): Clear Form calls reset()
		// while the dialog stays open, so `open` never turns false and the
		// dismiss clear cannot reach this path. A scan the reader never
		// turned into a search must die with the rest of the form: if it
		// survives, clicking over to Search & Import in the same open mounts
		// a fresh ImportSearch that fires a search and a toast for a book
		// the reader just wiped from the form.
		it('clearing the form drops a scan that never became a search', async () => {
			armFakeCameraStack();
			SCANNER_DECODE_TEXT.value = '9780441013593';
			mockSearchStream.mockImplementation(async function* () {
				yield { stage: 'complete', results: [] } as SearchStage;
			});

			render(AddBookModal, { props: { open: true } });
			await selectManualTab();
			await fireEvent.click(screen.getByRole('button', { name: 'Scan ISBN barcode' }));

			// The real BarcodeScanner detects the barcode through its faked
			// camera stack and hands the ISBN to the modal's onDetected.
			await waitFor(() =>
				expect(screen.getByRole('textbox', { name: 'ISBN' })).toHaveValue('9780441013593')
			);

			await fireEvent.click(screen.getByRole('button', { name: 'Clear Form' }));
			// Witness that Clear Form ran and wiped the form, in the same
			// still-open dialog: no close and no rerender anywhere below.
			await waitFor(() =>
				expect(screen.getByRole('textbox', { name: 'ISBN' })).toHaveValue('')
			);
			mockSearchStream.mockClear();
			mockToastsAdd.mockClear();

			await fireEvent.click(screen.getByRole('tab', { name: 'Search & Import' }));
			// Witness that the negative assertions below are not vacuous:
			// the import panel really mounted in this same open dialog.
			// The witness is worded independent of the search type: a
			// surviving scan switches the input's placeholder to the ISBN
			// wording, so the placeholder must not be the mount check.
			await waitFor(() =>
				expect(
					screen.getByRole('tab', { name: 'Search & Import' })
				).toHaveClass('tab-active')
			);
			expect(screen.getByRole('button', { name: 'New parallel search' })).toBeInTheDocument();
			await new Promise((resolve) => setTimeout(resolve, 0));

			// The wiped scan must not drive the freshly mounted ImportSearch.
			expect(mockSearchStream).not.toHaveBeenCalled();
			expect(mockToastsAdd).not.toHaveBeenCalledWith('Scanned ISBN: 9780441013593', 'success');
		});

		// The third clear of `scannedIsbn` in the component is the
		// onScannedHandled callback handed to the first ImportSearch panel
		// (AddBookModal.svelte:490). The BarcodeScanner is mounted outside
		// the tab conditional, so a scan taken on the Manual tab sits in
		// scannedIsbn until the import panel consumes it. ImportSearch's own
		// replay guard (lastHandledScannedIsbn) is per-instance component
		// state, so it cannot survive the tab switch that unmounts the panel;
		// only the parent-side clear tells the next mount the scan already
		// became a search. Without it, clicking Manual and back to Search &
		// Import replays the search and the toast for a scan the reader
		// already searched, inside one still-open dialog.
		it('does not search or toast again for a handled scan when the panel remounts', async () => {
			armFakeCameraStack();
			SCANNER_DECODE_TEXT.value = '9780441013593';
			mockSearchStream.mockImplementation(async function* () {
				yield { stage: 'complete', results: [] } as SearchStage;
			});

			render(AddBookModal, { props: { open: true } });
			await selectManualTab();
			await fireEvent.click(screen.getByRole('button', { name: 'Scan ISBN barcode' }));

			// The real BarcodeScanner detects the barcode through its faked
			// camera stack and hands the ISBN to the modal's onDetected, on
			// the Manual tab, where no ImportSearch is mounted to consume it.
			await waitFor(() =>
				expect(screen.getByRole('textbox', { name: 'ISBN' })).toHaveValue('9780441013593')
			);
			expect(mockSearchStream).not.toHaveBeenCalled();

			// First mount of the import panel: the scan becomes exactly one
			// search for itself and exactly one toast about itself.
			await fireEvent.click(screen.getByRole('tab', { name: 'Search & Import' }));
			await waitFor(() =>
				expect(mockSearchStream.mock.calls.map((call) => call[0])).toEqual([
					'9780441013593'
				])
			);
			const firstPanelMount = screen.getByRole('button', { name: 'New parallel search' });
			await waitFor(() =>
				expect(mockToastsAdd).toHaveBeenCalledWith('Scanned ISBN: 9780441013593', 'success')
			);

			// Leave the import tab and come back, in the same open dialog
			// and with no rerender. The panel's button disappearing proves
			// the unmount, and the button coming back as a different DOM
			// node proves a genuinely fresh ImportSearch mounted. Neither
			// witness moves when the guard line is removed, so the count
			// assertions below carry the bug on their own.
			await fireEvent.click(screen.getByRole('tab', { name: 'Manual' }));
			await waitFor(() =>
				expect(
					screen.queryByRole('button', { name: 'New parallel search' })
				).not.toBeInTheDocument()
			);
			await fireEvent.click(screen.getByRole('tab', { name: 'Search & Import' }));
			await waitFor(() =>
				expect(screen.getByRole('button', { name: 'New parallel search' })).toBeInTheDocument()
			);
			expect(screen.getByRole('button', { name: 'New parallel search' })).not.toBe(
				firstPanelMount
			);
			await new Promise((resolve) => setTimeout(resolve, 0));

			// One search and one toast for the scan, total: the handled
			// scan must not drive the remounted panel a second time.
			expect(mockSearchStream).toHaveBeenCalledTimes(1);
			expect(
				mockToastsAdd.mock.calls.filter(
					([message]) => message === 'Scanned ISBN: 9780441013593'
				)
			).toHaveLength(1);
		});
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

	// The Remove search control is the only caller of removeSearchSession,
	// and it renders only while a second panel exists, so the user-visible
	// rule "you can never delete your last search panel" is enforced by
	// that conditional header, not by the defensive length check inside
	// removeSearchSession. That check is unreachable from the DOM: a click
	// on the torn-down button of the panel that is not the last one does
	// not fire either, because Svelte removes the button's listener when
	// it destroys the button (measured: deleting the length check leaves
	// this file's tests green). So pin the observable at the point where
	// it is actually enforced: one panel means nothing to remove, and the
	// panel that is left is searchable.
	it('never offers a way to delete the last search panel', async () => {
		mockSearchStream.mockImplementation(async function* () {
			yield { stage: 'complete', results: [] } as SearchStage;
		});
		render(AddBookModal, { props: { open: true } });

		// Opened on the import tab with its single panel: no remove control.
		expect(screen.queryByRole('button', { name: 'Remove search' })).not.toBeInTheDocument();
		expect(screen.getAllByPlaceholderText(/Search by title or author/)).toHaveLength(1);

		await fireEvent.click(screen.getByRole('button', { name: 'New parallel search' }));
		expect(screen.getAllByRole('button', { name: 'Remove search' })).toHaveLength(2);

		await fireEvent.click(screen.getAllByRole('button', { name: 'Remove search' })[0]);

		// Back to one panel: its header is gone with the multi-panel
		// header, so there is no control left that could empty the tab.
		await waitFor(() =>
			expect(screen.queryByRole('button', { name: 'Remove search' })).not.toBeInTheDocument()
		);
		const inputs = screen.getAllByPlaceholderText(/Search by title or author/);
		expect(inputs).toHaveLength(1);
		await fireEvent.input(inputs[0], { target: { value: 'Dune' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Search' }));
		await waitFor(() =>
			expect(mockSearchStream.mock.calls.map((call) => call[0])).toEqual(['Dune'])
		);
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

	// Hygiene pin, not a user-visible bug: with the dialog closed the
	// keydown handler's only action would be assigning false to an already
	// false `open`, so the guard's whole value is that a dismissed dialog
	// holds no window keydown listener. That matters because the library
	// page and the layout keep this component mounted at all times and
	// only toggle `open`, so an unguarded listener would sit on the window
	// for the whole page life, twice over. The observable is listener
	// registration itself.
	it('registers its window keydown listener only while the dialog is open', async () => {
		const addSpy = vi.spyOn(window, 'addEventListener');
		try {
			const { rerender } = render(AddBookModal, { props: { open: false } });
			// Mounted and dismissed: nothing of this dialog is in the DOM
			// and no keydown listener may name the window on its behalf.
			expect(addSpy.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(0);

			await rerender({ open: true });
			// Open: Escape must be reachable, so the listener is registered.
			// Without this half the test would also pass on a component
			// that never listens at all.
			expect(addSpy.mock.calls.filter(([type]) => type === 'keydown').length).toBeGreaterThan(
				0
			);
		} finally {
			addSpy.mockRestore();
		}
	});

	it('renders form fields on manual tab', async () => {
		render(AddBookModal, { props: { open: true } });
		await selectManualTab();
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

	it('keeps the manual form a flat ordered field list with series and volume in place', async () => {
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
		await selectManualTab();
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

	it('has status options in dropdown', async () => {
		render(AddBookModal, { props: { open: true } });
		await selectManualTab();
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
		await selectManualTab();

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
		await selectManualTab();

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
		await selectManualTab();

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
		await selectManualTab();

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
		await selectManualTab();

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
		await selectManualTab();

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

		it('a change on the manual form medium select stores too, not only the import tab selects', async () => {
			// The remembered-defaults tests above drive the import tab's
			// selects (the dialog opens there), so the manual form's own
			// select handler needs this one assertion.
			render(AddBookModal, { props: { open: true } });
			await selectManualTab();

			await fireEvent.change(mediumSelect(), { target: { value: 'Audiobook' } });

			expect(localStorage.getItem(MED_KEY)).toBe('Audiobook');
		});

		it('Clear Form restores the remembered possession and medium instead of blanking them', async () => {
			localStorage.setItem(ACQ_KEY, 'borrowed');
			localStorage.setItem(MED_KEY, 'Audiobook');

			render(AddBookModal, { props: { open: true } });
			await selectManualTab();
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
		await selectManualTab();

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
		await selectManualTab();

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
		await selectManualTab();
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

	it('sets default status from prop', async () => {
		render(AddBookModal, {
			props: { open: true, defaultStatus: 'currently_reading' }
		});
		await selectManualTab();

		const select = screen.getByLabelText(/Status/) as HTMLSelectElement;
		expect(select.value).toBe('currently_reading');
	});

	it('reset button clears form fields', async () => {
		render(AddBookModal, { props: { open: true } });
		await selectManualTab();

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
			await selectManualTab();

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
			await selectManualTab();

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
			await selectManualTab();

			await fillRequired();
			await fireEvent.input(screen.getByLabelText(/^Series$/), { target: { value: 'Earthsea' } });
			await fireEvent.input(screen.getByLabelText(/^Volume$/), { target: { value: '0' } });
			await fireEvent.click(screen.getByRole('button', { name: 'Add Book' }));

			await waitFor(() => expect(mockBooksCreate).toHaveBeenCalled());
			const payload = mockBooksCreate.mock.calls[0][0] as Record<string, unknown>;
			expect(payload.volume_number).toBe(0);
			expect(payload.series).toBe('Earthsea');
		});

		it('limits the series input to 255 characters and the volume input to zero or higher', async () => {
			// Mirrors what the API accepts on create (max_length 255 on series)
			// and the owner rule that a volume is never negative, the same
			// bound the drawer's volume input carries.
			render(AddBookModal, { props: { open: true } });
			await selectManualTab();

			const seriesInput = document.querySelector('input[name="series"]') as HTMLInputElement | null;
			const volumeInput = document.querySelector('input[name="volume_number"]') as HTMLInputElement | null;
			expect(seriesInput).not.toBeNull();
			expect(volumeInput).not.toBeNull();
			expect(seriesInput?.getAttribute('maxlength')).toBe('255');
			expect(volumeInput?.getAttribute('min')).toBe('0');
		});

		it('Clear Form wipes the series and volume inputs', async () => {
			render(AddBookModal, { props: { open: true } });
			await selectManualTab();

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
