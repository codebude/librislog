<script lang="ts">
	import type { Book } from '#lib/types.js';

	let {
		book,
		onClick,
		currentPage = 0,
		onMarkRead,
		markReadPending = false
	}: {
		book: Book;
		onClick: (book: Book) => void;
		currentPage?: number;
		onMarkRead?: (book: Book) => void;
		markReadPending?: boolean;
	} = $props();
</script>

<div data-stub="BookListItem">
	<button type="button" onclick={() => onClick(book)}>
		{book.title} ({book.reading_status}) {currentPage}
	</button>
	{#if onMarkRead && (book.reading_status === 'want_to_read' || book.reading_status === 'currently_reading')}
		<button
			type="button"
			data-testid={`quick-mark-read-${book.id}`}
			data-overflow-trigger={book.id}
			disabled={markReadPending}
			onclick={() => onMarkRead(book)}
		>
			Mark as read
		</button>
	{/if}
</div>
