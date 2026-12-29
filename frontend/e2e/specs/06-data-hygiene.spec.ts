import { test, expect, type Locator, type Page } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { deleteAllBooks, seedBooks } from '../fixtures/seed.api';
import { SEED_USER } from '../fixtures/seed-data';

/**
 * Where the visual evidence of the two regression specs below is written.
 * A run that mounts a host directory for it collects the screenshots there:
 *   docker compose -f docker-compose.e2e.yml run --rm \
 *     -v "$PWD/screenshots-e2e:/artifacts" -e E2E_SCREENSHOT_DIR=/artifacts \
 *     test-runner npx playwright test ... e2e/specs/06-data-hygiene.spec.ts
 * Without that variable the ordinary suite run keeps them in test-results.
 */
function evidencePath(name: string): string {
	const dir = process.env.E2E_SCREENSHOT_DIR?.trim();
	return dir ? `${dir.replace(/\/+$/, '')}/${name}` : `test-results/${name}`;
}

/**
 * Collect console errors of one test so a run can report what the browser
 * saw. They are logged, not asserted: a deliberate 409 response shows up in
 * the console as a failed resource by design.
 */
function collectConsoleErrors(page: Page): string[] {
	const errors: string[] = [];
	page.on('console', (msg) => {
		if (msg.type() === 'error') errors.push(msg.text());
	});
	return errors;
}

/**
 * The attribute filter chip with the given English label, once it carries a
 * numeric count. The chips read "(?)" until the hygiene response has landed,
 * so matching a digit is the page's own "data loaded" signal. Waiting for it
 * matters beyond the label: the counts change the chips' width, which re-wraps
 * the filter row and shifts the table below it.
 */
