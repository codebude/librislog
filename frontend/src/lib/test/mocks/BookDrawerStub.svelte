<script lang="ts">
	import type { Book } from '#lib/types.js';

	let {
		book = null,
		open = false
	}: {
		book?: Book | null;
		open?: boolean;
	} = $props();
</script>

{#if open}
	<div data-testid="book-drawer">{book?.title ?? ''} ({book?.reading_status ?? ''})</div>
{/if}
