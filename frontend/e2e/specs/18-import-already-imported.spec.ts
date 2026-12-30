import { test, expect } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { deleteAllBooks, updateProfileSettings } from '../fixtures/seed.api';
import { SEED_USER } from '../fixtures/seed-data';

// Issue #154: series volumes share title and author but carry their own ISBN.
// Only a canonical ISBN match may hard-block a search result; a title-and-author
// match alone is the advisory "Possibly already imported" warning with enabled
// buttons. The source search stream is mocked below, so no provider is contacted.
const SERIES_TITLE = 'E2E Culture Series Tome';
const SERIES_AUTHOR = 'Iain M. Banks E2E';
const TOME2_ISBN = '9780356507028';
const TOME3_ISBN = '9781857235806';
const TOME4_ISBN = '9781857236698';

interface CandidatePayload {
	title: string;
	subtitle: string | null;
	author: string | null;
	authors: string[];
	isbn: string | null;
	cover_url: string | null;
	publisher: string | null;
	published_year: number;
	page_count: number;
	language: string | null;
	tags: string | null;
	blurb: string | null;
	source: string;
}

function candidate(
	isbn: string,
	published_year: number,
	subtitle: string | null,
	source: CandidatePayload['source'] = 'open_library'
): CandidatePayload {
	return {
		title: SERIES_TITLE,
		subtitle,
		author: SERIES_AUTHOR,
		authors: [SERIES_AUTHOR],
		isbn,
		cover_url: null,
		publisher: null,
		published_year,
		page_count: 300,
		language: null,
		tags: null,
		blurb: null,
		source
	};
}

async function seedBook(
	page: import('@playwright/test').Page,
	isbn: string,
	title: string = SERIES_TITLE,
	author: string = SERIES_AUTHOR
) {
	const csrf = await page.request.get('/api/auth/csrf');
	const { csrf_token } = await csrf.json();
	const resp = await page.request.post('/api/books', {
		data: {
			title,
			author,
			isbn,
			page_count: 300,
			reading_status: 'want_to_read',
			acquisition_status: 'owned'
		},
		headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token }
	});
	expect(resp.ok()).toBeTruthy();
}

async function mockSearchStream(
	page: import('@playwright/test').Page,
	extraResults: CandidatePayload[] = []
) {
	const results = [
		candidate(TOME2_ISBN, 1987, 'Player of Games'),
		candidate(TOME3_ISBN, 1991, 'Use of Weapons'),
		candidate(TOME4_ISBN, 1994, 'Excession'),
		...extraResults
	];
	const body = `data: ${JSON.stringify({ stage: 'complete', results })}\n\n`;
	await page.route('**/api/import/search/stream**', (route) =>
		route.fulfill({
			status: 200,
			headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
			body
		})
	);
}

function groupRow(page: import('@playwright/test').Page, year: number) {
	return page.locator('.modal-box li').filter({ has: page.getByText(String(year), { exact: true }) });
}

// The helpers below match English and German labels: test 18.4 switches the
// account to German for a layout frame, and the suite shares one account.
async function openSearchTab(page: import('@playwright/test').Page) {
	const dialog = page.locator('.modal-box');
	await page.getByRole('button').filter({ hasText: /add book|buch hinzufügen/i }).first().click();
	await expect(dialog).toBeVisible();
	await dialog.getByRole('tab', { name: /Search & Import|Suchen & Importieren/ }).click();
	await dialog.locator('select[name="import-acquisition-status"]').selectOption('owned');
}

async function runSearch(page: import('@playwright/test').Page) {
	const dialog = page.locator('.modal-box');
	await dialog
		.getByPlaceholder(/Search by title or author|Nach Titel oder Autor/)
		.fill('culture series');
	await dialog.getByRole('button', { name: /^(Search|Suchen)$/ }).click();
	await expect(groupRow(page, 1987)).toBeVisible();
	await expect(groupRow(page, 1991)).toBeVisible();
	await expect(groupRow(page, 1994)).toBeVisible();
}

async function captureShot(page: import('@playwright/test').Page, name: string) {
	const dir = process.env.E2E_SHOT_DIR;
	if (!dir) return;
	await page.screenshot({ path: `${dir}/${name}.png`, fullPage: false });
}

