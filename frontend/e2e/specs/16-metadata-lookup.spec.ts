import { test, expect, type Page } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { deleteAllBooks, getBookId, seedBooks } from '../fixtures/seed.api';
import { SEED_USER, type SeedBook } from '../fixtures/seed-data';
import { LibraryPage } from '../fixtures/pages/library.page';
import {
	candidate,
	EXTERNAL_COVER_URL,
	holdCoverImport,
	mockCoverImport,
	mockImportSearchStream,
	otherCandidate,
	stubCandidateCoverImage,
	trackBookUpdates
} from '../fixtures/metadata-lookup.fixture';

/**
 * A book whose publisher, year, page count, language, and cover are all
 * unknown. `POST /api/books` requires `page_count`, and the app stores 0 for
 * "not known", which is what the panel offers to fill in.
 */
const BOOK_WITHOUT_METADATA: SeedBook = {
	title: 'Dune',
	author: 'Frank Herbert',
	isbn: '9780441013593',
	reading_status: 'want_to_read',
	page_count: 0
};

/** Same library entry, but with no ISBN, so the lookup must stay disabled. */
const BOOK_WITHOUT_ISBN: SeedBook = {
	title: 'Cryptonomicon',
	author: 'Neal Stephenson',
	reading_status: 'want_to_read',
	page_count: 408
};

/** Counts calls to the cover import endpoint, which only Apply may trigger. */
function trackCoverImports(page: Page): string[] {
	const calls: string[] = [];
	page.on('request', (request) => {
		if (request.url().includes('/api/covers/import-url')) calls.push(request.url());
	});
	return calls;
}

