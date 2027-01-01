import { expect, type Page, type Locator } from '@playwright/test';

/** Form fields the missing-metadata lookup can fill, by input name. */
const METADATA_INPUTS = ['isbn', 'publisher', 'published_year', 'page_count', 'language'] as const;

export type DrawerFormValues = Record<(typeof METADATA_INPUTS)[number], string>;

export class BookDrawerPage {
	constructor(private page: Page) {}

	async waitForDrawer() {
		// The form is filled from the book in one effect, so a title in the form
		// means every other field carries its value too.
		await expect(this.input('title')).not.toHaveValue('');
	}

	/** Current value of the drawer's book form inputs. */
	async formValues(): Promise<DrawerFormValues> {
		const values = {} as DrawerFormValues;
		for (const name of METADATA_INPUTS) {
			values[name] = await this.input(name).inputValue();
		}
		return values;
	}

	input(name: string): Locator {
		return this.page.locator(`input[name="${name}"]`);
	}

	/** The cover image the drawer shows after a cover has been set. */
	coverPreview(): Locator {
		return this.page.getByRole('img', { name: 'Cover preview' });
	}

	/** The Series cell of the drawer's metadata grid (plan 93 8.3). */
	seriesInput(): Locator {
		return this.input('series');
	}

	/** The Volume cell of the drawer's metadata grid (plan 93 8.3). */
	volumeInput(): Locator {
		return this.input('volume_number');
	}

	/**
	 * The `name` attributes of the inputs inside the drawer's metadata grid, in
	 * DOM order. The grid is the container that already holds publication year
	 * and page count, so Series and Volume appear in this list only while they
	 * are ordinary cells of that grid rather than a section of their own.
	 */
	async metadataGridNames(): Promise<string[]> {
		return this.input('published_year').evaluate((el) => {
			const grid = el.closest('.grid');
			return Array.from(grid?.querySelectorAll<HTMLInputElement>('input[name]') ?? []).map((input) => input.name);
		});
	}

	async fillTitle(title: string) {
		const input = this.page.locator('input[name="title"], input[placeholder*="Title"]').first();
		await input.fill(title);
	}

	async fillAuthor(author: string) {
		const input = this.page.locator('input[name="author"], input[placeholder*="Author"]').first();
		await input.fill(author);
		await input.press('Enter');
	}

	async clickSave() {
		await this.page.locator('form button[type="submit"]').click();
	}

	async close() {
		const closeBtn = this.page.locator('button').filter({ hasText: /cancel|close/i }).first();
		if (await closeBtn.isVisible()) {
			await closeBtn.click();
		}
	}

	// --- Missing metadata lookup ---

	/** The labelled action under the ISBN input. */
	findMetadataButton(): Locator {
		return this.page.getByRole('button', { name: 'Find missing metadata' });
	}

	/** The collapsible results panel, addressed by its aria-controls id. */
	panel(): Locator {
		return this.page.locator('#book-metadata-panel');
	}

	/** The aria-live line that reports the search itself. */
	statusLine(): Locator {
		return this.page.locator('#book-metadata-search-status');
	}

	/**
	 * The aria-live line beside the Apply button. It carries the importing,
	 * applied, and superseded feedback, which sits with the button the user
	 * pressed so it is on screen on a phone.
	 */
	applyStatus(): Locator {
		return this.page.locator('#book-metadata-apply-status');
	}

	editionRadios(): Locator {
		return this.page.locator('#book-metadata-panel input[name="metadata-candidate"]');
	}

	/**
	 * The control stating how many editions with nothing new sit collapsed
	 * under the main list. A collapsed edition has no radio in the DOM, so
	 * `editionRadios()` counts only the main list until this is expanded.
	 */
	exhaustedControl(): Locator {
		return this.panel().getByRole('button', { name: /with nothing new/ });
	}

	/** Open the collapsed section so its edition radios render. */
	async expandExhausted() {
		const control = this.exhaustedControl();
		await this.reveal(control);
		await control.click();
	}

	async selectEdition(index: number) {
		const radio = this.editionRadios().nth(index);
		await this.reveal(radio);
		await radio.check();
	}

	/**
	 * A field row's checkbox. The row's label text leads with the field name, so
	 * the accessible name identifies the row.
	 */
	fieldCheckbox(label: string): Locator {
		return this.panel().getByRole('checkbox', { name: new RegExp(label) });
	}

	async setField(label: string, checked: boolean) {
		const box = this.fieldCheckbox(label);
		await this.reveal(box);
		if ((await box.isChecked()) !== checked) await box.click();
	}

	applyButton(): Locator {
		return this.panel().getByRole('button', { name: 'Apply selected fields' });
	}

	/** Press Apply and wait until the status line confirms it. */
	async applySelectedFields() {
		await this.pressApply();
		await expect(this.applyStatus()).toContainText('Metadata applied to the form');
	}

	/** Press Apply without waiting for feedback, to catch a running apply. */
	async pressApply() {
		const button = this.applyButton();
		await this.reveal(button);
		await button.click();
	}

	/**
	 * Center an element in the drawer's scroll container. The footer with the
	 * Cancel and Save buttons is sticky, so an element scrolled to the bottom
	 * edge would sit under it and never receive the click.
	 */
	private async reveal(locator: Locator) {
		await locator.evaluate((el) => el.scrollIntoView({ block: 'center' }));
	}
}