function attributeChip(page: Page, label: string): Locator {
	return page
		.locator('button')
		.filter({ hasText: new RegExp(`^\\s*${label}\\s*\\(\\d+\\)\\s*$`) })
		.first();
}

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

	test('6.13 reports a duplicate ISBN from the batch bar as a conflict', async ({ page }) => {
		const consoleErrors = collectConsoleErrors(page);

		// Every >=500 the browser sees, so a server error anywhere in the flow
		// is caught, not only a 500 on the batch call itself.
		const serverErrors: string[] = [];
		page.on('response', (res) => {
			if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
		});

		// Wait for the filter chips to carry real counts: until the hygiene
		// response lands they read "(?)", and their width change re-wraps the
		// filter row and shifts the table, which is enough to send a checkbox
		// click to the neighbouring row.
		await page.goto('/data-hygiene');
		await expect(attributeChip(page, 'Year')).toBeVisible();

		// 'Complete Book' owns 9780000000001 and 'Missing ISBN' has no ISBN at
		// all, which is also why the batch bar offers ISBN as a field here: it
		// only lists attributes at least one selected book is missing. Typing
		// the first book's ISBN over both is the duplicate a user hits by
		// accident, and it used to answer 500 "Batch update failed due to a
		// database error".
		const rows = page.locator('table tbody tr');
		await rows.filter({ hasText: 'Missing ISBN' }).locator('input[type="checkbox"]').check();
		await rows.filter({ hasText: 'Complete Book' }).locator('input[type="checkbox"]').check();
		await expect(page.getByText('2 book(s) selected')).toBeVisible();

		const fieldSelect = page.getByLabel('Field to update');
		await expect(fieldSelect.locator('option[value="isbn"]')).toHaveCount(1);
		await fieldSelect.selectOption('isbn');
		await page.getByLabel('New value').fill('9780000000001');
		await page.getByText('Apply to selected').click();

		const batchCall = page.waitForResponse((res) => res.url().includes('/api/hygiene/batch-update'), {
			timeout: 15000,
		});
		await page.getByText('Apply update').click();
		const batchResponse = await batchCall;

		// A conflict rather than a database error: before the fix this very
		// request answered 500 "Batch update failed due to a database error".
		expect(batchResponse.status()).toBe(409);
		expect(serverErrors).toEqual([]);

		// And the user reads the localized conflict message: errors.ts maps the
		// 409 detail "This ISBN is already used by another book." to
		// error.isbnAlreadyExists, whose en text is what is asserted here.
		await expect(page.getByText('This ISBN is already used by another book.')).toBeVisible({
			timeout: 5000,
		});
		// The confirmation dialog is hidden by a CSS transition rather than by
		// leaving the DOM, so let it finish before shooting: otherwise the
		// evidence shows a closing modal over the message instead of the page.
		await expect(page.locator('dialog').first()).toBeHidden();
		await page.screenshot({ path: evidencePath('6.13-isbn-conflict-message.png') });

		// The rejected write left both ISBNs as they were: the bulk update is
		// one transaction, so the second book cannot have taken the ISBN while
		// the first kept it either.
		const listResp = await page.request.get('/api/books?limit=200');
		const { books } = await listResp.json();
		const isbnOf = new Map(
			(books as Array<{ title: string; isbn: string | null }>).map((book) => [book.title, book.isbn])
		);
		expect(isbnOf.get('Complete Book')).toBe('9780000000001');
		expect(isbnOf.get('Missing ISBN')).toBeNull();

		// And the library still reads fine.
		expect((await page.request.get('/api/books?limit=200')).status()).toBe(200);
		await page.goto('/library');
		await page.waitForTimeout(1000);
		await expect(page.getByText('Complete Book')).toBeVisible();
		await expect(page.getByText('Missing ISBN')).toBeVisible();

		console.log('6.13 batch-update status', batchResponse.status(), 'console errors', consoleErrors);
	});

	test('6.14 treats a stored publication year of 0 as missing in every view', async ({ page }) => {
		const consoleErrors = collectConsoleErrors(page);

		await page.goto('/data-hygiene');
		await expect(attributeChip(page, 'Year')).toBeVisible();

		// Store a literal 0 as the publication year through the batch bar. Plan
		// 90 decided that a typed 0 is a storable value on purpose, so this row
		// shape really exists in a user's library.
		const rows = page.locator('table tbody tr');
		await rows.filter({ hasText: 'Missing Publisher' }).locator('input[type="checkbox"]').check();
		await expect(page.getByText('1 book(s) selected')).toBeVisible();

		const fieldSelect = page.getByLabel('Field to update');
		await expect(fieldSelect.locator('option[value="published_year"]')).toHaveCount(1);
		await fieldSelect.selectOption('published_year');
		await page.getByLabel('New value').fill('0');
		await page.getByText('Apply to selected').click();
		await page.getByText('Apply update').click();
		await expect(page.getByText(/updated/i)).toBeVisible({ timeout: 3000 });

		// The 0 is stored, so what the three views below argue about is a real
		// value, not NULL in disguise.
		const listResp = await page.request.get('/api/books?limit=200');
		const { books } = await listResp.json();
		const zeroYear = (books as Array<{ title: string; published_year: number | null }>).find(
			(book) => book.title === 'Missing Publisher'
		);
		expect(zeroYear?.published_year).toBe(0);

		await page.reload();
		await expect(attributeChip(page, 'Year')).toBeVisible();

		// View 1: the book's own badge says the year is missing.
		const zeroRow = page.locator('table tbody tr').filter({ hasText: 'Missing Publisher' });
		await expect(zeroRow.locator('.badge').filter({ hasText: /^Year$/ })).toBeVisible();

		// View 2: the attribute's chip counts this book. All five seeded books
		// are missing a year: four have NULL, this one has the 0 just stored.
		const yearChip = attributeChip(page, 'Year');
		const chipCount = Number(/\((\d+)\)/.exec(await yearChip.innerText())?.[1]);
		expect(chipCount).toBe(5);

		// View 3: filtering by that attribute lists the same books the chip
		// counted, this one included. Before the fix the SQL condition matched
		// only NULL, so this book was missing here while badge and count said
		// the opposite.
		await yearChip.click();
		await page.waitForTimeout(1000);
		await expect(zeroRow).toBeVisible();
		await expect(page.locator('table tbody tr')).toHaveCount(chipCount);
		await expect(zeroRow.locator('.badge').filter({ hasText: /^Year$/ })).toBeVisible();
		await page.screenshot({ path: evidencePath('6.14-year-zero-in-published-year-filter.png') });

		console.log('6.14 published_year chip count', chipCount, 'console errors', consoleErrors);
	});
});
