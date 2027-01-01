import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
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

	it('keeps the card menu bubble at a 208px minimum and never a fixed width', async () => {
		render(BookCard, {
			props: {
				book: mockBook({ reading_status: 'want_to_read' }),
				onClick: vi.fn(),
				onMarkRead: vi.fn(),
				onMarkCurrentlyReading: vi.fn()
			}
		});
		await fireEvent.click(screen.getByLabelText(/Actions for The Test Book/));
		const menu = await screen.findByRole('menu');

		// The sizing contract, at class level: the test DOM runs no CSS
		// layout, so these assertions pin the classes the bubble is sized
		// by, while the rendered pixels are the browser suite's job. The
		// two halves are separate assertions, so a future edit that undoes
		// either one fails on its own line.
		//
		// Half one, the floor. min-w-52 is Tailwind's
		// calc(var(--spacing) * 52) with --spacing at 0.25rem, so 13rem,
		// which is the 208px the bubble used to be pinned to. daisyUI's
		// .menu declares no min-width, so nothing overrides this and a
		// short-label locale such as Chinese gets no narrower a menu than
		// it had.
		expect(Array.from(menu.classList).filter((cls) => /^min-w-/.test(cls))).toEqual(['min-w-52']);

		// Half two, independent of the first: no fixed width class may come
		// back. The entries refuse to wrap, so a pinned bubble cannot grow
		// and the longer German currently-reading label is drawn outside it,
		// over the card behind. The bubble's own width is fit-content and
		// max-w-[80vw] stays the cap.
		expect(Array.from(menu.classList).filter((cls) => /^w-(?:\d|\[)/.test(cls))).toEqual([]);

		// Half three, the widened ban. Half two's regex only rejects bare
		// numeric and arbitrary w- classes, so w-full, w-auto, w-screen and
		// responsive variants such as md:w-52 or sm:w-64 slip through while
		// still pinning the absolutely positioned bubble to an effective
		// fixed width, the exact bug the line above claims to prevent. Here
		// every width utility counts, responsive variant prefixes included,
		// and the only one allowed is the single unprefixed w-fit. min-w-*
		// and max-w-* do not match because their tokens start with min-/max-.
		const classes = Array.from(menu.classList);
		expect(classes.filter((cls) => /^(?:[a-z0-9-]+:)*w-/.test(cls))).toEqual(['w-fit']);

		// Half four, presence of the two growth guards the comments above
		// describe: the content sizing itself and the viewport cap.
		expect(classes).toContain('w-fit');
		expect(classes).toContain('max-w-[80vw]');

		// Half five, the seed constant and the floor class stay in step, as
		// the comment at MENU_MIN_WIDTH_PX in the component demands. The
		// constant is module-private and stays that way (no test-only
		// export), so this pins its literal from the component source text
		// and ties it to the min-w-52 class asserted in half one: Tailwind
		// resolves min-w-<n> to n * 0.25rem, that is n * 4 px at the
		// default 16px root font size.
		// The URL of this test file is derived textually because the jsdom
		// global URL is not Node's, so fs helpers reject its instances.
		const componentDir = decodeURIComponent(
			import.meta.url.slice('file:'.length, import.meta.url.lastIndexOf('/'))
		);
		const menuSource = readFileSync(join(componentDir, 'BookCardMenu.svelte'), 'utf8');
		const seedMatch = /MENU_MIN_WIDTH_PX\s*=\s*(\d+)/.exec(menuSource);
		expect(seedMatch?.[1]).toBeDefined();
		const floorMatch = /(?:^|\s)min-w-(\d+)(?:\s|$)/.exec(` ${classes.join(' ')} `);
		expect(floorMatch?.[1]).toBeDefined();
		expect(Number(seedMatch?.[1])).toBe(Number(floorMatch?.[1]) * 4);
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
				quickActionPending: true
			}
		});
		expect(screen.getByLabelText(/Actions for The Test Book/)).toBeDisabled();
	});
});

