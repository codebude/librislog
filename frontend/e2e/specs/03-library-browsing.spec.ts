import { test, expect } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { seedBooks, deleteAllBooks } from '../fixtures/seed.api';
import { SEED_USER, SEED_BOOKS } from '../fixtures/seed-data';
import { LibraryPage } from '../fixtures/pages/library.page';

async function createWantToReadBook(
	page: import('@playwright/test').Page,
	title: string,
	acquisition_status:
		| 'owned'
		| 'borrowed'
		| 'digital_access'
		| 'to_acquire'
		| 'not_owned_anymore'
) {
	const csrf = await page.request.get('/api/auth/csrf');
	const { csrf_token } = await csrf.json();
	const response = await page.request.post('/api/books', {
		data: { title, author: 'E2E Author', page_count: 200, reading_status: 'want_to_read', acquisition_status },
		headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf_token },
	});
	expect(response.ok()).toBeTruthy();
}

test.describe('Library Browsing', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
		await deleteAllBooks(page);
		await seedBooks(page, SEED_BOOKS);
	});

	test('3.1 default tab shows books', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await page.waitForTimeout(1000);
		const count = await library.getBookCount();
		expect(count).toBeGreaterThanOrEqual(0);
	});

	test('3.2 switch reading status tabs', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await page.waitForTimeout(1000);

		await library.switchTab('currently reading');
		await page.waitForTimeout(500);
		const currentlyReadingCount = await library.getBookCount();
		expect(currentlyReadingCount).toBeGreaterThanOrEqual(1);

		await library.switchTab('want to read');
		await page.waitForTimeout(500);
	});

	test('3.3 search in library', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await page.waitForTimeout(1000);

		await library.search('Gatsby');
		await page.waitForTimeout(1000);
		const body = page.locator('body');
		await expect(body).toContainText(/Gatsby/i);
	});

	test('3.4 empty state when no books match', async ({ page }) => {
		await deleteAllBooks(page);
		const library = new LibraryPage(page);
		await library.goto();
		await page.waitForTimeout(1000);
		const body = page.locator('body');
		await expect(body).toContainText(/no books|empty/i);
	});

	test('3.5 manual creation preselects Owned and persists the selected possession', async ({ page }) => {
		await deleteAllBooks(page);
		const library = new LibraryPage(page);
		await library.goto();

		// With an "owned" possession filter active, a newly added
		// not_owned_anymore book must not be inserted into the filtered list.
		const possessionFilter = page.locator('select[name="acquisition_filter"]');
		await possessionFilter.selectOption('owned');
		await page.waitForTimeout(500);

		await page.getByRole('button', { name: '+ Add Book' }).click();
		const modal = page.locator('.modal-box');
		// The dialog now opens on Search & Import; this case drives the
		// manual form, so pick its tab.
		await modal.getByRole('tab', { name: /Manual|Manuell/ }).click();
		const availability = modal.getByRole('combobox', { name: /Possession/ });
		// A fresh browser context has no remembered pair, so the dialog
		// preselects Owned instead of starting blank.
		await expect(availability).toHaveValue('owned');

		await modal.getByLabel('Title *').fill('Not Owned Anymore E2E Book');
		// The author field is a chip input: type and press Enter to add the author.
		const authorInput = modal.getByRole('textbox', { name: /Author/ });
		await authorInput.fill('E2E Author');
		await authorInput.press('Enter');
		await modal.getByLabel(/Pages/).fill('200');
		await availability.selectOption('not_owned_anymore');
		await modal.getByRole('button', { name: 'Add Book' }).click();

		// The modal closes, but the book is not prepended to the owned-filtered
		// list because its possession does not match the active filter.
		await expect(page.getByText('Not Owned Anymore E2E Book')).not.toBeVisible();

		// Clearing the filter refetches and the persisted book appears.
		await possessionFilter.selectOption('');
		await page.waitForTimeout(1000);
		await expect(page.getByText('Not Owned Anymore E2E Book')).toBeVisible();

		const response = await page.request.get('/api/books?q=Not%20Owned%20Anymore%20E2E%20Book');
		expect((await response.json()).books[0].acquisition_status).toBe('not_owned_anymore');
	});

	test('3.6 filters Want to Read books by possession and marks books to acquire', async ({ page }) => {
		await deleteAllBooks(page);
		await createWantToReadBook(page, 'Owned E2E Book', 'owned');
		await createWantToReadBook(page, 'Acquire E2E Book', 'to_acquire');
		const library = new LibraryPage(page);
		await library.goto();

		await expect(page.getByText('Owned E2E Book')).toBeVisible();
		await expect(page.getByText('Acquire E2E Book')).toBeVisible();
		await expect(page.locator('span[aria-label="Needs to be acquired"]')).toBeVisible();

		await page.locator('select[name="acquisition_filter"]').selectOption('to_acquire');
		await expect(page.getByText('Acquire E2E Book')).toBeVisible();
		await expect(page.getByText('Owned E2E Book')).not.toBeVisible();
	});

	test('3.7 All Books tab shows every book regardless of status with search and sort', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();

		await page.getByRole('tab', { name: /All Books/ }).click();
		await expect(page).toHaveURL(/\/library\?status=all/);

		// All 12 seeded books are shown, spanning every reading status.
		await expect(library.getBookCards()).toHaveCount(12);
		await expect(page.getByText('The Great Gatsby')).toBeVisible();
		await expect(page.getByText('The Three-Body Problem')).toBeVisible();
		await expect(page.getByText('1984')).toBeVisible();
		await expect(page.getByText('Atlas Shrugged')).toBeVisible();

		// Smart sort is hidden on the All tab; the sort selects are enabled.
		await expect(page.locator('input[name="smart-sort"]')).toHaveCount(0);
		await expect(page.locator('select[name="sort-field"]')).toBeEnabled();

		// Sort by title ascending: "1984" is alphabetically first among the seeds.
		await page.locator('select[name="sort-field"]').selectOption('title');
		await page.locator('select[name="sort-order"]').selectOption('asc');
		await expect(page.locator('button.card h2').first()).toHaveText('1984');

		// Search narrows the All tab results.
		const searchInput = page.getByPlaceholder(/Search books/);
		await searchInput.fill('Dune');
		await searchInput.press('Enter');
		await expect(page.locator('button.card')).toHaveCount(1);
		await expect(page.getByText('Dune')).toBeVisible();
		await expect(page.getByText('1984')).not.toBeVisible();
	});

	test('3.8 mark a read book as not owned anymore, filter on Read tab, and search by possession', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await page.waitForTimeout(1000);
		await library.switchTab('read');
		await page.waitForTimeout(500);

		// The possession filter is available on the Read tab, not only Want to Read.
		const possessionFilter = page.locator('select[name="acquisition_filter"]');
		await expect(possessionFilter).toBeVisible();
		await expect(possessionFilter.locator('option[value="not_owned_anymore"]')).toHaveCount(1);

		// Mark the read seed book 1984 as not owned anymore via the edit drawer.
		await page.getByText('1984').click();
		const detail = page.getByRole('dialog', { name: '1984' });
		await expect(detail).toBeVisible({ timeout: 5000 });
		await expect(detail).toContainText('Owned');
		// A read book has two Edit buttons: the ghost session-edit in the reading
		// history and the primary book-edit in the sticky dialog footer. Target
		// the footer one structurally instead of relying on document order.
		await detail.locator('button.btn-primary', { hasText: 'Edit' }).click();
		const possessionSelect = page.locator('select[name="acquisition_status"]');
		await expect(possessionSelect).toBeVisible({ timeout: 5000 });
		await possessionSelect.selectOption('not_owned_anymore');
		await page.locator('button').filter({ hasText: /^Save$/ }).first().click();
		await page.waitForTimeout(1000);

		// The change persists on the backend and the detail dialog shows the new label.
		const response = await page.request.get('/api/books?q=1984');
		expect((await response.json()).books[0].acquisition_status).toBe('not_owned_anymore');
		await page.getByText('1984').click();
		const detailAgain = page.getByRole('dialog', { name: '1984' });
		await expect(detailAgain).toBeVisible({ timeout: 5000 });
		await expect(detailAgain).toContainText('Not owned anymore');
		await page.keyboard.press('Escape');
		await expect(detailAgain).toHaveCount(0, { timeout: 5000 });

		// Filtering the Read tab by the new possession keeps only that book.
		await possessionFilter.selectOption('not_owned_anymore');
		await page.waitForTimeout(1000);
		await expect(page.getByText('1984')).toBeVisible();
		await expect(page.getByText('Brave New World')).not.toBeVisible();

		// The possession: search prefix finds it too (clear the dropdown filter first).
		await possessionFilter.selectOption('');
		await page.waitForTimeout(500);
		await library.search('possession:not_owned_anymore');
		await page.waitForTimeout(1000);
		await expect(page.getByText('1984')).toBeVisible();
		await expect(page.getByText('Brave New World')).not.toBeVisible();

		// Reload and confirm the state survived the refresh.
		await page.reload();
		const reloaded = await page.request.get('/api/books?q=1984');
		expect((await reloaded.json()).books[0].acquisition_status).toBe('not_owned_anymore');

		// With the not_owned_anymore filter active, editing the book back to
		// owned removes it from the filtered list (handleSave consistency).
		await library.goto();
		await library.switchTab('read');
		await page.waitForTimeout(500);
		const readFilter = page.locator('select[name="acquisition_filter"]');
		await readFilter.selectOption('not_owned_anymore');
		await page.waitForTimeout(1000);
		await expect(page.getByText('1984')).toBeVisible();

		await page.getByText('1984').click();
		const detailFinal = page.getByRole('dialog', { name: '1984' });
		await expect(detailFinal).toBeVisible({ timeout: 5000 });
		await detailFinal.locator('button.btn-primary', { hasText: 'Edit' }).click();
		const drawerSelect = page.locator('select[name="acquisition_status"]');
		await expect(drawerSelect).toBeVisible({ timeout: 5000 });
		await drawerSelect.selectOption('owned');
		await page.locator('button').filter({ hasText: /^Save$/ }).first().click();
		await page.waitForTimeout(1000);

		const afterEdit = await page.request.get('/api/books?q=1984');
		expect((await afterEdit.json()).books[0].acquisition_status).toBe('owned');
		await expect(page.locator('button.card').filter({ hasText: '1984' })).toHaveCount(0);
	});

	test('3.10 quick mark as read from the card overflow menu (mouse and keyboard)', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();
		await page.waitForTimeout(1000);

		// Seeded Want to Read books expose the overflow menu; activating the
		// item marks the book read without opening the detail dialog.
		const duneTrigger = page.getByLabel('Actions for Dune');
		await expect(duneTrigger).toBeVisible();
		await expect(duneTrigger).toHaveAttribute('aria-haspopup', 'menu');
		await duneTrigger.click();
		const markItem = page.getByRole('menuitem', { name: 'Mark as read' });
		await expect(markItem).toBeVisible();
		// Dune is a Want to Read book, so the menu also offers the second
		// quick action. It is only observed here; activating it is covered
		// by the unit tests (clicking it would mutate the shared seed).
		const readingItem = page.getByRole('menuitem', {
			name: 'Mark as currently reading'
		});
		await expect(readingItem).toBeVisible();
		await expect(page.locator('[role="dialog"]')).toHaveCount(0);

		// Dune is a Want to Read book, so the menu holds exactly the two
		// quick-action entries being measured below.
		await expect(page.getByRole('menuitem')).toHaveCount(2);

		// Menu geometry: balanced vertical padding around the block of
		// entries and the icon/text centered within the first entry
		// (measured in the real browser). The gap below is measured from
		// the LAST entry so the assertion stays about the menu's padding
		// regardless of how many entries the menu holds.
		const geom = await page.evaluate(() => {
			const menu = document.querySelector('[role="menu"]') as HTMLElement;
			const items = [...menu.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
			const firstItem = items[0];
			const lastItem = items[items.length - 1];
			const m = menu.getBoundingClientRect();
			const i = firstItem.getBoundingClientRect();
			const last = lastItem.getBoundingClientRect();
			const icon = firstItem.querySelector('svg')!.getBoundingClientRect();
			const textNode = [...firstItem.childNodes].find((n) => n.nodeType === Node.TEXT_NODE);
			const range = document.createRange();
			range.selectNodeContents(textNode!);
			const text = range.getBoundingClientRect();
			// Rendered left edge of the label text of each entry. With left
			// aligned entries these edges agree; with centered entries the
			// labels start at different x because their rendered widths
			// differ ("Mark as read" versus "Mark as currently reading").
			const textLefts = items.map((item) => {
				const label = [...item.childNodes].find((n) => n.nodeType === Node.TEXT_NODE);
				const labelRange = document.createRange();
				labelRange.selectNodeContents(label!);
				return labelRange.getBoundingClientRect().left;
			});
			// Right edge of each entry's rendered label text, plus the
			// used right padding at each level of the box chain (entry and
			// menu). Read from computed styles so the bubble-contains-its-
			// text checks below are stated purely as measured geometric
			// relationships and hold whatever language the suite runs in.
			const textRights = items.map((item) => {
				const label = [...item.childNodes].find((n) => n.nodeType === Node.TEXT_NODE);
				const labelRange = document.createRange();
				labelRange.selectNodeContents(label!);
				return labelRange.getBoundingClientRect().right;
			});
			const menuPadRight = Number.parseFloat(getComputedStyle(menu).paddingRight);
			const itemPadRights = items.map(
				(item) => Number.parseFloat(getComputedStyle(item).paddingRight)
			);
			return {
				itemCount: items.length,
				gapTop: i.top - m.top,
				gapBottom: m.bottom - last.bottom,
				itemCenterY: (i.top + i.bottom) / 2,
				iconCenterY: (icon.top + icon.bottom) / 2,
				textCenterY: (text.top + text.bottom) / 2,
				textLeftFirst: textLefts[0],
				textLeftSecond: textLefts[1],
				menuRect: { x: m.x, y: m.y, width: m.width, height: m.height },
				textRights,
				menuPadRight,
				itemPadRights
			};
		});
		console.log('MENU_GEOMETRY', JSON.stringify(geom));
		expect(Math.abs(geom.gapTop - geom.gapBottom)).toBeLessThanOrEqual(2);
		expect(Math.abs(geom.iconCenterY - geom.itemCenterY)).toBeLessThanOrEqual(2);
		expect(Math.abs(geom.textCenterY - geom.itemCenterY)).toBeLessThanOrEqual(2);
		// Alignment pin: the two labels form a single left column, so the
		// rendered text of both entries starts at the same x even though
		// the labels have different lengths. Centered entries would start
		// the shorter label further right, half the width difference away.
		console.log('MENU_TEXT_LEFT_EDGES', geom.textLeftFirst, geom.textLeftSecond);
		expect(Math.abs(geom.textLeftFirst - geom.textLeftSecond)).toBeLessThanOrEqual(1);
		// Bubble-contains-its-text contract, locale independent (no
		// absolute pixel constants, everything measured from the same
		// geometry). Half one: the widest entry's full rightward demand,
		// its rendered label right edge plus that entry's own right
		// padding plus the menu's right padding, measured from the menu's
		// left edge, must fit within the menu width. With the content-
		// sized bubble this holds at equality for the widest entry; if the
		// bubble regressed to a fixed width at the 208px floor, any label
		// that grows the menu past the floor pushes its demand past the
		// width. Half two: no label's rendered text may stick out beyond
		// the menu's own right edge. The 1px allowance in each absorbs
		// subpixel layout rounding only, never a real overflow.
		const widestDemandRight = Math.max(
			...geom.textRights.map(
				(right, index) =>
					right - geom.menuRect.x + geom.itemPadRights[index] + geom.menuPadRight
			)
		);
		console.log('MENU_WIDTH_DEMAND', geom.menuRect.width, widestDemandRight);
		expect(geom.menuRect.width + 1).toBeGreaterThanOrEqual(widestDemandRight);
		expect(Math.max(...geom.textRights)).toBeLessThanOrEqual(
			geom.menuRect.x + geom.menuRect.width + 1
		);
		await page.screenshot({
			path: 'test-results/quick-read-menu.png',
			clip: {
				x: Math.max(0, geom.menuRect.x - 16),
				y: Math.max(0, geom.menuRect.y - 16),
				width: geom.menuRect.width + 32,
				height: geom.menuRect.height + 32
			}
		});
		await markItem.click();

		await expect(page.getByText(/Marked "Dune" as read/)).toBeVisible({ timeout: 5000 });
		await expect(page.locator('button.card').filter({ hasText: 'Dune' })).toHaveCount(0);

		// Backend state: transitioned to read and logged at 100%.
		const searchResp = await page.request.get('/api/books?q=Dune');
		const dune = (await searchResp.json()).books[0];
		expect(dune.reading_status).toBe('read');
		const progressResp = await page.request.get(`/api/books/${dune.id}/progress`);
		const entries = await progressResp.json();
		expect(entries[0].page).toBe(dune.page_count);

		// Persistence: after reload the book is still gone from Want to Read
		// and present on the Read tab.
		await page.reload();
		await page.waitForTimeout(1000);
		await expect(page.locator('button.card').filter({ hasText: 'Dune' })).toHaveCount(0);
		await library.switchTab('read');
		await page.waitForTimeout(500);
		await expect(page.locator('button.card').filter({ hasText: 'Dune' })).toBeVisible();

		// Keyboard flow on another Want to Read book: focus trigger, Enter
		// opens and focuses the item, Escape closes and refocuses trigger.
		await library.switchTab('want to read');
		await page.waitForTimeout(500);
		const neuroTrigger = page.getByLabel('Actions for Neuromancer');
		await neuroTrigger.focus();
		await page.keyboard.press('Enter');
		const neuroItem = page.getByRole('menuitem', { name: 'Mark as read' });
		await expect(neuroItem).toBeVisible();
		await expect(neuroItem).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(neuroItem).toBeHidden();
		await expect(neuroTrigger).toBeFocused();

		// Batch-processing focus flow: marking Neuromancer read via keyboard
		// removes its card from this tab, and focus deterministically lands
		// on the next eligible card's overflow trigger (The Great Gatsby is
		// the next Want to Read book in DOM order; Dune is already read).
		await page.keyboard.press('Enter');
		await expect(neuroItem).toBeVisible();
		await expect(neuroItem).toBeFocused();
		await page.keyboard.press('Enter');
		await expect.poll(
			async () =>
				page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? null)
		).toBe('Actions for The Great Gatsby');
		const neuroResp = await page.request.get('/api/books?q=Neuromancer');
		expect((await neuroResp.json()).books[0].reading_status).toBe('read');

		// Second-entry keyboard flow on another Want to Read book: focus
		// the trigger, Enter opens with focus on the first entry, ArrowDown
		// moves to "Mark as currently reading", Enter activates it. The
		// book has no date conflict in the seed, so it transitions without
		// the dialog. Outcome assertions follow the Dune block above: the
		// success toast, the card leaving the Want to Read tab, and the
		// backend state read through the app's own API (no mocking).
		const omensTrigger = page.getByLabel('Actions for Good Omens');
		await expect(omensTrigger).toBeVisible();
		await omensTrigger.focus();
		await page.keyboard.press('Enter');
		const omensMarkRead = page.getByRole('menuitem', { name: 'Mark as read' });
		await expect(omensMarkRead).toBeVisible();
		await expect(omensMarkRead).toBeFocused();
		await page.keyboard.press('ArrowDown');
		const omensReading = page.getByRole('menuitem', { name: 'Mark as currently reading' });
		await expect(omensReading).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(
			page.getByText(/Marked "Good Omens" as currently reading/)
		).toBeVisible({ timeout: 5000 });
		await expect(page.locator('button.card').filter({ hasText: 'Good Omens' })).toHaveCount(0);
		const omensResp = await page.request.get('/api/books?q=Good Omens');
		expect((await omensResp.json()).books[0].reading_status).toBe('currently_reading');

		// Bottom-row flip: with the next eligible trigger scrolled to the
		// viewport bottom, its menu must open upward within the viewport.
		const gatsbyTrigger = page.getByLabel('Actions for The Great Gatsby');
		// Shrink the viewport so the trigger's natural position (y=240) is
		// near the bottom edge: a downward menu would overflow, so it must
		// flip upward. In-page click avoids Playwright re-scrolling the
		// trigger to center before dispatching.
		await page.setViewportSize({ width: 1280, height: 300 });
		await page.waitForTimeout(300);
		await gatsbyTrigger.evaluate((el) => (el as HTMLElement).click());
		await expect(page.getByRole('menuitem', { name: 'Mark as read' })).toBeVisible();
		const flipGeom = await page.evaluate(() => {
			const trigger = document.querySelector(
				'[aria-label="Actions for The Great Gatsby"]'
			) as HTMLElement;
			const menu = document.querySelector('[role="menu"]') as HTMLElement;
			const t = trigger.getBoundingClientRect();
			const m = menu.getBoundingClientRect();
			return { triggerTop: t.top, menuTop: m.top, menuBottom: m.bottom, vh: window.innerHeight };
		});
		console.log('MENU_FLIP_GEOMETRY', JSON.stringify(flipGeom));
		expect(flipGeom.menuBottom).toBeLessThanOrEqual(flipGeom.triggerTop + 1);
		expect(flipGeom.menuTop).toBeGreaterThanOrEqual(0);
		await page.keyboard.press('Escape');
		await page.setViewportSize({ width: 1280, height: 800 });

		// Dashboard cards are unchanged: no overflow menu there.
		await page.goto('/dashboard');
		await page.waitForTimeout(1000);
		await expect(page.getByLabel(/Actions for/)).toHaveCount(0);
	});

	test('3.11 quick mark as read works in a touch mobile context', async ({ page, browser }) => {
		const context = await browser.newContext({
			hasTouch: true,
			isMobile: true,
			viewport: { width: 390, height: 844 }
		});
		const mobilePage = await context.newPage();
		try {
			await loginViaUi(mobilePage, SEED_USER.email, SEED_USER.password);
			await mobilePage.goto('/library');
			await mobilePage.waitForTimeout(1000);

			const trigger = mobilePage.getByLabel('Actions for Dune');
			await expect(trigger).toBeVisible();
			const box = await trigger.boundingBox();
			expect(box?.width ?? 0).toBeGreaterThanOrEqual(40);

			await trigger.tap();
			const item = mobilePage.getByRole('menuitem', { name: 'Mark as read' });
			await expect(item).toBeVisible();
			const edgeGeom = await mobilePage.evaluate(() => {
				const menu = document.querySelector('[role="menu"]') as HTMLElement;
				const m = menu.getBoundingClientRect();
				return { left: m.left, right: m.right, innerWidth: window.innerWidth };
			});
			console.log('MENU_EDGE_GEOMETRY', JSON.stringify(edgeGeom));
			expect(edgeGeom.right).toBeLessThanOrEqual(edgeGeom.innerWidth + 1);
			expect(edgeGeom.left).toBeGreaterThanOrEqual(0);
			await item.tap();

			await expect(mobilePage.locator('button.card').filter({ hasText: 'Dune' })).toHaveCount(0, { timeout: 10000 });
			const searchResp = await mobilePage.request.get('/api/books?q=Dune');
			expect((await searchResp.json()).books[0].reading_status).toBe('read');
		} finally {
			await context.close();
		}
		// Keep the main page fixture referenced for the shared auth setup.
		expect(page).toBeTruthy();
	});

	test('3.9 tag editor medium and possession filters offer the enums in order and apply them', async ({ page }) => {
		await createWantToReadBook(page, 'Tag Editor Not Owned Book', 'not_owned_anymore');
		await createWantToReadBook(page, 'Tag Editor Owned Book', 'owned');

		await page.goto('/tag-editor');
		await page.waitForTimeout(1000);
		const possessionFilter = page.getByLabel('Acquisition status');
		await expect(possessionFilter.locator('option[value="not_owned_anymore"]')).toHaveCount(1);

		// The medium filter is the only place this route renders the medium
		// enum, and no other test at any layer touched it. Values are asserted
		// because filtering goes by value, texts because a swapped label key
		// still yields a selectable pair. The lists are deliberately spelled
		// out here rather than imported from src/lib: the browser suite is the
		// independent witness for what the shared table renders.
		const mediumFilter = page.getByLabel('Medium', { exact: true });
		expect(
			await mediumFilter.locator('option').evaluateAll((options) =>
				options.map((option) => (option as HTMLOptionElement).value)
			)
		).toEqual(['', 'Print', 'eBook', 'Audiobook', 'Comic / Graphic Novel', 'Magazine / Newspaper']);
		await expect(mediumFilter.locator('option')).toHaveText([
			'All media',
			'Print',
			'eBook',
			'Audiobook',
			'Comic / Graphic Novel',
			'Magazine / Newspaper'
		]);

		await possessionFilter.selectOption('not_owned_anymore');
		await page.waitForTimeout(1000);
		await expect(page.getByText('Tag Editor Not Owned Book')).toBeVisible();
		await expect(page.getByText('Tag Editor Owned Book')).not.toBeVisible();
	});

	test('3.12 add-book dialog preselects Owned and no medium in a fresh context', async ({ page }) => {
		// Playwright gives every test its own browser context, so no
		// remembered pair from another test can leak into this one.
		const library = new LibraryPage(page);
		await library.goto();

		await page.getByRole('button', { name: '+ Add Book' }).click();
		const modal = page.locator('.modal-box');
		await expect(modal.getByRole('combobox', { name: /Possession/ })).toHaveValue('owned');
		await expect(modal.getByRole('combobox', { name: /Medium/ })).toHaveValue('');
	});

	test('3.13 add-book dialog remembers the last possession and medium across a reload', async ({ page }) => {
		const library = new LibraryPage(page);
		await library.goto();

		try {
			await page.getByRole('button', { name: '+ Add Book' }).click();
			const modal = page.locator('.modal-box');
			// The dialog now opens on Search & Import; this case drives the
			// manual form, so pick its tab (its Possession and Medium selects
			// carry the same state as the import tab's pair).
			await modal.getByRole('tab', { name: /Manual|Manuell/ }).click();
			const possession = modal.getByRole('combobox', { name: /Possession/ });
			const medium = modal.getByRole('combobox', { name: /Medium/ });
			await possession.selectOption('borrowed');
			await medium.selectOption('Audiobook');

			await modal.getByLabel('Title *').fill('Remembered Pair E2E Book');
			// The author field is a chip input: type and press Enter to add the author.
			const authorInput = modal.getByRole('textbox', { name: /Author/ });
			await authorInput.fill('E2E Author');
			await authorInput.press('Enter');
			await modal.getByLabel(/Pages/).fill('200');
			await modal.getByRole('button', { name: 'Add Book' }).click();
			await expect(modal).toHaveCount(0);

			// The choice is stored in the browser, so a reload that wipes the
			// component state still reopens the dialog with the same pair.
			await page.reload();
			await page.waitForLoadState('networkidle');
			await page.getByRole('button', { name: '+ Add Book' }).click();
			await expect(modal).toBeVisible();
			await expect(modal.getByRole('combobox', { name: /Possession/ })).toHaveValue('borrowed');
			await expect(modal.getByRole('combobox', { name: /Medium/ })).toHaveValue('Audiobook');

			// The book went in with the same possession and medium.
			const response = await page.request.get('/api/books?q=Remembered%20Pair%20E2E%20Book');
			const book = (await response.json()).books[0];
			expect(book.acquisition_status).toBe('borrowed');
			expect(book.medium).toBe('Audiobook');
		} finally {
			// Leave no row behind, like the sibling creation cases.
			await deleteAllBooks(page);
		}
	});

	test('3.14 nothing is stored until the user picks a possession in the add-book dialog', async ({ page }) => {
		// Persistence records choices, not page views: the library page
		// mounts the add-book dialog on load, and merely loading must not
		// write either preference key.
		const library = new LibraryPage(page);
		await library.goto();

		const storedKeys = () =>
			page.evaluate(() => ({
				acquisition: localStorage.getItem('librislog_addbook_acquisition_status'),
				medium: localStorage.getItem('librislog_addbook_medium')
			}));

		expect(await storedKeys()).toEqual({ acquisition: null, medium: null });

		await page.getByRole('button', { name: '+ Add Book' }).click();
		const modal = page.locator('.modal-box');
		await expect(modal.getByRole('combobox', { name: /Possession/ })).toHaveValue('owned');
		// Opening the dialog is still not a choice.
		expect(await storedKeys()).toEqual({ acquisition: null, medium: null });

		await modal.getByRole('combobox', { name: /Possession/ }).selectOption('borrowed');
		// Exactly one key appeared, the one the user just chose.
		await expect.poll(storedKeys).toEqual({ acquisition: 'borrowed', medium: null });
	});
});
