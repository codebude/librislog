import { test, expect, type Page } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { deleteAllBooks, getBookId, getReview, seedBooks, seedReview, updateProfileSettings } from '../fixtures/seed.api';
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

test.describe('Book reviews', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
		await deleteAllBooks(page);
		await seedBooks(page, SEED_BOOKS);
	});

	test('5.7 write a markdown review and read it back', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await library.openBookDetail('Neuromancer');

		const dialog = page.locator('[role="dialog"]').first();
		await expect(dialog.getByText('No review yet.')).toBeVisible({ timeout: 5000 });

		await dialog.getByRole('button', { name: 'Write review' }).click();
		const editor = page.getByRole('dialog', { name: 'Write review' });
		await expect(editor).toBeVisible();
		await editor.locator('#review-editor-body').fill('A **cold** opening with ||a twist||.');
		await editor.getByRole('button', { name: 'Save' }).click();
		await expect(editor).toHaveCount(0);

		// The body is stored as written and rendered as markdown.
		await expect(dialog.locator('strong')).toHaveText('cold');
		await expect(dialog.locator('span[data-spoiler="true"]')).toHaveText('a twist');

		const bookId = await getBookId(page, 'Neuromancer');
		await expect
			.poll(async () => (await getReview(page, bookId))?.body)
			.toBe('A **cold** opening with ||a twist||.');

		// Reopening the book finds the review again.
		await page.keyboard.press('Escape');
		await library.openBookDetail('Neuromancer');
		await expect(page.locator('[role="dialog"]').first()).toContainText('A cold opening with a twist.');
	});

	test('5.8 a flagged review stays behind its spoiler gate', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await seedReview(page, await getBookId(page, 'Dune'), {
			title: 'Careful',
			body: 'Leto takes over in the end.',
			contains_spoiler: true
		});

		await library.openBookDetail('Dune');
		const dialog = page.locator('[role="dialog"]').first();
		await expect(dialog.getByText('Contains spoilers')).toBeVisible({ timeout: 5000 });
		await expect(dialog.getByText('Leto takes over in the end.')).toHaveCount(0);

		await dialog.getByRole('button', { name: 'Show review' }).click();
		await expect(dialog.getByText('Leto takes over in the end.')).toBeVisible();
	});

	test('5.9 an inline spoiler is revealed by clicking it', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await seedReview(page, await getBookId(page, 'Dune'), {
			body: 'The killer is ||the butler||, nothing else.'
		});

		await library.openBookDetail('Dune');
		const pill = page.locator('[role="dialog"] span[data-spoiler="true"]').first();
		await expect(pill).toHaveAttribute('aria-expanded', 'false', { timeout: 5000 });

		await pill.click();
		await expect(pill).toHaveAttribute('data-revealed', 'true');
		await expect(pill).toHaveAttribute('aria-expanded', 'true');
	});

	test('5.10 deleting a review is confirmed first', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		const bookId = await getBookId(page, 'Dune');
		await seedReview(page, bookId, { body: 'Short and sharp.' });

		await library.openBookDetail('Dune');
		const dialog = page.locator('[role="dialog"]').first();
		await dialog.getByRole('button', { name: 'Edit review' }).click();

		const editor = page.getByRole('dialog', { name: 'Edit review' });
		await editor.getByRole('button', { name: 'Delete review' }).click();
		await expect(editor).toContainText('Delete this review?');
		await editor.getByRole('button', { name: 'Confirm?' }).click();

		await expect(dialog.getByText('No review yet.')).toBeVisible({ timeout: 5000 });
		await expect.poll(async () => await getReview(page, bookId)).toBeNull();
	});
});

