import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/svelte';
import StatisticsPage from './+page.svelte';
import type { StatisticsResponse } from '#lib/types.js';

const mockStatisticsGet = vi.fn();
const mockGetPagesPerDay = vi.fn();
vi.mock('#lib/api.js', () => ({
	api: {
		statistics: {
			get: (...args: unknown[]) => mockStatisticsGet(...args),
			getPagesPerDay: (...args: unknown[]) => mockGetPagesPerDay(...args),
		},
	}
}));

function createMockStats(overrides?: Partial<StatisticsResponse>): StatisticsResponse {
	return {
		total_books: 3,
		total_authors: 2,
		avg_books_per_month: 1,
		busiest_month: '2026-01',
		busiest_month_count: 2,
		avg_page_count: 200,
		most_popular_language: 'EN',
		most_popular_language_count: 3,
		language_distribution: [{ language: 'EN', count: 3 }],
		status_distribution: { want_to_read: 1, currently_reading: 0, read: 2, did_not_finish: 0 },
		acquisition_status_distribution: { owned: 2, borrowed: 1, digital_access: 0, to_acquire: 1, not_owned_anymore: 3 },
		medium_distribution: [],
		page_buckets: { pages_to_read: 100, pages_read: 200, pages_wasted: 0 },
		pages_read_per_month: [],
		books_finished_per_month: [],
		books_finished_per_year: [],
		top_authors: [],
		books_with_rating: 0,
		books_without_rating: 0,
		average_rating: null,
		top_rated_books: [],
		worst_rated_books: [],
		...overrides,
	};
}

function closestGrid(el: Element | null): Element | null {
	return el?.closest('.grid') ?? null;
}

/** The colour classes of the stacked bar segments of a chart card, in order. */
function barClasses(cardHeading: string): string[] {
	const card = screen.getByText(cardHeading).closest('.card');
	const bar = card?.querySelector('[role="img"]');
	return Array.from(bar?.children ?? []).map((child) => child.className);
}

/** The legend of a chart card as swatch class plus "label: value" text, in order. */
function legendEntries(cardHeading: string): { swatch: string; text: string }[] {
	const card = screen.getByText(cardHeading).closest('.card');
	const legend = card?.querySelector('.flex.flex-wrap.gap-3');
	return Array.from(legend?.children ?? []).map((entry) => ({
		swatch: entry.querySelector('span')?.className ?? '',
		text: entry.textContent?.trim() ?? ''
	}));
}

