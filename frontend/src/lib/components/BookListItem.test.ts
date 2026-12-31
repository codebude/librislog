import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/svelte';
import BookListItem from './BookListItem.svelte';
import type { Book } from '#lib/types.js';

function mockBook(overrides?: Partial<Book>): Book {
	return {
		id: 1,
		title: 'The Test Book',
		subtitle: null,
		author: 'Jane Tester',
		authors: ['Jane Tester'],
		isbn: '9781234567890',
		cover_url: null,
		publisher: 'Publisher',
		published_year: 2024,
		series: null,
		volume_number: null,
		page_count: 300,
		language: 'en',
		tags: 'fiction',
		notes: null,
		blurb: null,
		rating: 4,
		reading_status: 'want_to_read',
		acquisition_status: 'owned',
		medium: null,
		date_added: '2024-01-01T00:00:00.000Z',
		date_started: null,
		date_finished: null,
		...overrides
	};
}

describe('BookListItem quick mark-read menu', () => {
	it('does not render the menu without an onMarkRead handler', () => {
		render(BookListItem, {
			props: { book: mockBook(), onClick: vi.fn() }
		});
		expect(screen.queryByLabelText(/Actions for The Test Book/)).toBeNull();
	});

	it('does not render the menu for read or did-not-finish books', () => {
		for (const status of ['read', 'did_not_finish'] as const) {
			const { unmount } = render(BookListItem, {
				props: {
					book: mockBook({ reading_status: status }),
					onClick: vi.fn(),
					onMarkRead: vi.fn()
				}
			});
			expect(screen.queryByLabelText(/Actions for The Test Book/)).toBeNull();
			unmount();
		}
	});

	it('opens the menu and calls onMarkRead without triggering the item click', async () => {
		const onClick = vi.fn();
		const onMarkRead = vi.fn();
		const book = mockBook({ reading_status: 'currently_reading' });
		render(BookListItem, { props: { book, onClick, onMarkRead } });

		await fireEvent.click(screen.getByLabelText(/Actions for The Test Book/));
		const item = await screen.findByRole('menuitem', { name: /Mark as read/ });
		expect(onClick).not.toHaveBeenCalled();

		await fireEvent.click(item);
		expect(onMarkRead).toHaveBeenCalledWith(book);
		expect(onClick).not.toHaveBeenCalled();
	});

	it('disables the trigger while a mark-read is pending', () => {
		render(BookListItem, {
			props: {
				book: mockBook(),
				onClick: vi.fn(),
				onMarkRead: vi.fn(),
				markReadPending: true
			}
		});
		expect(screen.getByLabelText(/Actions for The Test Book/)).toBeDisabled();
	});
});