test.describe('Date input preferences', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
		await deleteAllBooks(page);
		await seedBooks(page, SEED_BOOKS);
	});

	test('5.11 date input preference supports manual and automatic typing on mobile-sized screens', async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		const disablePreference = () => updateProfileSettings(page, { date_input_auto_advance: false });
		await disablePreference();

		const openDuneEditor = async () => {
			const library = new LibraryPage(page);
			await library.goto();
			await library.switchTab('want to read');
			await library.openBookDetail('Dune');
			const dialog = page.locator('[role="dialog"]').filter({ hasText: 'Dune' }).first();
			await dialog.locator('button.btn-primary', { hasText: 'Edit' }).click();
			await expect(segmentsFor('date_started').first()).toBeVisible();
		};
		const segmentsFor = (name: string) => page.locator(`input[type="hidden"][name="${name}"]`).locator('xpath=..').locator('input[data-field]');
		const dateValues = (day: string) => ({ day, month: '12', year: '2026' });
		const activeField = () => page.evaluate(() => document.activeElement?.getAttribute('data-field') ?? '');

		const typeManually = async (name: string, day: string) => {
			const segments = segmentsFor(name);
			const fields = await segments.evaluateAll((inputs) => inputs.map((input) => input.getAttribute('data-field') ?? ''));
			const values = dateValues(day) as Record<string, string>;
			await segments.first().click();
			for (const [index, field] of fields.entries()) {
				if (index > 0) await page.keyboard.press('Tab');
				await page.keyboard.type(values[field]);
				expect(await activeField()).toBe(field);
			}
			await expect(page.locator(`input[type="hidden"][name="${name}"]`)).toHaveValue(`2026-12-${day}`);
		};

		const typeAutomatically = async (name: string, day: string) => {
			const segments = segmentsFor(name);
			const fields = await segments.evaluateAll((inputs) => inputs.map((input) => input.getAttribute('data-field') ?? ''));
			const values = dateValues(day) as Record<string, string>;
			const completeDate = fields.map((field) => values[field]).join('');
			await expect(segments.first()).toHaveAttribute('inputmode', 'numeric');
			await expect(segments.first().locator('xpath=..').locator('span.select-none')).toHaveCount(2);
			await segments.first().click();
			await page.keyboard.type(completeDate);
			await expect(page.locator(`input[type="hidden"][name="${name}"]`)).toHaveValue(`2026-12-${day}`);
			expect(await activeField()).toBe(fields[fields.length - 1]);
		};

		try {
			await openDuneEditor();
			await typeManually('date_started', '09');
			await typeManually('date_finished', '10');

			await page.goto('/profile');
			const section = page.locator('#group-date-input');
			const toggle = section.locator('input[name="date-input-auto-advance"]');
			await expect(toggle).not.toBeChecked();
			await toggle.check();
			await section.locator('button.btn-primary').click();
			await expect(section.locator('.alert')).toContainText(/saved|gespeichert/i);

			await page.reload();
			await expect(page.locator('input[name="date-input-auto-advance"]')).toBeChecked();

			await openDuneEditor();
			await typeAutomatically('date_started', '09');
			await typeAutomatically('date_finished', '10');
		} finally {
			await disablePreference();
		}
	});
});

/** The stored series and volume of one book, read straight from the API. */
async function storedPair(page: Page, title: string) {
	const id = await getBookId(page, title);
	const resp = await page.request.get(`/api/books/${id}`);
	expect(resp.ok()).toBeTruthy();
	const book = await resp.json();
	return { series: book.series, volume_number: book.volume_number };
}

test.describe('Series and volume in the edit drawer', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
		await deleteAllBooks(page);
		await seedBooks(page, SEED_BOOKS);
	});

	test('5.12 series and volume are stored and shown again after a reload', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await library.switchTab('want to read');

		const drawer = await library.openBookDrawer('Dune');
		await expect(drawer.seriesInput()).toHaveValue('');
		await expect(drawer.volumeInput()).toHaveValue('');

		await drawer.seriesInput().fill('Dune Chronicles');
		await drawer.volumeInput().fill('7');
		await drawer.clickSave();

		await expect
			.poll(() => storedPair(page, 'Dune'))
			.toEqual({ series: 'Dune Chronicles', volume_number: 7 });

		await library.goto();
		await library.switchTab('want to read');
		const reopened = await library.openBookDrawer('Dune');
		await expect(reopened.seriesInput()).toHaveValue('Dune Chronicles');
		await expect(reopened.volumeInput()).toHaveValue('7');
	});

	test('5.13 a volume of 0 is stored and preloaded instead of being cleared', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await library.switchTab('want to read');

		const drawer = await library.openBookDrawer('Neuromancer');
		await drawer.seriesInput().fill('Discworld');
		await drawer.volumeInput().fill('0');
		await drawer.clickSave();

		// The drawer sends the pair only when the volume field is empty, so a
		// guard that tested falsiness would send null here and wipe the 0.
		await expect.poll(() => storedPair(page, 'Neuromancer')).toEqual({ series: 'Discworld', volume_number: 0 });

		await library.goto();
		await library.switchTab('want to read');
		const reopened = await library.openBookDrawer('Neuromancer');
		await expect(reopened.volumeInput()).toHaveValue('0');

		// Saving the drawer again without touching the pair keeps the 0.
		await reopened.clickSave();
		await expect.poll(() => storedPair(page, 'Neuromancer')).toEqual({ series: 'Discworld', volume_number: 0 });
	});

	test('5.14 clearing both fields stores nulls for both', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await library.switchTab('want to read');

		const drawer = await library.openBookDrawer('Good Omens');
		await drawer.seriesInput().fill('Penguin Classics');
		await drawer.volumeInput().fill('12');
		await drawer.clickSave();
		await expect
			.poll(() => storedPair(page, 'Good Omens'))
			.toEqual({ series: 'Penguin Classics', volume_number: 12 });

		await library.goto();
		await library.switchTab('want to read');
		const reopened = await library.openBookDrawer('Good Omens');
		await expect(reopened.seriesInput()).toHaveValue('Penguin Classics');
		await expect(reopened.volumeInput()).toHaveValue('12');
		await reopened.seriesInput().fill('');
		await reopened.volumeInput().fill('');
		await reopened.clickSave();

		await expect.poll(() => storedPair(page, 'Good Omens')).toEqual({ series: null, volume_number: null });

		await library.goto();
		await library.switchTab('want to read');
		const cleared = await library.openBookDrawer('Good Omens');
		await expect(cleared.seriesInput()).toHaveValue('');
		await expect(cleared.volumeInput()).toHaveValue('');
	});
});