test.describe('Missing metadata lookup', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
		await deleteAllBooks(page);
		await seedBooks(page, [BOOK_WITHOUT_METADATA, BOOK_WITHOUT_ISBN]);
	});

	test('16.1 the lookup action needs an ISBN', async ({ page }) => {
		await mockImportSearchStream(page, [candidate()]);
		const library = new LibraryPage(page);
		await library.goto();

		const drawer = await library.openBookDrawer('Cryptonomicon');
		await expect(drawer.input('isbn')).toHaveValue('');
		await expect(drawer.findMetadataButton()).toBeDisabled();
		await expect(drawer.panel()).toHaveCount(0);

		// Typing an ISBN is enough to enable it; no lookup has run yet.
		await drawer.input('isbn').fill('9780441013593');
		await expect(drawer.findMetadataButton()).toBeEnabled();
		await expect(drawer.panel()).toHaveCount(0);
	});

	test('16.2 an empty search leaves nothing to apply', async ({ page }) => {
		await mockImportSearchStream(page, []);
		const library = new LibraryPage(page);
		await library.goto();

		const drawer = await library.openBookDrawer('Dune');
		await drawer.findMetadataButton().click();

		await expect(drawer.statusLine()).toContainText('No editions found for this ISBN');
		await expect(drawer.editionRadios()).toHaveCount(0);
		await expect(drawer.applyButton()).toHaveCount(0);
	});

	test.describe('on a phone viewport', () => {
		test.use({ viewport: { width: 390, height: 844 } });

		test('16.3 applying an edition fills the form and saving persists it', async ({ page }) => {
			const chosen = candidate({ cover_url: EXTERNAL_COVER_URL });
			await mockImportSearchStream(page, [otherCandidate(), chosen]);
			await stubCandidateCoverImage(page);
			const importedCover = await mockCoverImport(page);
			const bookUpdates = trackBookUpdates(page);
			const coverImports = trackCoverImports(page);

			const library = new LibraryPage(page);
			await library.goto();
			const drawer = await library.openBookDrawer('Dune');

			// Both editions are listed, and no field list exists before a choice.
			await drawer.findMetadataButton().click();
			await expect(drawer.editionRadios()).toHaveCount(2);
			await expect(drawer.panel().getByText('Pygmalion')).toBeVisible();
			await expect(drawer.applyButton()).toHaveCount(0);
			await expect(drawer.panel().getByText('Select an edition to see its values')).toBeVisible();

			// Every offered field is empty, so all of them start selected.
			await drawer.selectEdition(1);
			for (const field of ['Publisher', 'Year', 'Pages', 'Language', 'Cover']) {
				await expect(drawer.fieldCheckbox(field)).toBeChecked();
			}

			const before = await drawer.formValues();
			expect(before).toMatchObject({
				isbn: '9780441013593',
				publisher: '',
				published_year: '',
				page_count: '0',
				language: ''
			});

			await drawer.applySelectedFields();
			// The confirmation sits with the button that produced it, so on a phone it
			// is on screen without scrolling.
			await expect(drawer.applyStatus()).toBeInViewport();

			// Exactly the five intended fields changed; the ISBN is untouched.
			const after = await drawer.formValues();
			expect(after).toEqual({
				isbn: before.isbn,
				publisher: 'Harper Voyager',
				published_year: '1998',
				page_count: '412',
				language: 'EN'
			});
			await expect.poll(() => coverImports.length).toBe(1);
			await expect(drawer.coverPreview()).toHaveAttribute('src', importedCover);

			// Apply writes to the form only, the stored book is still untouched.
			expect(bookUpdates).toHaveLength(0);

			await drawer.clickSave();
			await expect(drawer.panel()).toHaveCount(0);
			await expect.poll(() => bookUpdates.length).toBe(1);

			const bookId = await getBookId(page, 'Dune');
			await expect
				.poll(async () => (await page.request.get(`/api/books/${bookId}`)).json())
				.toMatchObject({
					publisher: 'Harper Voyager',
					published_year: 1998,
					page_count: 412,
					language: 'EN',
					cover_url: importedCover
				});

			// A reload reads the persisted values back through the same drawer.
			await page.reload();
			const reopened = await library.openBookDrawer('Dune');
			expect(await reopened.formValues()).toEqual(after);
			await expect(reopened.coverPreview()).toHaveAttribute('src', importedCover);
		});

		test('16.4 unticked fields and the cover stay untouched', async ({ page }) => {
			const chosen = candidate({ cover_url: EXTERNAL_COVER_URL });
			await mockImportSearchStream(page, [chosen]);
			await stubCandidateCoverImage(page);
			await mockCoverImport(page);
			const bookUpdates = trackBookUpdates(page);
			const coverImports = trackCoverImports(page);

			const library = new LibraryPage(page);
			await library.goto();
			const drawer = await library.openBookDrawer('Dune');

			await drawer.findMetadataButton().click();
			await expect(drawer.editionRadios()).toHaveCount(1);
			await drawer.selectEdition(0);

			await drawer.setField('Year', false);
			await drawer.setField('Language', false);
			await drawer.setField('Cover', false);
			await drawer.applySelectedFields();
			// The confirmation sits with the button that produced it, so on a phone it
			// is on screen without scrolling.
			await expect(drawer.applyStatus()).toBeInViewport();

			expect(await drawer.formValues()).toMatchObject({
				publisher: 'Harper Voyager',
				published_year: '',
				page_count: '412',
				language: ''
			});
			expect(coverImports).toHaveLength(0);
			await expect(drawer.coverPreview()).toHaveCount(0);
			expect(bookUpdates).toHaveLength(0);
		});
	});
	test('16.5 an apply superseded during the cover import writes nothing', async ({ page }) => {
		const chosen = candidate({ cover_url: EXTERNAL_COVER_URL });
		const runnerUp = otherCandidate({
			isbn: '9780000000001',
			cover_url: 'https://covers.example.test/dune-1990.jpg'
		});
		await mockImportSearchStream(page, [chosen, runnerUp]);
		await stubCandidateCoverImage(page);
		const heldCover = await holdCoverImport(page);
		const bookUpdates = trackBookUpdates(page);
		const coverImports = trackCoverImports(page);

		const library = new LibraryPage(page);
		await library.goto();
		const drawer = await library.openBookDrawer('Dune');

		await drawer.findMetadataButton().click();
		await expect(drawer.editionRadios()).toHaveCount(2);
		await drawer.selectEdition(0);

		// Baseline. The seeded book has no known page count, and LibrisLog stores
		// that as 0, so "0" is what the Pages input legitimately shows, while the
		// panel still treats it as missing and offers to fill it.
		const before = await drawer.formValues();
		expect(before).toMatchObject({
			publisher: '',
			published_year: '',
			page_count: '0',
			language: ''
		});

		await drawer.pressApply();

		// The cover of the first edition is on its way.
		await expect(drawer.applyStatus()).toContainText('Importing cover image');
		await expect.poll(() => coverImports.length).toBe(1);

		// Changing the choice in that window supersedes the apply.
		await drawer.selectEdition(1);
		await heldCover.release();

		await expect(drawer.applyStatus()).toContainText(
			'The selection changed while the cover was loading'
		);
		// Nothing at all was written: every field is exactly as it was before
		// Apply, the page count included.
		expect(await drawer.formValues()).toEqual(before);
		await expect(drawer.coverPreview()).toHaveCount(0);
		expect(bookUpdates).toHaveLength(0);

		// The form is still editable, so the new choice can be applied.
		await expect(drawer.findMetadataButton()).toBeEnabled();
	});
});

