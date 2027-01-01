	<script lang="ts">
	import { onMount } from 'svelte';
	import type { AcquisitionStatus, Book, BookMetadataPatch, Medium, ReadingStatus } from '#lib/types.js';
	import { api } from '#lib/api.js';
	import { localizeError } from '#lib/errors.js';
	import { _ } from '#lib/i18n/index.js';
	import { ACQUISITION_OPTIONS, MEDIUM_OPTIONS } from '#lib/constants.js';
	import { toasts } from '#lib/toasts.js';
	import { formatDate, fromDateInputValue, toDateInputValue, today as tzToday } from '#lib/date.js';
	import { getTimezone } from '#lib/stores/timezone.js';
	import { loadUserSettings, userSettings } from '#lib/stores/userSettings.js';
	import type { CoverCandidate } from '#lib/types.js';
	import StarRating from './StarRating.svelte';
	import CoverPicker from './CoverPicker.svelte';
	import SuggestionInput from './SuggestionInput.svelte';
	import TagInput from './TagInput.svelte';
	import AdaptiveDateInput from './AdaptiveDateInput.svelte';
	import DateConflictDialog from './DateConflictDialog.svelte';
	import AutoSearchCoverModal from './AutoSearchCoverModal.svelte';
	import BarcodeScanner from './BarcodeScanner.svelte';
	import MetadataLookupPanel from './MetadataLookupPanel.svelte';
	import { ScanBarcode, X } from '@lucide/svelte';

	let {
		book = $bindable(null),
		open = $bindable(false),
		onSave
	}: {
		book?: Book | null;
		open?: boolean;
		onSave?: (book: Book) => void;
	} = $props();

	let tz = $state(getTimezone());
	let today = $state(tzToday(tz));
	let saving = $state(false);
	let dateConflictOpen = $state(false);
	let conflictField = $state<'date_started' | 'date_finished' | 'started_after_finished'>('date_started');
	let conflictExistingDate = $state('');
	let conflictSuggestedDate = $state('');
	let pendingStatus = $state<ReadingStatus | null>(null);
	let pendingPayload = $state<Partial<Book> | null>(null);
	// The book behind the open completion-progress prompt. Load-bearing
	// invariant: the guards around this prompt compare it by object
	// identity (see progressPromptSavingFor and the prompt buttons), so
	// every value assigned here must stay the very object the API
	// returned, never a spread, clone, or rebuild of it. A clone silently
	// turns those identity comparisons into value equality, which a second
	// prompt for the same book passes, reopening the duplicate-tap and
	// stuck-button cases the identity mechanism exists to close.
	let pendingProgressBook = $state<Book | null>(null);
	// The prompt book object whose completion-prompt entry request is
	// running, held by object identity rather than book id so the flag
	// belongs to the one prompt that set it. Book ids repeat across
	// prompts reopened for the same book: an id-keyed flag lets the first
	// prompt's late settle clear the flag guarding a newer prompt's own
	// request, re-enabling its live button mid-save. Identity also keeps
	// the cross-book property: a save for a different book neither holds
	// this button nor gets acted on through a prompt the user moved past.
	let progressPromptSavingFor = $state<Book | null>(null);
	let startDatePromptOpen = $state(false);
	let promptedStartDate = $state(tzToday(tz));
	let autoSearchOpen = $state(false);
	let autoSearchLoading = $state(false);
	let autoSearchError = $state<string | null>(null);
	let autoSearchCandidates = $state<CoverCandidate[]>([]);
	let autoSearchRequestId = 0;
	let scannerOpen = $state(false);
	let autoSetDateStarted = $state(true);
	let autoSetDateFinished = $state(true);
	let readingDateSettingsLoaded = $state(false);

	onMount(() => {
		void loadUserSettings()
			.then(() => { readingDateSettingsLoaded = true; })
			.catch(() => { readingDateSettingsLoaded = true; });
	});

	$effect(() => {
		const settings = $userSettings;
		if (settings) {
			autoSetDateStarted = settings.auto_set_date_started ?? true;
			autoSetDateFinished = settings.auto_set_date_finished ?? true;
		}
	});

	// Editable fields
	let title = $state('');
	let subtitle = $state('');
	let authors = $state<string[]>([]);
	let isbn = $state('');
	let notes = $state('');
	let blurb = $state('');
	let rating = $state<number | null>(null);
	let reading_status = $state<ReadingStatus>('want_to_read');
	let acquisition_status = $state<AcquisitionStatus>('owned');
	let medium = $state<Medium | ''>('');
	let publisher = $state('');
	let published_year = $state('');
	let series = $state('');
	let volume_number = $state('');
	let page_count = $state('');
	let language = $state('');
	let tags = $state('');
	let date_started = $state('');
	let date_finished = $state('');
	let dateStartedInvalid = $state(false);
	let dateFinishedInvalid = $state(false);
	let dateStartedHasInput = $state(false);
	let dateFinishedHasInput = $state(false);
	let cover_url = $state<string | null>(null);
	// The metadata panel reports these two: whether its panel is open, and whether
	// an apply is still writing. Both keep Save and Escape from acting underneath
	// a running apply or in front of a panel the user is still reading.
	let metadataApplying = $state(false);
	let metadataPanelOpen = $state(false);

	const hasReadingSessions = $derived((book?.session_count ?? 0) > 0);

	// ── Android back button: close drawer instead of navigating away ──────────
	let _popClosed = false;

	$effect(() => {
		if (open) {
			history.pushState(null, '');
			_popClosed = false;
			metadataApplying = false;
			metadataPanelOpen = false;

			const onPop = () => {
				if (metadataApplying) {
					// An apply that is still writing must not be cut short, so back behaves
					// like Escape, the close button, and Cancel: it does nothing here. The
					// press consumed the drawer's own history entry, so an identical one goes
					// back to keep the next press from navigating away and discarding the form.
					history.pushState(null, '');
					return;
				}
				_popClosed = true;
				open = false;
			};
			window.addEventListener('popstate', onPop);
			return () => {
				window.removeEventListener('popstate', onPop);
				_popClosed = false;
			};
		}
	});

	$effect(() => {
		if (book) {
			title = book.title;
			subtitle = book.subtitle ?? '';
			authors = [...(book.authors ?? [])];
			isbn = book.isbn ?? '';
			notes = book.notes ?? '';
			blurb = book.blurb ?? '';
			rating = book.rating;
			reading_status = book.reading_status;
			acquisition_status = book.acquisition_status;
			medium = book.medium ?? '';
			publisher = book.publisher ?? '';
			published_year = book.published_year !== null ? String(book.published_year) : '';
			series = book.series ?? '';
			volume_number = String(book.volume_number ?? '');
			page_count = book.page_count !== null ? String(book.page_count) : '';
			language = book.language ?? '';
			tags = book.tags ?? '';
			date_started = toDateInputValue(book.date_started, tz);
			date_finished = toDateInputValue(book.date_finished, tz);
			cover_url = book.cover_url ?? null;
			dateConflictOpen = false;
			pendingStatus = null;
			pendingPayload = null;
		}
	});

	// Close on Escape right away — the backdrop only receives key events
	// after it has been clicked, so listen at the window level instead.
	// Reusable nested overlays handle their own Escape; only handle the
	// inline start-date / progress prompts here.
	$effect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== 'Escape') return;
			if (scannerOpen || dateConflictOpen || autoSearchOpen) return;
			if (startDatePromptOpen) {
				startDatePromptOpen = false;
				return;
			}
			if (pendingProgressBook) {
				// Dismissing the prompt releases the saving flag of this
				// prompt, or a later prompt for the same book opens with its
				// button disabled and
				// nothing left to clear the flag but the hung request itself.
				// The clear stays conditional on the flag holding this very
				// prompt object, so a late settle for another prompt of this
				// book, or of any other book, cannot clear this flag either.
				if (progressPromptSavingFor === pendingProgressBook) {
					progressPromptSavingFor = null;
				}
				pendingProgressBook = null;
				return;
			}
			// An apply that is still writing must not be cut short: the drawer would
			// close and its result would be thrown away.
			if (metadataApplying) return;
			if (metadataPanelOpen) {
				metadataPanelOpen = false;
				return;
			}
			open = false;
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	function buildNonStatusPayload(includeDates: boolean): Partial<Book> {
		const payload: Partial<Book> = {
			title,
			subtitle: subtitle || null,
			authors,
			isbn: isbn || null,
			publisher: publisher || null,
			published_year: published_year ? parseInt(published_year, 10) : null,
			series: series || null,
			volume_number: String(volume_number ?? '').trim() === '' ? null : parseInt(String(volume_number), 10),
			page_count: parseInt(page_count, 10),
			language: language || null,
			tags: tags || null,
			notes: notes || null,
			blurb: blurb || null,
			rating,
			cover_url: cover_url || null,
			acquisition_status,
			medium: medium || null
		};

		if (includeDates) {
			payload.date_started = fromDateInputValue(date_started, tz);
			payload.date_finished = fromDateInputValue(date_finished, tz);
		}

		return payload;
	}

	async function needsCompletionProgressPrompt(updated: Book, dateFinishedWasNull: boolean): Promise<boolean> {
		if (updated.reading_status !== 'read' || !dateFinishedWasNull || !updated.date_finished || !updated.page_count) {
			return false;
		}
		try {
			const [progress] = await api.books.progress.latest([updated.id]);
			return (progress?.current_page ?? 0) < updated.page_count;
		} catch {
			// Preserve the prompt if the optional progress lookup fails.
			return true;
		}
	}

	async function applyPendingTransition(params: {
		forceDateStarted?: string | null;
		forceDateFinished?: string | null;
		skipAutoDateStarted?: boolean;
		clearDateStarted?: boolean;
	}) {
		if (!book || !pendingStatus) return;

		const dateFinishedWasNull = !book.date_finished;
		const dfCleared = !date_finished.trim() && !!book.date_finished;
		const ds = date_started.trim();
		const df = date_finished.trim();
		const dateStartedChanged =
			ds !== toDateInputValue(book.date_started, tz);
		const dateFinishedChanged =
			df !== toDateInputValue(book.date_finished, tz);

		const transition = await api.books.transitionStatus(book.id, {
			new_status: pendingStatus,
			force_date_started: params.forceDateStarted !== undefined
				? params.forceDateStarted
				: (dateStartedChanged && ds ? fromDateInputValue(date_started, tz) : undefined),
			force_date_finished: params.forceDateFinished !== undefined
				? params.forceDateFinished
				: (dateFinishedChanged && df ? fromDateInputValue(date_finished, tz) : undefined),
			skip_auto_date_started: params.skipAutoDateStarted,
			clear_date_started: params.clearDateStarted,
			...(dfCleared ? { clear_date_finished: true } : {})
		});

		if (transition.date_conflict) {
			conflictField = transition.date_conflict.field;
			conflictExistingDate = transition.date_conflict.existing_date;
			conflictSuggestedDate = transition.date_conflict.suggested_date;
			dateConflictOpen = true;
			return;
		}

		let updated = transition.book;
		if (pendingPayload && Object.keys(pendingPayload).length > 0) {
			const { date_started: _, date_finished: __, ...cleanPayload } = pendingPayload;
			updated = await api.books.update(book.id, cleanPayload);
		}

		book = updated;
		if (await needsCompletionProgressPrompt(updated, dateFinishedWasNull)) {
			pendingProgressBook = updated;
			dateConflictOpen = false;
			pendingStatus = null;
			pendingPayload = null;
			return;
		}
		onSave?.(updated);
		open = false;
		dateConflictOpen = false;
		pendingStatus = null;
		pendingPayload = null;
	}

	async function save({ skipAutoDateStarted = false } = {}) {
		if (!book) return;
		// Every path into a save comes through here, the implicit form submission of
		// Enter in a text field included, so the busy check lives in the function and
		// not only in the disabled attributes of the footer buttons.
		if (saving || metadataApplying) return;
		if (authors.length === 0) {
			toasts.add($_('error.authorRequired'), 'error');
			return;
		}
		if (!page_count) {
			toasts.add($_('error.pageCountRequired'), 'error');
			return;
		}
		if (!readingDateSettingsLoaded) {
			try {
				await loadUserSettings();
			} catch {
				// Keep the backward-compatible defaults when settings are unavailable.
			}
			readingDateSettingsLoaded = true;
		}
		if (dateStartedInvalid && dateStartedHasInput) {
			toasts.add($_('error.invalidDate'), 'error');
			return;
		}
		if (dateFinishedInvalid && dateFinishedHasInput) {
			toasts.add($_('error.invalidDate'), 'error');
			return;
		}
		const ds = date_started.trim();
		const df = date_finished.trim();
		if (ds && df && ds > df) {
			toasts.add($_('error.dateStartedAfterFinished'), 'error');
			return;
		}
		const statusChanged = reading_status !== book.reading_status;
		if (
			!skipAutoDateStarted &&
			autoSetDateStarted &&
			book.reading_status === 'want_to_read' &&
			reading_status === 'read' &&
			!book.date_started &&
			!ds
		) {
			promptedStartDate = today;
			startDatePromptOpen = true;
			return;
		}
		const dfCleared = !df && !!book.date_finished;
		if (dfCleared && autoSetDateFinished && reading_status === 'read' && !statusChanged) {
			toasts.add($_('error.dateFinishedRequiredForRead'), 'error');
			return;
		}
		const dateStartedChanged =
			ds !== toDateInputValue(book.date_started, tz);
		const dateFinishedChanged =
			df !== toDateInputValue(book.date_finished, tz);
		saving = true;
		try {
			const dateFinishedWasNull = !book.date_finished;

			if (statusChanged) {
				pendingStatus = reading_status;
				pendingPayload = buildNonStatusPayload(dateStartedChanged || dateFinishedChanged);

				const transition = await api.books.transitionStatus(book.id, {
					new_status: reading_status,
					...(skipAutoDateStarted ? { skip_auto_date_started: true } : {}),
					...(dfCleared ? { clear_date_finished: true } : {}),
					...(dateStartedChanged && ds ? { force_date_started: fromDateInputValue(date_started, tz) } : {}),
					...(dateFinishedChanged && df ? { force_date_finished: fromDateInputValue(date_finished, tz) } : {})
				});

				if (transition.date_conflict) {
					conflictField = transition.date_conflict.field;
					conflictExistingDate = transition.date_conflict.existing_date;
					conflictSuggestedDate = transition.date_conflict.suggested_date;
					dateConflictOpen = true;
					return;
				}

				let updated = transition.book;
				if (pendingPayload && Object.keys(pendingPayload).length > 0) {
					const { date_started: _, date_finished: __, ...cleanPayload } = pendingPayload;
					updated = await api.books.update(book.id, cleanPayload);
				}
				book = updated;
				if (await needsCompletionProgressPrompt(updated, dateFinishedWasNull)) {
					pendingProgressBook = updated;
					pendingStatus = null;
					pendingPayload = null;
					return;
				}
				onSave?.(updated);
				open = false;
				pendingStatus = null;
				pendingPayload = null;
				return;
			}

			const updated = await api.books.update(book.id, {
				...buildNonStatusPayload(true),
				reading_status
			});
			book = updated;
			if (await needsCompletionProgressPrompt(updated, dateFinishedWasNull)) {
				pendingProgressBook = updated;
				return;
			}
			onSave?.(updated);
			open = false;
		} catch (e: unknown) {
			toasts.add(
				localizeError(e, $_, $_('common.actionFailed', { values: { action: $_('common.save') } })),
				'error'
			);
		} finally {
			saving = false;
		}
	}

	const STATUS_OPTIONS: { value: ReadingStatus; label: string }[] = [
		{ value: 'want_to_read', label: 'status.want_to_read' },
		{ value: 'currently_reading', label: 'status.currently_reading' },
		{ value: 'read', label: 'status.read' },
		{ value: 'did_not_finish', label: 'status.did_not_finish' }
	];

	const coverSearchUrl = $derived.by(() => {
		const query = `${title} ${authors.join(' ')}`.trim();
		return `https://www.google.com/search?q=${encodeURIComponent(query)}&udm=2&tbs=isz:l`;
	});

	const isIsbnFilled = $derived.by(() => isbn.trim().length > 0);

	async function openAutoSearchModal() {
		if (!isIsbnFilled) return;
		const requestId = ++autoSearchRequestId;
		autoSearchOpen = true;
		autoSearchLoading = true;
		autoSearchError = null;
		autoSearchCandidates = [];
		try {
			const result = await api.covers.searchCandidates(isbn.trim());
			if (requestId !== autoSearchRequestId) return;
			autoSearchCandidates = result.candidates.filter((candidate) => candidate.available);
		} catch (e: unknown) {
			if (requestId !== autoSearchRequestId) return;
			autoSearchError = e instanceof Error ? e.message : $_('book.autoSearchError');
			toasts.add(autoSearchError, 'error');
		} finally {
			if (requestId !== autoSearchRequestId) return;
			autoSearchLoading = false;
		}
	}

	function closeAutoSearchModal() {
		autoSearchRequestId += 1;
		autoSearchOpen = false;
		autoSearchError = null;
		autoSearchCandidates = [];
	}

	async function importAutoSearchCandidate(candidate: CoverCandidate) {
		if (saving || metadataApplying) return;
		saving = true;
		try {
			cover_url = await api.covers.importFromUrl(candidate.url);
			autoSearchOpen = false;
		} catch (e: unknown) {
			const message = e instanceof Error ? e.message : $_('book.autoSearchError');
			toasts.add(message, 'error');
		} finally {
			saving = false;
		}
	}

	function applyMetadataPatch(patch: BookMetadataPatch) {
		if (patch.title !== undefined) title = patch.title;
		if (patch.subtitle !== undefined) subtitle = patch.subtitle;
		if (patch.authors !== undefined) authors = [...patch.authors];
		if (patch.publisher !== undefined) publisher = patch.publisher;
		if (patch.published_year !== undefined) published_year = String(patch.published_year);
		if (patch.series !== undefined) series = patch.series;
		if (patch.volume_number !== undefined) volume_number = String(patch.volume_number);
		if (patch.page_count !== undefined) page_count = String(patch.page_count);
		if (patch.language !== undefined) language = patch.language;
		if (patch.blurb !== undefined) blurb = patch.blurb;
		if (patch.cover_url !== undefined) cover_url = patch.cover_url;
	}

	async function startNewReadFromConflict() {
		if (!book) return;
		try {
			const result = await api.books.sessions.readAgain(book.id);
			dateConflictOpen = false;
			pendingStatus = null;
			pendingPayload = null;
			onSave?.(result.book);
			open = false;
			toasts.add($_('book.readAgain'), 'success', 2000);
		} catch (e: unknown) {
			const message = e instanceof Error ? e.message : $_('common.actionFailed', { values: { action: $_('book.readAgain') } });
			toasts.add(message, 'error');
		}
	}
