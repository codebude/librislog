// The body of a review is drawn from sanitized markup, and the spoiler pills
// only behave the way they do in a browser under jsdom.
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import PublicReviewDialog from './PublicReviewDialog.svelte';
import type { PublicProfileReview } from '#lib/types.js';

function review(overrides?: Partial<PublicProfileReview>): PublicProfileReview {
	return {
		book_id: 3,
		book_title: 'Neuromancer',
		book_authors: ['William Gibson'],
		cover_url: null,
		rating: 4,
		title: 'Cold start',
		body: 'A **classic** with a cold opening.',
		quote: 'The sky above the port...',
		contains_spoiler: false,
		updated_at: '2026-01-02T00:00:00Z',
		...overrides
	};
}

function spoilerPills(container: HTMLElement) {
	return [...container.querySelectorAll('span[data-spoiler="true"]')];
}

/**
 * The dialog offers two exits with the same name: the cross in the header and
 * the button in the footer. Tests pick one by position, since both do the same
 * thing and a reader chooses either.
 */
function closeButtons(): HTMLElement[] {
	return screen.getAllByRole('button', { name: 'Close' });
}

describe('PublicReviewDialog', () => {
	let onClose = vi.fn(() => {});

	beforeEach(() => {
		onClose = vi.fn(() => {});
	});

	afterEach(() => {
		cleanup();
	});

	function open(props?: Partial<PublicProfileReview>) {
		return render(PublicReviewDialog, {
			props: { review: review(props), timezone: 'UTC', onClose }
		});
	}

	it('names itself a modal dialog after the book it reviews', () => {
		open();
		const dialog = screen.getByRole('dialog');
		expect(dialog).toHaveAttribute('aria-modal', 'true');
		// The book title is the heading the dialog is named by, so a screen
		// reader says which review opened rather than just "dialog".
		const labelledBy = dialog.getAttribute('aria-labelledby');
		expect(labelledBy).toBeTruthy();
		expect(document.getElementById(labelledBy!)).toHaveTextContent('Neuromancer');
	});

	it('shows the book, its authors and the rendered body', () => {
		const { container } = open();
		expect(screen.getByRole('heading', { name: 'Neuromancer' })).toBeInTheDocument();
		expect(screen.getByText('William Gibson')).toBeInTheDocument();
		expect(screen.getByRole('heading', { name: 'Cold start' })).toBeInTheDocument();
		expect(container.querySelector('strong')).toHaveTextContent('classic');
		expect(screen.getByText('The sky above the port...')).toBeInTheDocument();
	});

	it('shows when the review was last changed', () => {
		open();
		expect(screen.getByText(/Updated/)).toBeInTheDocument();
	});

	it('keeps a flagged review out of the page until the visitor opens it', async () => {
		const { container } = open({
			contains_spoiler: true,
			body: 'Wintermute tricks everyone in chapter thirty.'
		});
		expect(screen.getByText('Contains spoilers')).toBeInTheDocument();
		expect(container.textContent).not.toContain('Wintermute');

		await fireEvent.click(screen.getByRole('button', { name: 'Show review' }));
		expect(container.textContent).toContain('Wintermute');
	});

	it('names a closed spoiler pill in the reader language and opens it on click', async () => {
		const { container } = open({ body: 'The killer is ||the butler|| at the end.' });
		const [pill] = spoilerPills(container);
		expect(pill).toBeTruthy();
		expect(pill).toHaveAttribute('aria-expanded', 'false');
		// The localized name, not the English fallback the sanitizer puts in.
		expect(pill).toHaveAttribute('aria-label', 'Hidden spoiler');
		const words = pill.querySelector('span.inline-spoiler-text');
		expect(words).toHaveAttribute('aria-hidden', 'true');

		await fireEvent.click(pill as HTMLElement);
		expect(pill).toHaveAttribute('aria-expanded', 'true');
		expect(words).toHaveAttribute('aria-hidden', 'false');
	});

	it('closes from the close button in the header and the one in the footer', async () => {
		open();
		const [header, footer] = closeButtons();
		expect(header).toBeInTheDocument();
		expect(footer).toBeInTheDocument();
		expect(header).not.toBe(footer);

		await fireEvent.click(footer);
		expect(onClose).toHaveBeenCalledTimes(1);

		await fireEvent.click(header);
		expect(onClose).toHaveBeenCalledTimes(2);
	});

	it('closes when Escape is pressed', async () => {
		open();
		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it('closes on a press of the backdrop but not of the dialog itself', async () => {
		const { container } = open();
		await fireEvent.click(screen.getByRole('dialog'));
		expect(onClose).not.toHaveBeenCalled();

		const backdrop = container.querySelector('[role="presentation"]') as HTMLElement;
		expect(backdrop).toBeTruthy();
		await fireEvent.click(backdrop);
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it('moves focus to the close button when it opens', () => {
		open();
		// The cross in the header, which is the first control in the dialog.
		expect(document.activeElement).toBe(closeButtons()[0]);
	});

	it('hands focus back to the element that opened it', async () => {
		const trigger = document.createElement('button');
		document.body.appendChild(trigger);
		trigger.focus();

		const { unmount } = open();
		expect(document.activeElement).not.toBe(trigger);

		unmount();
		await waitFor(() => expect(document.activeElement).toBe(trigger));
		trigger.remove();
	});

	it('keeps a Tab press inside the dialog, at both ends', () => {
		const { container } = open();
		const dialog = screen.getByRole('dialog');
		const focusables = [
			...dialog.querySelectorAll<HTMLElement>(
				'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
			)
		];
		expect(focusables.length).toBeGreaterThan(1);
		const [first] = focusables;
		const last = focusables[focusables.length - 1];

		// Past the last control the shared profile behind the backdrop would be
		// next, which is how a reader loses an open dialog by accident.
		last.focus();
		fireEvent.keyDown(window, { key: 'Tab' });
		expect(document.activeElement).toBe(first);

		first.focus();
		fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
		expect(document.activeElement).toBe(last);
	});

	it('draws no cover when the book has none', () => {
		const { container } = open({ cover_url: null });
		expect(container.querySelector('img')).toBeNull();
	});

	it('shows the cover with the book named as its alt text', () => {
		const { container } = open({ cover_url: 'https://example.test/c.jpg' });
		const cover = container.querySelector('img') as HTMLImageElement;
		expect(cover).toBeTruthy();
		expect(cover.getAttribute('alt')).toBe('Cover of Neuromancer');
	});
});