describe('BookCard quick mark-as-currently-reading menu entry', () => {
	it('shows both entries for want_to_read books, mark-read first', async () => {
		render(BookCard, {
			props: {
				book: mockBook({ reading_status: 'want_to_read' }),
				onClick: vi.fn(),
				onMarkRead: vi.fn(),
				onMarkCurrentlyReading: vi.fn()
			}
		});
		await fireEvent.click(screen.getByLabelText(/Actions for The Test Book/));
		await screen.findByRole('menuitem', { name: /Mark as read/ });
		const items = screen.getAllByRole('menuitem');
		expect(items).toHaveLength(2);
		expect(items[0]).toHaveTextContent(/Mark as read/);
		expect(items[1]).toHaveTextContent(/Mark as currently reading/);
	});

	it('shows only the mark-read entry for currently_reading books', async () => {
		render(BookCard, {
			props: {
				book: mockBook({ reading_status: 'currently_reading' }),
				onClick: vi.fn(),
				onMarkRead: vi.fn(),
				onMarkCurrentlyReading: vi.fn()
			}
		});
		await fireEvent.click(screen.getByLabelText(/Actions for The Test Book/));
		await screen.findByRole('menuitem', { name: /Mark as read/ });
		expect(screen.queryByRole('menuitem', { name: /Mark as currently reading/ })).toBeNull();
		expect(screen.getAllByRole('menuitem')).toHaveLength(1);
	});

	it('shows only the mark-read entry for want_to_read when no currently-reading handler is passed', async () => {
		// A caller that passes only onMarkRead must not be offered a dead
		// second entry, mirroring the mount gate on onMarkRead.
		render(BookCard, {
			props: {
				book: mockBook({ reading_status: 'want_to_read' }),
				onClick: vi.fn(),
				onMarkRead: vi.fn()
			}
		});
		await fireEvent.click(screen.getByLabelText(/Actions for The Test Book/));
		await screen.findByRole('menuitem', { name: /Mark as read/ });
		expect(screen.queryByRole('menuitem', { name: /Mark as currently reading/ })).toBeNull();
		expect(screen.getAllByRole('menuitem')).toHaveLength(1);
	});

	it('shows no menu at all for read or did-not-finish books', () => {
		for (const status of ['read', 'did_not_finish'] as const) {
			const { unmount } = render(BookCard, {
				props: {
					book: mockBook({ reading_status: status }),
					onClick: vi.fn(),
					onMarkRead: vi.fn(),
					onMarkCurrentlyReading: vi.fn()
				}
			});
			expect(screen.queryByLabelText(/Actions for The Test Book/)).toBeNull();
			unmount();
		}
	});

	it('keeps focus on the mark-read entry when opening a two-entry menu', async () => {
		render(BookCard, {
			props: {
				book: mockBook({ reading_status: 'want_to_read' }),
				onClick: vi.fn(),
				onMarkRead: vi.fn(),
				onMarkCurrentlyReading: vi.fn()
			}
		});
		await fireEvent.click(screen.getByLabelText(/Actions for The Test Book/));
		const markRead = await screen.findByRole('menuitem', { name: /Mark as read/ });
		await waitFor(() => {
			expect(document.activeElement).toBe(markRead);
		});
	});

	it('calls onMarkCurrentlyReading with the book and not the card click handler', async () => {
		const onClick = vi.fn();
		const onMarkCurrentlyReading = vi.fn();
		const book = mockBook({ reading_status: 'want_to_read' });
		render(BookCard, {
			props: { book, onClick, onMarkRead: vi.fn(), onMarkCurrentlyReading }
		});

		await fireEvent.click(screen.getByLabelText(/Actions for The Test Book/));
		const item = await screen.findByRole('menuitem', { name: /Mark as currently reading/ });
		expect(onClick).not.toHaveBeenCalled();

		await fireEvent.click(item);
		expect(onMarkCurrentlyReading).toHaveBeenCalledWith(book);
		expect(onClick).not.toHaveBeenCalled();
	});
});

