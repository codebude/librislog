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
		compact = false,
		onMarkRead,
		onMarkCurrentlyReading,
		quickActionPending = false
	}: {
		book: Book;
		onClick: (book: Book) => void;
		currentPage?: number;
		compact?: boolean;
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

<div class="relative w-full">
	<button
		type="button"
		class="card bg-base-100 rounded-2xl {compact ? 'shadow-sm' : 'shadow-sm hover:shadow-md'} transition-shadow duration-300 cursor-pointer w-full text-left"
		onclick={() => onClick(book)}
	>
	<figure class="aspect-[2/3] bg-base-200 overflow-hidden {compact ? 'm-2 mb-0 rounded-lg' : 'm-4 mb-0 rounded-xl'} relative">
		{#if book.cover_url}
			<img
				src={book.cover_url}
				alt={$_('book.coverOf', { values: { title: book.title } })}
				class="w-full h-full object-cover"
			/>
		{:else}
			<div class="w-full h-full flex items-center justify-center text-base-content/30">
				<svg xmlns="http://www.w3.org/2000/svg" class="w-12 h-12" fill="none" viewBox="0 0 24 24" stroke="currentColor">
					<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
				</svg>
			</div>
		{/if}
		{#if book.acquisition_status === 'to_acquire'}
			<div
				class="absolute z-10 rounded-full bg-primary text-primary-content shadow-sm {compact ? 'top-1 right-1 p-1' : 'top-2 right-2 p-1.5'}"
				aria-label={$_('acquisition.to_acquire')}
				title={$_('acquisition.to_acquire')}
			>
				<ShoppingCart class={compact ? 'w-3.5 h-3.5' : 'w-5 h-5'} />
			</div>
		{/if}
	</figure>
	<div class="card-body {compact ? 'p-3 gap-1' : 'p-5 gap-2'} overflow-hidden">
		<h2 class="card-title {compact ? 'text-xs' : 'text-sm'} leading-tight line-clamp-2">{book.title}</h2>
		{#if book.author}
			<p class="text-xs text-base-content/50 truncate">{formatAuthors(book.authors, book.author)}</p>
		{/if}
		{#if book.reading_status === 'want_to_read' && book.acquisition_status === 'to_acquire'}
			<span class="inline-flex items-center gap-1 text-xs text-base-content/50" aria-label={$_('acquisition.to_acquire')}>
				<ShoppingCart class="w-3.5 h-3.5" /> {$_('acquisition.to_acquire')}
			</span>
		{/if}

		{#if progressPercent > 0}
			<div class="{compact ? 'mt-1' : 'mt-2'}">
				{#if !compact}
					<div class="flex items-center justify-between mb-1.5">
						<span class="text-[11px] font-medium text-primary">
							{progressPercent}%
						</span>
						<span class="text-[10px] text-base-content/40">
							{currentPage} / {book.page_count}
						</span>
					</div>
				{/if}
				<div class="w-full {compact ? 'h-1.5' : 'h-2.5'} bg-primary/10 rounded-full overflow-hidden">
					<div
						class="h-full bg-primary rounded-full transition-all duration-500"
						style="width: {progressPercent}%"
					></div>
				</div>
			</div>
		{/if}

		<div class="flex flex-wrap items-center gap-2 {compact ? 'mt-0.5' : 'mt-1'} min-w-0">
			<div class="shrink-0">
				<StarRating value={book.rating} readonly />
			</div>
			<span class="badge {compact ? 'badge-xs' : 'badge-sm'} badge-ghost {STATUS_BADGE[book.reading_status]} shrink-0 max-w-full overflow-hidden text-ellipsis whitespace-nowrap">
				{$_(STATUS_LABEL_KEYS[book.reading_status])}
			</span>
			{#if (book.read_count ?? 0) >= 2}
				<span class="tooltip tooltip-bottom" data-tip={$_('book.readCount', { values: { count: book.read_count } })}>
					<span class="badge {compact ? 'badge-xs' : 'badge-sm'} badge-outline badge-primary shrink-0">×{book.read_count}</span>
				</span>
			{/if}
		</div>
	</div>
	</button>
	{#if onMarkRead && (book.reading_status === 'want_to_read' || book.reading_status === 'currently_reading')}
		<div class="absolute top-2 left-2 z-30">
			<BookCardMenu
				{book}
				pending={quickActionPending}
				{onMarkRead}
				{onMarkCurrentlyReading}
			/>
		</div>
	{/if}
</div>
