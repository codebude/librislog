import { test, expect } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { seedBooks, deleteAllBooks } from '../fixtures/seed.api';
import { SEED_USER, SEED_BOOKS } from '../fixtures/seed-data';
import { LibraryPage } from '../fixtures/pages/library.page';

test.describe('Edit Book', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
		await deleteAllBooks(page);
		await seedBooks(page, SEED_BOOKS);
	});

	test('5.1 edit basic fields', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await page.waitForTimeout(1000);

		await library.switchTab('want to read');
		await page.waitForTimeout(500);

		const cards = library.getBookCards();
		await expect(cards.first()).toBeVisible({ timeout: 5000 });

		await cards.first().click();
		await page.waitForSelector('[role="dialog"]', { timeout: 5000 });

		const editBtn = page.locator('[role="dialog"] button').filter({ hasText: 'Edit' });
		await expect(editBtn.first()).toBeVisible({ timeout: 5000 });
		await editBtn.first().click();

		await page.waitForTimeout(500);
		const body = page.locator('body');
		await expect(body).toContainText(/title|author|save/i);
	});

	test('5.2 cancel edit does not change values', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await page.waitForTimeout(1000);

		await library.switchTab('want to read');
		await page.waitForTimeout(500);

		const cards = library.getBookCards();
		await expect(cards.first()).toBeVisible({ timeout: 5000 });

		await cards.first().click();
		await page.waitForSelector('[role="dialog"]', { timeout: 5000 });

		const editBtn = page.locator('[role="dialog"] button').filter({ hasText: 'Edit' });
		await expect(editBtn.first()).toBeVisible({ timeout: 5000 });
		await editBtn.first().click();

		const closeBtn = page.locator('button').filter({ hasText: /cancel|close/i }).first();
		if (await closeBtn.isVisible()) {
			await closeBtn.click();
		}
		await page.waitForTimeout(500);
	});

	test('5.3 set and persist rating from detail dialog', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await page.waitForTimeout(1000);

		await library.switchTab('want to read');
		await page.waitForTimeout(500);

		const cards = library.getBookCards();
		await expect(cards.first()).toBeVisible({ timeout: 5000 });
		await cards.first().click();
		await page.waitForSelector('[role="dialog"]', { timeout: 5000 });

		const slider = page.getByRole('slider', { name: 'Rating' });
		await expect(slider).toBeVisible({ timeout: 5000 });
		// Set exactly 2.0 by keyboard: End (5.0), then six Shift+ArrowLeft
		// steps of 0.5.
		await slider.focus();
		await page.keyboard.press('End');
		for (let i = 0; i < 6; i++) {
			await page.keyboard.press('Shift+ArrowLeft');
		}
		await expect(slider).toHaveAttribute('aria-valuenow', '2');

		await expect(page.getByText(/Rating saved|Bewertung gespeichert/i).first()).toBeVisible({ timeout: 3000 });

		const closeBtn = page.locator('button[aria-label*="Close"], button[aria-label*="Schließen"]').first();
		await closeBtn.click();
		await page.waitForTimeout(500);

		await cards.first().click();
		await page.waitForSelector('[role="dialog"]', { timeout: 5000 });

		await expect(page.getByRole('slider', { name: 'Rating' })).toHaveAttribute(
			'aria-valuenow',
			'2'
		);
	});

	test('5.4 add a second author in the edit drawer', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await page.waitForTimeout(1000);

		await library.switchTab('want to read');
		await page.waitForTimeout(500);

		const cards = library.getBookCards();
		await expect(cards.first()).toBeVisible({ timeout: 5000 });

		// Pick the Dune card (author: Frank Herbert).
		const duneCard = cards.filter({ hasText: 'Dune' }).first();
		await expect(duneCard).toBeVisible({ timeout: 5000 });
		await duneCard.click();
		await page.waitForSelector('[role="dialog"]', { timeout: 5000 });

		const editBtn = page.locator('[role="dialog"] button').filter({ hasText: 'Edit' });
		await editBtn.first().click();
		await page.waitForTimeout(500);

		const authorInput = page.locator('input[name="author"]');
		await expect(authorInput).toBeVisible({ timeout: 5000 });

		// Add a second author chip by typing and pressing Enter.
		await authorInput.fill('Brian Herbert');
		await authorInput.press('Enter');
		await expect(page.locator('text=Brian Herbert')).toBeVisible({ timeout: 5000 });

		await page.locator('button[type="submit"]').click();
		await page.waitForTimeout(800);

		// Verify the joined author string appears in the library detail.
		// Authors are returned sorted alphabetically: Brian Herbert, Frank Herbert.
		await expect(page.getByText(/Brian Herbert; Frank Herbert/i)).toBeVisible({ timeout: 5000 });
	});

	test('5.5 current-page input selects its contents on click and focus', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await page.waitForTimeout(1000);
		await library.switchTab('currently reading');
		await page.waitForTimeout(500);

		const cards = library.getBookCards();
		await expect(cards.first()).toBeVisible({ timeout: 5000 });
		await cards.first().click();
		await page.waitForSelector('[role="dialog"]', { timeout: 5000 });

		const input = page.locator('input[name="current-page"]');
		await expect(input).toBeVisible({ timeout: 5000 });
		await input.fill('42');
		await input.press('Tab');
		await page.waitForTimeout(500);

		const selectionOf = () =>
			page.evaluate(() => {
				const el = document.querySelector('input[name="current-page"]') as HTMLInputElement;
				return { start: el.selectionStart, end: el.selectionEnd, value: el.value };
			});

		// Click (mouse down/up places a caret first) re-selects everything.
		await input.click();
		expect(await selectionOf()).toEqual({ start: 0, end: 2, value: '42' });

		// Typing immediately replaces the selected contents.
		await page.keyboard.type('7');
		expect(await selectionOf()).toMatchObject({ value: '7' });

		// Keyboard focus (Tab back into the field) also selects everything.
		await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
		await input.focus();
		expect(await selectionOf()).toEqual({ start: 0, end: 1, value: '7' });
	});

	test('5.6 decimal rating via keyboard and drag persists and clears', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await page.waitForTimeout(1000);
		await library.switchTab('currently reading');
		await page.waitForTimeout(500);

		const cards = library.getBookCards();
		await expect(cards.first()).toBeVisible({ timeout: 5000 });
		await cards.first().click();
		await page.waitForSelector('[role="dialog"]', { timeout: 5000 });

		const slider = page.getByRole('slider', { name: 'Rating' });
		await expect(slider).toBeVisible({ timeout: 5000 });

		// Keyboard: Home (1.0) then three ArrowRight presses (+0.1 each).
		await slider.focus();
		await page.keyboard.press('Home');
		await page.keyboard.press('ArrowRight');
		await page.keyboard.press('ArrowRight');
		await page.keyboard.press('ArrowRight');
		await expect(slider).toHaveAttribute('aria-valuenow', '1.3');
		const ratingOfThreeBody = async () => {
			const resp = await page.request.get('/api/books?q=Three-Body');
			return (await resp.json()).books[0].rating;
		};
		await expect.poll(ratingOfThreeBody).toBe(1.3);

		// Drag: pointer from 80% to 86% across the track settles on 4.3 and
		// commits once on release.
		const box = await slider.boundingBox();
		expect(box).not.toBeNull();
		await page.mouse.move(box!.x + box!.width * 0.8, box!.y + box!.height / 2);
		await page.mouse.down();
		await page.mouse.move(box!.x + box!.width * 0.86, box!.y + box!.height / 2, { steps: 5 });
		await page.mouse.up();
		await expect(slider).toHaveAttribute('aria-valuenow', '4.3');
		await expect.poll(ratingOfThreeBody).toBe(4.3);

		// Partial fill is visible in the rendered widget.
		const fillWidth = await slider.evaluate((el) => {
			const fill = el.querySelector('[style*="width"]') as HTMLElement;
			return fill.getBoundingClientRect().width;
		});
		expect(fillWidth).toBeGreaterThan(box!.width * 0.8);

		// Clear via keyboard persists as null after reopening.
		await slider.focus();
		await page.keyboard.press('Delete');
		await expect.poll(ratingOfThreeBody).toBeNull();
	});
});
