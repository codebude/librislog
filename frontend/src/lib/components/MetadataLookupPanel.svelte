<script lang="ts">
	import type {
		BookImportCandidate,
		BookImportCandidateGroup,
		BookMetadataPatch,
		SearchStage
	} from '#lib/types.js';
	import { onDestroy, untrack } from 'svelte';
	import { api } from '#lib/api.js';
	import { _ } from '#lib/i18n/index.js';
	import { toasts } from '#lib/toasts.js';
	import { formatAuthors } from '#lib/utils/authors.js';
	import { groupCandidates } from '#lib/utils/importSearch.js';
	import { ChevronDown, ChevronRight, Sparkles } from '@lucide/svelte';

	let {
		isbn = '',
		currentPublisher = '',
		currentPublishedYear = '',
		currentPageCount = '',
		currentLanguage = '',
		currentCoverUrl = null,
		disabled = false,
		applying = $bindable(false),
		open = $bindable(false),
		onApply
	}: {
		/** ISBN currently typed in the book form. The lookup never runs without it. */
		isbn?: string;
		currentPublisher?: string;
		currentPublishedYear?: string;
		currentPageCount?: string;
		currentLanguage?: string;
		currentCoverUrl?: string | null;
		disabled?: boolean;
		/**
		 * True while Apply is still writing, which today means while the chosen
		 * cover is being imported. Bound by the drawer so its Save button cannot
		 * persist the form in the middle of an apply.
		 */
		applying?: boolean;
		/**
		 * True while the results panel is open. Bound by the drawer, which lets
		 * Escape close the panel before it closes the drawer.
		 */
		open?: boolean;
		onApply?: (patch: BookMetadataPatch) => void;
	} = $props();

	type MetadataField = 'publisher' | 'published_year' | 'page_count' | 'language' | 'cover';

	interface FieldRow {
		field: MetadataField;
		label: string;
		sourceText: string | null;
		currentText: string | null;
	}

	interface SelectableCandidate {
		key: string;
		group: BookImportCandidateGroup;
		candidate: BookImportCandidate;
	}

	let expanded = $state(true);
	let loading = $state(false);
	let applied = $state(false);
	let failed = $state(false);
	let superseded = $state(false);
	let stages = $state<SearchStage[]>([]);
	let results = $state<BookImportCandidate[]>([]);
	let selectedKey = $state<string | null>(null);
	let fieldSelection = $state<Record<MetadataField, boolean>>(emptySelection());
	let abortController: AbortController | null = null;
	let lastSearchedIsbn = '';
	// Bumped by every new search, so a stream that was replaced mid flight can
	// never write into the state or the panel of the search that superseded it.
	let searchSeq = 0;
	// Bumped by every choice change (edition or field tick), so an apply whose
	// selection changed underneath it can be recognised and dropped.
	let selectionSeq = 0;

	const groups = $derived(groupCandidates(results));

	const selectable = $derived.by<SelectableCandidate[]>(() => {
		const items: SelectableCandidate[] = [];
		for (const group of groups) {
			group.variants.forEach((candidate, index) => {
				items.push({ key: `${group.key}#${index}`, group, candidate });
			});
		}
		return items;
	});

	const selected = $derived(selectable.find((item) => item.key === selectedKey) ?? null);

	const coverAvailable = $derived(!!selected?.candidate.cover_url);

	// Only values the book form can actually hold are offered, so applying a
	// candidate can never put the form into a state the backend rejects.
	function languageCode(value: string | null | undefined): string | null {
		const trimmed = value?.trim() ?? '';
		// The backend stores uppercase ISO 639-1, so an accepted code is stored
		// the same way whether the source wrote "en", "en", or "EN".
		return /^[A-Za-z]{2}$/.test(trimmed) ? trimmed.toUpperCase() : null;
	}

	function yearValue(value: number | null): number | null {
		return value !== null && value > 0 ? value : null;
	}

	function pagesValue(value: number | null): number | null {
		return value !== null && value > 0 ? value : null;
	}

	const fieldRows = $derived.by<FieldRow[]>(() => {
		const candidate = selected?.candidate;
		if (!candidate) return [];
		const year = yearValue(candidate.published_year);
		const pages = pagesValue(candidate.page_count);
		const code = languageCode(candidate.language);
		return [
			{
				field: 'publisher',
				label: $_('book.publisher'),
				sourceText: candidate.publisher?.trim() || null,
				currentText: currentPublisher.trim() || null
			},
			{
				field: 'published_year',
				label: $_('book.year'),
				sourceText: year !== null ? String(year) : null,
				currentText: currentPublishedYear.trim() || null
			},
			{
				field: 'page_count',
				label: $_('book.pages'),
				sourceText: pages !== null ? String(pages) : null,
				currentText: positiveOrEmpty(currentPageCount)
			},
			{
				field: 'language',
				label: $_('book.language'),
				sourceText: code,
				currentText: currentLanguage.trim() || null
			}
		];
	});

	const canApply = $derived(
		!!selected &&
			!loading &&
			!applying &&
			!disabled &&
			(fieldRows.some((row) => row.sourceText !== null && fieldSelection[row.field]) ||
				(coverAvailable && fieldSelection.cover))
	);

	// A different ISBN makes every result below stale, so drop them all: applying
	// metadata that was looked up for another ISBN must not be possible.
	$effect(() => {
		const value = isbn.trim();
		if (value === lastSearchedIsbn) return;
		lastSearchedIsbn = value;
		if (untrack(() => open || loading || results.length > 0 || failed)) {
			abortSearch();
			resetResults();
		}
	});

	onDestroy(() => {
		abortSearch();
	});

	function emptySelection(): Record<MetadataField, boolean> {
		return {
			publisher: false,
			published_year: false,
			page_count: false,
			language: false,
			cover: false
		};
	}

	function positiveOrEmpty(value: string): string | null {
		const trimmed = value.trim();
		if (!trimmed || trimmed === '0') return null;
		return trimmed;
	}

	function hasCurrentValue(value: string): boolean {
		return positiveOrEmpty(value) !== null;
	}

	function abortSearch() {
		abortController?.abort();
		abortController = null;
	}

	/**
	 * Clears everything the lookup produced. The `applying` flag is deliberately
	 * not touched: an apply that is still loading its cover owns that flag, and
	 * clearing it here would let the drawer save while the import is on its way.
	 */
	function resetResults() {
		open = false;
		loading = false;
		applied = false;
		failed = false;
		superseded = false;
		stages = [];
		results = [];
		selectedKey = null;
		fieldSelection = emptySelection();
	}

	async function search() {
		const value = isbn.trim();
		if (!value || loading || disabled) return;
		abortSearch();
		const controller = new AbortController();
		abortController = controller;
		const seq = ++searchSeq;
		lastSearchedIsbn = value;
		open = true;
		expanded = true;
		loading = true;
		applied = false;
		failed = false;
		superseded = false;
		stages = [];
		results = [];
		selectedKey = null;
		fieldSelection = emptySelection();
		try {
			for await (const event of api.import.searchStream(value, 'isbn', 'auto', controller.signal)) {
				if (seq !== searchSeq) return;
				if (event.stage === 'complete') {
					results = event.results;
				} else {
					stages = [...stages.filter((s) => s.stage !== event.stage), event];
					// A top level error event ends the lookup: the sources are not
					// going to answer, so the panel must say the search failed
					// instead of offering the empty result state.
					if (event.stage === 'error') failed = true;
				}
			}
		} catch (e: unknown) {
			if (seq !== searchSeq) return;
			if (e instanceof Error && e.name === 'AbortError') {
				resetResults();
				return;
			}
			failed = true;
			toasts.add(e instanceof Error && e.message ? e.message : $_('book.metadataFailed'), 'error');
		} finally {
			if (seq === searchSeq) {
				if (abortController === controller) abortController = null;
				loading = false;
			}
		}
	}

	function cancelSearch() {
		// Cancel owns the outcome. The stream is aborted, but a stream that is
		// already inside a chunk may keep producing, so the sequence is bumped as
		// well: nothing that arrives later may write into the panel of a lookup
		// the user has just ended.
		searchSeq += 1;
		abortSearch();
		open = false;
		loading = false;
		failed = true;
	}

	function defaultSelection(candidate: BookImportCandidate): Record<MetadataField, boolean> {
		// Missing fields are offered pre-ticked, filled ones only change on an
		// explicit tick, so a lookup can never silently overwrite what is there.
		return {
			publisher: !!candidate.publisher?.trim() && !hasCurrentValue(currentPublisher),
			published_year: yearValue(candidate.published_year) !== null && !hasCurrentValue(currentPublishedYear),
			page_count: pagesValue(candidate.page_count) !== null && !hasCurrentValue(currentPageCount),
			language: languageCode(candidate.language) !== null && !hasCurrentValue(currentLanguage),
			cover: !!candidate.cover_url && !currentCoverUrl
		};
	}

	function selectEdition(key: string) {
		selectedKey = key;
		selectionSeq += 1;
		applied = false;
		superseded = false;
		const item = selectable.find((entry) => entry.key === key);
		fieldSelection = item ? defaultSelection(item.candidate) : emptySelection();
	}

	function toggleField(field: MetadataField) {
		fieldSelection = { ...fieldSelection, [field]: !fieldSelection[field] };
		selectionSeq += 1;
		applied = false;
		superseded = false;
	}

	interface ApplyToken {
		key: string;
		isbn: string;
		seq: number;
		sel: number;
	}

	/**
	 * True when the form has moved on since Apply was pressed: another edition or
	 * field tick chosen, the ISBN edited, or a newer search started.
	 */
	function staleApply(token: ApplyToken): boolean {
		return (
			token.key !== selectedKey ||
			token.isbn !== isbn.trim() ||
			token.seq !== searchSeq ||
			token.sel !== selectionSeq
		);
	}

	async function apply() {
		const item = selected;
		if (!item || applying || loading || disabled) return;
		const candidate = item.candidate;
		// Everything the import below may write is decided here, and this token is
		// what turns a superseded apply into nothing at all.
		const token: ApplyToken = {
			key: item.key,
			isbn: isbn.trim(),
			seq: searchSeq,
			sel: selectionSeq
		};
		const patch: BookMetadataPatch = {};

		if (fieldSelection.publisher && candidate.publisher?.trim()) {
			patch.publisher = candidate.publisher.trim();
		}
		const year = yearValue(candidate.published_year);
		if (fieldSelection.published_year && year !== null) {
			patch.published_year = year;
		}
		const pages = pagesValue(candidate.page_count);
		if (fieldSelection.page_count && pages !== null) {
			patch.page_count = pages;
		}
		const code = languageCode(candidate.language);
		if (fieldSelection.language && code !== null) {
			patch.language = code;
		}

		if (fieldSelection.cover && candidate.cover_url) {
			// Reuse the validated cover import so the stored cover is a local,
			// server-side copy instead of a hotlinked external URL.
			applying = true;
			let imported: string | null = null;
			try {
				imported = await api.covers.importFromUrl(candidate.cover_url);
			} catch (e: unknown) {
				toasts.add(
					e instanceof Error && e.message ? e.message : $_('book.metadataCoverImportFailed'),
					'error'
				);
				return;
			} finally {
				applying = false;
			}
			// A cover import can take seconds. If the edition, the ISBN, or the
			// search changed in that window, the imported cover belongs to an
			// edition the user no longer holds, so the whole patch is dropped
			// instead of mixing two editions into the form, and the panel says so.
			if (imported === null || staleApply(token)) {
				applied = false;
				superseded = imported !== null;
				return;
			}
			patch.cover_url = imported;
		}

		if (Object.keys(patch).length === 0) return;
		onApply?.(patch);
		applied = true;
	}

	const SOURCE_LABEL_KEY: Record<string, string> = {
		open_library: 'import.sourceNameOpenLibrary',
		hardcover: 'import.sourceNameHardcover',
		google_books: 'import.sourceNameGoogleBooks',
		bnf: 'import.sourceNameBnf',
		inventaire: 'import.sourceNameInventaire',
		library_of_congress: 'import.sourceNameLibraryOfCongress',
		dnb: 'import.sourceNameDnb'
	};

	function sourceLabel(source: string): string {
		const key = SOURCE_LABEL_KEY[source];
		return key ? $_(key) : source;
	}

	function candidateMeta(candidate: BookImportCandidate): string {
		const year = yearValue(candidate.published_year);
		const pages = pagesValue(candidate.page_count);
		return [
			sourceLabel(candidate.source),
			year !== null ? String(year) : null,
			pages !== null ? `${pages} ${$_('book.pages').toLowerCase()}` : null,
			candidate.publisher?.trim() || null,
			languageCode(candidate.language),
			candidate.isbn?.trim() || null
		]
			.filter((part): part is string => part !== null && part !== '')
			.join(' · ');
	}

	function stageText(stage: SearchStage): string {
		if (stage.stage === 'error') return $_('import.sourceError', { values: { message: stage.message } });
		if (stage.stage === 'complete') return '';
		const source = sourceLabel(stage.stage);
		if (stage.status === 'searching') return $_('import.sourceSearching', { values: { source } });
		if (stage.status === 'skipped') {
			if (stage.reason === 'title_search_unsupported') {
				return $_('import.sourceTitleSearchUnsupported', { values: { source } });
			}
			if (stage.stage === 'hardcover') return $_('import.sourceHardcoverSkipped');
			return $_('import.sourceSkipped', { values: { source } });
		}
		if ('reason' in stage) return $_('import.sourceBackendError', { values: { source } });
		return $_('import.resultCount', {
			values: { source, count: stage.count, suffix: stage.count === 1 ? '' : 's' }
		});
	}

	function stageClass(stage: SearchStage): string {
		if (stage.stage === 'error') return 'text-error';
		if (stage.stage === 'complete') return 'text-base-content/60';
		if (stage.status === 'skipped') return 'text-base-content/40';
		if (stage.status === 'searching') return 'text-base-content/60 animate-pulse';
		if ('reason' in stage) return 'text-warning';
		return 'text-base-content/60';
	}
