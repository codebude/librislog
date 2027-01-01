import { readFileSync } from 'node:fs';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { SEED_USER } from '../fixtures/seed-data';
import { getBookId, seedBooks, seedReview } from '../fixtures/seed.api';

async function createShareLink(
	page: Page,
	name: string,
	options: { sections?: string[]; statistics?: string[]; language?: string } = {}
) {
	const section = page.locator('#section-share-profile');
	await section.scrollIntoViewIfNeeded();
	await page.waitForTimeout(500);

	await section.locator('button.btn-primary').click();

	const dialog = page.getByRole('dialog');
	await expect(dialog).toBeVisible();

	await dialog.locator('input[name="share-link-name"]').fill(name);

	if (options.sections) {
		for (const sectionKey of options.sections) {
			await dialog.locator(`input[name="share-link-section"][value="${sectionKey}"]`).check();
		}
	}

	// Only reachable once the statistics section above is checked: the dialog
	// hides the per-statistic checkboxes until then.
	if (options.statistics) {
		for (const statKey of options.statistics) {
			await dialog.locator(`input[name="share-link-statistic"][value="${statKey}"]`).check();
		}
	}

	if (options.language) {
		await dialog.locator('select[name="share-link-language"]').selectOption(options.language);
	}

	await dialog.locator('button[type="submit"]').click();
	await expect(dialog).not.toBeVisible();

	const urlText = await page.locator('#section-share-profile div.font-mono.break-all').first().textContent();
	expect(urlText).toMatch(/\/p\/lp_/);
	return urlText!.trim();
}

async function openIncognito(browser: Browser, url: string): Promise<Page> {
	const context = await browser.newContext();
	const publicPage = await context.newPage();
	await publicPage.goto(url);
	await publicPage.waitForLoadState('networkidle');
	return publicPage;
}

