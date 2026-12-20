import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import ReviewEditorModal from './ReviewEditorModal.svelte';
import type { Book, BookReview } from '#lib/types.js';

const mockUpsert = vi.fn(async (_bookId: number, data: Record<string, unknown>) => ({
	id: 7,
	book_id: _bookId,
	created_at: '2026-01-05T00:00:00Z',
	updated_at: '2026-01-05T00:00:00Z',
	...data
}));
const mockDelete = vi.fn(async (_bookId: number) => {});

vi.mock('#lib/api.js', () => ({
	api: {
		books: {
			review: {
				get: vi.fn(async () => null),
				upsert: (bookId: number, data: Record<string, unknown>) => mockUpsert(bookId, data),
				delete: (bookId: number) => mockDelete(bookId)
			}
		}
	}
}));

const book = { id: 3, title: 'Neuromancer', author: 'William Gibson' } as Book;

function storedReview(overrides?: Partial<BookReview>): BookReview {
	return {
		id: 7,
		book_id: book.id,
		title: 'Cold start',
		body: 'A **classic** with a cold opening.',
		quote: 'The sky above the port...',
		contains_spoiler: false,
		created_at: '2026-01-01T00:00:00Z',
		updated_at: '2026-01-02T00:00:00Z',
		...overrides
	};
}

function bodyField(): HTMLTextAreaElement {
	return screen.getByRole('textbox', { name: 'Review' }) as HTMLTextAreaElement;
}

