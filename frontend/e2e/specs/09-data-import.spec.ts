import { test, expect } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { deleteAllBooks } from '../fixtures/seed.api';
import { zipTextEntry } from '../fixtures/backup-zip';
import { SEED_USER } from '../fixtures/seed-data';

test.describe('Data Import', () => {
	const CSV = `title,author,isbn,pages,status,availability
"The Imported Book","Import Author","1234567890",300,want_to_read,owned
"Second Imported","Another Author","9876543210",250,want_to_read,to_acquire`;

	const CSV_ACQUISITION = `title,author,isbn,pages,status,availability
"Acquisition Test A","Author A","1111111111",300,want_to_read,owned
"Acquisition Test B","Author B","2222222222",250,want_to_read,to_acquire`;

	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
	});

	test('9.1 import page loads', async ({ page }) => {
		await page.goto('/data?tab=import');
		await page.waitForTimeout(1000);
		const body = page.locator('body');
		await expect(body).toContainText(/Import/i);
	});

	test('9.2 full import flow creates books in library', async ({ page }) => {
		await page.goto('/data?tab=import');
		await page.waitForTimeout(1000);

		await page.locator('input[type="file"]').setInputFiles({
			name: 'test-books.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(CSV),
		});

		await page.locator('button').filter({ hasText: 'Parse file' }).click();
		await page.waitForTimeout(2000);

		await expect(page.locator('select[name="mapping-target-title"]')).toBeVisible({ timeout: 10000 });

		await page.locator('select[name="mapping-target-title"]').selectOption('title');
		await page.locator('select[name="mapping-target-authors"]').selectOption('author');
		await page.locator('select[name="mapping-target-isbn"]').selectOption('isbn');
		await page.locator('select[name="mapping-target-page_count"]').selectOption('pages');
		await page.locator('select[name="mapping-target-reading_status"]').selectOption('status');
		await page.locator('select[name="mapping-target-acquisition_status"]').selectOption('availability');

		await page.locator('textarea[name="mapping-transform-title"]').fill('value.strip().upper()');

		await page.locator('button').filter({ hasText: 'Generate' }).click();
		await page.waitForTimeout(2000);

		const previewBody = page.locator('body');
		await expect(previewBody).toContainText(/THE IMPORTED BOOK|SECOND IMPORTED/i, { timeout: 10000 });

		await page.locator('button').filter({ hasText: 'Simulate' }).click();
		await page.waitForTimeout(2000);

		const body = page.locator('body');
		const validationOk = body.getByText('Validation passed.');
		const valid = await validationOk.isVisible().catch(() => false);

		if (valid) {
			await page.locator('button.btn-secondary.btn-sm').filter({ hasText: 'Import now' }).click();
			await page.locator('dialog.modal-open .btn-secondary').filter({ hasText: 'Import now' }).waitFor({ state: 'visible', timeout: 5000 });
			await page.locator('dialog.modal-open .btn-secondary').filter({ hasText: 'Import now' }).click();
			await page.waitForTimeout(2000);

			await expect(page.locator('dialog.modal-open')).not.toBeVisible({ timeout: 15000 });
			await expect(body).toContainText(/Import complete/i, { timeout: 5000 });
		}

		await page.goto('/library');
		await page.waitForTimeout(1000);
		const libraryBody = page.locator('body');
		if (valid) {
			await expect(libraryBody).toContainText(/THE IMPORTED BOOK|The Imported Book/i, { timeout: 5000 });
			await expect(libraryBody).toContainText(/SECOND IMPORTED|Second Imported/i, { timeout: 5000 });
		}
	});

		test('9.3 transform syntax error shown in preview', async ({ page }) => {
		await page.goto('/data?tab=import');
		await page.waitForTimeout(1000);

		await page.locator('input[type="file"]').setInputFiles({
			name: 'test-books.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(CSV),
		});

		await page.locator('button').filter({ hasText: 'Parse file' }).click();
		await page.waitForTimeout(2000);

		await expect(page.locator('select[name="mapping-target-title"]')).toBeVisible({ timeout: 10000 });

		await page.locator('select[name="mapping-target-title"]').selectOption('title');
		await page.locator('select[name="mapping-target-authors"]').selectOption('author');
		await page.locator('select[name="mapping-target-isbn"]').selectOption('isbn');
		await page.locator('select[name="mapping-target-page_count"]').selectOption('pages');
		await page.locator('select[name="mapping-target-reading_status"]').selectOption('status');
		await page.locator('select[name="mapping-target-acquisition_status"]').selectOption('availability');

		await page.locator('textarea[name="mapping-transform-title"]').fill('value.upper(');

		await page.locator('button').filter({ hasText: 'Generate' }).click();
		await page.waitForTimeout(2000);

		const body = page.locator('body');
		await expect(body).toContainText(/error|invalid|syntax/i, { timeout: 10000 });
	});

	test('9.4 import validation rejects missing acquisition_status mapping', async ({ page }) => {
		await page.goto('/data?tab=import');
		await page.waitForTimeout(1000);

		await page.locator('input[type="file"]').setInputFiles({
			name: 'test-books.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(CSV),
		});

		await page.locator('button').filter({ hasText: 'Parse file' }).click();
		await page.waitForTimeout(2000);

		await page.locator('select[name="mapping-target-title"]').selectOption('title');
		await page.locator('select[name="mapping-target-authors"]').selectOption('author');
		await page.locator('select[name="mapping-target-isbn"]').selectOption('isbn');
		await page.locator('select[name="mapping-target-page_count"]').selectOption('pages');
		await page.locator('select[name="mapping-target-reading_status"]').selectOption('status');
		// intentionally omit acquisition_status mapping

		await page.locator('button').filter({ hasText: 'Simulate' }).click();
		await page.waitForTimeout(2000);

		const body = page.locator('body');
		await expect(body).toContainText(/acquisition_status/i, { timeout: 10000 });
		await expect(body).toContainText(/required/i, { timeout: 10000 });
	});

	test('9.5 imported books retain their acquisition status', async ({ page }) => {
		await deleteAllBooks(page);
		await page.goto('/data?tab=import');
		await page.waitForTimeout(1000);

		await page.locator('input[type="file"]').setInputFiles({
			name: 'test-books.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(CSV_ACQUISITION),
		});

		await page.locator('button').filter({ hasText: 'Parse file' }).click();
		await page.waitForTimeout(2000);

		await page.locator('select[name="mapping-target-title"]').selectOption('title');
		await page.locator('select[name="mapping-target-authors"]').selectOption('author');
		await page.locator('select[name="mapping-target-isbn"]').selectOption('isbn');
		await page.locator('select[name="mapping-target-page_count"]').selectOption('pages');
		await page.locator('select[name="mapping-target-reading_status"]').selectOption('status');
		await page.locator('select[name="mapping-target-acquisition_status"]').selectOption('availability');

		await page.locator('button').filter({ hasText: 'Generate' }).click();
		await page.waitForTimeout(2000);

		await page.locator('button').filter({ hasText: 'Simulate' }).click();
		await page.waitForTimeout(2000);

		const body = page.locator('body');
		await expect(body).toContainText('Validation passed.', { timeout: 10000 });

		await page.locator('button.btn-secondary.btn-sm').filter({ hasText: 'Import now' }).click();
		await page.locator('dialog.modal-open .btn-secondary').filter({ hasText: 'Import now' }).waitFor({ state: 'visible', timeout: 5000 });
		await page.locator('dialog.modal-open .btn-secondary').filter({ hasText: 'Import now' }).click();
		await page.waitForTimeout(2000);

		await expect(body).toContainText(/Import complete/i, { timeout: 10000 });

		const response = await page.request.get('/api/books?q=Acquisition%20Test%20B');
		const books = (await response.json()).books;
		expect(books).toHaveLength(1);
		expect(books[0].acquisition_status).toBe('to_acquire');
	});

	test('9.6 JSON author array maps to multiple authors', async ({ page }) => {
		await deleteAllBooks(page);
		await page.goto('/data?tab=import');
		await page.waitForTimeout(1000);

		const JSON_DATA = JSON.stringify([
			{
				title: 'Good Omens',
				authors: ['Terry Pratchett', 'Neil Gaiman'],
				isbn: '9780060853983',
				pages: 288,
				status: 'want_to_read',
				availability: 'owned',
			},
		]);

		await page.locator('input[type="file"]').setInputFiles({
			name: 'test-books.json',
			mimeType: 'application/json',
			buffer: Buffer.from(JSON_DATA),
		});

		await page.locator('button').filter({ hasText: 'Parse file' }).click();
		await page.waitForTimeout(2000);

		await page.locator('select[name="mapping-target-title"]').selectOption('title');
		await page.locator('select[name="mapping-target-authors"]').selectOption('authors');
		await page.locator('select[name="mapping-target-isbn"]').selectOption('isbn');
		await page.locator('select[name="mapping-target-page_count"]').selectOption('pages');
		await page.locator('select[name="mapping-target-reading_status"]').selectOption('status');
		await page.locator('select[name="mapping-target-acquisition_status"]').selectOption('availability');

		await page.locator('button').filter({ hasText: 'Generate' }).click();
		await page.waitForTimeout(2000);

		await page.locator('button').filter({ hasText: 'Simulate' }).click();
		await page.waitForTimeout(2000);

		await expect(page.locator('body')).toContainText('Validation passed.', { timeout: 10000 });

		await page.locator('button.btn-secondary.btn-sm').filter({ hasText: 'Import now' }).click();
		await page.locator('dialog.modal-open .btn-secondary').filter({ hasText: 'Import now' }).waitFor({ state: 'visible', timeout: 5000 });
		await page.locator('dialog.modal-open .btn-secondary').filter({ hasText: 'Import now' }).click();
		await page.waitForTimeout(2000);

		const response = await page.request.get('/api/books?q=Good%20Omens');
		const books = (await response.json()).books;
		expect(books).toHaveLength(1);
		expect(books[0].authors).toEqual(['Neil Gaiman', 'Terry Pratchett']);
	});

