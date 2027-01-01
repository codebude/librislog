import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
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

	it('keeps the list row menu bubble at a 208px minimum and never a fixed width', async () => {
		render(BookListItem, {
			props: {
				book: mockBook({ reading_status: 'want_to_read' }),
				onClick: vi.fn(),
				onMarkRead: vi.fn(),
				onMarkCurrentlyReading: vi.fn()
			}
		});
		await fireEvent.click(screen.getByLabelText(/Actions for The Test Book/));
		const menu = await screen.findByRole('menu');

		// The sizing contract, at class level, written out here rather than
		// shared with the card test so that weakening one copy cannot hush
		// the other: the test DOM runs no CSS layout, so these assertions
		// pin the classes the bubble is sized by and the rendered pixels
		// stay the browser suite's job.
		//
		// Half one, the floor. min-w-52 is Tailwind's
		// calc(var(--spacing) * 52) with --spacing at 0.25rem, so 13rem,
		// which is the 208px the bubble used to be pinned to. daisyUI's
		// .menu declares no min-width, so nothing overrides this and a
		// short-label locale such as Chinese gets no narrower a menu than
		// it had.
		expect(Array.from(menu.classList).filter((cls) => /^min-w-/.test(cls))).toEqual(['min-w-52']);

		// Half two, independent of the first: no fixed width class may come
		// back on the row's menu either. The entries refuse to wrap, so a
		// pinned bubble cannot grow and the longer German
		// currently-reading label is drawn outside it, over the row behind.
		// The bubble's own width is fit-content and max-w-[80vw] stays the
		// cap.
		expect(Array.from(menu.classList).filter((cls) => /^w-(?:\d|\[)/.test(cls))).toEqual([]);

		// Half three, the widened ban, written out here too so weakening one
		// copy cannot hush the other. Half two's regex only rejects bare
		// numeric and arbitrary w- classes, so w-full, w-auto, w-screen and
		// responsive variants such as md:w-52 or sm:w-64 slip through while
		// still pinning the absolutely positioned bubble to an effective
		// fixed width, the exact bug the line above claims to prevent. Here
		// every width utility counts, responsive variant prefixes included,
		// and the only one allowed is the single unprefixed w-fit. min-w-*
		// and max-w-* do not match because their tokens start with min-/max-.
		const classes = Array.from(menu.classList);
		expect(classes.filter((cls) => /^(?:[a-z0-9-]+:)*w-/.test(cls))).toEqual(['w-fit']);

		// Half four, presence of the two growth guards the comment above
		// describes: the content sizing itself and the viewport cap.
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

	it('disables the trigger while a mark-read is pending', () => {
		render(BookListItem, {
			props: {
				book: mockBook(),
				onClick: vi.fn(),
				onMarkRead: vi.fn(),
				quickActionPending: true
			}
		});
		expect(screen.getByLabelText(/Actions for The Test Book/)).toBeDisabled();
	});
});

describe('BookListItem quick mark-as-currently-reading menu entry', () => {
	it('shows both entries for want_to_read books, mark-read first', async () => {
		render(BookListItem, {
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
		render(BookListItem, {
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
		render(BookListItem, {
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
			const { unmount } = render(BookListItem, {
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

	it('calls onMarkCurrentlyReading with the book and not the item click handler', async () => {
		const onClick = vi.fn();
		const onMarkCurrentlyReading = vi.fn();
		const book = mockBook({ reading_status: 'want_to_read' });
		render(BookListItem, {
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

describe('BookListItem menu keyboard navigation', () => {
	// Open a two-entry (want_to_read) or one-entry (currently_reading)
	// menu and wait until the first entry holds focus, mirroring what
	// openMenu() guarantees on open.
	async function openMenu(reading_status: 'want_to_read' | 'currently_reading') {
		render(BookListItem, {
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
		render(BookListItem, { props: { book, onClick, onMarkRead: vi.fn(), onMarkCurrentlyReading } });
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
