import type { Page, Request, Route } from '@playwright/test';

/**
 * Deterministic stand-ins for the external book sources.
 *
 * The missing-metadata lookup in the edit drawer reads candidates from the
 * import search stream and, when a cover is chosen, pulls it through the cover
 * import endpoint. Both are answered here so a spec never waits on Open
 * Library, Google Books, or Hardcover, and so candidate values can be asserted
 * exactly. The shapes mirror `BookImportCandidate` and `SearchStage` in
 * `src/lib/types.ts`; they are repeated because the E2E tsconfig has no alias
 * to the app sources.
 */
export interface ImportCandidate {
	title: string;
	subtitle: string | null;
	author: string | null;
	authors: string[] | null;
	isbn: string | null;
	cover_url: string | null;
	publisher: string | null;
	published_year: number | null;
	page_count: number | null;
	language: string | null;
	tags: string | null;
	blurb: string | null;
	source: string;
}

/** One edition, complete enough to fill every field the panel offers. */
export function candidate(overrides: Partial<ImportCandidate> = {}): ImportCandidate {
	return {
		title: 'Dune',
		subtitle: null,
		author: 'Frank Herbert',
		authors: ['Frank Herbert'],
		isbn: '9780441013593',
		cover_url: null,
		publisher: 'Harper Voyager',
		published_year: 1998,
		page_count: 412,
		language: 'EN',
		tags: null,
		blurb: null,
		source: 'hardcover',
		...overrides
	};
}

/** A second printing of the same title, listed as another edition choice. */
export function otherCandidate(overrides: Partial<ImportCandidate> = {}): ImportCandidate {
	return candidate({
		publisher: 'Pygmalion',
		published_year: 1990,
		page_count: 512,
		language: 'EN',
		source: 'open_library',
		...overrides
	});
}

/**
 * An edition cover that lives on a pretend provider. Nothing is ever fetched
 * from it unless `stubCandidateCoverImage` is registered as well.
 */
export const EXTERNAL_COVER_URL = 'https://covers.example.test/dune-1998.jpg';

/**
 * Answer the candidate cover image itself.
 *
 * The edition list renders a thumbnail for every candidate with a cover, so
 * without this the browser would resolve a hostname that does not exist.
 */
export async function stubCandidateCoverImage(page: Page): Promise<void> {
	await page.route(EXTERNAL_COVER_URL, (route) =>
		route.fulfill({
			status: 200,
			contentType: 'image/svg+xml',
			body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="12"></svg>'
		})
	);
}

/**
 * Answer the import candidate stream with the given editions.
 *
 * The body uses real server-sent-event framing, so the panel parses the mock
 * through the same code path it uses against the backend.
 */
export async function mockImportSearchStream(page: Page, candidates: ImportCandidate[]): Promise<void> {
	const events = [
		{ stage: 'hardcover', status: 'searching' },
		{ stage: 'hardcover', status: 'done', count: candidates.length },
		{ stage: 'complete', results: candidates }
	]
		.map((event) => `data: ${JSON.stringify(event)}\n\n`)
		.join('');

	await page.route('**/api/import/search/stream*', (route) =>
		route.fulfill({
			status: 200,
			headers: { 'Content-Type': 'text/event-stream' },
			body: events
		})
	);
}

/**
 * Answer the import candidate stream with one `done` event per source.
 *
 * `mockImportSearchStream` reports a single source, so every progress line it
 * produces carries the same count. A spec that shows the per source lines with
 * different numbers, which is what the plural of `import.resultCount` is
 * rendered against, needs each source to answer with its own count.
 */
export async function mockSourceCountStream(
	page: Page,
	counts: Record<string, number>,
	candidates: ImportCandidate[]
): Promise<void> {
	const events = [
		...Object.entries(counts).flatMap(([stage, count]) => [
			{ stage, status: 'searching' },
			{ stage, status: 'done', count }
		]),
		{ stage: 'complete', results: candidates }
	]
		.map((event) => `data: ${JSON.stringify(event)}\n\n`)
		.join('');

	await page.route('**/api/import/search/stream*', (route) =>
		route.fulfill({
			status: 200,
			headers: { 'Content-Type': 'text/event-stream' },
			body: events
		})
	);
}

/**
 * Answer `POST /api/covers/import-url` with a stored local cover path.
 *
 * The default is an asset the frontend really serves, so the drawer preview
 * loads instead of logging a broken image.
 */
export async function mockCoverImport(page: Page, coverUrl = '/placeholder-cover.svg'): Promise<string> {
	await page.route('**/api/covers/import-url', (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({ cover_url: coverUrl })
		})
	);
	return coverUrl;
}

/**
 * Answer `POST /api/covers/import-url` only when the test says so.
 *
 * A cover import that takes seconds is what opens the window where the user can
 * pick another edition or untick a field after pressing Apply. The spec holds
 * the request, changes the selection, releases it, and then checks that the
 * superseded apply wrote nothing.
 */
export async function holdCoverImport(page: Page): Promise<{ release: () => Promise<void> }> {
	const pending: Route[] = [];
	await page.route('**/api/covers/import-url', (route) => {
		pending.push(route);
	});
	return {
		release: async () => {
			const routes = pending.splice(0, pending.length);
			for (const route of routes) {
				await route.fulfill({
					status: 200,
					contentType: 'application/json',
					body: JSON.stringify({ cover_url: '/placeholder-cover.svg' })
				});
			}
		}
	};
}

/**
 * Record every book update the page sends.
 *
 * Applying metadata must not touch the stored book, so a spec asserts the list
 * stays empty, then that saving appends exactly one PATCH.
 */
export function trackBookUpdates(page: Page): Request[] {
	const requests: Request[] = [];
	page.on('request', (request) => {
		if (
			(request.method() === 'PATCH' || request.method() === 'PUT') &&
			/\/api\/books\/\d+/.test(request.url())
		) {
			requests.push(request);
		}
	});
	return requests;
}