</script>

<div class="flex flex-col gap-1">
	<button
		type="button"
		class="btn btn-outline btn-sm w-full justify-center gap-2"
		disabled={!isbn.trim() || disabled || loading || applying}
		onclick={() => void search()}
		aria-expanded={open && expanded}
		aria-controls={open ? 'book-metadata-panel' : undefined}
	>
		<Sparkles class="w-4 h-4" />
		{$_('book.findMissingMetadata')}
	</button>

	{#if open}
		<section
			id="book-metadata-panel"
			class="flex flex-col rounded-lg border border-base-300 bg-base-100"
			aria-label={$_('book.metadataSuggested')}
		>
			<button
				type="button"
				class="flex w-full items-center justify-between gap-2 p-2 text-sm font-semibold"
				aria-expanded={expanded}
				aria-controls="book-metadata-panel-body"
				onclick={() => (expanded = !expanded)}
			>
				<span>{$_('book.metadataSuggested')}</span>
				{#if expanded}
					<ChevronDown class="w-4 h-4 shrink-0" />
				{:else}
					<ChevronRight class="w-4 h-4 shrink-0" />
				{/if}
			</button>

			{#if expanded}
				<div id="book-metadata-panel-body" class="flex flex-col gap-3 p-3 pt-0">
					<p class="text-xs text-base-content/60">{$_('book.findMissingMetadataHint')}</p>

					<div class="flex flex-wrap items-center gap-2 text-sm">
						<p id="book-metadata-search-status" role="status" aria-live="polite">
							{#if loading}
								<span class="flex items-center gap-2">
									<span class="loading loading-spinner loading-sm" aria-hidden="true"></span>
									<span>{$_('book.metadataSearching')}</span>
								</span>
							{:else if failed}
								<span class="text-error">{$_('book.metadataFailed')}</span>
							{:else if results.length === 0}
								<span>{$_('book.metadataNoResults')}</span>
							{/if}
						</p>
						{#if loading}
							<button type="button" class="btn btn-ghost btn-xs" onclick={cancelSearch}>
								{$_('common.cancel')}
							</button>
						{/if}
					</div>

					{#if stages.length > 0}
						<ul class="flex flex-col gap-1 text-xs">
							{#each stages as stage (stage.stage)}
								<li class={stageClass(stage)}>{stageText(stage)}</li>
							{/each}
						</ul>
					{/if}

					{#if selectable.length > 0}
						<fieldset class="flex flex-col gap-1">
							<legend class="text-xs font-medium text-base-content/70">
								{$_('book.metadataChooseEdition')}
							</legend>
							{#each selectable as item (item.key)}
								<label
									class="flex cursor-pointer items-start gap-2 rounded-lg border-2 p-2 {item.key === selectedKey
										? 'border-primary bg-primary/10'
										: 'border-base-200'}"
								>
									<input
										type="radio"
										name="metadata-candidate"
										class="radio radio-sm mt-0.5 shrink-0"
										checked={item.key === selectedKey}
										disabled={disabled}
										onchange={() => selectEdition(item.key)}
									/>
									{#if item.candidate.cover_url}
										<img
											src={item.candidate.cover_url}
											alt=""
											loading="lazy"
											referrerpolicy="no-referrer"
											class="w-8 shrink-0 rounded object-cover"
										/>
									{:else}
										<div class="h-11 w-8 shrink-0 rounded bg-base-200"></div>
									{/if}
									<span class="flex min-w-0 flex-col">
										<span class="text-sm font-medium break-words">{item.candidate.title}</span>
										{#if item.candidate.authors?.length}
											<span class="text-xs text-base-content/60">
												{formatAuthors(item.candidate.authors, item.candidate.authors[0])}
											</span>
										{/if}
										<span class="text-xs break-words text-base-content/50">
											{candidateMeta(item.candidate)}
										</span>
									</span>
								</label>
							{/each}
						</fieldset>
					{/if}

					{#if selected}
						<fieldset class="flex flex-col gap-2">
							<legend class="text-xs font-medium text-base-content/70">
								{$_('book.metadataFieldsHint')}
							</legend>
							{#each fieldRows as row (row.field)}
								{@const available = row.sourceText !== null}
								<label class="flex items-start gap-2 text-sm {available ? '' : 'opacity-50'}">
									<input
										type="checkbox"
										class="checkbox checkbox-sm mt-0.5 shrink-0"
										checked={fieldSelection[row.field]}
										disabled={!available || disabled}
										onchange={() => toggleField(row.field)}
									/>
									<span class="flex min-w-0 flex-col gap-0.5">
										<span class="font-medium">{row.label}</span>
										{#if available}
											<span class="text-xs text-base-content/60">
												{$_('book.metadataFrom', { values: { value: row.sourceText ?? '' } })}
											</span>
										{:else}
											<span class="text-xs text-base-content/40">
												{$_('book.metadataNoSourceValue')}
											</span>
										{/if}
										{#if row.currentText}
											<span class="text-xs text-base-content/60">
												{$_('book.metadataCurrent', { values: { value: row.currentText } })}
											</span>
											<span class="text-xs text-warning">{$_('book.metadataReplaceNote')}</span>
										{/if}
									</span>
								</label>
							{/each}

							<label class="flex items-start gap-2 text-sm {coverAvailable ? '' : 'opacity-50'}">
								<input
									type="checkbox"
									class="checkbox checkbox-sm mt-0.5 shrink-0"
									checked={fieldSelection.cover}
									disabled={!coverAvailable || disabled}
									onchange={() => toggleField('cover')}
								/>
								<span class="flex min-w-0 flex-col gap-0.5">
									<span class="font-medium">{$_('book.cover')}</span>
									{#if coverAvailable}
										<span class="text-xs text-base-content/60">
											{$_('book.metadataCoverFrom', {
												values: { source: sourceLabel(selected.candidate.source) }
											})}
										</span>
									{:else}
										<span class="text-xs text-base-content/40">
											{$_('book.metadataNoSourceValue')}
										</span>
									{/if}
									{#if currentCoverUrl}
										<span class="text-xs text-base-content/60">
											{$_('book.metadataCoverCurrent')}
										</span>
										<span class="text-xs text-warning">{$_('book.metadataReplaceNote')}</span>
									{/if}
								</span>
							</label>
						</fieldset>

						<!-- The apply feedback sits beside the button that caused it, so on a
						     phone it is on screen where the user has just tapped. -->
						<div class="flex flex-col gap-2">
							<p id="book-metadata-apply-status" class="flex flex-wrap items-center gap-2 text-xs" role="status" aria-live="polite">
								{#if applying}
									<span class="flex items-center gap-2">
										<span class="loading loading-spinner loading-sm" aria-hidden="true"></span>
										<span>{$_('book.metadataImportingCover')}</span>
									</span>
								{:else if applied}
									<span class="text-success">{$_('book.metadataApplied')}</span>
								{:else if superseded}
									<span class="text-warning">{$_('book.metadataSuperseded')}</span>
								{/if}
							</p>
							<button
								type="button"
								class="btn btn-primary btn-sm w-full justify-center"
								disabled={!canApply}
								onclick={() => void apply()}
							>
								{$_('book.metadataApply')}
							</button>
						</div>
					{:else}
						<p class="text-xs text-base-content/50">{$_('book.metadataSelectEditionHint')}</p>
					{/if}
				</div>
			{/if}
		</section>
	{/if}
</div>
