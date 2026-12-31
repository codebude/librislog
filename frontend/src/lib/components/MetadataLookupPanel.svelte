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
	import {
		authorsChange,
		candidateAuthors,
		hasText,
		languageChange,
		languageCode,
		normalizeAuthorList,
		normalizeWhitespace,
		nonNegativeInt,
		nonNegativeIntFromText,
		numberChange,
		positiveInt,
		positiveIntFromText,
		textChange,
		volumeChange
	} from '#lib/utils/metadataDiff.js';
	import { ChevronDown, ChevronRight, Sparkles } from '@lucide/svelte';

	let {
		isbn = '',
		currentTitle = '',
		currentSubtitle = '',
		currentAuthors = [],
		currentBlurb = '',
		currentPublisher = '',
		currentPublishedYear = '',
		currentSeries = '',
		currentVolumeNumber = '',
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
		currentTitle?: string;
		currentSubtitle?: string;
		/** The author list currently in the book form, used for the set comparison. */
		currentAuthors?: string[];
		currentBlurb?: string;
		currentPublisher?: string;
		currentPublishedYear?: string | number;
		/** Series name currently in the book form. */
		currentSeries?: string;
		/** Volume number currently in the form, kept as text like the year. */
		currentVolumeNumber?: string | number;
		currentPageCount?: string | number;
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

	type MetadataField =
		| 'title'
		| 'subtitle'
		| 'authors'
		| 'publisher'
		| 'published_year'
		| 'series'
		| 'volume_number'
		| 'page_count'
		| 'language'
		| 'blurb'
		| 'cover';

	interface FieldRow {
		field: MetadataField;
		label: string;
		/** The value the edition offers. A row exists only when it is usable. */
		sourceText: string;
		currentText: string | null;
		/** True for values that can be whole paragraphs, previewed clamped. */
		multiline?: boolean;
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
	// A tick is either an explicit user choice (true/false) or absent, which
	// means "follow the default". The default is recomputed against the live
	// `current*` props, so a field the user fills in by hand un-ticks itself,
	// while an explicit tick survives those edits.
	let fieldOverrides = $state<Partial<Record<MetadataField, boolean>>>({});
	// Editions that would offer nothing collapse into a disclosure below the
	// main list; the section starts folded for every new search.
	let exhaustedExpanded = $state(false);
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

	const coverAvailable = $derived(!!selected?.candidate.cover_url?.trim());

	/**
	 * True when an edition would produce at least one field row against the
	 * current form values, or reports a cover the book does not already hold.
	 * The same rules `fieldRows` applies, evaluated per variant. Live props
	 * included: an edition moves between the offering list and the collapsed
	 * exhausted section as the user edits the form or applies fields, exactly
	 * like the rows do.
	 */
	function editionOffers(candidate: BookImportCandidate): boolean {
		if (candidate.cover_url?.trim() && !currentCoverUrl) return true;
		return (
			textChange(candidate.title, currentTitle) ||
			textChange(candidate.subtitle, currentSubtitle) ||
			authorsChange(candidateAuthors(candidate), currentAuthors) ||
			textChange(candidate.publisher, currentPublisher) ||
			numberChange(candidate.published_year, currentPublishedYear) ||
			textChange(candidate.series, currentSeries) ||
			volumeChange(candidate.volume_number, currentVolumeNumber) ||
			numberChange(candidate.page_count, currentPageCount) ||
			languageChange(candidate.language, currentLanguage) ||
			textChange(candidate.blurb, currentBlurb)
		);
	}

	// The chosen edition never moves into the collapsed section while it is
	// selected: after an apply it is usually exhausted, and pulling the radio
	// and its field list out from under the user mid-work is worse than
	// showing a spent row. It is therefore excluded from the exhausted count.
	const offeringSelectable = $derived(
		selectable.filter((item) => item.key === selectedKey || editionOffers(item.candidate))
	);
	const exhaustedSelectable = $derived(
		selectable.filter((item) => item.key !== selectedKey && !editionOffers(item.candidate))
	);

	// Only values the book form can actually hold are offered, and only when
	// the chosen edition reports a value that differs from the book's own. A
	// field the edition lacks, or one whose value is already identical, is not
	// listed at all, so applying a candidate can never blank a field and the
	// user never sees a checkbox that would change nothing. The comparison
	// rules live in `lib/utils/metadataDiff.ts`.
	const fieldRows = $derived.by<FieldRow[]>(() => {
		const candidate = selected?.candidate;
		if (!candidate) return [];
		const rows: FieldRow[] = [];

		if (textChange(candidate.title, currentTitle)) {
			rows.push({
				field: 'title',
				label: $_('book.title'),
				sourceText: normalizeWhitespace(candidate.title),
				currentText: normalizeWhitespace(currentTitle) || null
			});
		}
		if (textChange(candidate.subtitle, currentSubtitle)) {
			rows.push({
				field: 'subtitle',
				label: $_('book.subtitle'),
				sourceText: normalizeWhitespace(candidate.subtitle),
				currentText: normalizeWhitespace(currentSubtitle) || null
			});
		}
		const candidateAuthorList = candidateAuthors(candidate);
		if (authorsChange(candidateAuthorList, currentAuthors)) {
			const currentList = normalizeAuthorList(currentAuthors);
			rows.push({
				field: 'authors',
				label: $_('book.authorsLabel'),
				sourceText: formatAuthors(candidateAuthorList),
				currentText: currentList.length > 0 ? formatAuthors(currentList) : null
			});
		}
		if (textChange(candidate.publisher, currentPublisher)) {
			rows.push({
				field: 'publisher',
				label: $_('book.publisher'),
				sourceText: normalizeWhitespace(candidate.publisher),
				currentText: normalizeWhitespace(currentPublisher) || null
			});
		}
		if (numberChange(candidate.published_year, currentPublishedYear)) {
			const year = positiveInt(candidate.published_year);
			const currentYear = positiveIntFromText(currentPublishedYear);
			rows.push({
				field: 'published_year',
				label: $_('book.year'),
				sourceText: String(year),
				currentText: currentYear !== null ? String(currentYear) : null
			});
		}
		// Plan 93 D24: these two rows sit between the year and the page count,
		// the relative order of the edit drawer's metadata grid.
		if (textChange(candidate.series, currentSeries)) {
			rows.push({
				field: 'series',
				label: $_('book.series'),
				sourceText: normalizeWhitespace(candidate.series),
				currentText: normalizeWhitespace(currentSeries) || null
			});
		}
		if (volumeChange(candidate.volume_number, currentVolumeNumber)) {
			// D8's rule, and the reason the volume row cannot share the year and
			// page-count comparison: zero is a place in a series here, so `0` is a
			// value on both sides of the comparison and only an absent number is
			// "no volume".
			const volume = nonNegativeInt(candidate.volume_number);
			const currentVolume = nonNegativeIntFromText(currentVolumeNumber);
			rows.push({
				field: 'volume_number',
				label: $_('book.volume'),
				sourceText: String(volume),
				currentText: currentVolume !== null ? String(currentVolume) : null
			});
		}
		if (numberChange(candidate.page_count, currentPageCount)) {
			const pages = positiveInt(candidate.page_count);
			const currentPages = positiveIntFromText(currentPageCount);
			rows.push({
				field: 'page_count',
				label: $_('book.pages'),
				sourceText: String(pages),
				currentText: currentPages !== null ? String(currentPages) : null
			});
		}
		if (languageChange(candidate.language, currentLanguage)) {
			rows.push({
				field: 'language',
				label: $_('book.language'),
				sourceText: languageCode(candidate.language) ?? '',
				currentText: currentLanguage.trim() || null
			});
		}
		if (textChange(candidate.blurb, currentBlurb)) {
			rows.push({
				field: 'blurb',
				label: $_('book.blurb'),
				sourceText: (candidate.blurb ?? '').trim(),
				currentText: currentBlurb.trim() || null,
				multiline: true
			});
		}
		return rows;
	});

	// The fields the chosen edition actually offers, exactly as rendered. The
	// checkbox binding, `canApply`, and `apply()` all read this one set, so a
	// field that is not on screen can never reach the patch.
	const offeredFields = $derived<Set<MetadataField>>(
		new Set([
			...fieldRows.map((row) => row.field),
			...(coverAvailable ? (['cover'] as MetadataField[]) : [])
		])
	);

	const selectionDefaults = $derived.by<Record<MetadataField, boolean>>(() => {
		const candidate = selected?.candidate;
		return candidate ? defaultSelection(candidate) : emptySelection();
	});

	/** The tick a row shows: the user's explicit choice, or the live default. */
	function isTicked(field: MetadataField): boolean {
		return fieldOverrides[field] ?? selectionDefaults[field];
	}

	const canApply = $derived(
		!!selected &&
			!loading &&
			!applying &&
			!disabled &&
			[...offeredFields].some((field) => isTicked(field))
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
			title: false,
			subtitle: false,
			authors: false,
			publisher: false,
			published_year: false,
			series: false,
			volume_number: false,
			page_count: false,
			language: false,
			blurb: false,
			cover: false
		};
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
		fieldOverrides = {};
		exhaustedExpanded = false;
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
		fieldOverrides = {};
		exhaustedExpanded = false;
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
		// The offers mirror `fieldRows` exactly: only offered fields can start
		// ticked. A current value the form cannot hold (junk text where a
		// number belongs, a language name where a code belongs) counts as
		// empty for the pre-tick, exactly like the number rows do.
		const textOffered = (offered: boolean, current: string) => offered && !hasText(current);
		return {
			title: textOffered(textChange(candidate.title, currentTitle), currentTitle),
			subtitle: textOffered(textChange(candidate.subtitle, currentSubtitle), currentSubtitle),
			authors:
				authorsChange(candidateAuthors(candidate), currentAuthors) &&
				normalizeAuthorList(currentAuthors).length === 0,
			publisher: textOffered(textChange(candidate.publisher, currentPublisher), currentPublisher),
			published_year:
				numberChange(candidate.published_year, currentPublishedYear) &&
				positiveIntFromText(currentPublishedYear) === null,
			series: textOffered(textChange(candidate.series, currentSeries), currentSeries),
			volume_number:
				volumeChange(candidate.volume_number, currentVolumeNumber) &&
				nonNegativeIntFromText(currentVolumeNumber) === null,
			page_count:
				numberChange(candidate.page_count, currentPageCount) &&
				positiveIntFromText(currentPageCount) === null,
			language:
				languageChange(candidate.language, currentLanguage) &&
				languageCode(currentLanguage) === null,
			blurb: textOffered(textChange(candidate.blurb, currentBlurb), currentBlurb),
			cover: !!candidate.cover_url?.trim() && !currentCoverUrl
		};
	}

	function selectEdition(key: string) {
		selectedKey = key;
		selectionSeq += 1;
		applied = false;
		superseded = false;
		// A new edition starts from its own defaults: explicit ticks from the
		// previous one never carry over.
		fieldOverrides = {};
	}

	function toggleField(field: MetadataField) {
		// Record the user's explicit choice, flipping what the row shows now.
		fieldOverrides = { ...fieldOverrides, [field]: !isTicked(field) };
		selectionSeq += 1;
		applied = false;
		superseded = false;
	}

	interface ApplyToken {
		key: string;
		isbn: string;
		seq: number;
		sel: number;
		// Fingerprint of the form values the patch would overwrite, so a hand
		// edit during a cover import makes the apply stale too.
		form: string;
	}

	/** Snapshot of the form values an apply can write, for staleness checks. */
	function formFingerprint(): string {
		return JSON.stringify([
			currentTitle,
			currentSubtitle,
			normalizeAuthorList(currentAuthors),
			currentPublisher,
			currentPublishedYear,
			currentSeries,
			currentVolumeNumber,
			currentPageCount,
			currentLanguage,
			currentBlurb,
			currentCoverUrl
		]);
	}

	/**
	 * True when the form has moved on since Apply was pressed: another edition or
	 * field tick chosen, the ISBN edited, a newer search started, or the user
	 * typed into one of the fields the patch would write while a cover import
	 * was still on its way.
	 */
	function staleApply(token: ApplyToken): boolean {
		return (
			token.key !== selectedKey ||
			token.isbn !== isbn.trim() ||
			token.seq !== searchSeq ||
			token.sel !== selectionSeq ||
			token.form !== formFingerprint()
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
			sel: selectionSeq,
			form: formFingerprint()
		};
		const patch: BookMetadataPatch = {};

		// Only offered fields can be applied: the same `offeredFields` set the
		// rows render from gates every assignment, so a tick left over for a
		// field the panel no longer lists never reaches the form.
		const chosen = (field: MetadataField) => offeredFields.has(field) && isTicked(field);

		// The patch values are the normalized ones the rows preview, so what
		// lands in the input is exactly what the user read.
		if (chosen('title') && hasText(candidate.title)) {
			patch.title = normalizeWhitespace(candidate.title);
		}
		if (chosen('subtitle') && hasText(candidate.subtitle)) {
			patch.subtitle = normalizeWhitespace(candidate.subtitle);
		}
		const authorList = normalizeAuthorList(candidateAuthors(candidate));
		if (chosen('authors') && authorList.length > 0) {
			// Applying authors replaces the whole list: a lookup cannot merge
			// into what the book holds without inventing duplicates.
			patch.authors = authorList;
		}
		if (chosen('publisher') && hasText(candidate.publisher)) {
			patch.publisher = normalizeWhitespace(candidate.publisher);
		}
		const year = positiveInt(candidate.published_year);
		if (chosen('published_year') && year !== null) {
			patch.published_year = year;
		}
		if (chosen('series') && hasText(candidate.series)) {
			patch.series = normalizeWhitespace(candidate.series);
		}
		const volume = nonNegativeInt(candidate.volume_number);
		if (chosen('volume_number') && volume !== null) {
			patch.volume_number = volume;
		}
		const pages = positiveInt(candidate.page_count);
		if (chosen('page_count') && pages !== null) {
			patch.page_count = pages;
		}
		const code = languageCode(candidate.language);
		if (chosen('language') && code !== null) {
			patch.language = code;
		}
		if (chosen('blurb') && hasText(candidate.blurb)) {
			// The blurb lands in a textarea, which keeps its line breaks.
			patch.blurb = (candidate.blurb ?? '').trim();
		}

		if (chosen('cover') && candidate.cover_url) {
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
		const year = positiveInt(candidate.published_year);
		const pages = positiveInt(candidate.page_count);
		return [
			sourceLabel(candidate.source),
			year !== null ? String(year) : null,
			pages !== null ? $_('book.pagesCount', { values: { count: pages } }) : null,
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
		if ('reason' in stage) {
			// The backend reports why a source failed; surface the concrete reason
			// here too, so a rate limited source does not read as a backend fault.
			if (stage.reason === 'rate_limited') return $_('import.sourceRateLimited', { values: { source } });
			if (stage.reason === 'unreachable') return $_('import.sourceUnreachable', { values: { source } });
			if (stage.reason === 'unexpected_response') return $_('import.sourceUnexpectedResponse', { values: { source } });
			return $_('import.sourceBackendError', { values: { source } });
		}
		return $_('import.resultCount', { values: { source, count: stage.count } });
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
						<p
							id="book-metadata-search-status"
							role="status"
							aria-live="polite"
							aria-label={$_('book.metadataSearchStatus')}
						>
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
						<!-- One card layout, rendered into the offering list and into the
						     collapsed exhausted section alike. -->
						{#snippet editionCard(item: SelectableCandidate)}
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
						{/snippet}

						{#if offeringSelectable.length > 0}
							<fieldset class="flex flex-col gap-1">
								<legend class="text-xs font-medium text-base-content/70">
									{$_('book.metadataChooseEdition')}
								</legend>
								{#each offeringSelectable as item (item.key)}
									{@render editionCard(item)}
								{/each}
							</fieldset>
						{:else}
							<!-- Every edition is spent: say so, in the same weight as the
							     no-results line, instead of showing an empty list that looks
							     like a broken search. -->
							<p class="text-xs text-base-content/60">{$_('book.metadataNoOffering')}</p>
						{/if}

						{#if exhaustedSelectable.length > 0}
							<!-- Same fold pattern as the panel's own body. The rows exist
							     only while open, so a collapsed edition leaves no radio in
							     the DOM and is not tabbable. -->
							<div class="flex flex-col rounded-lg border border-base-300">
								<button
									type="button"
									class="flex w-full items-center justify-between gap-2 p-2 text-xs font-medium text-base-content/70"
									aria-expanded={exhaustedExpanded}
									aria-controls="book-metadata-exhausted-list"
									onclick={() => (exhaustedExpanded = !exhaustedExpanded)}
								>
									<span>
										{$_('book.metadataExhaustedCount', { values: { count: exhaustedSelectable.length } })}
									</span>
									{#if exhaustedExpanded}
										<ChevronDown class="w-4 h-4 shrink-0" />
									{:else}
										<ChevronRight class="w-4 h-4 shrink-0" />
									{/if}
								</button>
								{#if exhaustedExpanded}
									<div id="book-metadata-exhausted-list" class="flex flex-col gap-1 p-2 pt-0">
										{#each exhaustedSelectable as item (item.key)}
											{@render editionCard(item)}
										{/each}
									</div>
								{/if}
							</div>
						{/if}
					{/if}

					<!-- The apply feedback lives in a live region that is present for as long
						     as the panel is open, so the first note it gains (the nothing-new
						     note on the very first edition choice) is announced: assistive
						     tech does not announce text inserted together with the live
						     region itself. The branches below that need an edition are
						     guarded by `selected`. -->
					<p
						id="book-metadata-apply-status"
						class="flex flex-wrap items-center gap-2 text-xs"
						role="status"
						aria-live="polite"
						aria-label={$_('book.metadataApplyStatus')}
					>
						{#if applying}
							<span class="flex items-center gap-2">
								<span class="loading loading-spinner loading-sm" aria-hidden="true"></span>
								<span>{$_('book.metadataImportingCover')}</span>
							</span>
						{:else if applied}
							<span class="text-success">{$_('book.metadataApplied')}</span>
						{:else if superseded}
							<span class="text-warning">{$_('book.metadataSuperseded')}</span>
						{:else if selected && fieldRows.length === 0}
							<span>
								{coverAvailable
									? $_('book.metadataNothingNewExceptCover')
									: $_('book.metadataNothingNew')}
							</span>
						{/if}
					</p>

					{#if selected}
						{#if fieldRows.length > 0 || coverAvailable}
							<fieldset class="flex flex-col gap-2">
								<legend class="text-xs font-medium text-base-content/70">
									{$_('book.metadataFieldsHint')}
								</legend>
								{#each fieldRows as row (row.field)}
									<label class="flex items-start gap-2 text-sm">
										<input
											type="checkbox"
											class="checkbox checkbox-sm mt-0.5 shrink-0"
											checked={isTicked(row.field)}
											disabled={disabled}
											onchange={() => toggleField(row.field)}
										/>
										<span class="flex min-w-0 flex-col gap-0.5">
											<span class="font-medium">{row.label}</span>
											{#if row.multiline}
												<!-- A description can be a paragraph: the preview is clamped,
												     and the full text stays readable via the tooltip. -->
												<span
													class="text-xs leading-snug break-words whitespace-pre-line text-base-content/60 line-clamp-4"
													title={row.sourceText}
												>
													{$_('book.metadataFrom', { values: { value: row.sourceText } })}
												</span>
											{:else}
												<span class="text-xs break-words text-base-content/60">
													{$_('book.metadataFrom', { values: { value: row.sourceText } })}
												</span>
											{/if}
											{#if row.currentText}
												<span class="text-xs break-words text-base-content/60">
													{$_('book.metadataCurrent', { values: { value: row.currentText } })}
												</span>
												<span class="text-xs text-warning">{$_('book.metadataReplaceNote')}</span>
											{/if}
										</span>
									</label>
								{/each}

								{#if coverAvailable}
									<!-- A cover image cannot be compared for equality, so the row appears
									     whenever the edition offers a cover, independent of the diff rules. -->
									<label class="flex items-start gap-2 text-sm">
										<input
											type="checkbox"
											class="checkbox checkbox-sm mt-0.5 shrink-0"
											checked={isTicked('cover')}
											disabled={disabled}
											onchange={() => toggleField('cover')}
										/>
										<span class="flex min-w-0 flex-col gap-0.5">
											<span class="font-medium">{$_('book.cover')}</span>
											<span class="text-xs text-base-content/60">
												{$_('book.metadataCoverFrom', {
													values: { source: sourceLabel(selected.candidate.source) }
												})}
											</span>
											{#if currentCoverUrl}
												<span class="text-xs text-base-content/60">
													{$_('book.metadataCoverCurrent')}
												</span>
												<span class="text-xs text-warning">{$_('book.metadataReplaceNote')}</span>
											{/if}
										</span>
									</label>
								{/if}
							</fieldset>
						{/if}

						<div class="flex flex-col gap-2">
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
