<script lang="ts">
	import { X } from '@lucide/svelte';
	import { _ } from '#lib/i18n/index.js';
	import { api } from '#lib/api.js';
	import type { Book, BookReview, BookReviewWrite } from '#lib/types.js';
	import MarkdownContent from './MarkdownContent.svelte';
	import SpoilerGate from './SpoilerGate.svelte';

	/** The four editable fields of a review. */
	interface ReviewDraft {
		title: string;
		body: string;
		quote: string;
		contains_spoiler: boolean;
	}

	/** Mirrors the caps the API enforces in `BookReviewWrite`. */
	const TITLE_MAX = 200;
	const BODY_MAX = 50_000;
	const QUOTE_MAX = 2_000;

	let {
		book,
		review = null,
		onClose,
		onSaved,
		onDeleted
	}: {
		book: Book;
		review?: BookReview | null;
		onClose: () => void;
		onSaved: (review: BookReview) => void;
		onDeleted: () => void;
	} = $props();

	// The stored review is the starting point, and an untouched form keeps
	// following it. `draft` only exists once the reader types something, which
	// avoids copying a prop into local state and then wondering which of the two
	// a stale render left behind.
	let draft = $state<ReviewDraft | null>(null);

	const fields = $derived<ReviewDraft>(
		draft ?? {
			title: review?.title ?? '',
			body: review?.body ?? '',
			quote: review?.quote ?? '',
			contains_spoiler: review?.contains_spoiler ?? false
		}
	);

	function update<K extends keyof ReviewDraft>(key: K, value: ReviewDraft[K]) {
		draft = { ...fields, [key]: value };
	}

	let tab = $state<'write' | 'preview'>('write');
	let saving = $state(false);
	let deleting = $state(false);
	let confirmDelete = $state(false);
	let errorMessage = $state('');
	let panel = $state<HTMLDivElement | null>(null);

	/** Everything a keyboard reader can land on, in the order Tab reaches it. */
	const FOCUSABLE =
		'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

	/** Keep a Tab press inside the open panel, wrapping at either end. */
	function trapTab(event: KeyboardEvent, dialog: HTMLElement) {
		const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
		if (items.length === 0) return;
		const first = items[0];
		const last = items[items.length - 1];
		const active = document.activeElement;
		if (!(active instanceof HTMLElement) || !dialog.contains(active)) {
			// Focus escaped to the page behind: pull it back to the top.
			event.preventDefault();
			first.focus();
			return;
		}
		if (event.shiftKey && active === first) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && active === last) {
			event.preventDefault();
			first.focus();
		}
	}

	const titleTrimmed = $derived(fields.title.trim());
	const trimmedBody = $derived(fields.body.trim());
	const quoteTrimmed = $derived(fields.quote.trim());

	const canSave = $derived(
		trimmedBody.length > 0 && trimmedBody.length <= BODY_MAX && !saving && !deleting
	);

	async function save() {
		if (!canSave) return;
		saving = true;
		errorMessage = '';
		const payload: BookReviewWrite = {
			body: fields.body,
			title: titleTrimmed || null,
			quote: quoteTrimmed || null,
			contains_spoiler: fields.contains_spoiler
		};
		try {
			onSaved(await api.books.review.upsert(book.id, payload));
			onClose();
		} catch (error: unknown) {
			errorMessage = messageFor(error, 'common.save');
		} finally {
			saving = false;
		}
	}

	async function remove() {
		if (deleting) return;
		deleting = true;
		errorMessage = '';
		try {
			await api.books.review.delete(book.id);
			onDeleted();
			onClose();
		} catch (error: unknown) {
			errorMessage = messageFor(error, 'common.delete');
			deleting = false;
			confirmDelete = false;
		}
	}

	function messageFor(error: unknown, actionKey: string): string {
		return error instanceof Error && error.message
			? error.message
			: String($_('common.actionFailed', { values: { action: $_(actionKey) } }));
	}

	// Escape closes this modal only, never the book dialog behind it. That
	// dialog registers its window listener first, so the event is stopped here:
	// one key press then closes one layer whatever the listener order is.
	// Tab stays inside the panel while it is open: the book dialog behind the
	// backdrop is unreachable to the eye, so its fields must not be reachable
	// to the keyboard either. Every focusable element here is rendered, because
	// the tabs swap their contents out instead of hiding them, so no visibility
	// test is needed to know what a reader can land on.
	$effect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				event.stopImmediatePropagation();
				onClose();
				return;
			}
			if (event.key === 'Tab' && panel) trapTab(event, panel);
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	/** Focus in when the panel appears, back out to the trigger when it goes. */
	$effect(() => {
		const dialog = panel;
		if (!dialog) return;
		const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		// The title field, or the body if the panel ever loses it: either way the
		// first thing a reader meets is something they can type into.
		(dialog.querySelector<HTMLElement>('#review-editor-title') ??
			dialog.querySelector<HTMLElement>('#review-editor-body'))?.focus();
		return () => {
			// Only give the focus back if nothing else took it in the meantime.
			if (document.activeElement === document.body) opener?.focus();
		};
	});
