<script lang="ts">
	import type { BasketItem } from '#lib/types.js';
	import { _ } from '#lib/i18n/index.js';
	import { MEDIUM_OPTIONS } from '#lib/constants.js';
	import { X, ShoppingBasket, TriangleAlert } from '@lucide/svelte';
	import { formatAuthors } from '#lib/utils/authors.js';

	let {
		basket,
		importing,
		onRemove,
		onImport
	}: {
		basket: BasketItem[];
		importing: boolean;
		onRemove: (id: string) => void;
		onImport: () => void;
	} = $props();

	// Possession values are i18n key suffixes, so this badge builds its key by
	// hand; mediumLabel below has to go through MEDIUM_OPTIONS because medium
	// values are display strings. Do not copy that lookup here or bring back a
	// switch over the enum.
	function acquisitionLabel(status: string): string {
		return $_(`acquisition.${status}` as never) as unknown as string;
	}

	function mediumLabel(medium: string | null): string | null {
		if (!medium) return null;
		// Look the label key up in the shared medium option table; an unknown
		// value falls back to being shown as-is instead of a guessed label.
		const option = MEDIUM_OPTIONS.find((opt) => opt.value === medium);
		return option ? ($_(option.labelKey) as unknown as string) : medium;
	}
</script>

<div class="flex flex-col gap-3 sm:pr-4">
	{#if basket.length === 0}
		<div class="flex flex-col items-center gap-2 text-center py-8">
			<ShoppingBasket class="w-8 h-8 text-base-content/30" />
			<p class="text-base-content/60 text-sm">{$_('import.basketEmpty')}</p>
		</div>
	{:else}
		<ul class="flex flex-col gap-2 max-h-80 overflow-y-auto">
			{#each basket as item}
				<li class="flex gap-3 items-start p-2 rounded-lg border border-base-200">
					{#if item.candidate.cover_url}
						<img
							src={item.candidate.cover_url}
							alt={$_('book.cover')}
							class="w-10 rounded flex-shrink-0 object-cover"
						/>
					{:else}
						<div class="w-10 h-14 bg-base-200 rounded flex-shrink-0"></div>
					{/if}
					<div class="flex-1 min-w-0">
						<p class="font-medium text-sm line-clamp-2">{item.candidate.title}</p>
						{#if item.candidate.authors?.length}
							<p class="text-xs text-base-content/60">{formatAuthors(item.candidate.authors, item.candidate.author)}</p>
						{/if}
						<div class="flex flex-wrap items-center gap-1.5 text-xs text-base-content/40">
							<span>{item.candidate.source}</span>
							{#if item.candidate.published_year}
								<span>·</span>
								<span>{item.candidate.published_year}</span>
							{/if}
							<span class="badge badge-ghost badge-xs">{acquisitionLabel(item.acquisitionStatus)}</span>
							{#if item.medium}
								<span class="badge badge-ghost badge-xs">{mediumLabel(item.medium)}</span>
							{/if}
							{#if item.possiblyAlreadyImported}
								<span class="badge badge-warning badge-outline badge-xs h-auto gap-1"><TriangleAlert class="w-3 h-3 shrink-0" />{$_('import.possiblyAlreadyImported')}</span>
							{/if}
						</div>
					</div>
					<button
						class="btn btn-ghost btn-xs btn-circle shrink-0"
						aria-label={$_('import.basketRemove')}
						title={$_('import.basketRemove')}
						disabled={importing}
						onclick={() => onRemove(item.id)}
					>
						<X class="w-4 h-4" />
					</button>
				</li>
			{/each}
		</ul>
		<div class="flex items-center justify-between gap-2 pt-2">
			<span class="text-sm text-base-content/70">
				{$_('import.basketCount', { values: { count: basket.length } })}
			</span>
			<button class="btn btn-primary btn-sm" onclick={onImport} disabled={importing || basket.length === 0}>
				{importing ? $_('import.importingBasket') : $_('import.importBasket')}
			</button>
		</div>
	{/if}
</div>