/**
 * A book whose every field the default fixture edition reports already holds
 * the edition's value. The lookup panel must find nothing to offer for it.
 */
const FULLY_MATCHED_BOOK: SeedBook = {
	title: 'Dune',
	author: 'Frank Herbert',
	isbn: '9780441013593',
	reading_status: 'want_to_read',
	page_count: 412,
	publisher: 'Harper Voyager',
	published_year: 1998,
	language: 'EN'
};

/** Captures browser console output and page errors for the clean-console assertion. */
function captureConsole(page: Page): string[] {
	const lines: string[] = [];
	page.on('console', (msg) => lines.push(`[console.${msg.type()}] ${msg.text()}`));
	page.on('pageerror', (err) => lines.push(`[pageerror] ${err.message}`));
	return lines;
}

/** The metadata flow must leave nothing on the console and throw no page error. */
function expectCleanConsole(lines: string[]): void {
	const problems = lines.filter((l) => l.startsWith('[console.error]') || l.startsWith('[pageerror]'));
	expect(problems).toEqual([]);
}

test.describe('Missing metadata lookup: edition diffing', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
	});

	test('16.6 an edition with nothing new offers nothing and says so', async ({ page }) => {
		const consoleLines = captureConsole(page);
		await deleteAllBooks(page);
		await seedBooks(page, [FULLY_MATCHED_BOOK]);
		// The default edition repeats every value the book already holds, and it
		// reports no subtitle, description, or cover at all.
		await mockImportSearchStream(page, [candidate()]);

		const library = new LibraryPage(page);
		await library.goto();
		const drawer = await library.openBookDrawer('Dune');

		await drawer.findMetadataButton().click();
		// The fully matched edition has nothing to offer, so it sits in the
		// collapsed section: the main list is empty and the count names it.
		await expect(drawer.editionRadios()).toHaveCount(0);
		await expect(drawer.exhaustedControl()).toContainText('1 edition with nothing new');
		await drawer.expandExhausted();
		await expect(drawer.editionRadios()).toHaveCount(1);
		await drawer.selectEdition(0);

		// Nothing differs, so no field row is rendered at all.
		for (const field of [
			'Title',
			'Subtitle',
			'Author',
			'Publisher',
			'Year',
			'Pages',
			'Language',
			'Description',
			'Cover'
		]) {
			await expect(drawer.fieldCheckbox(field)).toHaveCount(0);
		}

		// The status region announces that the edition has nothing new, and
		// Apply stays disabled because nothing is tickable. The note must not
		// claim the values match: that is only one of the reasons a field can
		// be missing from the list.
		await expect(drawer.applyStatus()).toContainText(
			'This edition has nothing new to offer for this book.'
		);
		await expect(drawer.applyButton()).toBeDisabled();

		await drawer.applyStatus().scrollIntoViewIfNeeded();
		await page.screenshot({ path: 'test-results/metadata-fields/edition-nothing-new.png' });
		expectCleanConsole(consoleLines);
	});

	test('16.7 differing title, subtitle, description and authors land in the form', async ({ page }) => {
		const consoleLines = captureConsole(page);
		await deleteAllBooks(page);
		await seedBooks(page, [BOOK_WITHOUT_METADATA]);
		const chosen = candidate({
			title: 'Dune: Deluxe Edition',
			subtitle: 'The Great Desert',
			blurb: 'A desert epic of politics, prophecy, and worms.',
			authors: ['Frank Herbert', 'Brian Herbert']
		});
		await mockImportSearchStream(page, [chosen]);
		const bookUpdates = trackBookUpdates(page);

		const library = new LibraryPage(page);
		await library.goto();
		const drawer = await library.openBookDrawer('Dune');

		await drawer.findMetadataButton().click();
		await expect(drawer.editionRadios()).toHaveCount(1);
		await drawer.selectEdition(0);

		// The four new rows are offered because the edition differs from the book.
		await expect(drawer.fieldCheckbox('Title')).toBeVisible();
		await expect(drawer.fieldCheckbox('Subtitle')).toBeVisible();
		await expect(drawer.fieldCheckbox('Author')).toBeVisible();
		await expect(drawer.fieldCheckbox('Description')).toBeVisible();

		// Overwriting the title and the author list is opt-in; the empty subtitle
		// and description arrive pre-ticked.
		await expect(drawer.fieldCheckbox('Title')).not.toBeChecked();
		await expect(drawer.fieldCheckbox('Author')).not.toBeChecked();
		await expect(drawer.fieldCheckbox('Subtitle')).toBeChecked();
		await expect(drawer.fieldCheckbox('Description')).toBeChecked();

		await drawer.setField('Title', true);
		await drawer.setField('Author', true);
		await drawer.setField('Year', false);
		await drawer.setField('Pages', false);
		await drawer.setField('Language', false);
		await drawer.setField('Publisher', false);
		await drawer.applySelectedFields();

		await expect(drawer.input('title')).toHaveValue('Dune: Deluxe Edition');
		await expect(drawer.input('subtitle')).toHaveValue('The Great Desert');
		await expect(page.locator('textarea[name="blurb"]')).toHaveValue(
			'A desert epic of politics, prophecy, and worms.'
		);
		// The author list was replaced wholesale: the new pair sits in the
		// form as chips, and the old single author is gone. The chips are the
		// siblings of the authors text input, so they are located through the
		// authors control itself rather than any styling class.
		const authorChips = drawer.input('author').locator('xpath=preceding-sibling::span');
		await expect(authorChips.filter({ hasText: 'Frank Herbert' })).toHaveCount(1);
		await expect(authorChips.filter({ hasText: 'Brian Herbert' })).toHaveCount(1);
		expect(bookUpdates).toHaveLength(0);

		// The applied fields drop out of the offered list, because the form
		// value now equals what the edition reports. The deliberately unticked
		// fields keep their rows, still unticked: their values did not reach
		// the form, so the edition still differs from the book there.
		await expect(drawer.fieldCheckbox('Title')).toHaveCount(0);
		await expect(drawer.fieldCheckbox('Subtitle')).toHaveCount(0);
		await expect(drawer.fieldCheckbox('Author')).toHaveCount(0);
		await expect(drawer.fieldCheckbox('Description')).toHaveCount(0);
		await expect(drawer.fieldCheckbox('Publisher')).toBeVisible();
		await expect(drawer.fieldCheckbox('Year')).toBeVisible();
		await expect(drawer.fieldCheckbox('Pages')).toBeVisible();
		await expect(drawer.fieldCheckbox('Language')).toBeVisible();
		await expect(drawer.fieldCheckbox('Publisher')).not.toBeChecked();
		await expect(drawer.fieldCheckbox('Year')).not.toBeChecked();
		await expect(drawer.fieldCheckbox('Pages')).not.toBeChecked();
		await expect(drawer.fieldCheckbox('Language')).not.toBeChecked();

		// Let daisyUI's checkmark settle before photographing it: unchecking a
		// checkbox fades the glyph out over ~0.4s, so a screenshot taken right
		// after the last click can freeze a just-unticked box mid-fade and
		// look ticked.
		await page.waitForTimeout(600);

		// The evidence frame: scrolled to the top of the form, it shows the
		// filled title, subtitle and author chips together with the field
		// rows the edition still differs in.
		await drawer.input('title').scrollIntoViewIfNeeded();
		await page.screenshot({ path: 'test-results/metadata-fields/new-fields-full-drawer.png' });

		await drawer.applyStatus().scrollIntoViewIfNeeded();
		await page.screenshot({ path: 'test-results/metadata-fields/new-fields-applied.png' });

		// Save and read the applied values back from the API, the way 16.3
		// does for the older fields. The Pages row was deliberately unticked,
		// so type a page count by hand to make the form valid.
		await drawer.input('page_count').fill('300');
		await drawer.clickSave();
		await expect(drawer.panel()).toHaveCount(0);
		await expect.poll(() => bookUpdates.length).toBe(1);

		const bookId = await getBookId(page, 'Dune: Deluxe Edition');
		await expect
			.poll(async () => {
				const body = await (await page.request.get(`/api/books/${bookId}`)).json();
				return {
					title: body.title,
					subtitle: body.subtitle,
					blurb: body.blurb,
					authors: [...(body.authors ?? [])].sort()
				};
			})
			.toEqual({
				title: 'Dune: Deluxe Edition',
				subtitle: 'The Great Desert',
				blurb: 'A desert epic of politics, prophecy, and worms.',
				authors: ['Brian Herbert', 'Frank Herbert']
			});

		// A reload reads the persisted values back through the same drawer,
		// with exactly the two applied authors as chips.
		await page.reload();
		const reopened = await library.openBookDrawer('Dune: Deluxe Edition');
		await expect(reopened.input('title')).toHaveValue('Dune: Deluxe Edition');
		await expect(reopened.input('subtitle')).toHaveValue('The Great Desert');
		await expect(page.locator('textarea[name="blurb"]')).toHaveValue(
			'A desert epic of politics, prophecy, and worms.'
		);
		const savedChips = reopened.input('author').locator('xpath=preceding-sibling::span');
		await expect(savedChips.filter({ hasText: 'Frank Herbert' })).toHaveCount(1);
		await expect(savedChips.filter({ hasText: 'Brian Herbert' })).toHaveCount(1);
		await page.screenshot({ path: 'test-results/metadata-fields/new-fields-saved-book.png' });

		expectCleanConsole(consoleLines);
	});

	test('16.8 editions with nothing new collapse behind a counted section', async ({ page }) => {
		const consoleLines = captureConsole(page);
		await deleteAllBooks(page);
		await seedBooks(page, [BOOK_WITHOUT_METADATA]);
		// Two editions differ from the book in publisher, year, or language;
		// the third repeats the title and author and reports nothing else,
		// so it has nothing this book does not already hold.
		await mockImportSearchStream(page, [
			candidate(),
			otherCandidate(),
			candidate({ publisher: null, published_year: 0, page_count: 0, language: null })
		]);

		const library = new LibraryPage(page);
		await library.goto();
		const drawer = await library.openBookDrawer('Dune');

		await drawer.findMetadataButton().click();
		// The two differing editions are in the main list. The spent one
		// leaves no radio behind: only the count stands for it.
		await expect(drawer.editionRadios()).toHaveCount(2);
		await expect(drawer.exhaustedControl()).toContainText('1 edition with nothing new');
		await drawer.exhaustedControl().evaluate((el) => el.scrollIntoView({ block: 'center' }));
		await page.screenshot({ path: 'test-results/metadata-fields/exhausted-collapsed.png' });

		// Expanding reveals exactly the missing edition.
		await drawer.expandExhausted();
		await expect(drawer.editionRadios()).toHaveCount(3);
		await page.screenshot({ path: 'test-results/metadata-fields/exhausted-expanded.png' });

		expectCleanConsole(consoleLines);
	});
});
