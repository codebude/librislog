import { test, expect } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { seedBooks, deleteAllBooks } from '../fixtures/seed.api';
import { SEED_USER, SEED_BOOKS } from '../fixtures/seed-data';

test.describe('Search Page', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
		await deleteAllBooks(page);
		await seedBooks(page, SEED_BOOKS);
	});

	test('4.1 search results page displays matching books from URL param', async ({ page }) => {
		await page.goto('/search?q=Gatsby');
		await page.waitForTimeout(1500);

		await expect(page.locator('body')).toContainText(/The Great Gatsby/i);
	});

	test('4.2 empty results page shows no results message', async ({ page }) => {
		await page.goto('/search?q=xyznonexistent');
		await page.waitForTimeout(1500);

		await expect(page.locator('body')).toContainText(/No results/i);
	});

	test('4.3 typing in search input triggers live search', async ({ page }) => {
		await page.goto('/search');
		await page.waitForTimeout(500);

		const input = page.locator('input[type="text"]');
		await input.fill('Dune');
		await page.waitForTimeout(500);

		await expect(page.locator('body')).toContainText(/Dune/i);
	});

	test('4.4 pressing Enter updates URL and re-searches', async ({ page }) => {
		await page.goto('/search');
		await page.waitForTimeout(500);

		const input = page.locator('input[type="text"]');
		await input.fill('Neuromancer');
		await input.press('Enter');

		await expect(page).toHaveURL(/\/search\?q=Neuromancer/);
		await page.waitForTimeout(500);
		await expect(page.locator('body')).toContainText(/Neuromancer/i);
	});

	test('4.5 clear button clears input and results', async ({ page }) => {
		await page.goto('/search?q=1984');
		await page.waitForTimeout(1500);

		await expect(page.locator('body')).toContainText(/1984/i);

		// Click via JS to bypass any overlaying elements (UserMenu fixed container)
		await page.evaluate(() => {
			const btn = document.querySelector('button[aria-label="Clear Form"]') as HTMLButtonElement | null;
			btn?.click();
		});
		await page.waitForTimeout(500);

		const input = page.locator('input[type="text"]');
		await expect(input).toHaveValue('');
	});

	test('4.6 back button navigates to previous page', async ({ page }) => {
		await page.goto('/dashboard');
		await page.waitForSelector('h1');

		await page.goto('/search?q=Gatsby');
		await page.waitForTimeout(500);

		const backBtn = page.locator('button[aria-label="Back"]');
		await backBtn.click();

		await expect(page).toHaveURL('/dashboard');
	});

	test('4.7 field-prefixed search filters by author', async ({ page }) => {
		await page.goto('/search?q=author:Dittert');
		await page.waitForTimeout(1500);

		await expect(page.locator('body')).toContainText(/Die Fragezeichen/i);
		await expect(page.locator('body')).not.toContainText(/The Great Gatsby/i);
	});

	test('4.8 negated quoted phrase excludes matching books', async ({ page }) => {
		await page.goto('/search?q=%22cars%22%20-%22mercedes%22');
		await page.waitForTimeout(1500);

		await expect(page.locator('body')).toContainText(/Cars Only/i);
		await expect(page.locator('body')).not.toContainText(/Cars & Mercedes/i);
	});

	test('4.9 negated tag excludes books tagged audi', async ({ page }) => {
		await page.goto('/search?q=tag%3Acars%20-tag%3Aaudi');
		await page.waitForTimeout(1500);

		await expect(page.locator('body')).toContainText(/Cars Only/i);
		await expect(page.locator('body')).not.toContainText(/Cars & Mercedes/i);
	});

	test('4.10 rating comparison searches by decimal rating', async ({ page }) => {
		await seedBooks(page, [
			{ title: 'Search Decimal High', author: 'A', reading_status: 'read', rating: 4.8, page_count: 100 },
			{ title: 'Search Decimal Low', author: 'A', reading_status: 'read', rating: 4.2, page_count: 100 }
		]);

		await page.goto(`/search?q=${encodeURIComponent('rating:>=4.5')}`);
		await page.waitForTimeout(1500);
		await expect(page.locator('body')).toContainText(/Search Decimal High/i);
		await expect(page.locator('body')).not.toContainText(/Search Decimal Low/i);

		await page.goto(`/search?q=${encodeURIComponent('rating:4.2')}`);
		await page.waitForTimeout(1500);
		await expect(page.locator('body')).toContainText(/Search Decimal Low/i);
		await expect(page.locator('body')).not.toContainText(/Search Decimal High/i);
	});
});