// Geometry guards that toBeVisible()/toContainText() cannot provide: a badge
// whose pill overflows its row or collides with another pill still "passes"
// those. Each assertion here is measured against the real DOM boxes.
async function expectBadgeInsideRow(row: import('@playwright/test').Locator) {
	const rowBox = await row.boundingBox();
	const badgeBox = await row.locator('span.badge-warning').boundingBox();
	expect(rowBox, 'row box').not.toBeNull();
	expect(badgeBox, 'warning badge box').not.toBeNull();
	const r = rowBox!;
	const b = badgeBox!;
	expect(b.x).toBeGreaterThanOrEqual(r.x);
	expect(b.y).toBeGreaterThanOrEqual(r.y);
	expect(b.x + b.width).toBeLessThanOrEqual(r.x + r.width);
	expect(b.y + b.height).toBeLessThanOrEqual(r.y + r.height);
	const selected = row.locator('span.badge-primary');
	if ((await selected.count()) > 0) {
		const s = (await selected.boundingBox())!;
		expect(s).not.toBeNull();
		const overlaps =
			b.x < s.x + s.width && s.x < b.x + b.width && b.y < s.y + s.height && s.y < b.y + b.height;
		expect(overlaps, 'warning badge overlaps the selected badge').toBe(false);
	}
}

async function expectNoHorizontalScroll(locator: import('@playwright/test').Locator) {
	await expect
		.poll(() => locator.evaluate((el) => el.scrollWidth - el.clientWidth))
		.toBe(0);
}