test.describe('Public Profile', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);

		// The shared E2E database may have German persisted from spec 11.2. Force English so
		// all assertions below are deterministic regardless of test order.
		await page.goto('/profile');
		await page.waitForTimeout(1500);
		await page.locator('select[name="language"]').selectOption('en');
		await page.locator('#section-language button[class*="btn-primary"]').click();
		await page.waitForTimeout(1000);
	});

	test('15.1 share link page shows selected sections and hides app chrome', async ({ page, browser }) => {
		await page.goto('/profile');
		await page.waitForTimeout(1000);

		// Spec 14 wipes the seed library; seed a couple of books so the configured
		// sections (currently reading, full library + statistics) render real content
		// on the public page.
		await seedBooks(page, [
			{ title: '1984', author: 'George Orwell', page_count: 328, reading_status: 'read', date_started: '2024-10-01', date_finished: '2024-10-20' },
			{ title: 'The Three-Body Problem', author: 'Liu Cixin', page_count: 400, reading_status: 'currently_reading', date_started: '2025-01-15' }
		]);

		const shareUrl = await createShareLink(page, 'E2E Public Profile', {
			sections: ['full_library']
		});

		// The list entry persists the configured audience badge (default: Everyone)
		await expect(page.locator('#section-share-profile')).toContainText('E2E Public Profile');

		// App chrome (sidebar) is hidden on the public page even for logged-in users
		await page.goto(shareUrl);
		await page.waitForLoadState('networkidle');
		await expect(page.locator('aside')).toHaveCount(0);

		// Anonymous visitor sees the owner name, enabled sections, and no chrome
		const publicPage = await openIncognito(browser, shareUrl);
		await expect(publicPage.getByRole('heading', { name: /E2E Tester/ })).toBeVisible();
		await expect(publicPage.locator('aside')).toHaveCount(0);

		// full_library was selected explicitly and its content renders. Earlier specs
		// may leave duplicate copies of the same title in the shared E2E DB, so
		// assert presence (first match) rather than uniqueness.
		await expect(publicPage.getByText('Full Library')).toBeVisible();
		const librarySection = publicPage.locator('section').filter({ hasText: 'Full Library' });
		await expect(librarySection.locator('.grid > div')).not.toHaveCount(0);
		await expect(librarySection.getByText('1984', { exact: true }).first()).toBeVisible();

		// currently_reading is on by default and renders the started-on date
		const readingSection = publicPage.locator('section').filter({ hasText: 'Currently Reading' });
		await expect(readingSection.getByText('The Three-Body Problem', { exact: true }).first()).toBeVisible();
		await expect(readingSection.getByText('Started on', { exact: false }).first()).toBeVisible();

		// statistics section is on by default and shows computed values
		await expect(publicPage.getByText('Total Books')).toBeVisible();

		// footer links the librislog word to GitHub and nothing else
		const footer = publicPage.locator('footer');
		await expect(footer.getByRole('link', { name: 'LibrisLog' })).toBeVisible();
		await expect(footer.getByRole('link')).toHaveCount(1);
		await publicPage.close();
	});

	test('15.2 authenticated audience blocks anonymous viewers', async ({ page, browser }) => {
		await page.goto('/profile');
		await page.waitForTimeout(1000);

		const shareUrl = await createShareLink(page, 'Audience Test');

		// Open the edit dialog and restrict access to logged-in users
		const row = page.locator('#section-share-profile li').filter({ hasText: 'Audience Test' });
		await row.locator('button[aria-label="Edit"]').click();
		const dialog = page.getByRole('dialog');
		await expect(dialog).toBeVisible();
		await dialog.locator('input[name="share-link-audience"][value="authenticated"]').check();
		await dialog.locator('button[type="submit"]').click();
		await expect(dialog).not.toBeVisible();

		await expect(row).toContainText('Logged-in users only');

		// A logged-in viewer can still open the page
		await page.goto(shareUrl);
		await page.waitForLoadState('networkidle');
		await expect(page.locator('h1')).toBeVisible();

		// Anonymous visitors are redirected to login
		const publicPage = await openIncognito(browser, shareUrl);
		await expect(publicPage.getByRole('heading', { name: 'Login required' })).toBeVisible();
		await expect(publicPage.getByRole('link', { name: 'Log in' })).toBeVisible();
		await publicPage.close();
	});

	test('15.3 deleted share link returns not found', async ({ page, browser }) => {
		await page.goto('/profile');
		await page.waitForTimeout(1000);

		const shareUrl = await createShareLink(page, 'Delete Me Test');

		const row = page.locator('#section-share-profile li').filter({ hasText: 'Delete Me Test' });
		await row.locator('button[aria-label="Delete"]').click();

		const confirmDialog = page.locator('dialog.modal-open');
		await expect(confirmDialog).toBeVisible();
		await confirmDialog.locator('button.btn-error').click();
		await expect(confirmDialog).not.toBeVisible();

		// The deleted link's row disappears from the list
		await expect(page.locator('#section-share-profile li').filter({ hasText: 'Delete Me Test' })).toHaveCount(0);

		const publicPage = await openIncognito(browser, shareUrl);
		await expect(publicPage.getByText('This public profile link is no longer valid.')).toBeVisible();
		await publicPage.close();
	});

	test('15.4 share link language controls the public page locale', async ({ page, browser }) => {
		await page.goto('/profile');
		await page.waitForTimeout(1000);

		await seedBooks(page, [
			{ title: '1984', author: 'George Orwell', page_count: 328, reading_status: 'currently_reading', date_started: '2024-10-01' }
		]);

		const shareUrl = await createShareLink(page, 'German Profile Link', { language: 'de' });

		// Default language of the dialog follows the profile language ('en'); a German
		// share link renders the public page entirely in German for anonymous viewers.
		const publicPage = await openIncognito(browser, shareUrl);
		await expect(publicPage.getByText('Aktuell gelesen')).toBeVisible();
		await expect(publicPage.getByText('Currently Reading')).toHaveCount(0);
		await publicPage.close();

		const dialog = page.getByRole('dialog');
		await page.locator('#section-share-profile').scrollIntoViewIfNeeded();
		await page.waitForTimeout(500);
		const row = page.locator('#section-share-profile li').filter({ hasText: 'German Profile Link' });
		await row.locator('button[aria-label="Edit"]').click();
		await expect(dialog).toBeVisible();
		await expect(dialog.locator('select[name="share-link-language"]')).toHaveValue('de');
		await dialog.locator('button[aria-label="Close"]').click();
	});
});
test.describe('Public profile picture', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
		await page.goto('/profile');
		await expect(page.locator('#section-share-profile')).toBeVisible();
	});

	test('15.9 avatar section can be enabled and disabled independently', async ({ page, browser }) => {
		// Upload a fixture avatar so this spec does not depend on spec 11.10.
		const csrf = await (await page.request.get('/api/auth/csrf')).json();
		await page.request.post('/api/profile/avatar/upload', {
			headers: { 'X-CSRF-Token': csrf.csrf_token },
			multipart: {
				file: {
					name: 'avatar.png',
					mimeType: 'image/png',
					buffer: readFileSync('e2e/fixtures/avatar.png')
				}
			}
		});

		const shareUrl = await createShareLink(page, 'Avatar Public Profile', {
			sections: ['username', 'avatar']
		});

		const publicPage = await openIncognito(browser, shareUrl);
		await expect(publicPage.locator('main img[src*="/avatar"]').first()).toBeVisible();
		await publicPage.close();

		const csrf2 = await (await page.request.get('/api/auth/csrf')).json();
		const links = await (await page.request.get('/api/profile/share-links')).json();
		const link = links.find((l: { name: string }) => l.name === 'Avatar Public Profile');
		expect(link).toBeTruthy();

		await page.request.patch(`/api/profile/share-links/${link.id}`, {
			headers: { 'X-CSRF-Token': csrf2.csrf_token, 'Content-Type': 'application/json' },
			data: { visibility_config: { sections: ['username'], statistics: [] } }
		});

		const hiddenPage = await openIncognito(browser, shareUrl);
		await expect(hiddenPage.locator('main img[src*="/avatar"]')).toHaveCount(0);
		await hiddenPage.close();
	});

	test('15.13 ownership distribution pairs each state with its count and chart colour', async ({ page, browser }) => {
		// Seed one book per possession state under test so the ownership
		// distribution cannot collapse into a single row. The counts themselves
		// are not asserted as literals: other specs leave books in this shared
		// library, so they come from the same API answer the page is built
		// from. What is pinned is the part the page owns, namely which label,
		// which colour and which count travel together, and in which order.
		await seedBooks(page, [
			{ title: 'Distribution Owned Book', author: 'E2E Author', page_count: 100, reading_status: 'read', date_started: '2023-01-01', date_finished: '2023-01-10' },
			{ title: 'Distribution Borrowed Book', author: 'E2E Author', page_count: 100, reading_status: 'read', acquisition_status: 'borrowed', date_started: '2023-02-01', date_finished: '2023-02-10' },
			{ title: 'Distribution Not Owned Book', author: 'E2E Author', page_count: 100, reading_status: 'read', acquisition_status: 'not_owned_anymore', date_started: '2023-03-01', date_finished: '2023-03-10' }
		]);

		const shareUrl = await createShareLink(page, 'Distribution Pairing', {
			sections: ['username', 'statistics'],
			statistics: ['acquisition_status_distribution']
		});

		const publicPage = await openIncognito(browser, shareUrl);
		const token = shareUrl.split('/p/')[1];
		const profile = await (await publicPage.request.get(`/api/public-profiles/${token}`)).json();
		const distribution = profile.statistics.acquisition_status_distribution as Record<string, number>;

		// Written out in the order the page renders it, with the colour the
		// public profile page assigns to each state.
		const keys = ['owned', 'borrowed', 'digital_access', 'to_acquire', 'not_owned_anymore'];
		const labels = ['Owned', 'Borrowed', 'Digital access', 'Needs to be acquired', 'Not owned anymore'];
		const colours = ['bg-primary', 'bg-secondary', 'bg-info', 'bg-warning', 'bg-neutral'];
		const expected = keys
			.map((key, index) => ({ label: labels[index], colour: colours[index], count: distribution[key] }))
			.filter((row) => row.count > 0);
		// Without three rows the pairing below could be satisfied by a single
		// colour repeated.
		expect(expected.length).toBeGreaterThanOrEqual(3);

		const card = publicPage
			.locator('article.card')
			.filter({ has: publicPage.getByRole('heading', { name: 'Books by Ownership' }) });
		await expect(card).toHaveCount(1);
		// The Distribution card holds one section per enabled statistic (the
		// status distribution is on by default), so the rows have to be taken
		// from the ownership section alone.
		const section = card
			.locator('section')
			.filter({ has: publicPage.getByRole('heading', { name: 'Books by Ownership' }) });
		await expect(section).toHaveCount(1);

		const rendered = await section
			.locator('div.mt-4 > div')
			.evaluateAll((rows) =>
				rows.map((row) => ({
					label: row.querySelector('span.truncate')?.textContent?.trim() ?? '',
					count: row.querySelector('span.tabular-nums span.font-semibold')?.textContent?.trim() ?? '',
					colour: row.querySelector('span[aria-hidden="true"]')?.className ?? ''
				}))
			);

		expect(rendered).toEqual(
			expected.map((row) => ({
				label: row.label,
				count: String(row.count),
				colour: `h-2 w-2 shrink-0 rounded-full ${row.colour}`
			}))
		);

		await publicPage.close();
	});
});

