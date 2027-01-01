import { test, expect } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { SEED_USER } from '../fixtures/seed-data';
import { getBookId } from '../fixtures/seed.api';
import { csvRecords, zipTextEntry } from '../fixtures/backup-zip';

/** Seeds one book with a series and a volume, and returns its title. */
async function seedSeriesBook(
	page: import('@playwright/test').Page,
	title: string,
	series: string,
	volume_number: number
): Promise<void> {
	const csrf = await page.request.get('/api/auth/csrf');
	const { csrf_token } = await csrf.json();
	const resp = await page.request.post('/api/books', {
		data: {
			title,
			author: 'E2E Export Author',
			isbn: `978000000001${volume_number}`,
			page_count: 300,
			reading_status: 'want_to_read',
			acquisition_status: 'owned',
			series,
			volume_number
		},
		headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token }
	});
	expect(resp.ok()).toBeTruthy();
}

/** Removes one book again, so the run leaves the shared library as it found it. */
async function deleteBookByTitle(page: import('@playwright/test').Page, title: string): Promise<void> {
	const id = await getBookId(page, title);
	const csrf = await page.request.get('/api/auth/csrf');
	const { csrf_token } = await csrf.json();
	const resp = await page.request.delete(`/api/books/${id}`, {
		headers: { 'X-CSRF-Token': csrf_token }
	});
	expect(resp.ok()).toBeTruthy();
}

test.describe('Data Export', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
	});

	test('10.1 export page loads', async ({ page }) => {
		await page.goto('/data');
		await page.waitForTimeout(1000);
		const body = page.locator('body');
		await expect(body).toContainText(/Export/i);
	});

	test('10.2 export downloads a file', async ({ page }) => {
		await page.goto('/data');
		await page.waitForTimeout(1000);

		const responsePromise = page.waitForResponse(
			(resp) => resp.url().includes('/data/export') && resp.status() === 200
		);

		await page.locator('button').filter({ hasText: 'Export data' }).click();

		const response = await responsePromise;
		expect(response.ok()).toBeTruthy();

		const contentType = response.headers()['content-type'] || '';
		expect(contentType).toContain('zip');
	});

	test('10.3 export with CSV format', async ({ page }) => {
		await page.goto('/data');
		await page.waitForTimeout(1000);

		await page.locator('input[type="radio"][value="csv"]').click();

		const responsePromise = page.waitForResponse(
			(resp) => resp.url().includes('/data/export') && resp.status() === 200
		);

		await page.locator('button').filter({ hasText: 'Export data' }).click();

		const response = await responsePromise;
		expect(response.ok()).toBeTruthy();
	});

	test('10.4 the CSV backup carries series and volume for a book that has them', async ({ page }) => {
		await seedSeriesBook(page, 'E2E Export Series Book', 'E2E Export Series', 4);

		await page.goto('/data');
		await page.waitForTimeout(1000);
		await page.locator('input[type="radio"][value="csv"]').click();

		const responsePromise = page.waitForResponse(
			(resp) => resp.url().includes('/data/export') && resp.status() === 200
		);
		await page.locator('button').filter({ hasText: 'Export data' }).click();
		const response = await responsePromise;

		const booksCsv = zipTextEntry(Buffer.from(await response.body()), 'books.csv');
		expect(booksCsv, 'the export archive holds books.csv').not.toBeNull();
		const records = csvRecords(booksCsv!);
		const header = records[0];
		// The two columns exist, so a backup taken today can carry a shelf and the
		// volume order inside it, and a restore can map them back by name.
		expect(header).toContain('series');
		expect(header).toContain('volume_number');

		const row = records.find((record) => record[header.indexOf('title')] === 'E2E Export Series Book');
		expect(row, 'the seeded book is in the export').not.toBeUndefined();
		expect(row![header.indexOf('series')]).toBe('E2E Export Series');
		expect(row![header.indexOf('volume_number')]).toBe('4');

		await deleteBookByTitle(page, 'E2E Export Series Book');
	});

	test('10.5 the CSV backup leaves an unset series and volume empty', async ({ page }) => {
		const csrf = await page.request.get('/api/auth/csrf');
		const { csrf_token } = (await csrf.json()) as { csrf_token: string };
		const created = await page.request.post('/api/books', {
			data: {
				title: 'E2E Export Plain Book',
				author: 'E2E Export Author',
				isbn: '9780000000099',
				page_count: 300,
				reading_status: 'want_to_read',
				acquisition_status: 'owned'
			},
			headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token }
		});
		expect(created.ok()).toBeTruthy();

		await page.goto('/data');
		await page.waitForTimeout(1000);
		await page.locator('input[type="radio"][value="csv"]').click();

		const responsePromise = page.waitForResponse(
			(resp) => resp.url().includes('/data/export') && resp.status() === 200
		);
		await page.locator('button').filter({ hasText: 'Export data' }).click();
		const response = await responsePromise;

		const booksCsv = zipTextEntry(Buffer.from(await response.body()), 'books.csv');
		expect(booksCsv).not.toBeNull();
		const records = csvRecords(booksCsv!);
		const header = records[0];
		const row = records.find((record) => record[header.indexOf('title')] === 'E2E Export Plain Book');
		expect(row, 'the seeded book is in the export').not.toBeUndefined();
		// Empty cells rather than a zero or a guess, so a restore does not invent a
		// volume for a book that never had one.
		expect(row![header.indexOf('series')]).toBe('');
		expect(row![header.indexOf('volume_number')]).toBe('');

		await deleteBookByTitle(page, 'E2E Export Plain Book');
	});
});