test.describe('Import already-imported marker (issue #154)', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
		await deleteAllBooks(page);
		await seedBook(page, TOME2_ISBN);
		await seedBook(page, TOME3_ISBN);
		await mockSearchStream(page);
		await page.goto('/library');
	});

	test('18.1 seeded ISBNs badge hard, the new ISBN badges soft and stays importable', async ({ page }) => {
		await openSearchTab(page);
		await runSearch(page);

		// Tomes 2 and 3: their ISBNs are in the library, the backend would 409.
		for (const year of [1987, 1991]) {
			const row = groupRow(page, year);
			await expect(row.getByText('Already imported', { exact: true })).toBeVisible();
			await expect(row.getByText('Possibly already imported', { exact: true })).toHaveCount(0);
			await expect(row.getByRole('button', { name: 'Imported', exact: true })).toBeDisabled();
			await expect(row.getByRole('button', { name: 'Add to Basket', exact: true })).toBeDisabled();
		}

		// Tome 4: its own ISBN, same title and author: advisory only, enabled.
		const tome4 = groupRow(page, 1994);
		await tome4.scrollIntoViewIfNeeded();
		await expect(tome4.getByText('Possibly already imported', { exact: true })).toBeVisible();
		await expect(tome4.getByText('Already imported', { exact: true })).toHaveCount(0);
		await expect(tome4.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
		await expect(tome4.getByRole('button', { name: 'Add to Basket', exact: true })).toBeEnabled();

		await captureShot(page, '18-both-badges-1280');

		// Leave no residue: the suite shares one seeded account.
		await deleteAllBooks(page);
	});

	test('18.2 importing the soft-badged volume persists it and re-search badges it hard', async ({ page }) => {
		await openSearchTab(page);
		await runSearch(page);

		await groupRow(page, 1994).getByRole('button', { name: 'Add', exact: true }).click();

		// The dialog closes on success; the volume is really in the library.
		await expect(page.locator('.modal-box')).toHaveCount(0);
		const apiResp = await page.request.get(`/api/books?q=${encodeURIComponent(SERIES_TITLE)}`);
		const stored = (await apiResp.json()).books.map((b: { isbn: string | null }) => b.isbn);
		expect(stored).toContain(TOME4_ISBN);

		// The library list shows it too, on the All tab. The beforeEach wiped
		// the account, so the library now holds exactly this title three times
		// (two seeded volumes plus the imported one); no search interaction is
		// needed to make the assertion specific.
		await page.goto('/library?status=all');
		await expect(page.getByText(SERIES_TITLE).first()).toBeVisible();
		await expect(page.locator('button.card h2', { hasText: SERIES_TITLE })).toHaveCount(3);

		// Re-searching in a fresh dialog now badges tome 4 hard.
		await openSearchTab(page);
		await runSearch(page);
		const tome4 = groupRow(page, 1994);
		await expect(tome4.getByText('Already imported', { exact: true })).toBeVisible();
		await expect(tome4.getByText('Possibly already imported', { exact: true })).toHaveCount(0);
		await expect(tome4.getByRole('button', { name: 'Imported', exact: true })).toBeDisabled();

		await captureShot(page, '18-reimported-hard-1280');

		// Leave no residue: the suite shares one seeded account.
		await deleteAllBooks(page);
	});

	test('18.3 the advisory warning rides into the basket and Import Basket commits the volume', async ({
		page
	}) => {
		// First e2e coverage of the basket commit path at all: the warning shown
		// next to a soft-badged search result must follow the item into the
		// basket (the search list is unmounted once the Basket tab is open), and
		// Import Basket must then persist exactly that book.
		await openSearchTab(page);
		await runSearch(page);

		const tome4 = groupRow(page, 1994);
		await tome4.scrollIntoViewIfNeeded();
		await tome4.getByRole('button', { name: 'Add to Basket', exact: true }).click();

		const dialog = page.locator('.modal-box');
		const basketTab = dialog.getByRole('tab', { name: /Basket/ });
		await expect(basketTab).toContainText('1');
		await basketTab.click();

		// The basket row carries the warning, before Import Basket is pressed.
		const basketRow = dialog.locator('li').filter({ has: page.getByText(SERIES_TITLE) });
		await expect(basketRow.getByText('Possibly already imported', { exact: true })).toBeVisible();
		await captureShot(page, '18-basket-warning-1280');

		const importResp = page.waitForResponse(
			(r) =>
				r.url().endsWith('/api/import') &&
				r.request().method() === 'POST' &&
				r.status() === 201 // the import endpoint answers 201 Created
		);
		await dialog.getByRole('button', { name: 'Import Basket', exact: true }).click();
		await importResp;

		const apiResp = await page.request.get(`/api/books?q=${encodeURIComponent(SERIES_TITLE)}`);
		const stored = (await apiResp.json()).books.map((b: { isbn: string | null }) => b.isbn);
		expect(stored).toContain(TOME4_ISBN);

		await deleteAllBooks(page);
	});

	test('18.4 a German soft group expands cleanly at phone width', async ({ page }) => {
		// Layout guard with real geometry: at 390px the 33-char German warning
		// pill must stay inside its own edition row, must not collide with the
		// selected pill, and neither the rows nor the results list may scroll
		// sideways.
		await updateProfileSettings(page, { language: 'de' });
		await page.setViewportSize({ width: 390, height: 844 });
		await mockSearchStream(page, [candidate(TOME4_ISBN, 1994, 'Excession', 'hardcover')]);
		await page.reload();

		try {
			await openSearchTab(page);
			await runSearch(page);

			const tome4 = groupRow(page, 1994);
			await tome4.scrollIntoViewIfNeeded();
			await expect(
				tome4.getByText('Vermutlich importiert', { exact: true })
			).toBeVisible();
			await captureShot(page, '18-de-group-badge-390');

			await tome4.getByRole('button', { name: 'Ausgaben anzeigen' }).click();
			const openLib = tome4.getByRole('button', { name: /^Open Library/ });
			const hardcover = tome4.getByRole('button', { name: /^Hardcover/ });
			await expect(openLib).toBeVisible();
			await expect(hardcover).toBeVisible();
			await expect(openLib).toContainText('Vermutlich importiert');
			await expect(hardcover).toContainText('Vermutlich importiert');

			// Geometry at the phone width the layout fixes target.
			await expectBadgeInsideRow(openLib);
			await expectBadgeInsideRow(hardcover);
			await expectNoHorizontalScroll(openLib);
			await expectNoHorizontalScroll(hardcover);
			await expectNoHorizontalScroll(page.locator('.modal-box ul').first());

			// Put both expanded edition rows in view for the frame.
			await hardcover.scrollIntoViewIfNeeded();
			await captureShot(page, '18-de-soft-expanded-390');
		} finally {
			// Restore the account language for the rest of the suite.
			await updateProfileSettings(page, { language: 'en' });
			await deleteAllBooks(page);
		}
	});

	test('18.5 one shared-ISBN group badges every edition, probing pair from ISBN 9782221285695', async ({
		page
	}) => {
		// Live capture: BnF reports the series title with an inverted author
		// name, Hardcover reports the volume title; both carry the same ISBN
		// and groupCandidates puts them in one group. The library holds the
		// volume title under the neighbouring ISBN (a different edition), so
		// only the Hardcover half matches by title and authors. The group is
		// one book: after the fix every edition row carries the advisory badge.
		const PROBE_ISBN = '9782221285695';
		const LIBRARY_ISBN = '9782221285694';
		const bnf: CandidatePayload = {
			...candidate(PROBE_ISBN, 2015, 'la promise. tome 2', 'bnf'),
			title: "Les Mystères d'Eversand",
			author: 'Dixen, Victor',
			authors: ['Dixen, Victor']
		};
		const hardcover: CandidatePayload = {
			...candidate(PROBE_ISBN, 2015, null, 'hardcover'),
			title: 'La promise',
			author: 'Victor Dixen',
			authors: ['Victor Dixen']
		};
		await mockSearchStream(page, [bnf, hardcover]);
		await seedBook(page, LIBRARY_ISBN, 'La promise', 'Victor Dixen');

		await openSearchTab(page);
		await runSearch(page);

		const group = page.locator('.modal-box li').filter({ has: page.getByText('2015', { exact: true }) });
		await expect(group.getByText('Possibly already imported', { exact: true })).toHaveCount(1);
		await expect(group.getByText('Already imported', { exact: true })).toHaveCount(0);

		await group.getByRole('button', { name: 'Show editions' }).click();
		const bnfRow = group.getByRole('button', { name: /^BnF/ });
		const hardcoverRow = group.getByRole('button', { name: /^Hardcover/ });
		await expect(bnfRow).toBeVisible();
		await expect(hardcoverRow).toBeVisible();
		await expect(bnfRow).toContainText('Possibly already imported');
		await expect(hardcoverRow).toContainText('Possibly already imported');
		// Badges inside the group: one group badge plus one per edition row.
		await expect(group.getByText('Possibly already imported', { exact: true })).toHaveCount(3);

		await group.scrollIntoViewIfNeeded();
		await captureShot(page, '18-expanded-both-variant-badges-1280');

		await deleteAllBooks(page);
	});

	test('18.6 an expanded clear group keeps its full meta line inside the row at phone width (de)', async ({
		page
	}) => {
		// The common case the flex-wrap and min-w-24 fixes touch: an expanded
		// group with no verdict badge at all, carrying the longest available
		// source label (Deutsche Nationalbibliothek) and the full meta string
		// (year, language, pages, ISBN), rows wearing only the selected pill.
		await updateProfileSettings(page, { language: 'de' });
		await page.setViewportSize({ width: 390, height: 844 });
		const dnb: CandidatePayload = {
			...candidate('9780000000001', 2020, 'Ein Nebenwerk', 'dnb'),
			title: 'E2E Eigenständiges Werk',
			author: 'Adelbert E2E',
			authors: ['Adelbert E2E'],
			language: 'DE'
		};
		const hardcoverTwin: CandidatePayload = { ...dnb, source: 'hardcover' };
		await mockSearchStream(page, [dnb, hardcoverTwin]);
		await page.reload();

		try {
			await openSearchTab(page);
			await runSearch(page);

			const group = page
				.locator('.modal-box li')
				.filter({ has: page.getByText('2020', { exact: true }) });
			await group.scrollIntoViewIfNeeded();
			// A clear group: no verdict pill of either tier anywhere inside it.
			await expect(group.locator('span.badge-warning')).toHaveCount(0);
			await expect(group.locator('span.badge-success')).toHaveCount(0);

			await group.getByRole('button', { name: 'Ausgaben anzeigen' }).click();
			const dnbRow = group.getByRole('button', { name: /^Deutsche Nationalbibliothek/ });
			const hardcoverRow = group.getByRole('button', { name: /^Hardcover/ });
			await expect(dnbRow).toBeVisible();
			await expect(hardcoverRow).toBeVisible();
			// Full meta string is present in the row.
			await expect(dnbRow).toContainText('2020');
			await expect(dnbRow).toContainText('DE');
			await expect(dnbRow).toContainText('300 Seiten');
			await expect(dnbRow).toContainText('9780000000001');
			// The selected pill is the only badge on the selected row.
			await expect(dnbRow.locator('span.badge-primary')).toHaveCount(1);

			// Same horizontal containment as the soft-group test.
			await expectNoHorizontalScroll(dnbRow);
			await expectNoHorizontalScroll(hardcoverRow);
			await expectNoHorizontalScroll(page.locator('.modal-box ul').first());

			await hardcoverRow.scrollIntoViewIfNeeded();
			await captureShot(page, '18-de-clear-expanded-390');
		} finally {
			await updateProfileSettings(page, { language: 'en' });
			await deleteAllBooks(page);
		}
	});

	test('18.7 a book added by another client badges the open dialog on the next search', async ({
		page
	}) => {
		// The dialog stays mounted the whole test: no close, no reload. That is
		// what separates this from the re-search in 18.2, which closes the
		// dialog and so remounts the component, and remounting refreshes the
		// duplicate lookups anyway. Here the book enters through the page's own
		// API request, a stand-in for a second client, tab or device.
		await openSearchTab(page);
		await runSearch(page);

		const tome4 = groupRow(page, 1994);
		await tome4.scrollIntoViewIfNeeded();
		await expect(tome4.getByText('Possibly already imported', { exact: true })).toBeVisible();
		await expect(tome4.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();

		// Another client adds tome 4 while the dialog is open.
		await seedBook(page, TOME4_ISBN);

		// Same mounted dialog, same mocked stream, search again.
		await runSearch(page);
		await expect(page.locator('.modal-box')).toHaveCount(1);

		await expect(tome4.getByText('Already imported', { exact: true })).toBeVisible();
		await expect(tome4.getByText('Possibly already imported', { exact: true })).toHaveCount(0);
		await expect(tome4.getByRole('button', { name: 'Imported', exact: true })).toBeDisabled();
		await expect(tome4.getByRole('button', { name: 'Add to Basket', exact: true })).toBeDisabled();

		await captureShot(page, '18-live-refresh-1280');

		await deleteAllBooks(page);
	});
});