test.describe('Public profile reviews', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);

		// The shared E2E database may hold German from spec 11.2, and the labels
		// below are English, so the profile language is pinned here. The waits are
		// on the settings round trips themselves: the select only carries the
		// stored value once the GET answered, and the UI locale only follows the
		// PATCH.
		const settingsLoaded = page.waitForResponse(
			(response) =>
				response.url().includes('/api/profile/settings') &&
				response.request().method() === 'GET' &&
				response.ok()
		);
		await page.goto('/profile');
		await settingsLoaded;

		await page.locator('select[name="language"]').selectOption('en');
		const settingsSaved = page.waitForResponse(
			(response) =>
				response.url().includes('/api/profile/settings') &&
				response.request().method() === 'PATCH' &&
				response.ok()
		);
		await page.locator('#section-language button[class*="btn-primary"]').click();
		await settingsSaved;
		// Proof that the page itself switched: the section the link is created in
		// is addressed by its English heading.
		await expect(page.getByRole('heading', { name: 'Share Profile' })).toBeVisible();

		await seedBooks(page, [
			{ title: 'Neuromancer', author: 'William Gibson', isbn: '9780441569595', reading_status: 'read', page_count: 271, date_started: '2024-04-01', date_finished: '2024-04-12' }
		]);
	});

	test('15.10 reviews appear only when the section is switched on', async ({ page, browser }) => {
		const bookId = await getBookId(page, 'Neuromancer');
		await seedReview(page, bookId, {
			title: 'Cold and sharp',
			body: 'The prose cuts. It is **precise**.',
			quote: 'The sky above the port.'
		});

		const offUrl = await createShareLink(page, 'Reviews Off', { sections: ['username', 'full_library'] });
		const off = await openIncognito(browser, offUrl);
		await expect(off.getByRole('heading', { name: 'Full Library' })).toBeVisible({ timeout: 10_000 });
		await expect(off.getByRole('heading', { name: 'Reviews' })).toHaveCount(0);
		await expect(off.getByText('The prose cuts.')).toHaveCount(0);
		await expect(off.getByText('Cold and sharp')).toHaveCount(0);
		await off.close();

		const onUrl = await createShareLink(page, 'Reviews On', {
			sections: ['username', 'full_library', 'reviews']
		});
		const on = await openIncognito(browser, onUrl);
		await expect(on.getByRole('heading', { name: 'Reviews' })).toBeVisible({ timeout: 10_000 });
		await expect(on.getByText('Cold and sharp')).toBeVisible();
		// The book is named, but nothing private about it travels with the review.
		await expect(on.getByText('Neuromancer').first()).toBeVisible();

		// A teaser, not the review: the excerpt is flattened to plain text, and
		// the quote stays in the dialog.
		await expect(on.getByText('The prose cuts. It is precise.')).toBeVisible();
		await expect(on.getByText('The sky above the port.')).toHaveCount(0);
		await expect(on.locator('strong', { hasText: 'precise' })).toHaveCount(0);

		await on.getByRole('button', { name: 'Read the full review of Neuromancer' }).click();
		const dialog = on.getByRole('dialog');
		await expect(dialog).toBeVisible();
		// The full review is drawn where the teaser could not: markdown rendered,
		// quote in place.
		await expect(dialog.locator('strong')).toHaveText('precise');
		await expect(dialog.getByText('The sky above the port.')).toBeVisible();

		await dialog.getByRole('button', { name: 'Close' }).first().click();
		await expect(dialog).toHaveCount(0);
		await on.close();
	});

	test('15.11 a flagged review stays behind its gate for viewers', async ({ page, browser }) => {
		const bookId = await getBookId(page, 'Neuromancer');
		await seedReview(page, bookId, {
			body: 'Wintermute tricks everyone in chapter thirty.',
			contains_spoiler: true
		});

		const shareUrl = await createShareLink(page, 'Reviews Spoiler', {
			sections: ['username', 'reviews']
		});
		const viewer = await openIncognito(browser, shareUrl);
		await expect(viewer.getByRole('heading', { name: 'Reviews' })).toBeVisible({ timeout: 10_000 });
		await expect(viewer.getByText('Contains spoilers')).toBeVisible();
		// The card gives nothing away: neither the body nor an excerpt of it.
		await expect(viewer.getByText('Wintermute tricks everyone')).toHaveCount(0);

		await viewer
			.getByRole('button', { name: 'Read the full review of Neuromancer' })
			.click();
		const dialog = viewer.getByRole('dialog');
		await expect(dialog).toBeVisible();
		// Opened the dialog, not the review: the gate stands inside it too.
		await expect(dialog.getByText('Wintermute tricks everyone')).toHaveCount(0);
		await expect(dialog.getByRole('button', { name: 'Show review' })).toBeVisible();

		await dialog.getByRole('button', { name: 'Show review' }).click();
		await expect(dialog.getByText('Wintermute tricks everyone')).toBeVisible();
		await viewer.close();
	});

	test('15.12 a long list of reviews arrives in batches', async ({ page, browser }) => {
		// Enough reviews that the section has to cut them off: whatever a review
		// somebody else left on the shared database holds, six more titles put
		// the total past the first batch.
		const titles = [
			'Snow Crash',
			'A Fire Upon the Deep',
			'The Fingers of Time',
			'Hyperion',
			"Old Man's War",
			'Use of Weapons'
		];
		await seedBooks(
			page,
			titles.map((title, index) => ({
				title,
				author: `Author ${index + 1}`,
				isbn: `97830000000${index}0`,
				reading_status: 'read' as const,
				page_count: 100,
				date_started: '2024-02-01',
				date_finished: '2024-02-05'
			}))
		);
		for (const title of titles) {
			const id = await getBookId(page, title);
			await seedReview(page, id, { body: `What makes ${title} worth reading.` });
		}

		const shareUrl = await createShareLink(page, 'Reviews Batching', {
			sections: ['username', 'reviews']
		});
		const viewer = await openIncognito(browser, shareUrl);
		await expect(viewer.getByRole('heading', { name: 'Reviews' })).toBeVisible({ timeout: 10_000 });

		const cards = viewer.getByRole('button', { name: 'Read the full review of' });
		await expect(cards).toHaveCount(4);
		// Something is still missing at this point, or the batching proves nothing.
		const shown = await Promise.all(
			titles.map((title) => viewer.getByText(title).first().isVisible())
		);
		expect(shown.filter(Boolean).length).toBeLessThan(titles.length);

		const more = viewer.getByRole('button', { name: 'Load more' });
		await expect(more).toBeVisible();
		// How many reviews the shared database holds in total is not this test's
		// business, so it asks for the rest until nothing is left to ask for.
		let batches = 0;
		while ((await more.count()) > 0) {
			const before = await cards.count();
			await more.first().click();
			await expect
				.poll(async () => cards.count(), { timeout: 10_000 })
				.toBeGreaterThan(before);
			batches += 1;
			expect(batches).toBeLessThan(10);
		}

		for (const title of titles) {
			await expect(viewer.getByText(title).first()).toBeVisible();
		}
		await viewer.close();
	});
});
