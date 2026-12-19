<script lang="ts">
	import type { Book } from '#lib/types.js';

	let {
		book = null,
		open = false,
		onEdit
	}: {
		book?: Book | null;
		open?: boolean;
		onEdit?: (book: Book) => void;
	} = $props();
</script>

{#if open}
	<div data-testid="book-detail-dialog">
		{book?.title ?? ''} ({book?.reading_status ?? ''})
		{#if book && onEdit}
			<button type="button" data-testid="open-drawer" onclick={() => onEdit(book)}>Edit</button>
		{/if}
	</div>
{/if}
