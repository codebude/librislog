<script lang="ts">
	import type { Book } from '#lib/types.js';
	import { _ } from '#lib/i18n/index.js';
	import { BookOpenCheck, Check, Loader2, MoreVertical } from '@lucide/svelte';
	import { tick } from 'svelte';

	let {
		book,
		pending = false,
		onMarkRead,
		onMarkCurrentlyReading,
		align = 'start'
	}: {
		book: Book;
		pending?: boolean;
		onMarkRead?: (book: Book) => void;
		onMarkCurrentlyReading?: (book: Book) => void;
		align?: 'start' | 'end';
	} = $props();

	// The menu is an opt-in quick action (Library only): parents that do not
	// pass onMarkRead get no menu at all, and books that are already read or
	// did not finish never offer the action (marking those read needs the
	// conflict-aware detail/edit flow, and there is no toggle-back).
	const eligible = $derived(
		book.reading_status === 'want_to_read' || book.reading_status === 'currently_reading'
	);

	let open = $state(false);
	let flipHorizontal = $state(false);
	let flipVertical = $state(false);
	let positioned = $state(false);
	let wrapperEl = $state<HTMLDivElement | null>(null);
	let triggerEl = $state<HTMLButtonElement | null>(null);
	let itemEl = $state<HTMLButtonElement | null>(null);
	let menuEl = $state<HTMLUListElement | null>(null);

	const menuId = $derived(`book-card-menu-${book.id}`);

	// The menu <ul> carries min-w-52, which Tailwind resolves to
	// calc(0.25rem * 52), that is 13rem and so 208px at the default root font
	// size, while its width itself is content sized. This is that floor in
	// pixels, and it is what openMenu() seeds the horizontal flip with: the
	// real menu is never narrower, so the seed can never force a flip the
	// menu did not need, and a menu wider than the floor is caught by the
	// geometry correction below. Keep it in step with the min-w-52 class.
	const MENU_MIN_WIDTH_PX = 208;

	function closeMenu(returnFocus = false) {
		open = false;
		positioned = false;
		if (returnFocus) triggerEl?.focus();
	}

	async function openMenu() {
		// First pass from the trigger rect (the menu bubble is content sized
		// with a floor of MENU_MIN_WIDTH_PX, so the seed below is a
		// deliberately conservative first guess, never an overestimate; the
		// height estimate only seeds the vertical guess), rendered invisible
		// via `positioned`, then corrected from the *actual* mounted menu
		// geometry so the flip decisions stay correct when the menu grows
		// past that floor.
		const rect = triggerEl?.getBoundingClientRect();
		if (rect) {
			flipHorizontal = align === 'end' || rect.left + MENU_MIN_WIDTH_PX > window.innerWidth;
			// Seed for the vertical guess: one menu item is 40px (min-h-10)
			// plus the menu's 2x8px padding and the 4px offset, so a
			// one-item menu is about 64px tall and the two-entry
			// want_to_read menu about 104px. Kept status-aware on purpose:
			// an overlarge seed for one-item menus could cause an
			// unnecessary upward flip that the geometry correction below
			// only undoes when the flipped menu would clip the top edge.
			const menuHeightSeed = book.reading_status === 'want_to_read' ? 104 : 64;
			flipVertical = rect.bottom + menuHeightSeed > window.innerHeight;
		} else {
			flipHorizontal = align === 'end';
			flipVertical = false;
		}
		positioned = false;
		open = true;
		await tick();
		if (menuEl) {
			const menuRect = menuEl.getBoundingClientRect();
			let nextFlipHorizontal = flipHorizontal;
			let nextFlipVertical = flipVertical;
			if (!flipHorizontal && menuRect.right > window.innerWidth) {
				nextFlipHorizontal = true;
			} else if (flipHorizontal && align === 'end' && menuRect.left < 0) {
				nextFlipHorizontal = false;
			}
			if (!flipVertical && menuRect.bottom > window.innerHeight) {
				nextFlipVertical = true;
			} else if (flipVertical && menuRect.top < 0) {
				nextFlipVertical = false;
			}
			if (nextFlipHorizontal !== flipHorizontal || nextFlipVertical !== flipVertical) {
				flipHorizontal = nextFlipHorizontal;
				flipVertical = nextFlipVertical;
				await tick();
			}
		}
		positioned = true;
		await tick();
		itemEl?.focus();
	}

	function toggleMenu() {
		if (open) {
			closeMenu();
		} else {
			openMenu();
		}
	}

	function activateMarkRead() {
		closeMenu(true);
		onMarkRead?.(book);
	}

	function activateMarkCurrentlyReading() {
		closeMenu(true);
		onMarkCurrentlyReading?.(book);
	}

	function onTriggerKeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown' && !open) {
			event.preventDefault();
			openMenu();
		}
	}

	// ARIA menu pattern: while the menu is open, arrow keys move focus
	// between the entries (wrapping at both ends) and Home/End jump to
	// the first/last entry. The handler sits on the menu <ul> because
	// focus is always on a menuitem inside it, so the keydown bubbles
	// here; no second window-level listener is needed. Tab closing the
	// menu (onWindowKeydown) stays as the way out, per the same pattern.
	// One-entry menus are harmless no-ops: the modulo keeps focus on the
	// only entry.
	function onMenuKeydown(event: KeyboardEvent) {
		if (
			event.key !== 'ArrowDown' &&
			event.key !== 'ArrowUp' &&
			event.key !== 'Home' &&
			event.key !== 'End'
		) {
			return;
		}
		const items = menuEl
			? Array.from(menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
			: [];
		if (items.length === 0) return;
		const current = items.indexOf(document.activeElement as HTMLButtonElement);
		let next: number;
		if (event.key === 'ArrowDown') {
			next = current < 0 ? 0 : (current + 1) % items.length;
		} else if (event.key === 'ArrowUp') {
			next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
		} else if (event.key === 'Home') {
			next = 0;
		} else {
			next = items.length - 1;
		}
		// Consume the key so the page does not scroll while the menu is open.
		event.preventDefault();
		items[next]?.focus();
	}

	function onWindowPointerDown(event: PointerEvent) {
		if (open && wrapperEl && !wrapperEl.contains(event.target as Node)) {
			closeMenu();
		}
	}

	function onWindowKeydown(event: KeyboardEvent) {
		if (!open) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			closeMenu(true);
		} else if (event.key === 'Tab') {
			// Never strand focus when tabbing out of the menu: close and
			// deterministically return focus to the trigger.
			event.preventDefault();
			closeMenu(true);
		}
	}

	$effect(() => {
		if (!open) return;
		window.addEventListener('pointerdown', onWindowPointerDown, true);
		window.addEventListener('keydown', onWindowKeydown, true);
		return () => {
			window.removeEventListener('pointerdown', onWindowPointerDown, true);
			window.removeEventListener('keydown', onWindowKeydown, true);
		};
	});
