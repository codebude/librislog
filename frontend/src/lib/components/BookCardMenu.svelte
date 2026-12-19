<script lang="ts">
	import type { Book } from '#lib/types.js';
	import { _ } from '#lib/i18n/index.js';
	import { Check, Loader2, MoreVertical } from '@lucide/svelte';
	import { tick } from 'svelte';

	let {
		book,
		pending = false,
		onMarkRead,
		align = 'start'
	}: {
		book: Book;
		pending?: boolean;
		onMarkRead?: (book: Book) => void;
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

	function closeMenu(returnFocus = false) {
		open = false;
		positioned = false;
		if (returnFocus) triggerEl?.focus();
	}

	async function openMenu() {
		// First pass from the trigger rect (menu width is fixed at w-52; the
		// height estimate only seeds the vertical guess), rendered invisible
		// via `positioned`, then corrected from the *actual* mounted menu
		// geometry so the flip decisions stay correct if the menu grows.
		const rect = triggerEl?.getBoundingClientRect();
		if (rect) {
			flipHorizontal = align === 'end' || rect.left + 208 > window.innerWidth;
			flipVertical = rect.bottom + 64 > window.innerHeight;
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

	function onTriggerKeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown' && !open) {
			event.preventDefault();
			openMenu();
		}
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
				class="menu menu-sm dropdown-content absolute z-50 flex w-52 max-w-[80vw] flex-col rounded-xl bg-base-100 p-2 shadow-xl {flipHorizontal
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
						class="flex min-h-10 w-full items-center justify-center gap-2 px-3 py-2 whitespace-nowrap"
						disabled={pending}
						onclick={activateMarkRead}
					>
						<Check class="h-4 w-4" />
						{$_('book.quickMarkRead')}
					</button>
				</li>
			</ul>
		{/if}
	</div>
{/if}
