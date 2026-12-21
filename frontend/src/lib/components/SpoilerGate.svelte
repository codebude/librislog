<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Eye, EyeOff, TriangleAlert } from '@lucide/svelte';
	import { _ } from '#lib/i18n/index.js';

	/**
	 * Gate for a whole review that the author marked as containing spoilers.
	 *
	 * While the gate is closed the wrapped content is not in the DOM at all: a
	 * reader has to ask for it before any of it is drawn. The button carries
	 * `aria-expanded` and names the region it opens, and it works with a click,
	 * a tap, or Enter and Space.
	 */
	let {
		spoiler = true,
		children
	}: {
		/** Whether the wrapped content is actually spoiled. Off means pass through. */
		spoiler?: boolean;
		children?: Snippet;
	} = $props();

	let revealed = $state(false);
	// `id()` rather than a random suffix: two gates open at once must not end up
	// with the same id, and it stays stable across a re-render of this component.
	const uid = $props.id();
	const regionId = `spoiler-gate-${uid}`;

	// A review that stops being flagged must not stay hidden.
	$effect(() => {
		if (!spoiler) revealed = false;
	});
</script>

{#if !spoiler}
	<div class="min-w-0">{@render children?.()}</div>
{:else if revealed}
	<div class="min-w-0">
		<button
			type="button"
			class="btn btn-ghost btn-xs gap-1.5 text-base-content/60 mb-1"
			aria-expanded="true"
			aria-controls={regionId}
			onclick={() => (revealed = false)}
		>
			<EyeOff class="w-3.5 h-3.5" />
			{$_('book.reviewSpoilerHide')}
		</button>
		<div id={regionId}>{@render children?.()}</div>
	</div>
{:else}
	<div
		class="rounded-xl border border-warning/40 bg-warning/10 p-3 flex flex-col items-start gap-2"
	>
		<span class="badge badge-sm badge-warning gap-1.5 font-medium">
			<TriangleAlert class="w-3.5 h-3.5" />
			{$_('book.reviewSpoilerWarning')}
		</span>
		<!-- No `aria-controls` here: the region it would name is not rendered
		     until the reader asks for it, and pointing at an id that is not in
		     the page helps nobody. -->
		<button type="button" class="btn btn-sm btn-primary gap-1.5" aria-expanded="false"
			onclick={() => (revealed = true)}>
			<Eye class="w-4 h-4" />
			{$_('book.reviewSpoilerShow')}
		</button>
	</div>
{/if}