</script>

{#if onMarkRead && eligible}
	<div class="relative inline-block" bind:this={wrapperEl}>
		<button
			type="button"
			bind:this={triggerEl}
			data-overflow-trigger={book.id}
			class="btn btn-ghost btn-circle btn-sm min-h-10 min-w-10 bg-base-100/90 shadow-sm"
			aria-haspopup="menu"
			aria-expanded={open}
			aria-controls={menuId}
			aria-label={$_('book.cardActions', { values: { title: book.title } })}
			disabled={pending}
			onclick={toggleMenu}
			onkeydown={onTriggerKeydown}
		>
			{#if pending}
				<Loader2 class="h-5 w-5 animate-spin" />
			{:else}
				<MoreVertical class="h-5 w-5" />
			{/if}
		</button>
		{#if open}
			<ul
				bind:this={menuEl}
				id={menuId}
				role="menu"
				aria-label={$_('book.cardActions', { values: { title: book.title } })}
				tabindex="-1"
				onkeydown={onMenuKeydown}
				class="menu menu-sm dropdown-content absolute z-50 flex w-fit min-w-52 max-w-[80vw] flex-col rounded-xl bg-base-100 p-2 shadow-xl {flipHorizontal
					? 'right-0'
					: 'left-0'} {flipVertical ? 'bottom-full mb-1' : 'top-full mt-1'} {!positioned
					? 'invisible'
					: ''}"
			>
				<li role="none" class="flex">
					<button
						type="button"
						role="menuitem"
						bind:this={itemEl}
						class="flex min-h-10 w-full items-center justify-start gap-2 px-3 py-2 whitespace-nowrap"
						disabled={pending}
						onclick={activateMarkRead}
					>
						<Check class="h-4 w-4" />
						{$_('book.quickMarkRead')}
					</button>
				</li>
				{#if onMarkCurrentlyReading && book.reading_status === 'want_to_read'}
					<li role="none" class="flex">
						<button
							type="button"
							role="menuitem"
							class="flex min-h-10 w-full items-center justify-start gap-2 px-3 py-2 whitespace-nowrap"
							disabled={pending}
							onclick={activateMarkCurrentlyReading}
						>
							<BookOpenCheck class="h-4 w-4" />
							{$_('book.quickMarkCurrentlyReading')}
						</button>
					</li>
				{/if}
			</ul>
		{/if}
	</div>
{/if}