</script>

<div class="fixed inset-0 bg-black/40 z-[60]"></div>

<div class="fixed inset-0 z-[70] flex items-center justify-center p-4 pointer-events-none">
	<div
		class="bg-base-100 rounded-xl shadow-xl w-full max-w-xl max-h-[88vh] overflow-y-auto pointer-events-auto flex flex-col"
		role="dialog"
		aria-modal="true"
		aria-labelledby="review-editor-heading"
		bind:this={panel}
	>
		<div
			class="sticky top-0 bg-base-100 z-10 flex items-center justify-between gap-2 p-4 border-b border-base-200"
		>
			<h3 id="review-editor-heading" class="font-bold text-sm truncate">
				{review ? $_('book.reviewEditTitle') : $_('book.reviewWriteTitle')}
			</h3>
			<button
				type="button"
				class="btn btn-ghost btn-xs btn-circle shrink-0"
				onclick={onClose}
				aria-label={$_('common.close')}><X class="w-4 h-4" /></button>
		</div>

		<div class="p-4 flex flex-col gap-3">
			<div class="tabs tabs-box tabs-sm w-fit" role="tablist">
				<button
					type="button"
					role="tab"
					id="review-editor-tab-write"
					class="tab"
					aria-selected={tab === 'write'}
					aria-controls="review-editor-write"
					onclick={() => (tab = 'write')}>{$_('book.reviewTabWrite')}</button
				>
				<button
					type="button"
					role="tab"
					id="review-editor-tab-preview"
					class="tab"
					aria-selected={tab === 'preview'}
					aria-controls="review-editor-preview"
					onclick={() => (tab = 'preview')}>{$_('book.reviewTabPreview')}</button
				>
			</div>

			{#if tab === 'write'}
				<div
					id="review-editor-write"
					role="tabpanel"
					aria-labelledby="review-editor-tab-write"
					class="flex flex-col gap-3"
				>
					<label class="flex flex-col gap-1">
						<span class="label-text text-xs">{$_('book.reviewTitleLabel')}</span>
						<input
							id="review-editor-title"
							type="text"
							class="input input-bordered input-sm"
							value={fields.title}
							maxlength={TITLE_MAX}
							placeholder={$_('book.reviewTitlePlaceholder')}
							oninput={(event) => update('title', event.currentTarget.value)}
						/>
					</label>

					<div class="flex flex-col gap-1">
						<!-- The hint and the counter sit outside the label on purpose:
						     everything inside a label is read out as the name of the
						     field, and neither of them belongs there. -->
						<label class="label-text text-xs" for="review-editor-body"
							>{$_('book.reviewBodyLabel')}</label
						>
						<textarea
							id="review-editor-body"
							class="textarea textarea-bordered min-h-40 font-mono text-xs"
							value={fields.body}
							maxlength={BODY_MAX}
							placeholder={$_('book.reviewBodyPlaceholder')}
							aria-describedby="review-editor-body-hint"
							oninput={(event) => update('body', event.currentTarget.value)}></textarea>
						<span
							id="review-editor-body-hint"
							class="text-xs text-base-content/60 flex items-center justify-between gap-2"
						>
							<span>{$_('book.reviewBodyHint')}</span>
							<span class="tabular-nums shrink-0">{trimmedBody.length} / {BODY_MAX}</span>
						</span>
					</div>

					<label class="flex flex-col gap-1">
						<span class="label-text text-xs">{$_('book.reviewQuoteLabel')}</span>
						<textarea
							class="textarea textarea-bordered textarea-sm min-h-16"
							value={fields.quote}
							maxlength={QUOTE_MAX}
							placeholder={$_('book.reviewQuotePlaceholder')}
							oninput={(event) => update('quote', event.currentTarget.value)}></textarea>
					</label>

					<label class="flex items-center gap-2 cursor-pointer">
						<input
							type="checkbox"
							class="checkbox checkbox-sm"
							checked={fields.contains_spoiler}
							onchange={(event) => update('contains_spoiler', event.currentTarget.checked)}
						/>
						<span class="text-sm">{$_('book.reviewContainsSpoiler')}</span>
					</label>
				</div>
			{:else}
				<div
					id="review-editor-preview"
					role="tabpanel"
					aria-labelledby="review-editor-tab-preview"
					class="flex flex-col gap-3"
				>
					{#if titleTrimmed}
						<h4 class="font-semibold text-sm break-words">{titleTrimmed}</h4>
					{/if}
					{#if trimmedBody}
						<SpoilerGate spoiler={fields.contains_spoiler}>
							<div class="flex flex-col gap-3 min-w-0">
								<MarkdownContent
									source={fields.body}
									spoilerLabel={$_('book.reviewSpoilerReveal')}
								/>
								{#if quoteTrimmed}
									<blockquote
										class="border-l-2 border-base-300 pl-3 italic text-sm text-base-content/70 break-words"
									>
										{quoteTrimmed}
									</blockquote>
								{/if}
							</div>
						</SpoilerGate>
					{:else}
						<p class="text-sm text-base-content/60">{$_('book.reviewPreviewEmpty')}</p>
					{/if}
				</div>
			{/if}

			{#if errorMessage}
				<p class="text-sm text-error" role="alert">{errorMessage}</p>
			{/if}
		</div>

		<div class="sticky bottom-0 bg-base-100 border-t border-base-200 p-4 flex items-center gap-2">
			{#if review && !confirmDelete}
				<button
					type="button"
					class="btn btn-error btn-outline btn-sm"
					disabled={saving || deleting}
					onclick={() => (confirmDelete = true)}>{$_('book.reviewDelete')}</button
				>
			{:else if review && confirmDelete}
				<span class="text-xs text-base-content/60">{$_('book.reviewDeleteConfirm')}</span>
				<button
					type="button"
					class="btn btn-error btn-sm"
					disabled={saving || deleting}
					onclick={() => void remove()}
				>
					{deleting ? $_('common.deleting') : $_('common.confirm')}</button
				>
				<button
					type="button"
					class="btn btn-ghost btn-sm"
					disabled={saving || deleting}
					onclick={() => (confirmDelete = false)}>{$_('common.cancel')}</button
				>
			{/if}
			<div class="flex-1"></div>
			{#if !confirmDelete}
				<!-- Hidden while a delete is being confirmed: the row above already
				     offers the way out, and two Cancel buttons in one footer is a
				     coin toss. -->
				<button
					type="button"
					class="btn btn-ghost btn-sm"
					disabled={saving || deleting}
					onclick={onClose}>{$_('common.cancel')}</button
				>
			{/if}
			<button
				type="button"
				class="btn btn-primary btn-sm"
				disabled={!canSave}
				onclick={() => void save()}
			>
				{saving ? $_('common.saving') : $_('common.save')}</button
			>
		</div>
	</div>
</div>
