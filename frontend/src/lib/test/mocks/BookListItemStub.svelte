<script lang="ts">
	import type { Book } from '#lib/types.js';

	let {
		book,
		onClick,
		currentPage = 0,
		onMarkRead,
		onMarkCurrentlyReading,
		quickActionPending = false
	}: {
		book: Book;
		onClick: (book: Book) => void;
		currentPage?: number;
		onMarkRead?: (book: Book) => void;
		onMarkCurrentlyReading?: (book: Book) => void;
		quickActionPending?: boolean;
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
			disabled={quickActionPending}
			onclick={() => onMarkRead(book)}
		>
			Mark as read
		</button>
	{/if}
	<!-- Mirrors BookListItem.svelte: the menu (and with it the quick-mark-reading
		entry) only mounts when onMarkRead is present, so a caller passing only
		onMarkCurrentlyReading renders no quick action here either. -->
	{#if onMarkRead && onMarkCurrentlyReading && book.reading_status === 'want_to_read'}
		<button
			type="button"
			data-testid={`quick-mark-reading-${book.id}`}
			disabled={quickActionPending}
			onclick={() => onMarkCurrentlyReading(book)}
		>
			Mark as currently reading
		</button>
	{/if}
</div>