describe('StatisticsPage', () => {
	beforeEach(() => {
		mockGetPagesPerDay.mockRejectedValue(new Error('no calendar data'));
	});

	it('renders acquisition status distribution and books by status in the same grid', async () => {
		mockStatisticsGet.mockResolvedValue(createMockStats());

		render(StatisticsPage);

		await waitFor(() => {
			expect(screen.getByText('Books by Ownership')).toBeInTheDocument();
		});

		const ownershipCard = screen.getByText('Books by Ownership').closest('.card');
		const statusCard = screen.getByText('Books by Status').closest('.card');
		expect(ownershipCard).toBeInTheDocument();
		expect(statusCard).toBeInTheDocument();
		expect(closestGrid(ownershipCard)).toBe(closestGrid(statusCard));

		expect(screen.getByText('Owned: 2')).toBeInTheDocument();
		expect(screen.getByText('Borrowed: 1')).toBeInTheDocument();
		expect(screen.getByText('Needs to be acquired: 1')).toBeInTheDocument();
		expect(screen.getByText('Not owned anymore: 3')).toBeInTheDocument();
		expect(screen.queryByText('Digital access: 0')).not.toBeInTheDocument();
	});

	it('renders page buckets in the same grid as acquisition distribution', async () => {
		mockStatisticsGet.mockResolvedValue(createMockStats());

		render(StatisticsPage);

		await waitFor(() => {
			expect(screen.getByText('Page Statistics')).toBeInTheDocument();
		});

		const ownershipCard = screen.getByText('Books by Ownership').closest('.card');
		const pageBucketsCard = screen.getByText('Page Statistics').closest('.card');
		expect(pageBucketsCard).toBeInTheDocument();
		expect(closestGrid(ownershipCard)).toBe(closestGrid(pageBucketsCard));

		expect(screen.getByText('Pages to Read: 100')).toBeInTheDocument();
		expect(screen.getByText('Pages Read: 200')).toBeInTheDocument();
	});

	it('shows no acquisition segments when all acquisition counts are zero', async () => {
		mockStatisticsGet.mockResolvedValue(
			createMockStats({
				status_distribution: { want_to_read: 1, currently_reading: 0, read: 0, did_not_finish: 0 },
				acquisition_status_distribution: { owned: 0, borrowed: 0, digital_access: 0, to_acquire: 0, not_owned_anymore: 0 },
			})
		);

		render(StatisticsPage);

		await waitFor(() => {
			expect(screen.getByText('Books by Ownership')).toBeInTheDocument();
		});

		expect(screen.queryByText('Owned: 0')).not.toBeInTheDocument();
		expect(screen.queryByText('Not owned anymore: 0')).not.toBeInTheDocument();
	});

	it('pairs each ownership legend entry with its count and chart colour, in enum order', async () => {
		// The ownership chart pairs three things per state: the label from the
		// shared possession table, the count from the distribution, and the
		// chart colour from the page's own colour record. Swapping two colour
		// record entries or two label keys is invisible to every other test,
		// so the pairing is asserted literally, in the order the chart has to
		// render it (zero counts drop out; digital_access is zero here).
		mockStatisticsGet.mockResolvedValue(createMockStats());

		render(StatisticsPage);

		await waitFor(() => {
			expect(screen.getByText('Books by Ownership')).toBeInTheDocument();
		});

		expect(barClasses('Books by Ownership')).toEqual([
			'h-full bg-primary',
			'h-full bg-secondary',
			'h-full bg-warning',
			'h-full bg-neutral'
		]);
		expect(legendEntries('Books by Ownership')).toEqual([
			{ swatch: 'inline-block w-3 h-3 rounded bg-primary', text: 'Owned: 2' },
			{ swatch: 'inline-block w-3 h-3 rounded bg-secondary', text: 'Borrowed: 1' },
			{ swatch: 'inline-block w-3 h-3 rounded bg-warning', text: 'Needs to be acquired: 1' },
			{ swatch: 'inline-block w-3 h-3 rounded bg-neutral', text: 'Not owned anymore: 3' }
		]);
	});

	it('labels the medium distribution legend from the shared medium table, in the order the API sent', async () => {
		// Medium colours are positional (the page cycles a palette over the
		// list the API returned), so this pins label-to-count pairing and the
		// palette order rather than a per-medium colour. The values are the
		// medium display strings; a swapped label key in the shared table
		// would put the wrong format name next to a count.
		mockStatisticsGet.mockResolvedValue(
			createMockStats({
				medium_distribution: [
					{ medium: 'Print', count: 1 },
					{ medium: 'eBook', count: 2 },
					{ medium: 'Audiobook', count: 3 },
					{ medium: 'Comic / Graphic Novel', count: 4 },
					{ medium: 'Magazine / Newspaper', count: 5 }
				]
			})
		);

		render(StatisticsPage);

		await waitFor(() => {
			expect(screen.getByText('Medium Distribution')).toBeInTheDocument();
		});

		expect(barClasses('Medium Distribution')).toEqual([
			'h-full bg-primary',
			'h-full bg-secondary',
			'h-full bg-accent',
			'h-full bg-info',
			'h-full bg-success'
		]);
		expect(legendEntries('Medium Distribution')).toEqual([
			{ swatch: 'inline-block w-3 h-3 rounded bg-primary', text: 'Print: 1' },
			{ swatch: 'inline-block w-3 h-3 rounded bg-secondary', text: 'eBook: 2' },
			{ swatch: 'inline-block w-3 h-3 rounded bg-accent', text: 'Audiobook: 3' },
			{ swatch: 'inline-block w-3 h-3 rounded bg-info', text: 'Comic / Graphic Novel: 4' },
			{ swatch: 'inline-block w-3 h-3 rounded bg-success', text: 'Magazine / Newspaper: 5' }
		]);
	});
});