</script>

{#if open && book}
	<!-- Backdrop -->
	<div class="fixed inset-0 bg-black/40 z-40"></div>

	<!-- Drawer panel -->
	<div class="fixed top-0 right-0 h-full w-full max-w-md bg-base-100 shadow-xl z-50 flex flex-col overflow-hidden">
		<!-- Header -->
		<div class="flex items-center justify-between p-4 border-b border-base-200">
			<div class="min-w-0 flex-1">
				<h2 class="text-lg font-bold">{book.title}</h2>
			</div>
			<button
				class="btn btn-ghost btn-sm btn-circle"
				onclick={() => (open = false)}
				disabled={saving || metadataApplying}
				aria-label={$_('common.close')}
			><X class="w-4 h-4" /></button>
		</div>

		<!-- Editable form -->
		<form class="flex flex-col gap-4 px-4 pt-4 pb-4 flex-1 min-h-0 overflow-y-auto" onsubmit={(e) => { e.preventDefault(); save(); }}>
			<label class="flex flex-col gap-1">
				<span class="label label-text">{$_('book.title')}</span>
				<input class="input input-bordered input-sm" name="title" bind:value={title} required />
			</label>
			<label class="flex flex-col gap-1">
				<span class="label label-text">{$_('book.subtitle')}</span>
				<input class="input input-bordered input-sm" name="subtitle" bind:value={subtitle} />
			</label>

			<TagInput
				bind:values={authors}
				name="author"
				label={$_('book.authorsLabel') + ' *'}
				placeholder={$_('book.authorsPlaceholder')}
				hint={$_('book.authorsHint')}
				fetchSuggestions={(q) => api.books.suggestions.authors(q)}
			/>

			<label class="flex flex-col gap-1">
				<span class="label label-text">{$_('book.isbn')}</span>
				<div class="flex gap-2">
					<input class="input input-bordered input-sm flex-1" name="isbn" bind:value={isbn} />
					<button
						type="button"
						class="btn btn-outline btn-sm"
						onclick={() => (scannerOpen = true)}
						title={$_('import.scanIsbn')}
						aria-label={$_('import.scanIsbn')}
					>
						<ScanBarcode class="w-4 h-4" />
					</button>
				</div>
			</label>

			<MetadataLookupPanel
				isbn={isbn}
				currentTitle={title}
				currentSubtitle={subtitle}
				currentAuthors={authors}
				currentBlurb={blurb}
				currentPublisher={publisher}
				currentPublishedYear={published_year}
				currentSeries={series}
				currentVolumeNumber={volume_number}
				currentPageCount={page_count}
				currentLanguage={language}
				currentCoverUrl={cover_url}
				disabled={saving}
				bind:applying={metadataApplying}
				bind:open={metadataPanelOpen}
				onApply={applyMetadataPatch}
			/>

			<div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
				<SuggestionInput
					bind:value={publisher}
					name="publisher"
					label={$_('book.publisher')}
					placeholder={$_('book.publisher')}
					fetchSuggestions={(q) => api.books.suggestions.publishers(q)}
				/>

				<label class="flex flex-col gap-1">
					<span class="label label-text">{$_('book.year')}</span>
					<input type="number" class="input input-bordered input-sm" name="published_year" bind:value={published_year} max="2100" />
				</label>

				<label class="flex flex-col gap-1">
					<span class="label label-text">{$_('book.series')}</span>
					<input type="text" class="input input-bordered input-sm" name="series" bind:value={series} maxlength="255" />
				</label>

				<label class="flex flex-col gap-1">
					<span class="label label-text">{$_('book.volume')}</span>
					<input type="number" class="input input-bordered input-sm" name="volume_number" bind:value={volume_number} min="0" />
				</label>

				<label class="flex flex-col gap-1">
					<span class="label label-text">{$_('book.pages')} <span class="text-error">*</span></span>
					<input type="number" class="input input-bordered input-sm" name="page_count" bind:value={page_count} min="1" required />
				</label>

				<label class="flex flex-col gap-1">
					<span class="label label-text">{$_('book.language')}</span>
					<input
						type="text"
						class="input input-bordered input-sm"
						name="language"
						bind:value={language}
						maxlength="2"
						placeholder="EN, DE, FR..."
					/>
				</label>
			</div>

			<TagInput bind:value={tags} name="tags" disabled={saving} fetchSuggestions={(q) => api.books.suggestions.tags(q)} />

			<label class="flex flex-col gap-1">
				<span class="label label-text">{$_('book.status')}</span>
				<select class="select select-bordered select-sm" name="status" bind:value={reading_status}>
					{#each STATUS_OPTIONS as opt}
						<option value={opt.value}>{$_(opt.label)}</option>
					{/each}
				</select>
			</label>
			<label class="flex flex-col gap-1">
				<span class="label label-text">{$_('book.acquisitionStatus')}</span>
				<select class="select select-bordered select-sm" name="acquisition_status" bind:value={acquisition_status}>
					{#each ACQUISITION_OPTIONS as opt}
						<option value={opt.value}>{$_(opt.labelKey)}</option>
					{/each}
				</select>
			</label>
			<label class="flex flex-col gap-1">
				<span class="label label-text">{$_('book.medium')}</span>
				<select class="select select-bordered select-sm" name="medium" bind:value={medium}>
					<option value="">{$_('book.selectMedium')}</option>
					{#each MEDIUM_OPTIONS as opt}
						<option value={opt.value}>{$_(opt.labelKey)}</option>
					{/each}
				</select>
			</label>

			<div class="flex flex-col gap-1">
				<span class="label label-text">{$_('common.rating')}</span>
				<div>
					<StarRating value={rating} onChange={(v) => (rating = v)} />
				</div>
			</div>

			<label class="flex flex-col gap-1">
				<span class="label label-text">{$_('book.dateStarted')}</span>
				<AdaptiveDateInput
					name="date_started"
					bind:value={date_started}
					bind:invalid={dateStartedInvalid}
					bind:hasInput={dateStartedHasInput}
					disabled={hasReadingSessions}
					ariaLabel={$_('book.dateStarted')}
				/>
				{#if hasReadingSessions}
					<span class="label label-text-alt text-base-content/50">{$_('book.datesManagedBySessions')}</span>
				{:else if dateStartedInvalid && dateStartedHasInput}
					<span class="label label-text-alt text-error">{$_('error.invalidDate')}</span>
				{/if}
			</label>

			<label class="flex flex-col gap-1">
				<span class="label label-text">{$_('book.dateFinished')}</span>
				<AdaptiveDateInput
					name="date_finished"
					bind:value={date_finished}
					bind:invalid={dateFinishedInvalid}
					bind:hasInput={dateFinishedHasInput}
					disabled={hasReadingSessions}
					ariaLabel={$_('book.dateFinished')}
				/>
				{#if hasReadingSessions}
					<span class="label label-text-alt text-base-content/50">{$_('book.datesManagedBySessions')}</span>
				{:else if dateFinishedInvalid && dateFinishedHasInput}
					<span class="label label-text-alt text-error">{$_('error.invalidDate')}</span>
				{/if}
			</label>

			<label class="flex flex-col gap-1">
				<span class="label label-text">{$_('book.notes')}</span>
				<textarea class="textarea textarea-bordered text-sm" name="notes" rows="4" bind:value={notes}></textarea>
			</label>
			<label class="flex flex-col gap-1">
				<span class="label label-text">{$_('book.blurb')}</span>
				<textarea class="textarea textarea-bordered text-sm" name="blurb" rows="4" bind:value={blurb}></textarea>
			</label>

			<!-- The cover controls stay out of the way while the panel is still writing
			     its chosen cover, because the pending patch owns cover_url. The text
			     fields stay editable on purpose: there the last write simply wins. -->
			<CoverPicker bind:value={cover_url} disabled={saving || metadataApplying} />
			<div class="-mt-1">
				<div class="flex flex-wrap gap-2">
					<a href={coverSearchUrl} target="_blank" rel="noreferrer" class="btn btn-outline btn-xs">
						{$_('book.googleCovers')}
					</a>
					<button
						type="button"
						class="btn btn-outline btn-xs"
						disabled={!isIsbnFilled || saving || metadataApplying}
						onclick={openAutoSearchModal}
					>
						{$_('book.autoSearchCovers')}
					</button>
				</div>
			</div>

			<AutoSearchCoverModal
				bind:open={autoSearchOpen}
				loading={autoSearchLoading}
				candidates={autoSearchCandidates}
				error={autoSearchError}
				onCancel={closeAutoSearchModal}
				onSelect={importAutoSearchCandidate}
			/>

			<div class="sticky bottom-0 bg-base-100 py-3 border-t border-base-200 flex gap-2">
				<button
					type="button"
					class="btn btn-ghost btn-sm"
					onclick={() => (open = false)}
					disabled={saving || metadataApplying}
				>
					{$_('common.cancel')}
				</button>
				<!-- Saving while a cover import is still running would persist the form as
				     it looked before Apply, so Save waits for the apply to settle. -->
				<button
					type="submit"
					class="btn btn-primary btn-sm flex-1"
					disabled={saving || metadataApplying}
				>
					{saving ? $_('common.saving') : $_('common.save')}
				</button>
			</div>
		</form>
	</div>

	<DateConflictDialog
		open={dateConflictOpen}
		field={conflictField}
		existingDate={formatDate(conflictExistingDate, tz)}
		suggestedDate={formatDate(conflictSuggestedDate, tz)}
		rereadAvailable={(book.read_count ?? 0) >= 1 && (conflictField === 'date_started' || conflictField === 'started_after_finished')}
		onReread={() => void startNewReadFromConflict()}
		onCancel={() => {
			dateConflictOpen = false;
			pendingStatus = null;
			pendingPayload = null;
		}}
		onKeep={() => {
			dateConflictOpen = false;
			void applyPendingTransition(
				conflictField === 'started_after_finished'
					? { skipAutoDateStarted: true, clearDateStarted: true }
					: {
							forceDateStarted: conflictField === 'date_started' ? conflictExistingDate : undefined,
							forceDateFinished: conflictField === 'date_finished' ? conflictExistingDate : undefined
						}
			);
		}}
		onUseSuggested={() => {
			dateConflictOpen = false;
			void applyPendingTransition(
				conflictField === 'started_after_finished'
					? { forceDateStarted: conflictSuggestedDate, skipAutoDateStarted: true }
					: {
							forceDateStarted: conflictField === 'date_started' ? conflictSuggestedDate : undefined,
							forceDateFinished: conflictField === 'date_finished' ? conflictSuggestedDate : undefined
						}
			);
		}}
	/>

	{#if startDatePromptOpen}
		<div class="modal modal-open" role="dialog" aria-label={$_('book.startDatePromptTitle')}>
			<div class="modal-box max-w-sm">
				<h3 class="text-lg font-bold">{$_('book.startDatePromptTitle')}</h3>
				<p class="text-sm text-base-content/70 mt-2">{$_('book.startDatePromptMessage')}</p>
				<label class="flex flex-col gap-1 mt-4">
					<span class="label label-text">{$_('book.dateStarted')}</span>
					<AdaptiveDateInput
						bind:value={promptedStartDate}
						ariaLabel={$_('book.dateStarted')}
					/>
				</label>
				<div class="modal-action">
					<button
						type="button"
						class="btn btn-ghost btn-sm"
						onclick={() => {
							startDatePromptOpen = false;
							void save({ skipAutoDateStarted: true });
						}}
					>{$_('book.startDatePromptSkip')}</button>
					<button
						type="button"
						class="btn btn-primary btn-sm"
						onclick={() => {
							date_started = promptedStartDate;
							startDatePromptOpen = false;
							void save();
						}}
					>{$_('book.startDatePromptSet')}</button>
				</div>
			</div>
			<div class="modal-backdrop"></div>
		</div>
	{/if}

	{#if pendingProgressBook}
		{@const pbook = pendingProgressBook}
		<div class="modal modal-open">
			<div class="modal-box max-w-sm">
				<h3 class="text-lg font-bold">{$_('book.progressPromptTitle')}</h3>
				<p class="text-sm text-base-content/70 mt-2">
					{$_('book.progressPromptMessage', { values: { title: pbook.title } })}
				</p>
				<div class="modal-action">
					<button
						type="button"
						class="btn btn-ghost btn-sm"
						onclick={() => {
							// Same release as the Escape path: a dismissed
							// prompt never leaves its flag behind for a
							// future prompt of this book to choke on.
							if (progressPromptSavingFor === pbook) progressPromptSavingFor = null;
							onSave?.(pbook);
							open = false;
							pendingProgressBook = null;
						}}
					>
						{$_('book.progressPromptSkip')}
					</button>
					<button
						type="button"
						class="btn btn-primary btn-sm"
						disabled={progressPromptSavingFor === pbook}
						onclick={async () => {
							// The prompt clears only once the entry is stored, so a second tap
							// during that request sends the same page twice to a log that keeps
							// both. Disabling the button refuses the repeat tap visibly. The
							// flag belongs to this prompt object: a save from another prompt,
							// of this book or any other, neither disables this button nor is
							// refused by it, and this request's settle clears only its own flag.
							if (progressPromptSavingFor === pbook) return;
							progressPromptSavingFor = pbook;
							try {
								await api.books.progress.create(pbook.id, pbook.page_count!);
							} catch {
								// silent — convenience feature
							} finally {
								if (progressPromptSavingFor === pbook) progressPromptSavingFor = null;
							}
							// The user may have dismissed this prompt, or
							// reopened a prompt for the same book, while the
							// request ran. This continuation belongs only to
							// the very prompt object it was clicked from: the
							// book id alone cannot tell an old prompt from a
							// fresher one of the same book, and acting through
							// the id would close the newer prompt and report
							// the stale book object.
							if (pendingProgressBook !== pbook) return;
							onSave?.(pbook);
							open = false;
							pendingProgressBook = null;
						}}
					>
						{$_('book.progressPromptSet')}
					</button>
				</div>
			</div>
			<div class="modal-backdrop"></div>
		</div>
	{/if}

	<BarcodeScanner
		bind:open={scannerOpen}
		onDetected={(detected) => {
			isbn = detected;
			scannerOpen = false;
		}}
	/>
{/if}
