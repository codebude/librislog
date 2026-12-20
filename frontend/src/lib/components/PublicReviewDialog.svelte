<script lang="ts">
	import { X } from '@lucide/svelte';
	import { _ } from '#lib/i18n/index.js';
	import { formatDate } from '#lib/date.js';
	import { formatAuthors } from '#lib/utils/authors.js';
	import type { PublicProfileReview } from '#lib/types.js';
	import MarkdownContent from './MarkdownContent.svelte';
	import SpoilerGate from './SpoilerGate.svelte';
	import StarRating from './StarRating.svelte';

	/**
	 * The one review of one book, shown in full on a shared profile.
	 *
	 * The profile page itself only carries compact teasers, so this dialog is
	 * where a visitor actually reads anything. It is read-only: nothing here
	 * reaches the API, and the fields come from the whitelisted
	 * `PublicProfileReview` payload, which already holds no private notes and no
	 * book description.
	 *
	 * A review the author flagged stays behind `SpoilerGate`, so its text is not
	 * in the DOM until the visitor asks for it, and the body goes through
	 * `MarkdownContent`, which sanitizes the markup and makes the inline
	 * `||spoiler||` pills revealable.
	 */
	let {
		review,
		timezone,
		onClose
	}: {
		review: PublicProfileReview;
		/** Whose zone the dates on this page are shown in. */
		timezone: string;
		onClose: () => void;
	} = $props();

	let panel = $state<HTMLDivElement | null>(null);

	/** Everything a keyboard reader can land on, in the order Tab reaches it. */
	const FOCUSABLE =
		'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

	/** Keep a Tab press inside the open dialog, wrapping at either end. */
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

	$effect(() => {
		function onKey(event: KeyboardEvent) {
			if (event.key === 'Escape') {
				event.preventDefault();
				onClose();
				return;
			}
			if (event.key === 'Tab' && panel) trapTab(event, panel);
		}
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	$effect(() => {
		const dialog = panel;
		if (!dialog) return;
		const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		// The close button is the first thing in the dialog and the one control
		// every visitor can use from here, so focus starts there rather than on a
		// heading nobody can act on.
		dialog.querySelector<HTMLElement>('#public-review-close')?.focus();
		return () => {
			// Only give the focus back if nothing else took it in the meantime.
			if (document.activeElement === document.body) opener?.focus();
		};
	});

	/** A press on the backdrop, but not on the dialog standing in front of it. */
	function onBackdropClick(event: MouseEvent) {
		if (event.target === event.currentTarget) onClose();
	}
</script>

<!-- The backdrop is a click catcher only: `role="presentation"` says so, and a
     visitor who prefers the keyboard reaches the same exit through Escape or
     the close button, so it needs no key handler of its own. -->
<div class="fixed inset-0 bg-black/40 z-50" role="presentation" onclick={onBackdropClick}></div>

<div class="fixed inset-0 z-[60] flex items-center justify-center p-4 pointer-events-none">
	<div
		class="bg-base-100 rounded-xl shadow-xl w-full max-w-xl max-h-[88vh] overflow-y-auto pointer-events-auto flex flex-col"
		role="dialog"
		aria-modal="true"
		aria-labelledby="public-review-book-title"
		bind:this={panel}
	>
		<div
			class="sticky top-0 bg-base-100 z-10 flex items-start justify-between gap-3 p-4 border-b border-base-200"
		>
			<div class="flex gap-3 min-w-0">
				<figure class="w-10 h-14 rounded-lg overflow-hidden bg-base-200 shrink-0">
					{#if review.cover_url}
						<img
							src={review.cover_url}
							alt={$_('book.coverOf', { values: { title: review.book_title } })}
							class="w-full h-full object-cover"
							loading="lazy"
						/>
					{/if}
				</figure>
				<div class="min-w-0">
					<h2 id="public-review-book-title" class="font-bold text-sm leading-tight break-words">
						{review.book_title}
					</h2>
					{#if review.book_authors.length > 0}
						<p class="text-xs text-base-content/50 mt-0.5 line-clamp-2">
							{formatAuthors(review.book_authors)}
						</p>
					{/if}
					{#if review.rating !== null}
						<div class="mt-1">
							<StarRating value={review.rating} readonly />
						</div>
					{/if}
				</div>
			</div>
			<button
				type="button"
				id="public-review-close"
				class="btn btn-ghost btn-xs btn-circle shrink-0"
				onclick={onClose}
				aria-label={$_('common.close')}><X class="w-4 h-4" /></button
			>
		</div>

		<div class="p-4 flex flex-col gap-3 min-w-0">
			{#if review.title}
				<h3 class="font-semibold text-base leading-tight break-words">{review.title}</h3>
			{/if}
			<SpoilerGate spoiler={review.contains_spoiler}>
				<div class="flex flex-col gap-3 min-w-0">
					<MarkdownContent
						source={review.body}
						label={$_('book.reviewHeading')}
						spoilerLabel={$_('book.reviewSpoilerReveal')}
					/>
					{#if review.quote}
						<blockquote
							class="border-l-2 border-base-300 pl-3 italic text-sm text-base-content/70 break-words"
						>
							{review.quote}
						</blockquote>
					{/if}
				</div>
			</SpoilerGate>
		</div>

		<div
			class="sticky bottom-0 mt-auto bg-base-100 flex items-center justify-between gap-3 p-4 border-t border-base-200"
		>
			<p class="text-xs text-base-content/50 min-w-0 truncate">
				{$_('book.reviewUpdated', { values: { date: formatDate(review.updated_at, timezone) } })}
			</p>
			<button type="button" class="btn btn-sm btn-ghost shrink-0" onclick={onClose}
				>{$_('common.close')}</button
			>
		</div>
	</div>
</div>
