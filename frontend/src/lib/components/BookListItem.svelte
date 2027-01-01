<script lang="ts">
	import type { Book } from '#lib/types.js';
	import { _ } from '#lib/i18n/index.js';
	import StarRating from './StarRating.svelte';
	import BookCardMenu from './BookCardMenu.svelte';
	import { ShoppingCart } from '@lucide/svelte';
	import { formatAuthors } from '#lib/utils/authors.js';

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

	const STATUS_LABEL_KEYS: Record<string, string> = {
		want_to_read: 'status.want_to_read',
		currently_reading: 'status.currently_reading',
		read: 'status.read',
		did_not_finish: 'status.did_not_finish'
	};

	const STATUS_BADGE: Record<string, string> = {
		want_to_read: 'badge-info',
		currently_reading: 'badge-warning',
		read: 'badge-success',
		did_not_finish: 'badge-error'
	};

	const progressPercent = $derived(
		book.page_count && currentPage > 0 ? Math.round((currentPage / book.page_count) * 100) : 0
	);
</script>

<div
	class="relative flex items-center gap-3 p-3 bg-base-100 rounded-xl shadow-sm hover:shadow-md transition-shadow duration-300 w-full"
>
	<button
		type="button"
		class="flex flex-1 min-w-0 items-center gap-3 cursor-pointer text-left"
		onclick={() => onClick(book)}
	>
	<div class="w-10 h-14 shrink-0 bg-base-200 rounded-lg overflow-hidden">
		{#if book.cover_url}
			<img src={book.cover_url} alt={$_('book.coverOf', { values: { title: book.title } })} class="w-full h-full object-cover" />
		{:else}
			<div class="w-full h-full flex items-center justify-center text-base-content/30">
				<svg xmlns="http://www.w3.org/2000/svg" class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
					<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
				</svg>
			</div>
		{/if}
	</div>

	<div class="flex-1 min-w-0">
		<p class="text-sm font-semibold truncate">{book.title}</p>
		{#if book.author}
			<p class="text-xs text-base-content/50 truncate">{formatAuthors(book.authors, book.author)}</p>
		{/if}
		{#if book.reading_status === 'want_to_read' && book.acquisition_status === 'to_acquire'}
			<span class="inline-flex items-center gap-1 text-xs text-base-content/50" aria-label={$_('acquisition.to_acquire')}>
				<ShoppingCart class="w-3.5 h-3.5" /> {$_('acquisition.to_acquire')}
			</span>
		{/if}
	</div>

	<div class="hidden sm:block shrink-0">
		<StarRating value={book.rating} readonly />
	</div>

	<span class="badge badge-sm badge-ghost {STATUS_BADGE[book.reading_status]} shrink-0 hidden sm:inline-flex">
		{$_(STATUS_LABEL_KEYS[book.reading_status])}
	</span>

	{#if (book.read_count ?? 0) >= 2}
		<span
			class="badge badge-sm badge-outline badge-primary shrink-0 hidden sm:inline-flex"
			title={$_('book.readCount', { values: { count: book.read_count } })}
		>×{book.read_count}</span>
	{/if}

	{#if progressPercent > 0}
		<div class="hidden sm:flex flex-col shrink-0 w-24">
			<span class="text-[10px] font-medium text-primary leading-none mb-1">{progressPercent}%</span>
			<div class="w-full h-2 bg-primary/10 rounded-full overflow-hidden">
				<div class="h-full bg-primary rounded-full transition-all duration-500" style="width: {progressPercent}%"></div>
			</div>
		</div>
	{/if}
	</button>
	{#if onMarkRead && (book.reading_status === 'want_to_read' || book.reading_status === 'currently_reading')}
		<div class="shrink-0 self-start">
			<BookCardMenu
				{book}
				pending={quickActionPending}
				{onMarkRead}
				{onMarkCurrentlyReading}
				align="end"
			/>
		</div>
	{/if}
</div>
