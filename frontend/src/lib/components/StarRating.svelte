<script lang="ts">
	import { _ } from '#lib/i18n/index.js';
	import { Star, X } from '@lucide/svelte';

	let { value = null, readonly = false, onChange }: {
		value?: number | null;
		readonly?: boolean;
		onChange?: (rating: number | null) => void;
	} = $props();

	const STARS = [1, 2, 3, 4, 5];

	let trackEl = $state<HTMLDivElement | null>(null);
	let dragging = $state(false);
	let dragValue = $state<number | null>(null);
	let downX = 0;
	let downTime = 0;
	let activePointerId: number | null = null;

	// The widget is fully controlled: display and keyboard/drag bases come
	// from the value prop. Parents that save asynchronously (the detail
	// dialog) apply optimistic updates synchronously before awaiting, so
	// rapid steps accumulate on the prop without any local echo tracking.
	const displayValue = $derived(dragging && dragValue !== null ? dragValue : (value ?? 0));

	// Clean display format: integral values without a decimal point
	// ("4"), fractional values with one decimal ("4.5", "4.3").
	function formatRating(v: number): string {
		return Number.isInteger(v) ? String(v) : v.toFixed(1);
	}

	function valueText(v: number | null): string {
		return v === null
			? $_('statistics.noRating')
			: $_('common.starRatingValue', { values: { value: formatRating(v) } });
	}

	function commit(next: number | null) {
		if (next === null) {
			if (value === null) return;
			onChange?.(null);
			return;
		}
		const normalized = Math.min(5, Math.max(1, Math.round(next * 10) / 10));
		// Never emit a no-op commit (e.g. ArrowRight already at 5.0).
		if (normalized === value) return;
		onChange?.(normalized);
	}

	function valueFromPointer(clientX: number, mode: 'click' | 'drag'): number {
		const rect = trackEl?.getBoundingClientRect();
		if (!rect || rect.width === 0) return value ?? 1;
		const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
		if (mode === 'drag') {
			return Math.min(5, Math.max(1, Math.round(ratio * 50) / 10));
		}
		const star = Math.min(5, Math.floor(ratio * 5) + 1);
		const withinStar = ratio * 5 - (star - 1);
		return Math.min(5, Math.max(1, withinStar < 0.5 ? star - 0.5 : star));
	}

	function onPointerDown(event: PointerEvent) {
		if (readonly || !event.isPrimary || event.button !== 0) return;
		trackEl?.setPointerCapture(event.pointerId);
		activePointerId = event.pointerId;
		dragging = true;
		downX = event.clientX;
		downTime = Date.now();
		dragValue = valueFromPointer(event.clientX, 'drag');
	}

	function onPointerMove(event: PointerEvent) {
		if (!dragging || readonly || event.pointerId !== activePointerId) return;
		dragValue = valueFromPointer(event.clientX, 'drag');
	}

	function onPointerUp(event: PointerEvent) {
		if (!dragging || readonly || event.pointerId !== activePointerId) return;
		dragging = false;
		activePointerId = null;
		const isClick =
			Math.abs(event.clientX - downX) < 4 && Date.now() - downTime < 300;
		const next = isClick
			? valueFromPointer(event.clientX, 'click')
			: (dragValue ?? valueFromPointer(event.clientX, 'drag'));
		dragValue = null;
		commit(next);
	}

	function onPointerCancel(event: PointerEvent) {
		if (event.pointerId !== activePointerId) return;
		dragging = false;
		dragValue = null;
		activePointerId = null;
	}

	function onLostPointerCapture(event: PointerEvent) {
		if (event.pointerId !== activePointerId) return;
		dragging = false;
		dragValue = null;
		activePointerId = null;
	}

	// If the parent flips the widget to readonly mid-drag, abandon the drag
	// instead of committing on release.
	$effect(() => {
		if (readonly) {
			dragging = false;
			dragValue = null;
			activePointerId = null;
		}
	});

	function onKeyDown(event: KeyboardEvent) {
		if (readonly) return;
		const step = event.shiftKey ? 0.5 : 0.1;
		switch (event.key) {
			case 'ArrowRight':
			case 'ArrowUp':
				event.preventDefault();
				// From no rating, the first arrow lands on 1.0 exactly.
				commit(value === null ? 1 : value + step);
				break;
			case 'ArrowLeft':
			case 'ArrowDown':
				event.preventDefault();
				commit(value === null ? 1 : value - step);
				break;
			case 'Home':
				event.preventDefault();
				commit(1);
				break;
			case 'End':
				event.preventDefault();
				commit(5);
				break;
			case 'Delete':
			case 'Backspace':
			case '0':
				event.preventDefault();
				commit(null);
				break;
			default:
				break;
		}
	}
</script>

<div class="flex items-center gap-1">
	{#snippet starsRow(filled: boolean)}
		<div class="flex">
			{#each STARS as star}
				<span class="relative inline-block h-5 w-5 shrink-0">
					<Star
						class="absolute inset-0 h-5 w-5 {filled
							? 'fill-amber-500 text-amber-500'
							: 'fill-base-content/20 text-base-content/20'}"
					/>
				</span>
			{/each}
		</div>
	{/snippet}

	{#snippet filledStars()}
		<div
			class="absolute inset-y-0 left-0 overflow-hidden"
			style="width: {(displayValue / 5) * 100}%"
		>
			<div class="flex">
				{#each STARS as star}
					<span class="relative inline-block h-5 w-5 shrink-0">
						<Star class="absolute inset-0 h-5 w-5 fill-amber-500 text-amber-500" />
					</span>
				{/each}
			</div>
		</div>
	{/snippet}

	{#if readonly}
		<div role="img" aria-label={valueText(value)} title={valueText(value)}>
			<div class="relative inline-flex">
				{@render starsRow(false)}
				{@render filledStars()}
			</div>
		</div>
	{:else}
		<div
			bind:this={trackEl}
			role="slider"
			tabindex="0"
			aria-label={$_('common.rating')}
			aria-valuemin="0"
			aria-valuemax="5"
			aria-valuenow={dragging && dragValue !== null ? dragValue : (value ?? 0)}
			aria-valuetext={valueText(dragging ? dragValue : value)}
			class="relative inline-flex cursor-pointer touch-none select-none rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
			title={$_('common.clickToRate')}
			onpointerdown={onPointerDown}
			onpointermove={onPointerMove}
			onpointerup={onPointerUp}
			onpointercancel={onPointerCancel}
			onlostpointercapture={onLostPointerCapture}
			onkeydown={onKeyDown}
		>
			{@render starsRow(false)}
			{@render filledStars()}
			{#if dragging && dragValue !== null}
				<span
					class="badge badge-primary badge-sm absolute -top-6 left-1/2 -translate-x-1/2 tabular-nums"
					>{formatRating(dragValue)}</span
				>
			{/if}
		</div>
		{#if value !== null}
			<button
				type="button"
				class="btn btn-ghost btn-circle btn-xs min-h-8 min-w-8"
				aria-label={$_('common.clearRating')}
				title={$_('common.clearRating')}
				onclick={() => commit(null)}
			>
				<X class="h-4 w-4" />
			</button>
		{/if}
	{/if}
</div>
