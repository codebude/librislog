import { test, expect } from '@playwright/test';
import { loginViaUi } from '../fixtures/auth.fixture';
import { deleteAllBooks, seedBooks } from '../fixtures/seed.api';
import { SEED_USER, SEED_BOOKS } from '../fixtures/seed-data';
import { LibraryPage } from '../fixtures/pages/library.page';

const BOOK = 'The Three-Body Problem';
const PAGE = 137;

test.describe('Progress save dedupe', () => {
	test.beforeEach(async ({ page }) => {
		await loginViaUi(page, SEED_USER.email, SEED_USER.password);
		await deleteAllBooks(page);
		await seedBooks(page, SEED_BOOKS);
	});

	test('20.1 one gesture that commits a page and closes the dialog sends one progress entry', async ({
		page
	}) => {
		// Every progress POST is parked on a gate this test releases, so the close
		// lands inside the window of the save that the blur started. Counting the
		// POSTs at the route is the assertion: the progress log is append-only, so
		// one send is one row and two sends are two rows for the same page.
		const bodies: string[] = [];
		const fulfilled: number[] = [];
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route('**/api/books/*/progress', async (route) => {
			const request = route.request();
			if (request.method() !== 'POST') {
				await route.fallback();
				return;
			}
			const body = request.postData() ?? '';
			bodies.push(body);
			await gate;
			const pageValue = Number(JSON.parse(body || '{}').page ?? 0);
			await route.fulfill({
				status: 201,
				contentType: 'application/json',
				body: JSON.stringify({
					id: bodies.length,
					book_id: 1,
					page: pageValue,
					session_id: null,
					created_at: '2026-01-02T09:00:00Z',
					updated_at: '2026-01-02T09:00:00Z'
				})
			});
			fulfilled.push(1);
		});

		const library = new LibraryPage(page);
		await library.goto();

		// Bounded negative wait: keep observing for the whole window. As long
		// as only the one body has arrived and the window has not elapsed, the
		// predicate withholds its value and the poll keeps running. A second
		// body makes it answer 2, which never equals the expected 1, so the
		// poll goes red on the extra send instead of the test passing on
		// timing luck. No fixed sleep decides the outcome.
		async function expectStaysOneBody(windowMs = 500) {
			const deadline = Date.now() + windowMs;
			await expect
				.poll(() => (bodies.length === 1 && Date.now() < deadline ? 'waiting' : bodies.length), {
					timeout: windowMs + 2000
				})
				.toBe(1);
		}

		// The seeded book this flow needs is the one still being read, which is
		// the only one carrying a page count and a current page to change.
		await library.switchTab('currently reading');
		await library.openBookDetail(BOOK);

		const input = page.locator('input[name="current-page"]');
		await expect(input).toBeVisible({ timeout: 5000 });
		const dialog = page.getByRole('dialog', { name: BOOK });
		await expect(dialog).toBeVisible();
		await input.fill(String(PAGE));
		await input.press('Tab');

		// The blur half sent one entry, and its response is still parked.
		await expect.poll(() => bodies.length).toBe(1);

		// The close half of the same gesture, while that entry is in flight.
		// The dialog must actually be gone, not just Escape pressed.
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		// Gate still held: a second send from the close would arrive inside
		// this window.
		await expectStaysOneBody();
		expect(bodies).toEqual([JSON.stringify({ page: PAGE })]);

		// Once the parked entry is answered, nothing new is owed, so no second
		// entry follows either. Wait deterministically for the parked response
		// to be delivered, then hold the bounded window for any send the app
		// would start on that response to reach the route.
		release();
		await expect.poll(() => fulfilled.length, { timeout: 10_000 }).toBe(1);
		await expectStaysOneBody();
		expect(bodies).toHaveLength(1);
	});
});