describe('BookCard menu keyboard navigation', () => {
	// Open a two-entry (want_to_read) or one-entry (currently_reading)
	// menu and wait until the first entry holds focus, mirroring what
	// openMenu() guarantees on open.
	async function openMenu(reading_status: 'want_to_read' | 'currently_reading') {
		render(BookCard, {
			props: {
				book: mockBook({ reading_status }),
				onClick: vi.fn(),
				onMarkRead: vi.fn(),
				onMarkCurrentlyReading: vi.fn()
			}
		});
		await fireEvent.click(screen.getByLabelText(/Actions for The Test Book/));
		const first = await screen.findByRole('menuitem', { name: /Mark as read/ });
		await waitFor(() => {
			expect(document.activeElement).toBe(first);
		});
		return screen.getAllByRole('menuitem');
	}

	it('moves focus to the second entry with ArrowDown and activates it with Enter', async () => {
		const onClick = vi.fn();
		const onMarkCurrentlyReading = vi.fn();
		const book = mockBook({ reading_status: 'want_to_read' });
		const user = userEvent.setup();
		render(BookCard, { props: { book, onClick, onMarkRead: vi.fn(), onMarkCurrentlyReading } });
		await fireEvent.click(screen.getByLabelText(/Actions for The Test Book/));
		const first = await screen.findByRole('menuitem', { name: /Mark as read/ });
		await waitFor(() => {
			expect(document.activeElement).toBe(first);
		});
		const second = screen.getAllByRole('menuitem')[1];
		expect(second).toHaveTextContent(/Mark as currently reading/);

		// fireEvent resolves to false exactly when a handler called
		// preventDefault(), pinning that the menu consumes the key
		// instead of letting the page scroll underneath it.
		expect(await fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })).toBe(false);
		expect(document.activeElement).toBe(second);

		// user-event, not fireEvent, because Enter activating a focused
		// button is a native browser behavior fireEvent does not emulate.
		await user.keyboard('{Enter}');
		expect(onMarkCurrentlyReading).toHaveBeenCalledWith(book);
		expect(onClick).not.toHaveBeenCalled();
	});

	it('wraps focus from the first entry to the last entry with ArrowUp', async () => {
		const items = await openMenu('want_to_read');
		expect(document.activeElement).toBe(items[0]);

		expect(await fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })).toBe(false);
		expect(document.activeElement).toBe(items[1]);
	});

	it('jumps to the last entry with End and to the first entry with Home', async () => {
		const items = await openMenu('want_to_read');

		expect(await fireEvent.keyDown(document.activeElement!, { key: 'End' })).toBe(false);
		expect(document.activeElement).toBe(items[1]);

		expect(await fireEvent.keyDown(document.activeElement!, { key: 'Home' })).toBe(false);
		expect(document.activeElement).toBe(items[0]);
	});

	it('wraps focus from the last entry back to the first with ArrowDown', async () => {
		const items = await openMenu('want_to_read');
		expect(items).toHaveLength(2);

		// Start from the last entry: ArrowDown from the first entry cannot
		// tell wrapping apart from clamping in a two-entry menu.
		await fireEvent.keyDown(document.activeElement!, { key: 'End' });
		expect(document.activeElement).toBe(items[1]);

		await fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
		expect(document.activeElement).toBe(items[0]);
	});

	it('keeps ArrowDown a harmless no-op on a one-entry menu', async () => {
		const items = await openMenu('currently_reading');
		expect(items).toHaveLength(1);

		await fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
		expect(document.activeElement).toBe(items[0]);

		await fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
		expect(document.activeElement).toBe(items[0]);

		await fireEvent.keyDown(document.activeElement!, { key: 'End' });
		expect(document.activeElement).toBe(items[0]);

		await fireEvent.keyDown(document.activeElement!, { key: 'Home' });
		expect(document.activeElement).toBe(items[0]);
	});
});
