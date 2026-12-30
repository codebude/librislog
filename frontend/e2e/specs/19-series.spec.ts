import { test, expect, type Page } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { deleteAllBooks, getBookId, seedBooks } from '../fixtures/seed.api';
import { SEED_USER, SEED_BOOKS } from '../fixtures/seed-data';
import { LibraryPage } from '../fixtures/pages/library.page';

/**
 * Series and volume across the three surfaces that show them (plan 93 8.3,
 * 8.4 and 8.5): the two cells of the book edit drawer, the pair in the manual
 * add book form, and the bulk Series control of the Mass Tag Editor, plus the
 * Series sort of the library.
 */

/** Writes a named screenshot of the page so a surface can be inspected. */
async function shoot(page: Page, name: string): Promise<void> {
	await page.screenshot({ path: `test-results/e2e-series/${name}.png`, fullPage: true });
}

async function createBook(page: Page, book: { title: string; series?: string; volume_number?: number }): Promise<void> {
	const csrf = await page.request.get('/api/auth/csrf');
	const { csrf_token } = await csrf.json();
	const resp = await page.request.post('/api/books', {
		data: {
			title: book.title,
			author: 'E2E Author',
			page_count: 200,
			reading_status: 'want_to_read',
			series: book.series ?? null,
			volume_number: book.volume_number ?? null
		},
		headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token }
	});
	expect(resp.ok()).toBeTruthy();
}

/** The stored series and volume of one book, read straight from the API. */
async function storedPair(page: Page, title: string) {
	const id = await getBookId(page, title);
	const resp = await page.request.get(`/api/books/${id}`);
	expect(resp.ok()).toBeTruthy();
	const book = await resp.json();
	return { series: book.series, volume_number: book.volume_number };
}

/** The stored series of several books, keyed by title, null where none is set. */
async function seriesOf(page: Page, titles: string[]): Promise<Record<string, unknown>> {
	const resp = await page.request.get('/api/books?limit=200');
	expect(resp.ok()).toBeTruthy();
	const body = await resp.json();
	const stored: Record<string, unknown> = {};
	for (const title of titles) {
		const book = body.books.find((b: { title: string }) => b.title === title);
		stored[title] = book ? book.series : 'missing from the library';
	}
	return stored;
}

/**
 * True when all the named inputs belong to one and the same metadata grid,
 * which is the container of publication year and page count. A field moved to
 * a section of its own sits under another grid and breaks this.
 */
function shareOneGrid(page: Page, scope: string, names: string[]): Promise<boolean> {
	return page.evaluate(
		({ scope, names }) => {
			const grids = names.map(
				(name) => document.querySelector(`${scope} input[name="${name}"]`)?.closest('.grid') ?? null
			);
			return grids.every((grid) => grid !== null && grid === grids[0]);
		},
		{ scope, names }
	);
}

/** The confirmation dialog of the Mass Tag Editor batch action bar. */
const confirmDialogTitle = (page: Page) => page.locator('dialog.modal .modal-box h3');
const confirmDialogBody = (page: Page) => page.locator('dialog.modal .modal-box p').first();

