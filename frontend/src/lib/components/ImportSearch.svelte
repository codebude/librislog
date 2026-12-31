<script lang="ts">
	import type { AcquisitionStatus, BasketItem, Book, BookImportCandidate, BookImportCandidateGroup, Medium, ReadingStatus, SearchStage } from '#lib/types.js';
	import { onDestroy, onMount } from 'svelte';
	import { api } from '#lib/api.js';
	import { localizeError } from '#lib/errors.js';
	import { ACQUISITION_OPTIONS, MEDIUM_OPTIONS } from '#lib/constants.js';
	import { _ } from '#lib/i18n/index.js';
	import { toasts } from '#lib/toasts.js';
	import { ScanBarcode, TriangleAlert } from '@lucide/svelte';
	import { formatAuthors } from '#lib/utils/authors.js';
	import { isSecureContext, SECURE_CONTEXT_DOCS_URL } from '#lib/utils/secureContext.js';
	import {
		basketCandidateKey,
		canonicalIsbn,
		groupCandidates,
		titleAuthorKey
	} from '#lib/utils/importSearch.js';

	let {
		defaultStatus = 'want_to_read',
		basket = [],
		onAddToBasket,
		onImport,
		onOpenScanner,
		scannedIsbn = null,
		onScannedHandled,
		showMetadataControls = true,
		// The '' default is ImportSearch's standalone contract: mounted on
		// its own, its possession select starts empty and the checks below
		// force a choice before Import or Add-to-Basket (pinned by
		// ImportSearch.test.ts). In the app the only production mounter is
		// AddBookModal, which always supplies a real value and owns the
		// non-empty invariant, so this prop's '' union stays for standalone
		// use and must not be narrowed.
		acquisitionStatus = $bindable<AcquisitionStatus | ''>(''),
		medium = $bindable<Medium | ''>(''),
		focusOnMount = false
	}: {
		defaultStatus?: ReadingStatus;
		basket?: BasketItem[];
		onAddToBasket?: (item: BasketItem) => void;
		onImport?: (book: Book) => void;
		onOpenScanner?: () => void;
		scannedIsbn?: string | null;
		onScannedHandled?: () => void;
		showMetadataControls?: boolean;
		acquisitionStatus?: AcquisitionStatus | '';
		medium?: Medium | '';
		focusOnMount?: boolean;
	} = $props();

	let query = $state('');
	let searchInput = $state<HTMLInputElement | null>(null);
	let searchType = $state<'title' | 'isbn'>('title');
	let results = $state<BookImportCandidate[]>([]);
	let stages = $state<SearchStage[]>([]);
	let searching = $state(false);
	let supplementingGoogle = $state(false);
	let googleSupplementSearched = $state(false);
	let supplementAddedCount = $state<number | null>(null);
	let importing = $state<string | null>(null);
	let cameraSupported = $state(false);
	let secureContext = $state(false);
	let lastHandledScannedIsbn = $state<string | null>(null);
	let importedIsbns = $state<Set<string>>(new Set());
	let importedTitleAuthors = $state<Set<string>>(new Set());
	// Guard for overlapping refreshes: api.books.list has no abort signal, so a
	// completion applies its sets only while its generation is still current.
	let importedLookupsGeneration = 0;
	// Set only by a successful api.books.list load: an import adds one book and
	// says nothing about the rest of the library.
	let lookupsEverLoaded = false;
	// Notice shown only while nothing has ever loaded in this instance, the one
	// failure state that could read as a clean library.
	let lookupsUnavailable = $state(false);
	let searchAbortController: AbortController | null = null;
	let expandedGroups = $state<Record<string, boolean>>({});
	let selectedVariantByGroup = $state<Record<string, number>>({});
	let groups = $derived(groupCandidates(results));

	onMount(async () => {
		if (focusOnMount) searchInput?.focus();
		secureContext = isSecureContext();
		cameraSupported =
			typeof navigator !== 'undefined' &&
			secureContext &&
			!!navigator.mediaDevices &&
			typeof navigator.mediaDevices.getUserMedia === 'function';
		await refreshImportedLookups();
	});

	$effect(() => {
		if (!scannedIsbn || scannedIsbn === lastHandledScannedIsbn) return;
		lastHandledScannedIsbn = scannedIsbn;
		searchType = 'isbn';
		query = scannedIsbn;
		toasts.add($_('import.scannedIsbn', { values: { isbn: scannedIsbn } }), 'success');
		void search();
		onScannedHandled?.();
	});

	// Abort any pending search when the component unmounts (modal close, tab switch).
	onDestroy(() => {
		searchAbortController?.abort();
	});

	const SOURCE_LABEL_KEY: Record<string, string> = {
		open_library: 'import.sourceNameOpenLibrary',
		hardcover: 'import.sourceNameHardcover',
		google_books: 'import.sourceNameGoogleBooks',
		bnf: 'import.sourceNameBnf',
		inventaire: 'import.sourceNameInventaire',
		library_of_congress: 'import.sourceNameLibraryOfCongress',
		dnb: 'import.sourceNameDnb'
	};

	function sourceLabel(stage: string): string {
		const key = SOURCE_LABEL_KEY[stage];
		return key ? $_(key) : stage;
	}

	function stageLabel(s: SearchStage): string {
		if (s.stage === 'error') return $_('import.sourceError', { values: { message: s.message } });
		if (s.stage === 'complete') return '';
		const source = sourceLabel(s.stage);
		if (s.status === 'searching') return $_('import.sourceSearching', { values: { source } });
		if (s.status === 'skipped') {
			// The backend reports why a source was skipped; surface the concrete reason.
			if (s.reason === 'title_search_unsupported') return $_('import.sourceTitleSearchUnsupported', { values: { source } });
			if (s.stage === 'hardcover') return $_('import.sourceHardcoverSkipped');
			return $_('import.sourceSkipped', { values: { source } });
		}
		if ('reason' in s) {
			if (s.reason === 'rate_limited') return $_('import.sourceRateLimited', { values: { source } });
			if (s.reason === 'unreachable') return $_('import.sourceUnreachable', { values: { source } });
			if (s.reason === 'unexpected_response') return $_('import.sourceUnexpectedResponse', { values: { source } });
			return $_('import.sourceBackendError', { values: { source } });
		}
		return $_('import.resultCount', { values: { source, count: s.count } });
	}

	function stageIcon(s: SearchStage): string {
		if (s.stage === 'error') return '✗';
		if (s.stage === 'complete') return '';
		if (s.status === 'searching') return '◌';
		if (s.status === 'skipped') return '—';
		if ('reason' in s) return '!';
		return '✓';
	}

	function stageClass(s: SearchStage): string {
		if (s.stage === 'error') return 'text-error';
		if (s.stage === 'complete') return 'text-base-content/70';
		if (s.status === 'skipped') return 'text-base-content/40';
		if (s.status === 'searching') return 'text-base-content/60 animate-pulse';
		if ('reason' in s) return 'text-warning';
		return 'text-base-content/70';
	}

	function updateImportedLookups(books: Book[]) {
		const isbnSet = new Set<string>();
		const titleAuthorSet = new Set<string>();
		for (const book of books) {
			const isbn = book.isbn ? canonicalIsbn(book.isbn) : '';
			if (isbn) isbnSet.add(isbn);
			if (book.authors?.length) titleAuthorSet.add(titleAuthorKey(book.title, book.authors));
		}
		importedIsbns = isbnSet;
		importedTitleAuthors = titleAuthorSet;
	}

	async function refreshImportedLookups() {
		const generation = ++importedLookupsGeneration;
		try {
			const response = await api.books.list();
			if (generation !== importedLookupsGeneration) return; // superseded
			updateImportedLookups(response.books);
			lookupsEverLoaded = true;
			lookupsUnavailable = false;
		} catch {
			if (generation !== importedLookupsGeneration) return; // superseded
			// Keep the last known sets so badges never flicker off; the next
			// search retries. Only a component that never loaded anything warns.
			lookupsUnavailable = !lookupsEverLoaded;
		}
	}

	function markAsImported(book: Book) {
		const nextIsbns = new Set(importedIsbns);
		const nextTitleAuthors = new Set(importedTitleAuthors);
		const isbn = book.isbn ? canonicalIsbn(book.isbn) : '';
		if (isbn) nextIsbns.add(isbn);
		if (book.authors?.length) nextTitleAuthors.add(titleAuthorKey(book.title, book.authors));
		importedIsbns = nextIsbns;
		importedTitleAuthors = nextTitleAuthors;
	}

	// Issue #154: three-state duplicate verdict. Only a canonical ISBN match
	// hard-blocks: an exact-string ISBN match is what the backend refuses with
	// a 409, and the UI additionally hard-blocks canonical matches whose ISBN-10
	// and ISBN-13 forms differ, which is stricter than the server's plain-text
	// duplicate check. A bare title-and-author match stays an advisory warning
	// with enabled buttons, the rule .plan/14 specified.
	// The verdict is one value per group and applies to every edition row: an
	// edition group is one book, so its editions cannot disagree about whether
	// it is already owned. candidateVerdict is only the per-candidate building
	// block that feeds groupVerdict.
	type DuplicateVerdict = 'imported' | 'possible' | 'clear';

	function candidateVerdict(candidate: BookImportCandidate): DuplicateVerdict {
		const isbn = candidate.isbn ? canonicalIsbn(candidate.isbn) : '';
		if (isbn && importedIsbns.has(isbn)) return 'imported';
		if (candidate.authors?.length && importedTitleAuthors.has(titleAuthorKey(candidate.title, candidate.authors))) {
			return 'possible';
		}
		return 'clear';
	}

	function groupVerdict(group: BookImportCandidateGroup): DuplicateVerdict {
		const verdicts = group.variants.map((v: BookImportCandidate) => candidateVerdict(v));
		if (verdicts.includes('imported')) return 'imported';
		if (verdicts.includes('possible')) return 'possible';
		return 'clear';
	}

	function selectedIndex(group: BookImportCandidateGroup): number {
		const idx = selectedVariantByGroup[group.key];
		if (idx !== undefined && idx >= 0 && idx < group.variants.length) return idx;
		const withCoverIdx = group.variants.findIndex((v: BookImportCandidate) => v.cover_url);
		return withCoverIdx >= 0 ? withCoverIdx : 0;
	}

	function selectedCandidate(group: BookImportCandidateGroup): BookImportCandidate {
		return group.variants[selectedIndex(group)];
	}

	function resetGroupState() {
		expandedGroups = {};
		selectedVariantByGroup = {};
	}

	function startSearch(): AbortController {
		searchAbortController?.abort();
		const controller = new AbortController();
		searchAbortController = controller;
		return controller;
	}

	function cancelSearch() {
		searchAbortController?.abort();
	}

	async function runSearch(mode: 'auto' | 'google_only', mergeResults: boolean, signal?: AbortSignal) {
		try {
			for await (const event of api.import.searchStream(query.trim(), searchType, mode, signal)) {
				if (event.stage === 'complete') {
					results = mergeResults ? [...results, ...event.results] : event.results;
				} else {
					stages = stages.filter((s) => s.stage !== event.stage);
					stages = [...stages, event];
				}
			}
		} catch (e: unknown) {
			if (e instanceof Error && e.name === 'AbortError') {
				return;
			}
			toasts.add(e instanceof Error ? e.message : $_('import.searchFailed'), 'error');
		}
	}

	async function search() {
		if (!query.trim() || searching) return;
		const controller = startSearch();
		searching = true;
		supplementingGoogle = false;
		googleSupplementSearched = false;
		supplementAddedCount = null;
		results = [];
		stages = [];
		resetGroupState();
		// Pick up books added by another client, tab or device since the dialog
		// opened. Fired unawaited beside the search stream: results are never
		// delayed by the lookup, and overlapping runs self-order by generation.
		void refreshImportedLookups();
		try {
			await runSearch('auto', false, controller.signal);
		} finally {
			if (controller.signal.aborted) {
				// Explicit cancel: discard partial results so a corrected query starts fresh.
				results = [];
				stages = [];
				resetGroupState();
			}
			if (searchAbortController === controller) searchAbortController = null;
			searching = false;
		}
	}

	async function searchGoogleToo() {
		if (!query.trim() || searching || supplementingGoogle || googleSupplementSearched) return;
		const controller = startSearch();
		supplementingGoogle = true;
		const beforeCount = results.length;
		try {
			await runSearch('google_only', true, controller.signal);
		} finally {
			if (controller.signal.aborted) {
				supplementAddedCount = null;
				googleSupplementSearched = false;
			} else {
				supplementAddedCount = Math.max(0, results.length - beforeCount);
				googleSupplementSearched = true;
			}
			if (searchAbortController === controller) searchAbortController = null;
			supplementingGoogle = false;
		}
	}

	async function importBook(group: BookImportCandidateGroup, status: ReadingStatus) {
		if (!acquisitionStatus) return;
		const candidate = selectedCandidate(group);
		const key = `${group.key}:${group.variants.indexOf(candidate)}`;
		importing = key;
		try {
			const book = await api.import.importBook(candidate, status, acquisitionStatus, medium || null);
			markAsImported(book);
			onImport?.(book);
		} catch (e: unknown) {
			toasts.add(localizeError(e, $_, $_('import.importFailed')), 'error');
		} finally {
			importing = null;
		}
	}

	function isInBasket(candidate: BookImportCandidate): boolean {
		const key = basketCandidateKey(candidate);
		return basket.some((item) => basketCandidateKey(item.candidate) === key);
	}

	function addSelectedToBasket(group: BookImportCandidateGroup) {
		if (!acquisitionStatus || isInBasket(selectedCandidate(group))) return;
		const item: BasketItem = {
			id: `${basketCandidateKey(selectedCandidate(group))}:${Date.now()}`,
			candidate: selectedCandidate(group),
			readingStatus: defaultStatus,
			acquisitionStatus,
			medium: medium || null,
			// Stamp the advisory verdict at add time. The tier is advisory, so the
			// basket row keeps the warning the search list showed and never
			// re-evaluates it against a later library state.
			possiblyAlreadyImported: groupVerdict(group) === 'possible'
		};
		onAddToBasket?.(item);
	}
