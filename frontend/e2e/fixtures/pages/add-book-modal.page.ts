import { expect, type Page, type Locator } from '@playwright/test';

/**
 * Page object for the Add Book dialog. The dialog opens on the Search &
 * Import tab on every open (the open effect in AddBookModal.svelte), so a
 * caller that drives the manual form must select that tab first with
 * selectTab('manual'). The manual-form methods below state that need and
 * fail with a clear error when the tab was not selected; they never
 * switch tabs on the reader's behalf.
 */
export class AddBookModalPage {
	// The Add Book modal carries no role="dialog", unlike the other
	// dialogs in this app, so scope by the daisyUI box, the same handle
	// the specs use (e.g. 03-library-browsing.spec.ts). Caveat: that is
	// also the handle other modals use, so a page with two open modals
	// would resolve the wrong one; this fixture drives one at a time.
	private readonly modal: Locator;

	constructor(private page: Page) {
		this.modal = page.locator('.modal-box');
	}

	async open() {
		// English and German labels, the pattern specs 18 and 19 use; the
		// suite runs in those two languages only.
		await this.page.getByRole('button').filter({ hasText: /add book|buch hinzufügen/i }).first().click();
		await this.page.waitForSelector('.modal-box');
		// After this the Search & Import tab is showing, not the manual
		// form. Call selectTab('manual') before the fill and save methods.
	}

	/** Selects one of the dialog's three tabs by name. */
	async selectTab(tab: 'manual' | 'import' | 'basket'): Promise<void> {
		// The patterns accept the English labels with the German fallback,
		// the way the specs do (see the /Manual|Manuell/ tab clicks in
		// spec 03 and spec 19).
		const names: Record<'manual' | 'import' | 'basket', RegExp> = {
			manual: /Manual|Manuell/,
			import: /Search & Import|Suchen & Importieren/,
			basket: /Basket|Warenkorb/,
		};
		await this.modal.getByRole('tab', { name: names[tab] }).click();
	}

	/**
	 * Fails fast when the manual form is not showing. The dialog opens on
	 * Search & Import, so every caller of the manual-form methods needs
	 * selectTab('manual') first; this states that need instead of letting
	 * Playwright time out on a missing field or hiding a tab switch.
	 */
	private async requireManualForm(caller: string): Promise<void> {
		if (await this.modal.locator('form input[name="title"]').isVisible()) {
			return;
		}
		throw new Error(
			`AddBookModalPage.${caller} drives the manual form, which is not showing: the dialog opens on the Search & Import tab, so call selectTab('manual') first.`
		);
	}

	async fillTitle(title: string) {
		await this.requireManualForm('fillTitle');
		// Scoped name selector, locale independent, like the manual form's
		// other fields.
		await this.modal.locator('input[name="title"]').fill(title);
	}

	async fillAuthor(author: string) {
		await this.requireManualForm('fillAuthor');
		// The author field is a TagInput chip field: Enter commits the
		// typed name, so this stays part of the fill.
		const input = this.modal.locator('input[name="author"]');
		await input.fill(author);
		await input.press('Enter');
	}

	async clickSave() {
		await this.requireManualForm('clickSave');
		// The manual form's submit button, labelled in the active language
		// ("Add Book"/"Adding..." in English, "Buch hinzufügen"/"Füge
		// hinzu..." in German); the locator is text independent. It exists
		// only on the manual tab, hence the same tab requirement as the
		// fields.
		await this.modal.locator('form button[type="submit"]').click();
		// On success the dialog closes: AddBookModal.svelte renders it
		// inside {#if open}, so closing detaches the box. Wait for that
		// observable, the expect(modal).toHaveCount(0) spec 03 uses.
		await expect(this.modal).toHaveCount(0);
	}
}
