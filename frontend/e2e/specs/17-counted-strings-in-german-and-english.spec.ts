import { test, expect, type Locator, type Page } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { deleteAllBooks, seedBooks, updateProfileSettings } from '../fixtures/seed.api';
import { SEED_USER, type SeedBook } from '../fixtures/seed-data';
import { candidate, mockSourceCountStream, type ImportCandidate } from '../fixtures/metadata-lookup.fixture';

/**
 * The counted lines, on screen, in the two languages whose plurals differ most
 * in this interface.
 *
 * `import.resultCount`, `book.metadataExhaustedCount` and
 * `dataHygiene.showingCount` are ICU plural messages, so a unit test can read
 * them as text. What only a browser can show is the finished sentence: that one
 * edition reads "1 Ausgabe ohne neue Inhalte" rather than the old "1 Ausgaben",
 * that several read "3 Ausgaben", and that the data hygiene footer reads
 * "50 von 51 Büchern angezeigt" with the noun agreeing with the total rather
 * than with the page. Each frame therefore pins the singular in one test and
 * the plural in the next, reads the words back out of the DOM rather than
 * trusting a picture, and then saves the 1280 px frame under
 * `test-results/i18n-plurals/`.
 */

/**
 * A book that already holds every value the fixture editions report, so every
 * edition lands in the collapsed "nothing new" section, which is the counted
 * line under test. The page count is filled as well, because the editions
 * report one and an empty field would make them worth offering.
 */
const BOOK: SeedBook = {
	title: 'Dune',
	author: 'Frank Herbert',
	isbn: '9780441013593',
	reading_status: 'want_to_read',
	page_count: 412,
	publisher: 'Harper Voyager',
	published_year: 1998,
	language: 'EN'
};

/**
 * How many books the data hygiene page fetches at a time, which is the number
 * the footer reports as shown. It is only rendered while more books are
 * waiting, so the spec has to cross this many to see the line at all.
 */
const HYGIENE_PAGE_SIZE = 50;

/** The labels the flow clicks, in the language the interface is speaking. */
const UI = {
	en: { edit: 'Edit', find: 'Find missing metadata' },
	de: { edit: 'Bearbeiten', find: 'Fehlende Metadaten suchen' }
} as const;

type Language = keyof typeof UI;

/** Editions that report exactly what the book holds, so none of them has anything new. */
function spentEditions(count: number): ImportCandidate[] {
	const sources = ['hardcover', 'open_library'];
	return Array.from({ length: count }, (_, index) => candidate({ source: sources[index % sources.length] }));
}

/** Books without an ISBN, so every one of them is listed as needing metadata. */
function booksWithoutIsbn(count: number): SeedBook[] {
	return Array.from({ length: count }, (_, index) => ({
		title: `Hygiene Book ${index + 1}`,
		author: 'Hygiene Author',
		page_count: 100,
		reading_status: 'want_to_read'
	})) as SeedBook[];
}

/** Switch the account's language, look the book up, and leave the panel open. */
async function lookUpIn(
	page: Page,
	language: Language,
	spentCount: number,
	sourceCounts: Record<string, number>
): Promise<void> {
	await updateProfileSettings(page, { language });
	await deleteAllBooks(page);
	await seedBooks(page, [BOOK]);
	await mockSourceCountStream(page, sourceCounts, spentEditions(spentCount));

	await page.goto('/library');
	await page.locator('text="Dune"').first().click();
	const dialog = page.locator('[role="dialog"]').first();
	await dialog.getByRole('button', { name: UI[language].edit, exact: true }).click();
	await expect(page.locator('input[name="title"]')).not.toHaveValue('');

	await page.getByRole('button', { name: UI[language].find }).click();
	await expect(page.locator('#book-metadata-panel')).toBeVisible();
}

/** One source's progress line inside the panel. */
function sourceLine(page: Page, text: string): Locator {
	return page.locator('#book-metadata-panel ul li', { hasText: text });
}

/** The collapsed section's counted control, by the list it owns. */
function exhaustedControl(page: Page): Locator {
	return page.locator('#book-metadata-panel button[aria-controls="book-metadata-exhausted-list"]');
}

/** Put the frame where the two counted lines are both in view. */
async function photographPanel(page: Page, name: string): Promise<void> {
	const panel = page.locator('#book-metadata-panel');
	await panel.scrollIntoViewIfNeeded();
	// Playwright picks the extension from the path, so the name already carries it.
	await page.screenshot({ path: `test-results/i18n-plurals/${name}` });
}

for (const language of ['de', 'en'] as Language[]) {
	test.describe(`counted strings in ${language.toUpperCase()}`, () => {
		test.beforeEach(async ({ page }) => {
			await loginViaUi(page, SEED_USER.email, SEED_USER.password);
		});

		// In an `afterEach` rather than at the end of each test: the assertions
		// above are precisely the ones that can fail, and a failed assertion
		// must not hand the specs that run after this one an account that
		// answers in German.
		test.afterEach(async ({ page }) => {
			await updateProfileSettings(page, { language: 'en' });
		});

		test('one edition and one result read as a singular', async ({ page }) => {
			await lookUpIn(page, language, 1, { hardcover: 1 });

			const expectedSource = language === 'de' ? 'Hardcover - 1 Ergebnis' : 'Hardcover - 1 result';
			const expectedEditions =
				language === 'de' ? '1 Ausgabe ohne neue Inhalte' : '1 edition with nothing new';

			await expect(sourceLine(page, expectedSource)).toHaveText(expectedSource);
			await expect(exhaustedControl(page)).toHaveText(expectedEditions);

			await photographPanel(page, `${language}-count-one.png`);
		});

		test('several editions and several results read as a plural', async ({ page }) => {
			await lookUpIn(page, language, 3, { hardcover: 3, open_library: 2 });

			const expectedSource = language === 'de' ? 'Open Library - 2 Ergebnisse' : 'Open Library - 2 results';
			const expectedSourceMany = language === 'de' ? 'Hardcover - 3 Ergebnisse' : 'Hardcover - 3 results';
			const expectedEditions =
				language === 'de' ? '3 Ausgaben ohne neue Inhalte' : '3 editions with nothing new';

			await expect(sourceLine(page, expectedSourceMany)).toHaveText(expectedSourceMany);
			await expect(sourceLine(page, expectedSource)).toHaveText(expectedSource);
			await expect(exhaustedControl(page)).toHaveText(expectedEditions);

			await photographPanel(page, `${language}-count-several.png`);
		});

		test('the data hygiene footer agrees with the total, not the page', async ({ page }) => {
			await updateProfileSettings(page, { language });
			await deleteAllBooks(page);
			await seedBooks(page, booksWithoutIsbn(HYGIENE_PAGE_SIZE + 1));

			await page.goto('/data-hygiene');

			// The footer counts the books that are on screen and the books that
			// exist, and the noun belongs to the second number. A message that
			// declined the first would read "50 von 51 Buch" here.
			const expected =
				language === 'de'
					? `${HYGIENE_PAGE_SIZE} von ${HYGIENE_PAGE_SIZE + 1} Büchern angezeigt`
					: `Showing ${HYGIENE_PAGE_SIZE} of ${HYGIENE_PAGE_SIZE + 1} books`;
			const footer = page.locator('span', { hasText: expected }).first();
			await expect(footer).toHaveText(expected);

			await footer.scrollIntoViewIfNeeded();
			await page.screenshot({ path: `test-results/i18n-plurals/${language}-showing-count.png` });
		});
	});
}
