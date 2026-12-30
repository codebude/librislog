import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte';
import BookCard from './BookCard.svelte';
import type { Book } from '#lib/types.js';

function mockBook(overrides?: Partial<Book>): Book {
	return {
		id: 1,
		title: 'The Test Book',
		subtitle: null,
		author: 'Jane Tester',
		authors: ['Jane Tester'],
		isbn: '9781234567890',
		cover_url: 'http://localhost/cover.jpg',
		publisher: null,
		published_year: 2024,
		series: null,
		volume_number: null,
		page_count: 300,
		language: 'en',
		tags: 'fiction,classic',
		notes: null,
		blurb: null,
		rating: 4,
		reading_status: 'currently_reading',
		acquisition_status: 'owned',
		medium: null,
		date_added: '2024-01-01T00:00:00.000Z',
		date_started: null,
		date_finished: null,
		...overrides
	};
}

describe('BookCard', () => {
	it('shows an acquisition indicator only for books to acquire', () => {
		render(BookCard, {
			props: {
				book: mockBook({ reading_status: 'want_to_read', acquisition_status: 'to_acquire' }),
				onClick: vi.fn()
			}
		});

		expect(screen.getAllByLabelText('Needs to be acquired')).toHaveLength(2);
	});

	it('shows a cart badge on the cover for books to acquire', () => {
		render(BookCard, {
			props: {
				book: mockBook({ reading_status: 'want_to_read', acquisition_status: 'to_acquire' }),
				onClick: vi.fn()
			}
		});

		const badges = screen.getAllByLabelText('Needs to be acquired');
		expect(badges.some((el) => el.classList.contains('absolute'))).toBe(true);
	});

	it('uses a smaller cart badge in compact mode', () => {
		render(BookCard, {
			props: {
				book: mockBook({ reading_status: 'want_to_read', acquisition_status: 'to_acquire' }),
				onClick: vi.fn(),
				compact: true
			}
		});

		const badge = screen.getAllByLabelText('Needs to be acquired').find((el) => el.classList.contains('absolute'));
		expect(badge).toBeInTheDocument();
		expect(badge?.querySelector('svg')).toHaveClass('w-3.5');
	});

	it('does not show a cart badge for owned books', () => {
		render(BookCard, {
			props: {
				book: mockBook({ reading_status: 'want_to_read', acquisition_status: 'owned' }),
				onClick: vi.fn()
			}
		});

		expect(screen.queryByLabelText('Needs to be acquired')).not.toBeInTheDocument();
	});
	it('renders title and author', () => {
		render(BookCard, { props: { book: mockBook(), onClick: vi.fn() } });

		expect(screen.getByText('The Test Book')).toBeInTheDocument();
		expect(screen.getByText('Jane Tester')).toBeInTheDocument();
	});

	it('shows cover image when cover_url is present', () => {
		render(BookCard, { props: { book: mockBook(), onClick: vi.fn() } });

		const img = screen.getByAltText('Cover of The Test Book');
		expect(img).toBeInTheDocument();
		expect(img).toHaveAttribute('src', 'http://localhost/cover.jpg');
	});

	it('shows placeholder when cover_url is missing', () => {
		render(BookCard, {
			props: { book: mockBook({ cover_url: null }), onClick: vi.fn() }
		});

		expect(screen.queryByAltText(/Cover of/)).not.toBeInTheDocument();
	});

	it('shows reading status badge', () => {
		render(BookCard, { props: { book: mockBook(), onClick: vi.fn() } });

		expect(screen.getByText('Currently Reading')).toBeInTheDocument();
	});

	it('shows progress bar when currentPage is greater than 0', () => {
		render(BookCard, {
			props: { book: mockBook(), onClick: vi.fn(), currentPage: 150 }
		});

		const progress = document.querySelector('.bg-primary.rounded-full');
		expect(progress).toBeInTheDocument();
		expect(progress).toHaveAttribute('style', expect.stringContaining('width: 50%'));
	});

	it('does not show progress bar when currentPage is 0', () => {
		render(BookCard, {
			props: { book: mockBook(), onClick: vi.fn(), currentPage: 0 }
		});

		expect(document.querySelector('.bg-primary.rounded-full')).not.toBeInTheDocument();
	});

	it('does not show progress bar when page_count is null', () => {
		render(BookCard, {
			props: { book: mockBook({ page_count: null }), onClick: vi.fn(), currentPage: 150 }
		});

		expect(document.querySelector('.bg-primary.rounded-full')).not.toBeInTheDocument();
	});

	it('calls onClick with the book when card is clicked', async () => {
		const book = mockBook();
		const onClick = vi.fn();
		render(BookCard, { props: { book, onClick } });

		const card = screen.getByText('The Test Book').closest('button');
		expect(card).toBeTruthy();
		await fireEvent.click(card!);

		expect(onClick).toHaveBeenCalledTimes(1);
		expect(onClick).toHaveBeenCalledWith(book);
	});

	it('renders all status badges correctly', () => {
		const statuses: Array<{ status: Book['reading_status']; label: string; className: string }> = [
			{ status: 'want_to_read', label: 'Want to Read', className: 'badge-info' },
			{ status: 'currently_reading', label: 'Currently Reading', className: 'badge-warning' },
			{ status: 'read', label: 'Read', className: 'badge-success' },
			{ status: 'did_not_finish', label: 'Did Not Finish', className: 'badge-error' }
		];

		for (const { status, label } of statuses) {
			const { container } = render(BookCard, {
				props: { book: mockBook({ reading_status: status }), onClick: vi.fn() }
			});
			expect(screen.getByText(label)).toBeInTheDocument();
			// Clean up between renders
			container.remove();
		}
	});

	it('does not show author when null', () => {
		render(BookCard, {
			props: { book: mockBook({ author: null }), onClick: vi.fn() }
		});
		expect(screen.queryByText('Jane Tester')).not.toBeInTheDocument();
	});

	it('shows progress bar at 100%', () => {
		render(BookCard, {
			props: { book: mockBook(), onClick: vi.fn(), currentPage: 300 }
		});
		const progress = document.querySelector('.bg-primary.rounded-full');
		expect(progress).toHaveAttribute('style', expect.stringContaining('width: 100%'));
	});

	it('shows each card rating independently when multiple rated books are rendered without crypto.randomUUID', () => {
		const originalCrypto = globalThis.crypto;
		const mockCrypto = { getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto) };
		Object.defineProperty(globalThis, 'crypto', {
			value: mockCrypto,
			writable: true,
			configurable: true
		});
		try {
			const first = render(BookCard, {
				props: { book: mockBook({ id: 1, title: 'Alpha', rating: 2 }), onClick: vi.fn() }
			});
			const second = render(BookCard, {
				props: { book: mockBook({ id: 2, title: 'Bravo', rating: 4.5 }), onClick: vi.fn() }
			});

			// Regression for issue #140: the old radio-based widget shared one
			// group name per page when crypto.randomUUID was unavailable, so
			// only the last card's rating stayed checked. The slider widget
			// uses no radio group (and no randomUUID) at all: each card keeps
			// its own independent partial fill.
			expect(first.container.querySelectorAll('input')).toHaveLength(0);
			expect(first.container.querySelectorAll('[style*="width"]')[0]).toHaveAttribute(
				'style',
				expect.stringContaining('width: 40%')
			);
			expect(second.container.querySelectorAll('[style*="width"]')[0]).toHaveAttribute(
				'style',
				expect.stringContaining('width: 90%')
			);
		} finally {
			Object.defineProperty(globalThis, 'crypto', {
				value: originalCrypto,
				writable: true,
				configurable: true
			});
		}
	});
});