test.describe('Series and volume fields', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
		await deleteAllBooks(page);
	});

	test('19.1 the drawer pair is in the metadata grid and reaches a saved book', async ({ page }) => {
		await createBook(page, { title: 'E2E Fresh Book Pair' });

		const library = new LibraryPage(page);
		await library.goto();
		const drawer = await library.openBookDrawer('E2E Fresh Book Pair');

		await expect(drawer.seriesInput()).toBeVisible();
		await expect(drawer.volumeInput()).toBeVisible();
		await expect(drawer.seriesInput()).toHaveValue('');
		await expect(drawer.volumeInput()).toHaveValue('');

		// Ordinary cells of the grid that already carries publisher, publication
		// year, page count and language, series before volume.
		await expect(drawer.metadataGridNames()).resolves.toEqual([
			'publisher',
			'published_year',
			'series',
			'volume_number',
			'page_count',
			'language'
		]);

		await drawer.seriesInput().fill('E2E Test Series');
		await drawer.volumeInput().fill('4');
		await shoot(page, '19-1-book-drawer-series-and-volume');

		await drawer.clickSave();
		await expect
			.poll(() => storedPair(page, 'E2E Fresh Book Pair'))
			.toEqual({ series: 'E2E Test Series', volume_number: 4 });

		await library.goto();
		const reopened = await library.openBookDrawer('E2E Fresh Book Pair');
		await expect(reopened.seriesInput()).toHaveValue('E2E Test Series');
		await expect(reopened.volumeInput()).toHaveValue('4');
	});

	test('19.2 the manual add form pair reaches the book it creates', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();

		await page.getByRole('button', { name: '+ Add Book' }).click();
		const modal = page.locator('.modal-box');
		const series = modal.getByLabel('Series', { exact: true });
		const volume = modal.getByLabel('Volume', { exact: true });
		await expect(series).toBeVisible();
		await expect(volume).toBeVisible();
		await expect(series).toHaveValue('');
		await expect(volume).toHaveValue('');

		// Same rule as the drawer: the pair shares the container of publication
		// year and page count rather than opening a section of its own.
		expect(await shareOneGrid(page, '.modal-box', ['published_year', 'series', 'volume_number', 'page_count'])).toBe(
			true
		);

		await modal.getByLabel('Title *').fill('E2E Added Book Pair');
		const authorInput = modal.getByRole('textbox', { name: /Author/ });
		await authorInput.fill('E2E Author');
		await authorInput.press('Enter');
		await modal.getByLabel(/Pages/).fill('240');
		await series.fill('E2E Added Series');
		await volume.fill('2');
		await shoot(page, '19-2-add-book-form-series-and-volume');

		await modal.getByRole('button', { name: 'Add Book' }).click();
		await expect
			.poll(() => storedPair(page, 'E2E Added Book Pair'))
			.toEqual({ series: 'E2E Added Series', volume_number: 2 });

		await library.goto();
		const drawer = await library.openBookDrawer('E2E Added Book Pair');
		await expect(drawer.seriesInput()).toHaveValue('E2E Added Series');
		await expect(drawer.volumeInput()).toHaveValue('2');
	});

	test('19.3 the bulk Series confirmation names the selection and cancel writes nothing', async ({ page }) => {
		const selected = ['Dune', 'Neuromancer', '1984'];
		await seedBooks(page, SEED_BOOKS);

		await page.goto('/tag-editor');
		for (const title of selected) {
			await page.getByRole('checkbox', { name: title, exact: true }).check();
		}
		await expect(page.getByText('3 book(s) selected')).toBeVisible();

		const fieldSelect = page.getByRole('combobox', { name: 'Field to set' });
		await expect(fieldSelect).toBeVisible();
		await expect(page.getByRole('button', { name: 'Set series' })).toBeVisible();
		await shoot(page, '19-3-tag-editor-bulk-series-action-bar');

		await fieldSelect.selectOption('series');
		await page.getByLabel('Series name').fill('Foundation and Earth');
		await page.getByRole('button', { name: 'Set series' }).click();

		const dialog = page.locator('dialog.modal');
		await expect(dialog).toHaveClass(/modal-open/);
		await expect(confirmDialogTitle(page)).toHaveText('Set the series on 3 books?');
		await expect(confirmDialogBody(page)).toHaveText(
			'This replaces the series of all 3 selected books with "Foundation and Earth".'
		);
		// The dialog fades in, so let the transition finish before the screenshot.
		await page.waitForTimeout(400);
		await shoot(page, '19-3-tag-editor-bulk-series-confirmation');

		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog).not.toHaveClass(/modal-open/);

		// Cancelling left every series as it was: none of the three has one.
		await expect.poll(() => seriesOf(page, selected)).toEqual({ Dune: null, Neuromancer: null, 1984: null });
	});

	test('19.4 the Series sort groups by series with volumes ascending', async ({ page }) => {
		await createBook(page, { title: 'E2E Sort Volume Two', series: 'E2E Sort Series Alpha', volume_number: 2 });
		await createBook(page, { title: 'E2E Sort Volume One', series: 'E2E Sort Series Alpha', volume_number: 1 });
		await createBook(page, { title: 'E2E Sort Other Series', series: 'E2E Sort Series Beta', volume_number: 1 });
		await createBook(page, { title: 'E2E Sort No Series' });

		const library = new LibraryPage(page);
		// The all tab is the one where the sort selects are not held by smart sort.
		await page.goto('/library?status=all');
		await page.waitForSelector('h1');

		const titles = () => page.locator('button.card h2.card-title').allInnerTexts();
		await expect(page.locator('button.card')).toHaveCount(4);

		await page.locator('select[name="sort-field"]').selectOption('series');
		await page.locator('select[name="sort-order"]').selectOption('asc');

		await expect.poll(titles).toEqual([
			'E2E Sort Volume One',
			'E2E Sort Volume Two',
			'E2E Sort Other Series',
			'E2E Sort No Series'
		]);

		// Descending flips the series order while the volume column stays
		// ascending inside each series, and the series-less book stays last.
		await page.locator('select[name="sort-order"]').selectOption('desc');
		await expect.poll(titles).toEqual([
			'E2E Sort Other Series',
			'E2E Sort Volume One',
			'E2E Sort Volume Two',
			'E2E Sort No Series'
		]);
	});
});