</script>

<div class="flex flex-col gap-3 sm:pr-4">
	<div class="flex flex-col sm:flex-row sm:items-center gap-2 grow basis-[0] min-w-[240px]">
		<input
			bind:this={searchInput}
			type="text"
			name="import-query"
			class="input input-bordered w-full sm:w-auto sm:grow sm:min-w-0"
			placeholder={searchType === 'isbn' ? $_('import.enterIsbn') : $_('import.searchByTitleOrAuthor')}
			bind:value={query}
			onkeydown={(e) => e.key === 'Enter' && !searching && !supplementingGoogle && search()}
		/>
		<div class="flex gap-2 w-full sm:w-auto">
			<select class="select select-bordered min-w-fit max-sm:flex-1" name="import-type" bind:value={searchType}>
				<option value="title">{$_('book.title')}</option>
				<option value="isbn">{$_('book.isbn')}</option>
			</select>
			<button
				class="btn btn-primary shrink-0 max-sm:flex-1"
				onclick={searching || supplementingGoogle ? cancelSearch : search}
				disabled={!query.trim() && !searching && !supplementingGoogle}
				aria-label={searching || supplementingGoogle ? $_('common.cancel') : $_('common.search')}
			>
				{searching || supplementingGoogle ? $_('common.cancel') : $_('common.search')}
			</button>
		</div>
	</div>
	{#if cameraSupported}
		<div class="flex flex-col items-center sm:flex-row sm:items-center gap-3">
			<div class="flex items-center gap-2 text-sm text-base-content/50 select-none">
				<div class="h-px w-8 bg-base-300 sm:hidden"></div>
				<span>{$_('import.or')}</span>
				<div class="h-px w-8 bg-base-300 sm:hidden"></div>
			</div>
			<button
				class="btn btn-outline"
				onclick={() => onOpenScanner?.()}
				disabled={searching}
				title={$_('import.scanIsbn')}
				aria-label={$_('import.scanIsbn')}
			>
				<ScanBarcode class="w-4 h-4" />
				<span>{$_('import.scan')}</span>
			</button>
		</div>
	{:else if !secureContext}
		<p class="text-sm text-base-content/60">
			{$_('import.scanUnavailable')}{' '}
			<a href={SECURE_CONTEXT_DOCS_URL} target="_blank" rel="noreferrer" class="link link-primary">
				{$_('import.scanUnavailableDocsLink')}
			</a>
		</p>
	{/if}

	{#if stages.length > 0}
		<ul class="flex flex-col gap-1 text-sm">
			{#each stages as s}
				<li class="flex items-center gap-2 {stageClass(s)}">
					<span class="w-4 text-center shrink-0">{stageIcon(s)}</span>
					<span>{stageLabel(s)}</span>
				</li>
			{/each}
		</ul>
	{/if}

	{#if results.length > 0 && !googleSupplementSearched}
		<div class="flex justify-start">
			<button class="btn btn-outline btn-sm" onclick={searchGoogleToo} disabled={searching || supplementingGoogle}>
				{supplementingGoogle ? $_('import.googleSearching') : $_('import.googleToo')}
			</button>
		</div>
	{/if}

	{#if googleSupplementSearched && supplementAddedCount !== null}
		<p class="text-xs text-base-content/60">
			{$_('import.googleAdded', { values: { count: supplementAddedCount } })}
		</p>
	{/if}

	{#if showMetadataControls}
		<label class="flex flex-col gap-1 text-sm">
			<span>{$_('book.medium')}</span>
			<select class="select select-bordered select-sm" name="medium" bind:value={medium}>
				<option value="">{$_('book.selectMedium')}</option>
				{#each MEDIUM_OPTIONS as opt}
					<option value={opt.value}>{$_(opt.labelKey)}</option>
				{/each}
			</select>
		</label>

		<label class="flex flex-col gap-1 text-sm">
			<span>{$_('book.acquisitionStatus')} <span class="text-error">*</span></span>
			<select class="select select-bordered select-sm" name="acquisition_status" bind:value={acquisitionStatus}>
				<option value="" disabled>{$_('book.selectAcquisitionStatus')}</option>
				{#each ACQUISITION_OPTIONS as opt}
					<option value={opt.value}>{$_(opt.labelKey)}</option>
				{/each}
			</select>
		</label>
	{/if}

	{#if results.length === 0 && !searching && stages.length === 0}
		<p class="text-base-content/50 text-sm text-center py-4">{$_('import.noResultsYet')}</p>
	{:else if results.length === 0 && !searching && stages.length > 0}
		<p class="text-base-content/50 text-sm text-center py-2">{$_('import.noBooksFound')}</p>
	{/if}

	{#if lookupsUnavailable}
		<!-- Only shown while no duplicate lookup has ever loaded in this
		instance: otherwise the results below read as a clean library. -->
		<p class="text-warning text-xs text-center py-2 flex items-center justify-center gap-1.5">
			<TriangleAlert class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
			{$_('import.checkUnavailable')}
		</p>
	{/if}

	<ul class="flex flex-col gap-2 max-h-80 overflow-y-auto">
		{#each groups as group}
			{@const selected = selectedCandidate(group)}
			{@const verdict = groupVerdict(group)}
			{@const groupImported = verdict === 'imported'}
			{@const groupPossible = verdict === 'possible'}
			{@const importingKey = `${group.key}:${group.variants.indexOf(selected)}`}
			{@const inBasket = isInBasket(selected)}
			<li class="flex flex-col gap-2 p-2 rounded-lg border {verdict === 'imported' ? 'border-success/40 bg-success/5' : verdict === 'possible' ? 'border-warning/40 bg-warning/5' : 'border-base-200'}">
				<div class="flex gap-3 items-start">
					{#if group.coverUrl}
						<img
							src={group.coverUrl}
							alt={$_('book.cover')}
							class="w-10 rounded flex-shrink-0 object-cover"
						/>
					{:else}
						<div class="w-10 h-14 bg-base-200 rounded flex-shrink-0"></div>
					{/if}
					<div class="flex-1 min-w-0">
						<p class="font-medium text-sm line-clamp-2">{group.title}</p>
						{#if group.authors?.length}
							<p class="text-xs text-base-content/60">{formatAuthors(group.authors, group.authors[0])}</p>
						{/if}
						<div class="flex flex-wrap items-center gap-1.5 text-xs text-base-content/40">
							<span>{sourceLabel(selected.source)}</span>
							{#if selected.published_year}
								<span>·</span>
								<span>{selected.published_year}</span>
							{/if}
							{#if selected.series}
								<span>·</span>
								<span>{selected.series}</span>
							{/if}
							{#if selected.volume_number !== null && selected.volume_number !== undefined}
								<span>·</span>
								<span>{$_('book.volume')} {selected.volume_number}</span>
							{/if}
							{#if selected.language}
								<span>·</span>
								<span class="badge badge-ghost badge-xs">{selected.language}</span>
							{/if}
							{#if selected.page_count}
								<span>·</span>
								<span>{$_('book.pagesCount', { values: { count: selected.page_count } })}</span>
							{/if}
							{#if group.variants.length > 1}
								<span class="badge badge-ghost badge-xs">{$_('import.groupResultCount', { values: { count: group.variants.length } })}</span>
							{/if}
						</div>
						{#if groupImported}
							<div class="mt-1">
								<span class="badge badge-success badge-outline badge-xs h-auto">{$_('import.alreadyImported')}</span>
							</div>
						{:else if groupPossible}
							<div class="mt-1">
								<span class="badge badge-warning badge-outline badge-xs h-auto gap-1"><TriangleAlert class="w-3 h-3 shrink-0" />{$_('import.possiblyAlreadyImported')}</span>
							</div>
						{/if}
					</div>
					<div class="flex flex-col gap-1">
						<button
							class="btn btn-xs {groupImported ? 'btn-success btn-outline' : 'btn-primary'}"
							disabled={groupImported || importing === importingKey || !acquisitionStatus}
							title={groupImported ? $_('import.alreadyImported') : ''}
							onclick={() => importBook(group, defaultStatus)}
						>
							{importing === importingKey
								? $_('common.loadingEllipsis')
								: groupImported
									? $_('import.imported')
									: $_('app.add')}
						</button>
						<button
							class="btn btn-xs btn-outline"
							disabled={groupImported || inBasket || !acquisitionStatus}
							title={groupImported ? $_('import.alreadyImported') : inBasket ? $_('import.inBasket') : ''}
							onclick={() => addSelectedToBasket(group)}
						>
							{inBasket ? $_('import.inBasket') : $_('import.addToBasket')}
						</button>
						{#if group.variants.length > 1}
							<button
								class="btn btn-xs btn-ghost"
								aria-expanded={expandedGroups[group.key] ?? false}
								onclick={() => expandedGroups[group.key] = !expandedGroups[group.key]}
							>
								{expandedGroups[group.key] ? $_('import.groupCollapse') : $_('import.groupExpand')}
							</button>
						{/if}
					</div>
				</div>

				{#if expandedGroups[group.key]}
					<div class="flex flex-col gap-1 pl-4 border-l-2 border-base-200">
						<p class="text-xs font-medium text-base-content/70">{$_('import.groupChooseEdition')}</p>
						{#each group.variants as variant, idx}
							{@const isSelected = selectedIndex(group) === idx}
							<button
								class="group flex flex-wrap gap-2 items-start p-2 rounded-lg border-2 text-left cursor-pointer transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 {isSelected ? 'border-primary bg-primary/10 shadow-sm' : 'border-base-200 bg-base-100 hover:border-primary/60 hover:bg-primary/5 hover:shadow-sm'}"
								aria-pressed={isSelected}
								aria-label={`${sourceLabel(variant.source)}${isSelected ? `, ${$_('import.editionSelected')}` : ''}`}
								onclick={() => selectedVariantByGroup[group.key] = idx}
							>
								{#if variant.cover_url}
									<img
										src={variant.cover_url}
										alt={$_('book.cover')}
										class="w-8 rounded flex-shrink-0 object-cover"
									/>
								{:else}
									<div class="w-8 h-11 bg-base-200 rounded flex-shrink-0"></div>
								{/if}
								<div class="flex-1 min-w-24">
									<p class="text-xs font-medium">{sourceLabel(variant.source)}</p>
									<p class="text-xs text-base-content/60 truncate">
										{[
											variant.published_year,
											variant.language,
											variant.page_count
												? $_('book.pagesCount', { values: { count: variant.page_count } })
												: null,
											variant.isbn
									].filter(Boolean).join(' · ')}
									</p>
								</div>
								{#if isSelected}
									<span class="badge badge-primary badge-sm shrink-0">✓ {$_('import.editionSelected')}</span>
								{/if}
								{#if verdict === 'imported'}
									<span class="badge badge-success badge-outline badge-xs h-auto shrink-0">{$_('import.alreadyImported')}</span>
								{:else if verdict === 'possible'}
									<span class="badge badge-warning badge-outline badge-xs h-auto shrink-0 gap-1"><TriangleAlert class="w-3 h-3 shrink-0" />{$_('import.possiblyAlreadyImported')}</span>
								{/if}
							</button>
						{/each}
					</div>
				{/if}
			</li>
		{/each}
	</ul>
</div>