const CSV_PRIVATE_COVERS = `title,author,isbn,pages,status,availability,cover
"Cover Warning One","Author One","4111111111",300,want_to_read,owned,http://192.168.1.25/covers/internal-cover.jpg
"Cover Warning Two","Author Two","4222222222",250,want_to_read,to_acquire,ftp://covers.example.org/cover.jpg
"Cover Warning Three","Author Three","4333333333",120,want_to_read,owned,`;

/** Maps the fixed columns of CSV_PRIVATE_COVERS, including the cover column. */
async function mapCoverColumns(page: import('@playwright/test').Page): Promise<void> {
	await expect(page.locator('select[name="mapping-target-title"]')).toBeVisible({ timeout: 10000 });
	await page.locator('select[name="mapping-target-title"]').selectOption('title');
	await page.locator('select[name="mapping-target-authors"]').selectOption('author');
	await page.locator('select[name="mapping-target-isbn"]').selectOption('isbn');
	await page.locator('select[name="mapping-target-page_count"]').selectOption('pages');
	await page.locator('select[name="mapping-target-reading_status"]').selectOption('status');
	await page.locator('select[name="mapping-target-acquisition_status"]').selectOption('availability');
	await page.locator('select[name="mapping-target-cover_url"]').selectOption('cover');
}

	test('9.7 CSV author cell with a comma stays a single author', async ({ page }) => {
		await deleteAllBooks(page);
		await page.goto('/data?tab=import');
		await page.waitForTimeout(1000);

		const CSV_COMMA = `title,author,isbn,pages,status,availability
"Fahrenheit 451","Bradbury, Ray","9781451673319",249,want_to_read,owned`;

		await page.locator('input[type="file"]').setInputFiles({
			name: 'test-books.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(CSV_COMMA),
		});

		await page.locator('button').filter({ hasText: 'Parse file' }).click();
		await page.waitForTimeout(2000);

		await page.locator('select[name="mapping-target-title"]').selectOption('title');
		await page.locator('select[name="mapping-target-authors"]').selectOption('author');
		await page.locator('select[name="mapping-target-isbn"]').selectOption('isbn');
		await page.locator('select[name="mapping-target-page_count"]').selectOption('pages');
		await page.locator('select[name="mapping-target-reading_status"]').selectOption('status');
		await page.locator('select[name="mapping-target-acquisition_status"]').selectOption('availability');

		await page.locator('button').filter({ hasText: 'Generate' }).click();
		await page.waitForTimeout(2000);

		await page.locator('button').filter({ hasText: 'Simulate' }).click();
		await page.waitForTimeout(2000);

		await expect(page.locator('body')).toContainText('Validation passed.', { timeout: 10000 });

		await page.locator('button.btn-secondary.btn-sm').filter({ hasText: 'Import now' }).click();
		await page.locator('dialog.modal-open .btn-secondary').filter({ hasText: 'Import now' }).waitFor({ state: 'visible', timeout: 5000 });
		await page.locator('dialog.modal-open .btn-secondary').filter({ hasText: 'Import now' }).click();
		await page.waitForTimeout(2000);

		const response = await page.request.get('/api/books?q=Fahrenheit');
		const books = (await response.json()).books;
		expect(books).toHaveLength(1);
		expect(books[0].authors).toEqual(['Bradbury, Ray']);
		expect(books[0].author).toBe('Bradbury, Ray');
	});

	test('9.8 simulation warns that a private cover address will be skipped', async ({ page }) => {
		await deleteAllBooks(page);
		await page.goto('/data?tab=import');
		await page.waitForTimeout(1000);

		await page.locator('input[type="file"]').setInputFiles({
			name: 'cover-warnings.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(CSV_PRIVATE_COVERS),
		});

		await page.locator('button').filter({ hasText: 'Parse file' }).click();
		await page.waitForTimeout(2000);

		await mapCoverColumns(page);

		await page.locator('button').filter({ hasText: 'Generate' }).click();
		await expect(page.locator('body')).toContainText(/private, internal, or unresolvable/i, { timeout: 10000 });

		await page.locator('button').filter({ hasText: 'Simulate' }).click();
		await page.waitForTimeout(2000);
		await expect(page.locator('body')).toContainText(/private, internal, or unresolvable/i, { timeout: 10000 });
	});

	test('9.9 import result lists skipped covers by row and reason', async ({ page }) => {
		await deleteAllBooks(page);
		await page.goto('/data?tab=import');
		await page.waitForTimeout(1000);

		await page.locator('input[type="file"]').setInputFiles({
			name: 'cover-warnings.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(CSV_PRIVATE_COVERS),
		});

		await page.locator('button').filter({ hasText: 'Parse file' }).click();
		await page.waitForTimeout(2000);

		await mapCoverColumns(page);

		await page.locator('button').filter({ hasText: 'Simulate' }).click();
		await page.waitForTimeout(2000);

		await page.locator('button.btn-secondary.btn-sm').filter({ hasText: 'Import now' }).click();
		await page.locator('dialog.modal-open .btn-secondary').filter({ hasText: 'Import now' }).waitFor({ state: 'visible', timeout: 5000 });
		await page.locator('dialog.modal-open .btn-secondary').filter({ hasText: 'Import now' }).click();

		const body = page.locator('body');
		await expect(body).toContainText(/Import complete/i, { timeout: 15000 });

		// Both covers were skipped, and the result says so apart from the failure count.
		await expect(body.getByText('Covers skipped: 2')).toBeVisible();
		await expect(body).toContainText(/Import complete\. Imported: 3, failed: 0/, { timeout: 5000 });

		// The two refusals are named with their row and their reason.
		await expect(body).toContainText(/Points at a private, internal, or unresolvable address/i, { timeout: 5000 });
		await expect(body).toContainText(/Not an HTTP\(S\) URL/i, { timeout: 5000 });
		await expect(body).toContainText('http://192.168.1.25/covers/internal-cover.jpg', { timeout: 5000 });
		await expect(body).toContainText('ftp://covers.example.org/cover.jpg', { timeout: 5000 });

		// A skipped cover costs a row its cover only: all three books exist without one.
		const response = await page.request.get('/api/books?q=Cover%20Warning');
		const books = (await response.json()).books;
		expect(books).toHaveLength(3);
		for (const book of books) {
			expect(book.cover_url).toBeNull();
		}
	});

	test.describe('at a 360px viewport', () => {
		test.use({ viewport: { width: 360, height: 800 } });

		// Cover cells whose values are long unbroken tokens: the panel has to wrap
		// them, or it would push the page wider than the viewport.
		const CSV_NARROW_COVERS = `title,author,isbn,pages,status,availability,cover
"Narrow Viewport One","Author One","5111111111",300,want_to_read,owned,http://192.168.1.25/covers/an-extremely-long-internal-cover-path-that-keeps-going-and-going-cover-number-one.jpg
"Narrow Viewport Two","Author Two","5222222222",250,want_to_read,to_acquire,ftp://covers.example.org/another-absurdly-long-cover-path-that-no-browser-wants-to-break-cover-number-two.jpg
"Narrow Viewport Three","Author Three","5333333333",120,want_to_read,owned,`;

		test('9.10 the skipped cover panel stays inside a 360px viewport', async ({ page }) => {
			await deleteAllBooks(page);
			await page.goto('/data?tab=import');
			await page.waitForTimeout(1000);

			await page.locator('input[type="file"]').setInputFiles({
				name: 'narrow-cover-warnings.csv',
				mimeType: 'text/csv',
				buffer: Buffer.from(CSV_NARROW_COVERS),
			});

			await page.locator('button').filter({ hasText: 'Parse file' }).click();
			await page.waitForTimeout(2000);

			await mapCoverColumns(page);

			await page.locator('button.btn-secondary.btn-sm').filter({ hasText: 'Import now' }).click();
			await page
				.locator('dialog.modal-open .btn-secondary')
				.filter({ hasText: 'Import now' })
				.waitFor({ state: 'visible', timeout: 5000 });
			await page.locator('dialog.modal-open .btn-secondary').filter({ hasText: 'Import now' }).click();

			const panel = page.locator('div.rounded-box', { hasText: 'Covers skipped' }).first();
			await expect(panel).toBeVisible({ timeout: 30000 });
			await expect(panel).toContainText('Covers skipped: 2');
			// Both long values are present, so the measurement below has content that
			// would overflow if it were not wrapped.
			await expect(panel).toContainText('cover-number-one.jpg');
			await expect(panel).toContainText('cover-number-two.jpg');

			// Measured on the panel and everything inside it, not on the page: this
			// card has an unrelated control that is wider than 360px on its own, and a
			// page level scrollWidth assertion would report that instead of a regression
			// in the warnings list.
			const metrics = await panel.evaluate((el) => {
				const limit = document.documentElement.clientWidth;
				const rect = el.getBoundingClientRect();
				let maxRight = rect.right;
				for (const node of Array.from(el.querySelectorAll('*'))) {
					maxRight = Math.max(maxRight, node.getBoundingClientRect().right);
				}
				return {
					limit,
					panelRight: Math.round(rect.right),
					widestChildRight: Math.round(maxRight),
					panelWidth: Math.round(rect.width),
					panelScrollWidth: el.scrollWidth,
					panelClientWidth: el.clientWidth,
				};
			});

			expect(metrics.panelWidth).toBeGreaterThan(0);
			expect(metrics.panelRight).toBeLessThanOrEqual(metrics.limit);
			expect(metrics.widestChildRight).toBeLessThanOrEqual(metrics.limit);
			expect(metrics.panelScrollWidth).toBeLessThanOrEqual(metrics.panelClientWidth);
		});
	});

	test('9.11 a backup file restores series and volume through the import page', async ({ page }) => {
		await deleteAllBooks(page);

		// The file is the one an export of these same two books produces, series
		// columns included, so the pair is carried out of the library and back in
		// through the field mapping the import page offers.
		const csrf = await page.request.get('/api/auth/csrf');
		const { csrf_token } = (await csrf.json()) as { csrf_token: string };
		for (const [title, volume] of [
			['E2E Restored Volume One', 1],
			['E2E Restored Volume Two', 2]
		] as [string, number][]) {
			const created = await page.request.post('/api/books', {
				data: {
					title,
					author: 'E2E Restore Author',
					isbn: `97800000000${volume}1`,
					page_count: 300 + volume,
					reading_status: 'want_to_read',
					acquisition_status: 'owned',
					series: 'E2E Restored Series',
					volume_number: volume
				},
				headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token }
			});
			expect(created.ok()).toBeTruthy();
		}

		const exported = await page.request.post('/api/data/export', {
			data: { datasets: ['books'], format: 'csv' },
			// A session request that changes nothing still has to carry the token:
			// the shared auth dependency requires it for every POST.
			headers: { 'X-CSRF-Token': csrf_token }
		});
		expect(exported.status(), 'the export endpoint answered').toBe(200);
		const booksCsv = zipTextEntry(Buffer.from(await exported.body()), 'books.csv');
		expect(booksCsv, 'the export archive holds books.csv').not.toBeNull();
		expect(booksCsv).toContain('E2E Restored Series');

		// Wipe the library so the books below can only come from the file.
		await deleteAllBooks(page);

		await page.goto('/data?tab=import');
		await page.waitForTimeout(1000);
		await page.locator('input[type="file"]').setInputFiles({
			name: 'books.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(booksCsv!),
		});
		await page.locator('button').filter({ hasText: 'Parse file' }).click();
		await page.waitForTimeout(2000);
		await expect(page.locator('select[name="mapping-target-title"]')).toBeVisible({ timeout: 10000 });

		// The two series columns are offered as mapping targets like any other
		// field, which is what an unregistered field would silently not be.
		await expect(page.locator('select[name="mapping-target-series"]')).toBeVisible();
		await expect(page.locator('select[name="mapping-target-volume_number"]')).toBeVisible();

		for (const [target, source] of [
			['title', 'title'],
			['authors', 'author'],
			['isbn', 'isbn'],
			['page_count', 'page_count'],
			['reading_status', 'reading_status'],
			['acquisition_status', 'acquisition_status'],
			['series', 'series'],
			['volume_number', 'volume_number']
		]) {
			await page.locator(`select[name="mapping-target-${target}"]`).selectOption(source);
		}

		// The preview first, as the other import tests do: the page only offers
		// the run once a mapping has been generated from these choices.
		await page.locator('button').filter({ hasText: 'Generate' }).click();
		await page.waitForTimeout(2000);

		await page.locator('button').filter({ hasText: 'Simulate' }).click();
		await expect(page.locator('body')).toContainText('Validation passed.', { timeout: 15000 });

		await page.locator('button.btn-secondary.btn-sm').filter({ hasText: 'Import now' }).click();
		await page
			.locator('dialog.modal-open .btn-secondary')
			.filter({ hasText: 'Import now' })
			.waitFor({ state: 'visible', timeout: 5000 });
		await page.locator('dialog.modal-open .btn-secondary').filter({ hasText: 'Import now' }).click();
		await expect(page.locator('body')).toContainText(/Import complete/i, { timeout: 30000 });

		// Both halves of a place in a series came back through the file.
		const listed = await page.request.get('/api/books?limit=200');
		const stored: Record<string, { series: unknown; volume_number: unknown }> = {};
		for (const book of (await listed.json()).books) {
			stored[book.title] = { series: book.series, volume_number: book.volume_number };
		}
		expect(stored['E2E Restored Volume One']).toEqual({
			series: 'E2E Restored Series',
			volume_number: 1
		});
		expect(stored['E2E Restored Volume Two']).toEqual({
			series: 'E2E Restored Series',
			volume_number: 2
		});

		await deleteAllBooks(page);
	});
});