describe('BookCard quick mark-read menu', () => {
	it('does not render the menu without an onMarkRead handler', () => {
		render(BookCard, {
			props: { book: mockBook({ reading_status: 'want_to_read' }), onClick: vi.fn() }
		});
		expect(screen.queryByLabelText(/Actions for The Test Book/)).toBeNull();
	});

	it('does not render the menu for read or did-not-finish books', () => {
		for (const status of ['read', 'did_not_finish'] as const) {
			const { unmount } = render(BookCard, {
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

	it('opens the menu and calls onMarkRead without triggering the card click', async () => {
		const onClick = vi.fn();
		const onMarkRead = vi.fn();
		const book = mockBook({ reading_status: 'want_to_read' });
		render(BookCard, { props: { book, onClick, onMarkRead } });

		await fireEvent.click(screen.getByLabelText(/Actions for The Test Book/));
		const item = await screen.findByRole('menuitem', { name: /Mark as read/ });
		expect(onClick).not.toHaveBeenCalled();

		await fireEvent.click(item);
		expect(onMarkRead).toHaveBeenCalledWith(book);
		expect(onClick).not.toHaveBeenCalled();
	});

	it('closes on Escape and returns focus to the trigger', async () => {
		render(BookCard, {
			props: {
				book: mockBook({ reading_status: 'currently_reading' }),
				onClick: vi.fn(),
				onMarkRead: vi.fn()
			}
		});
		const trigger = screen.getByLabelText(/Actions for The Test Book/);
		await fireEvent.click(trigger);
		const item = await screen.findByRole('menuitem', { name: /Mark as read/ });
		await waitFor(() => {
			expect(document.activeElement).toBe(item);
		});

		await fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => {
			expect(screen.queryByRole('menuitem', { name: /Mark as read/ })).toBeNull();
		});
		expect(document.activeElement).toBe(trigger);
	});

	it('closes on outside pointer down', async () => {
		render(BookCard, {
			props: {
				book: mockBook({ reading_status: 'want_to_read' }),
				onClick: vi.fn(),
				onMarkRead: vi.fn()
			}
		});
		await fireEvent.click(screen.getByLabelText(/Actions for The Test Book/));
		expect(await screen.findByRole('menuitem', { name: /Mark as read/ })).toBeInTheDocument();

		await fireEvent.pointerDown(document.body);
		await waitFor(() => {
			expect(screen.queryByRole('menuitem', { name: /Mark as read/ })).toBeNull();
		});
	});

	it('closes on Tab and returns focus to the trigger', async () => {
		render(BookCard, {
			props: {
				book: mockBook({ reading_status: 'want_to_read' }),
				onClick: vi.fn(),
				onMarkRead: vi.fn()
			}
		});
		const trigger = screen.getByLabelText(/Actions for The Test Book/);
		await fireEvent.click(trigger);
		const item = await screen.findByRole('menuitem', { name: /Mark as read/ });
		await waitFor(() => {
			expect(document.activeElement).toBe(item);
		});

		await fireEvent.keyDown(window, { key: 'Tab' });
		await waitFor(() => {
			expect(screen.queryByRole('menuitem', { name: /Mark as read/ })).toBeNull();
		});
		expect(document.activeElement).toBe(trigger);
	});

	it('disables the trigger while a mark-read is pending', () => {
		render(BookCard, {
			props: {
				book: mockBook({ reading_status: 'want_to_read' }),
				onClick: vi.fn(),
				onMarkRead: vi.fn(),
				markReadPending: true
			}
		});
		expect(screen.getByLabelText(/Actions for The Test Book/)).toBeDisabled();
	});
});
