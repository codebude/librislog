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
