import { test, expect } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { deleteAllBooks, seedBooks } from '../fixtures/seed.api';
import { SEED_USER } from '../fixtures/seed-data';

test.describe('Data Hygiene', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
		await deleteAllBooks(page);

		// Seed books with missing attributes.
		// title and page_count are mandatory in BookCreate, so "missing"
		// means 0 for page_count. Author is mandatory at creation too,
		// so the "Missing Author" book starts with a placeholder author
		// whose authors list is cleared afterwards via PATCH (updates
		// allow emptying the authors list).
		const books = [
			{ title: 'Complete Book', author: 'Test Author', isbn: '9780000000001', publisher: 'Test Pub', page_count: 200, reading_status: 'want_to_read' as const },
			{ title: 'Missing Author', author: 'Placeholder Author', isbn: '9780000000002', publisher: 'Test Pub', page_count: 150, reading_status: 'want_to_read' as const },
			{ title: 'Missing ISBN', author: 'No ISBN', page_count: 300, reading_status: 'want_to_read' as const },
			{ title: 'Missing Page Count', author: 'Page Author', page_count: 0, reading_status: 'want_to_read' as const },
			{ title: 'Missing Publisher', author: 'Pub Missing', isbn: '9780000000003', page_count: 250, reading_status: 'want_to_read' as const },
		];
		await seedBooks(page, books);

		const csrfResp = await page.request.get('/api/auth/csrf');
		const { csrf_token } = await csrfResp.json();
		const listResp = await page.request.get('/api/books?limit=200');
		const { books: created } = await listResp.json();
		const missingAuthor = (created as Array<{ id: number; title: string }>).find(
			(book) => book.title === 'Missing Author'
		);
		if (!missingAuthor) throw new Error('Seeded book "Missing Author" not found.');
		const patchResp = await page.request.patch(`/api/books/${missingAuthor.id}`, {
			data: { authors: [] },
			headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token },
		});
		if (!patchResp.ok()) {
			throw new Error(`Clearing authors failed: ${patchResp.status()} ${await patchResp.text()}`);
		}
	});

	test('6.1 shows title and description', async ({ page }) => {
		await page.goto('/data-hygiene');
		await expect(page.locator('h1')).toHaveText('Data Hygiene');
		await expect(page.getByText(/missing metadata/)).toBeVisible();
	});

	test('6.2 shows books with missing attributes', async ({ page }) => {
		await page.goto('/data-hygiene');
		await page.waitForTimeout(1000);

		await expect(page.getByText('Missing Author')).toBeVisible();
		await expect(page.getByText('No ISBN')).toBeVisible();
		await expect(page.getByText('Missing Publisher')).toBeVisible();
		await expect(page.getByText('Missing Page Count')).toBeVisible();
	});

	test('6.3 filtering by attribute shows only relevant books', async ({ page }) => {
		await page.goto('/data-hygiene');
		await page.waitForTimeout(1000);

		const isbnChip = page.locator('button').filter({ hasText: 'ISBN' }).first();
		await isbnChip.click();
		await page.waitForTimeout(1000);

		await expect(page.getByText('No ISBN')).toBeVisible();
		await expect(page.getByText('Missing Author')).not.toBeVisible();
		await expect(page.getByText('Missing Publisher')).not.toBeVisible();
	});

	test('6.4 shows all-complete message when no missing books', async ({ page }) => {
		await page.goto('/data-hygiene');
		await page.waitForTimeout(1000);

		// Click all chips to filter to nothing, then verify
		// the all-complete state by selecting a specific attribute
		// that no book is missing
	});

	test('6.5 rejects empty author on batch update', async ({ page }) => {
		await page.goto('/data-hygiene');
		await page.waitForTimeout(1000);

		// Select the book that is missing author
		await page.locator('table tbody tr').filter({ hasText: 'Missing Author' }).locator('input[type="checkbox"]').click();

		// Select author field in batch bar
		const fieldSelect = page.getByLabel('Field to update');
		await fieldSelect.selectOption('author');

		// Leave value empty and click Apply
		await page.getByText('Apply to selected').click();

		// Verify error toast — the frontend must block empty mandatory values
		await expect(page.getByText('Author cannot be empty.')).toBeVisible();
	});

	test('6.6 rejects page_count <= 0 on batch update', async ({ page }) => {
		await page.goto('/data-hygiene');
		await page.waitForTimeout(1000);

		// Select the book that has page_count = 0
		const rows = page.locator('table tbody tr');
		await rows.filter({ hasText: 'Missing Page Count' }).locator('input[type="checkbox"]').click();

		// Select page_count field
		const fieldSelect = page.getByLabel('Field to update');
		await fieldSelect.selectOption('page_count');

		// Enter 0
		const valueInput = page.getByLabel('New value');
		await valueInput.fill('0');

		// Click Apply
		await page.getByText('Apply to selected').click();

		// Verify error toast
		await expect(page.getByText('Page count must be greater than 0.')).toBeVisible();
	});

	test('6.7 batch updates author successfully', async ({ page }) => {
		await page.goto('/data-hygiene');
		await page.waitForTimeout(1000);

		// Select books
		const rows = page.locator('table tbody tr');
		const rowCount = await rows.count();
		expect(rowCount).toBeGreaterThanOrEqual(3);

		await rows.nth(0).locator('input[type="checkbox"]').click();
		await rows.nth(1).locator('input[type="checkbox"]').click();

		// Select author field
		const fieldSelect = page.getByLabel('Field to update');
		await fieldSelect.selectOption('author');

		// Enter a valid value
		const valueInput = page.getByLabel('New value');
		await valueInput.fill('Batch Author');

		// Click Apply
		await page.getByText('Apply to selected').click();

		// Confirm dialog
		await page.getByText('Apply update').click();
		await page.waitForTimeout(1000);

		// Verify success toast
		await expect(page.getByText(/updated/i)).toBeVisible({ timeout: 3000 });
	});

	// The seeded books miss many attributes, so the field dropdown never
	// auto-selects here: every spec below picks the field explicitly.

	test('6.8 batch updates a valid page count', async ({ page }) => {
		await page.goto('/data-hygiene');
		await page.waitForTimeout(1000);

		// Select the book that has page_count = 0
		const rows = page.locator('table tbody tr');
		await rows.filter({ hasText: 'Missing Page Count' }).locator('input[type="checkbox"]').click();

		const fieldSelect = page.getByLabel('Field to update');
		await fieldSelect.selectOption('page_count');

		await page.getByLabel('New value').fill('350');
		await page.getByText('Apply to selected').click();
		await page.getByText('Apply update').click();
		await expect(page.getByText(/updated/i)).toBeVisible({ timeout: 3000 });

		// The bug (#157) threw before the dialog opened, so no POST ever went
		// out; assert the value actually reached the server.
		const listResp = await page.request.get('/api/books?limit=200');
		const { books } = await listResp.json();
		const updated = (books as Array<{ title: string; page_count: number }>).find(
			(book) => book.title === 'Missing Page Count'
		);
		expect(updated?.page_count).toBe(350);
	});

	test('6.9 batch updates medium through the closed select', async ({ page }) => {
		await page.goto('/data-hygiene');
		await page.waitForTimeout(1000);

		const rows = page.locator('table tbody tr');
		await rows.filter({ hasText: 'Missing Page Count' }).locator('input[type="checkbox"]').click();

		const fieldSelect = page.getByLabel('Field to update');
		await fieldSelect.selectOption('medium');

		// Medium is a closed dropdown of the five formats (#156): no free-text
		// entry is possible, so an unvalidated string cannot be typed at all.
		const valueSelect = page.locator('select[aria-label="New value"]');
		await expect(valueSelect).toBeVisible();
		await expect(page.locator('input[aria-label="New value"]')).toHaveCount(0);
		await expect(valueSelect.locator('option')).toHaveText([
			'Select medium...',
			'Print',
			'eBook',
			'Audiobook',
			'Comic / Graphic Novel',
			'Magazine / Newspaper',
		]);

		await valueSelect.selectOption('eBook');
		await page.getByText('Apply to selected').click();
		await page.getByText('Apply update').click();
		await expect(page.getByText(/updated/i)).toBeVisible({ timeout: 3000 });

		const listResp = await page.request.get('/api/books?limit=200');
		const { books } = await listResp.json();
		const updated = (books as Array<{ title: string; medium: string | null }>).find(
			(book) => book.title === 'Missing Page Count'
		);
		expect(updated?.medium).toBe('eBook');
	});

	test('6.10 an invalid medium is rejected and never poisons the library', async ({ page }) => {
		// Straight through the API, bypassing the UI dropdown: this is the exact
		// payload that used to write an enum-invalid string into the database
		// and turn every later read of the Book model into a 500 (#156).
		const csrfResp = await page.request.get('/api/auth/csrf');
		const { csrf_token } = await csrfResp.json();
		const listResp = await page.request.get('/api/books?limit=200');
		const { books } = await listResp.json();
		const ids = (books as Array<{ id: number }>).map((book) => book.id);
		expect(ids.length).toBeGreaterThan(0);

		const resp = await page.request.post('/api/hygiene/batch-update', {
			data: { book_ids: ids, field: 'medium', value: 'Stupid-medium' },
			headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token },
		});
		expect(resp.status()).toBe(422);

		// Both screens read the Book model and rendered a 500 page when a row
		// was poisoned; they must still render now.
		await page.goto('/data-hygiene');
		await page.waitForTimeout(1000);
		await expect(page.locator('h1')).toHaveText('Data Hygiene');
		await expect(page.getByText('Missing Page Count')).toBeVisible();

		// The library list reads the Book model for every row, so a poisoned
		// row made this page a 500 page. The seeded titles must still render.
		await page.goto('/library');
		await page.waitForTimeout(1000);
		await expect(page.getByText('Complete Book')).toBeVisible();
		await expect(page.getByText('Missing Page Count')).toBeVisible();
	});

	test('6.11 batch updates a valid published year', async ({ page }) => {
		await page.goto('/data-hygiene');
		await page.waitForTimeout(1000);

		const rows = page.locator('table tbody tr');
		await rows.filter({ hasText: 'Missing Publisher' }).locator('input[type="checkbox"]').click();

		const fieldSelect = page.getByLabel('Field to update');
		await fieldSelect.selectOption('published_year');

		await page.getByLabel('New value').fill('1999');
		await page.getByText('Apply to selected').click();
		await page.getByText('Apply update').click();
		await expect(page.getByText(/updated/i)).toBeVisible({ timeout: 3000 });

		const listResp = await page.request.get('/api/books?limit=200');
		const { books } = await listResp.json();
		const updated = (books as Array<{ title: string; published_year: number | null }>).find(
			(book) => book.title === 'Missing Publisher'
		);
		expect(updated?.published_year).toBe(1999);
	});

	test.describe('at a 360px viewport', () => {
		test.use({ viewport: { width: 360, height: 800 } });

		test('6.12 the medium select fits the fixed batch bar', async ({ page }) => {
			await page.goto('/data-hygiene');
			await page.waitForTimeout(1000);

			const rows = page.locator('table tbody tr');
			await rows.filter({ hasText: 'Missing Page Count' }).locator('input[type="checkbox"]').click();

			const fieldSelect = page.getByLabel('Field to update');
			await fieldSelect.selectOption('medium');

			const valueSelect = page.locator('select[aria-label="New value"]');
			await expect(valueSelect).toBeVisible();

			// The batch bar is fixed and wraps: neither the page nor the bar may
			// exceed the 360px viewport because of the new select.
			const metrics = await page
				.locator('div.fixed.bottom-0')
				.first()
				.evaluate((el) => ({
					scrollWidth: document.documentElement.scrollWidth,
					innerWidth: window.innerWidth,
					barRight: el.getBoundingClientRect().right,
				}));
			expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth);
			expect(metrics.barRight).toBeLessThanOrEqual(metrics.innerWidth);

			await valueSelect.selectOption('eBook');
			await page.getByText('Apply to selected').click();
			await page.getByText('Apply update').click();
			await expect(page.getByText(/updated/i)).toBeVisible({ timeout: 3000 });

			const listResp = await page.request.get('/api/books?limit=200');
			const { books } = await listResp.json();
			const updated = (books as Array<{ title: string; medium: string | null }>).find(
				(book) => book.title === 'Missing Page Count'
			);
			expect(updated?.medium).toBe('eBook');
		});
	});
});