describe('ReviewEditorModal', () => {
	let onClose = vi.fn(() => {});
	let onSaved = vi.fn((_review: BookReview) => {});
	let onDeleted = vi.fn(() => {});

	beforeEach(() => {
		vi.clearAllMocks();
		onClose = vi.fn(() => {});
		onSaved = vi.fn((_review: BookReview) => {});
		onDeleted = vi.fn(() => {});
	});

	afterEach(() => {
		cleanup();
	});

	function open(review: BookReview | null = null) {
		return render(ReviewEditorModal, {
			props: { book, review, onClose, onSaved, onDeleted }
		});
	}

	it('moves focus into the review title when it opens', () => {
		// A trigger outside the dialog, as in the book detail view.
		const trigger = document.createElement('button');
		document.body.appendChild(trigger);
		trigger.focus();

		open();
		expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Review title' }));
		trigger.remove();
	});

	it('hands focus back to the element that opened it', async () => {
		const trigger = document.createElement('button');
		document.body.appendChild(trigger);
		trigger.focus();

		const { unmount } = open(storedReview());
		expect(document.activeElement).not.toBe(trigger);

		unmount();
		await waitFor(() => expect(document.activeElement).toBe(trigger));
		trigger.remove();
	});

	it('keeps a Tab press inside the panel, at both ends', () => {
		open();
		const dialog = screen.getByRole('dialog');
		const focusables = [
			...dialog.querySelectorAll<HTMLElement>(
				'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
			)
		];
		expect(focusables.length).toBeGreaterThan(2);
		const [first] = focusables;
		const last = focusables[focusables.length - 1];

		// Past the last control the page behind the backdrop would be next.
		last.focus();
		fireEvent.keyDown(window, { key: 'Tab' });
		expect(document.activeElement).toBe(first);

		// And backwards from the first it wraps the other way.
		first.focus();
		fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
		expect(document.activeElement).toBe(last);
	});

	it('says Deleting while a delete is running', async () => {
		let release: () => void = () => {};
		mockDelete.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				})
		);
		open(storedReview());

		await fireEvent.click(screen.getByRole('button', { name: 'Delete review' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
		await waitFor(() =>
			expect(screen.getByRole('button', { name: 'Deleting...' })).toBeInTheDocument()
		);

		release();
		await waitFor(() => expect(onDeleted).toHaveBeenCalled());
	});

	it('starts empty and refuses to save without a body', () => {
		open();
		expect(screen.getByRole('dialog')).toBeInTheDocument();
		expect(bodyField().value).toBe('');
		expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
		expect(mockUpsert).not.toHaveBeenCalled();
	});

	it('prefills every field when editing a stored review', () => {
		open(storedReview());
		expect(screen.getByRole('heading', { name: 'Edit review' })).toBeInTheDocument();
		expect(screen.getByRole('textbox', { name: 'Review title' })).toHaveValue(
			'Cold start'
		);
		expect(bodyField().value).toBe('A **classic** with a cold opening.');
		expect(screen.getByRole('textbox', { name: 'Quote from the book' })).toHaveValue(
			'The sky above the port...'
		);
		expect(screen.getByRole('checkbox', { name: 'This review contains spoilers' })).not.toBeChecked();
	});

	it('sends the whole review on save and reports it back', async () => {
		open();
		await fireEvent.input(screen.getByRole('textbox', { name: 'Review title' }), {
			target: { value: '   Space opera   ' }
		});
		await fireEvent.input(bodyField(), { target: { value: '  Cool prose  ' } });
		await fireEvent.change(
			screen.getByRole('checkbox', { name: 'This review contains spoilers' }),
			{ target: { checked: true } }
		);
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() => expect(mockUpsert).toHaveBeenCalledTimes(1));
		expect(mockUpsert).toHaveBeenCalledWith(book.id, {
			body: '  Cool prose  ',
			title: 'Space opera',
			quote: null,
			contains_spoiler: true
		});
		await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
		expect(onSaved.mock.calls[0][0]).toMatchObject({ title: 'Space opera' });
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it('keeps the spoiler flag off when it was never switched on', async () => {
		open(storedReview());
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(mockUpsert).toHaveBeenCalledTimes(1));
		expect(mockUpsert.mock.calls[0][1]).toMatchObject({ contains_spoiler: false, quote: 'The sky above the port...' });
	});

	it('renders markdown in the preview tab without saving', async () => {
		open();
		await fireEvent.input(bodyField(), { target: { value: 'A **classic** ||the case||.' } });
		await fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));

		const panel = screen.getByRole('tabpanel', { name: 'Preview' });
		// The bold marker became an element and the pipes became a spoiler pill,
		// so nothing here is plain text any more.
		expect(panel.querySelector('strong')).not.toBeNull();
		expect(panel.querySelector('span[data-spoiler="true"]')).not.toBeNull();
		expect(mockUpsert).not.toHaveBeenCalled();
	});

	it('says so when the preview has nothing to show', async () => {
		open();
		await fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
		expect(screen.getByText('Nothing to preview yet.')).toBeInTheDocument();
	});

	it('asks before deleting and only then calls the API', async () => {
		open(storedReview());
		await fireEvent.click(screen.getByRole('button', { name: 'Delete review' }));
		expect(screen.getByText('Delete this review? This cannot be undone.')).toBeInTheDocument();
		expect(mockDelete).not.toHaveBeenCalled();

		await fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
		await waitFor(() => expect(mockDelete).toHaveBeenCalledWith(book.id));
		await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it('leaves the review alone when the confirmation is cancelled', async () => {
		open(storedReview());
		await fireEvent.click(screen.getByRole('button', { name: 'Delete review' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(mockDelete).not.toHaveBeenCalled();
		expect(onDeleted).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
	});

	it('closes on Escape without saving anything', async () => {
		open();
		await fireEvent.input(bodyField(), { target: { value: 'unsaved thoughts' } });
		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(mockUpsert).not.toHaveBeenCalled();
	});

	it('reports a failed save instead of closing', async () => {
		mockUpsert.mockRejectedValueOnce(new Error('Body is too long'));
		open();
		await fireEvent.input(bodyField(), { target: { value: 'text' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(await screen.findByRole('alert')).toHaveTextContent('Body is too long');
		expect(onClose).not.toHaveBeenCalled();
		// The text is still there to fix.
		expect(bodyField().value).toBe('text');
	});
});
