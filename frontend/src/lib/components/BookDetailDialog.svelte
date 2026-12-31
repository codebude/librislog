	<script lang="ts">
	import type { Book, BookReview, ReadingProgressEntry, ReadingSession, ReadingStatus } from '#lib/types.js';
	import { MEDIUM_OPTIONS } from '#lib/constants.js';
	import { _ } from '#lib/i18n/index.js';
	import { locale } from '#lib/i18n/index.js';
	import {
		formatDate,
		formatDateTime,
		fromDateInputValue,
		fromDateTimeInputValue,
		toDateInputValue,
		toDateTimeInputValue
	} from '#lib/date.js';
	import { getTimezone } from '#lib/stores/timezone.js';
	import { api } from '#lib/api.js';
	import { toasts } from '#lib/toasts.js';
	import { formatLanguageCode } from '#lib/utils/language.js';
	import { spoilerSafeExcerpt } from '#lib/utils/markdown.js';
	import { formatAuthors } from '#lib/utils/authors.js';
	import AdaptiveDateInput from './AdaptiveDateInput.svelte';
	import StarRating from './StarRating.svelte';
	import MarkdownContent from './MarkdownContent.svelte';
	import ReviewEditorModal from './ReviewEditorModal.svelte';
	import SpoilerGate from './SpoilerGate.svelte';
	import { Line } from 'svelte-chartjs';
	import { X } from '@lucide/svelte';
	import '#lib/chartjs/register.js';
	import { getDaisyColorRgb } from '#lib/chartjs/theme.js';
	import { themeApplyCount } from '#lib/stores/theme.js';
	import { onMount } from 'svelte';
	import type { ChartData, ChartOptions } from 'chart.js';

	const tz = getTimezone();
	const MEDIUM_LABEL_KEYS: Record<string, string> = Object.fromEntries(
		MEDIUM_OPTIONS.map((opt) => [opt.value, opt.labelKey])
	);

	let {
		book = $bindable(null),
		open = $bindable(false),
		onEdit,
		onDelete,
		onProgress,
		onSave
	}: {
		book?: Book | null;
		open?: boolean;
		onEdit?: (book: Book) => void;
		onDelete?: (id: number) => void;
		onProgress?: (bookId: number, currentPage: number) => void;
		onSave?: (book: Book) => void;
	} = $props();

	let blurbExpanded = $state(false);
	let confirmDelete = $state(false);
	let deleting = $state(false);
	let progressEntries: ReadingProgressEntry[] = $state([]);
	let currentPage = $state(0);
	let latestDbPage = $state(0);
	let progressLoading = $state(false);
	let logModalOpen = $state(false);
	let deletingEntry = $state<number | null>(null);
	let pendingDeleteEntry = $state<number | null>(null);
	let editingEntryId = $state<number | null>(null);
	let editingDate = $state('');

	// Reading sessions (re-reads)
	let sessions = $state<ReadingSession[]>([]);
	let sessionsLoading = $state(false);
	let activeSessionId = $state<number | null>(null);
	let readAgainLoading = $state(false);
	let addSessionOpen = $state(false);
	let addSessionStatus = $state<ReadingStatus>('read');
	let addSessionStarted = $state('');
	let addSessionFinished = $state('');
	let addSessionSaving = $state(false);
	let editingSessionId = $state<number | null>(null);
	let deletingSessionId = $state<number | null>(null);
	let confirmDeleteSession = $state<number | null>(null);

	// Review (one markdown review per book)
	let review = $state<BookReview | null>(null);
	let reviewLoaded = $state(false);
	// A failed fetch is not "no review". Painting the empty state over a review
	// that is only unreachable would offer to write one and then silently
	// replace what is stored.
	let reviewError = $state(false);
	let reviewEditorOpen = $state(false);
	let reviewExpanded = $state(false);
	// Reviews are fetched per book. Switching books while a request is in
	// flight must never paint the previous or the next book's review, so each
	// response is checked against the book it belongs to before it is applied.
	let reviewRequestBookId: number | null = null;
	const REVIEW_PREVIEW_LENGTH = 320;

	const reviewExcerpt = $derived(review === null ? '' : spoilerSafeExcerpt(review.body));
	const reviewPreviewTruncated = $derived(reviewExcerpt.length > REVIEW_PREVIEW_LENGTH);

	const currentSession = $derived(sessions.find((s) => s.is_current) ?? sessions[0] ?? null);
	const showReadAgain = $derived(
		book != null && (book.reading_status === 'read' || book.reading_status === 'did_not_finish')
	);

	const progressPercent = $derived(
		book?.page_count && currentPage > 0 ? Math.round((currentPage / book.page_count) * 100) : 0
	);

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

	function splitTags(raw: string | null): string[] {
		if (!raw) return [];
		return raw
			.split(',')
			.map((tag) => tag.trim())
			.filter(Boolean);
	}

	async function loadProgress() {
		if (!book) return;
		progressLoading = true;
		try {
			progressEntries = await api.books.progress.list(book.id, activeSessionId);
			if (progressEntries.length > 0) {
				currentPage = progressEntries[0].page;
				latestDbPage = progressEntries[0].page;
			} else {
				currentPage = 0;
				latestDbPage = 0;
			}
		} catch {
			progressEntries = [];
			currentPage = 0;
			latestDbPage = 0;
		} finally {
			progressLoading = false;
		}
	}

	async function loadSessions() {
		if (!book) return;
		sessionsLoading = true;
		try {
			sessions = await api.books.sessions.list(book.id);
			activeSessionId = currentSession?.id ?? null;
		} catch {
			sessions = [];
			activeSessionId = null;
		} finally {
			sessionsLoading = false;
		}
	}

	async function loadSessionsAndProgress() {
		if (!book) return;
		await loadSessions();
		await loadProgress();
	}

	async function loadReview(bookId: number) {
		reviewRequestBookId = bookId;
		reviewLoaded = false;
		reviewError = false;
		try {
			const result = await api.books.review.get(bookId);
			if (reviewRequestBookId !== bookId) return;
			review = result;
		} catch {
			if (reviewRequestBookId !== bookId) return;
			// Stay unknown rather than claiming there is nothing to show, and
			// leave the stored review out of reach until it can be read again.
			review = null;
			reviewError = true;
		} finally {
			if (reviewRequestBookId === bookId) reviewLoaded = true;
		}
	}

	/** The book the review state currently belongs to, for the retry button. */
	function retryReview() {
		if (book) void loadReview(book.id);
	}

	function openReviewEditor() {
		reviewExpanded = false;
		reviewEditorOpen = true;
	}

	function handleReviewSaved(next: BookReview) {
		review = next;
		reviewExpanded = false;
	}

	async function readAgain() {
		if (!book || readAgainLoading) return;
		readAgainLoading = true;
		try {
			const result = await api.books.sessions.readAgain(book.id);
			book = result.book;
			currentPage = 0;
			latestDbPage = 0;
			progressEntries = [];
			onProgress?.(book.id, 0);
			onSave?.(result.book);
			await loadSessionsAndProgress();
			toasts.add($_('book.readAgain'), 'success', 2000);
		} catch (e: unknown) {
			toasts.add(
				e instanceof Error ? e.message : $_('common.actionFailed', { values: { action: $_('book.readAgain') } }),
				'error'
			);
		} finally {
			readAgainLoading = false;
		}
	}

	async function saveNewSession() {
		if (!book || addSessionSaving) return;
		addSessionSaving = true;
		try {
			const payload: { status: ReadingStatus; date_started: string | null; date_finished: string | null } = {
				status: addSessionStatus,
				date_started: addSessionStarted ? fromDateInputValue(addSessionStarted, tz) : null,
				date_finished: addSessionFinished ? fromDateInputValue(addSessionFinished, tz) : null
			};
			let result;
			if (editingSessionId !== null) {
				result = await api.books.sessions.update(book.id, editingSessionId, payload);
			} else {
				result = await api.books.sessions.create(book.id, payload);
			}
			book = result.book;
			onSave?.(result.book);
			addSessionOpen = false;
			addSessionStarted = '';
			addSessionFinished = '';
			editingSessionId = null;
			await loadSessionsAndProgress();
		} catch (e: unknown) {
			toasts.add(
				e instanceof Error ? e.message : $_('common.actionFailed', { values: { action: $_('book.addPastReading') } }),
				'error'
			);
		} finally {
			addSessionSaving = false;
		}
	}

	async function deleteSession(sessionId: number) {
		if (!book || deletingSessionId !== null) return;
		deletingSessionId = sessionId;
		try {
			const updated = await api.books.sessions.remove(book.id, sessionId);
			book = { ...updated };
			confirmDeleteSession = null;
			onSave?.(updated);
			await loadSessionsAndProgress();
		} catch (e: unknown) {
			toasts.add(
				e instanceof Error ? e.message : $_('common.actionFailed', { values: { action: $_('book.sessionDelete') } }),
				'error'
			);
		} finally {
			deletingSessionId = null;
		}
	}

	function sessionStatusLabel(s: ReadingSession): string {
		if (s.is_current || s.status === 'currently_reading') return $_('status.currently_reading');
		if (s.status === 'read') return $_('status.read');
		if (s.status === 'did_not_finish') return $_('status.did_not_finish');
		return $_('status.want_to_read');
	}

	function openAddSession() {
		addSessionStatus = 'read';
		addSessionStarted = '';
		addSessionFinished = '';
		editingSessionId = null;
		addSessionOpen = true;
	}

	function openEditSession(s: ReadingSession) {
		addSessionStatus = s.status === 'currently_reading' ? 'read' : s.status;
		addSessionStarted = s.date_started ? toDateInputValue(s.date_started, tz) : '';
		addSessionFinished = s.date_finished ? toDateInputValue(s.date_finished, tz) : '';
		editingSessionId = s.id;
		addSessionOpen = true;
	}

	async function saveProgress() {
		if (!book || !book.page_count || !Number.isInteger(currentPage) || currentPage === latestDbPage) return;
		try {
			const entry = await api.books.progress.create(book.id, currentPage);
			latestDbPage = currentPage;
			progressEntries = [entry, ...progressEntries.filter((e) => e.id !== entry.id)];
			chartRenderKey += 1;
			onProgress?.(book.id, currentPage);
		} catch (e: unknown) {
			toasts.add(
				e instanceof Error ? e.message : $_('common.actionFailed', { values: { action: $_('common.save') } }),
				'error'
			);
		}
	}

	function handlePageBlur(event: Event) {
		// The numeric text is transient while typing (see handlePageInput):
		// restore the last committed value in the DOM, then save only if a
		// valid committed change is pending.
		(event.currentTarget as HTMLInputElement).value = String(currentPage);
		void saveProgress();
	}

	// Select the whole current-page value whenever the input receives
	// focus or is clicked, so typing immediately replaces it instead of
	// appending to the existing number. Pointer-up is included because a
	// click first collapses the selection to the caret position, and the
	// click handler then re-selects after that placement.
	function selectAllPageInput(event: Event) {
		(event.currentTarget as HTMLInputElement).select();
	}

	function handlePageInput(event: Event) {
		const target = event.target as HTMLInputElement;
		if (target.value === '') return;

		let value = parseInt(target.value, 10);
		if (Number.isNaN(value)) return;

		if (book?.page_count && value > book.page_count) {
			value = book.page_count;
		}
		if (value < 0) {
			value = 0;
		}

		currentPage = value;
		target.value = String(value);
	}

	function handleSliderInput(event: Event) {
		const target = event.target as HTMLInputElement;
		currentPage = parseInt(target.value, 10);
	}

	async function deleteLogEntry(entryId: number) {
		if (!book || deletingEntry !== null) return;
		deletingEntry = entryId;
		try {
			await api.books.progress.delete(book.id, entryId);
			progressEntries = progressEntries.filter((e) => e.id !== entryId);
			if (progressEntries.length > 0) {
				currentPage = progressEntries[0].page;
				latestDbPage = progressEntries[0].page;
			} else {
				currentPage = 0;
				latestDbPage = 0;
			}
			onProgress?.(book.id, currentPage);
		} catch (e: unknown) {
			toasts.add(
				e instanceof Error ? e.message : $_('common.actionFailed', { values: { action: $_('common.delete') } }),
				'error'
			);
		} finally {
			deletingEntry = null;
		}
	}

	function handleProgressLogDelete(entryId: number) {
		pendingDeleteEntry = entryId;
	}

	function cancelDeleteEntry() {
		pendingDeleteEntry = null;
	}

	function startEditEntry(entry: ReadingProgressEntry) {
		editingEntryId = entry.id;
		editingDate = toDateTimeInputValue(entry.created_at, tz);
	}

	function cancelEditEntry() {
		editingEntryId = null;
		editingDate = '';
	}

	async function saveEditEntry(entry: ReadingProgressEntry) {
		if (!editingDate) return;
		const created_at = fromDateTimeInputValue(editingDate, tz);
		if (!created_at || created_at === entry.created_at) {
			editingEntryId = null;
			editingDate = '';
			return;
		}
		try {
			const updated = await api.books.progress.update(entry.book_id, entry.id, { created_at });
			progressEntries = progressEntries.map((e) => (e.id === entry.id ? { ...e, created_at: updated.created_at } : e));
		} catch (e: unknown) {
			toasts.add(
				e instanceof Error ? e.message : $_('common.actionFailed', { values: { action: $_('common.save') } }),
				'error'
			);
		} finally {
			editingEntryId = null;
			editingDate = '';
		}
	}

	function openEdit() {
		if (!book) return;
		open = false;
		onEdit?.(book);
	}

	async function deleteBook() {
		if (!book) return;
		deleting = true;
		try {
			await api.books.delete(book.id);
			onDelete?.(book.id);
			open = false;
		} catch (e: unknown) {
			toasts.add(
				e instanceof Error
					? e.message
					: $_('common.actionFailed', { values: { action: $_('common.delete') } }),
				'error'
			);
		} finally {
			deleting = false;
		}
	}

	// Rating saves are serialized and coalesced per book: at most one PATCH
	// per book is in flight; rapid commits overwrite a single queued value
	// instead of firing concurrent requests. Each book's confirmed baseline
	// lives in its own state entry, so a failure for one book can never
	// revert (or be overwritten by) another book's value, and responses
	// always settle on the newest user intent.
	type RatingSaveState = {
		inFlight: boolean;
		queued: number | null | undefined;
		confirmed: number | null;
		target: Book;
	};
	const ratingSaveStates = new Map<number, RatingSaveState>();

	async function saveRating(newRating: number | null) {
		if (!book) return;
		const target = book;
		const targetId = target.id;
		let state = ratingSaveStates.get(targetId);
		if (!state) {
			state = { inFlight: false, queued: undefined, confirmed: target.rating ?? null, target };
			ratingSaveStates.set(targetId, state);
		}
		state.target = target;
		if (!state.inFlight && state.queued === undefined) {
			// Idle for this book: refresh the rollback baseline from the
			// current object in case it was changed outside this dialog.
			state.confirmed = target.rating ?? null;
		}
		target.rating = newRating;
		if (state.inFlight) {
			state.queued = newRating;
			return;
		}
		state.inFlight = true;
		let valueToSend: number | null = newRating;
		try {
			for (;;) {
				try {
					const updated = await api.books.update(targetId, { rating: valueToSend });
					state.confirmed = updated.rating;
					if (state.queued === undefined) {
						state.target.rating = updated.rating;
						if (book?.id === targetId) {
							book.rating = updated.rating;
						}
						toasts.add($_('common.ratingSaved'), 'success', 2000);
					}
				} catch (e: unknown) {
					if (state.queued === undefined) {
						state.target.rating = state.confirmed;
						if (book?.id === targetId) {
							book.rating = state.confirmed;
						}
						toasts.add(
							e instanceof Error
								? e.message
								: $_('common.actionFailed', { values: { action: $_('common.rating') } }),
							'error'
						);
					}
					// With a newer value queued, its send below decides the
					// final outcome; this superseded failure stays silent.
				}
				if (state.queued === undefined) break;
				valueToSend = state.queued;
				state.queued = undefined;
			}
		} finally {
			state.inFlight = false;
		}
	}

	const uniqueDays = $derived.by(() => {
		const seen = new Set<string>();
		return progressEntries.filter((e) => {
			const day = formatDate(e.created_at, tz);
			if (seen.has(day)) return false;
			seen.add(day);
			return true;
		}).reverse();
	});

	const lineChartData = $derived.by(() => {
		if (uniqueDays.length < 1) return { data: [] as Array<{ x: number; y: number }> };
		const oldestEntry = uniqueDays[0];
		const useStartDate = !!book?.date_started && new Date(book.date_started).getTime() < new Date(oldestEntry.created_at).getTime();
		const rawStart = useStartDate ? book?.date_started : (book?.date_added ?? null);
		if (!rawStart) return { data: [] as Array<{ x: number; y: number }> };
		const virtualEntry: ReadingProgressEntry = {
			id: 0,
			book_id: book?.id ?? 0,
			page: 0,
			created_at: rawStart,
			updated_at: rawStart
		};
		const entries = [virtualEntry, ...uniqueDays];
		return {
			data: entries.map((e) => ({ x: new Date(e.created_at).getTime(), y: e.page })),
		};
	});

	let lineChart = $state<import('chart.js').Chart<'line'> | null>(null);
	let _themeSignal = $state(0);
	let chartRenderKey = $state(0);

	onMount(() => {
		return themeApplyCount.subscribe((n: number) => {
			_themeSignal = n;
		});
	});

	// Force a full re-mount of the chart after the progress log modal closes so the
	// graph is painted from scratch the same way it is when the detail drawer opens.
	$effect(() => {
		if (logModalOpen) {
			return () => {
				chartRenderKey += 1;
			};
		}
	});

	const lineChartConfig = $derived.by<ChartData<'line'>>(() => {
		void _themeSignal;
		return {
			datasets: [
				{
					label: $_('book.currentPage'),
					data: lineChartData.data,
					parsing: false,
					borderColor: getDaisyColorRgb('primary'),
					backgroundColor: getDaisyColorRgb('primary'),
					tension: 0.4,
					pointRadius: 4,
					pointHoverRadius: 6,
					fill: false,
				},
			],
		};
	});

	const lineChartOptions = $derived.by<ChartOptions<'line'>>(() => {
		void _themeSignal;
		return {
			responsive: true,
			maintainAspectRatio: false,
			animation: { duration: 0 },
			plugins: {
				legend: { display: false },
				tooltip: {
					mode: 'index' as const,
					intersect: false,
				},
			},
			scales: {
				x: {
					type: 'time',
					time: {
						displayFormats: { day: 'MMM D' },
						tooltipFormat: 'YYYY-MM-DD HH:mm',
					},
					grid: { display: false },
					ticks: {
						maxTicksLimit: 6,
						color: getDaisyColorRgb('base-content'),
					},
				},
				y: {
					beginAtZero: true,
					suggestedMax: book?.page_count ?? 1,
					grace: '5%',
					grid: {
						color: getDaisyColorRgb('base-200'),
					},
					ticks: {
						color: getDaisyColorRgb('base-content'),
					},
				},
			},
		};
	});

	// ── Android back button: close drawer instead of navigating away ──────────
	let _popClosed = false;

	$effect(() => {
		if (open) {
			history.pushState(null, '');
			_popClosed = false;

			const onPop = () => {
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
		if (open && book) {
			confirmDelete = false;
			blurbExpanded = false;
			addSessionOpen = false;
			confirmDeleteSession = null;
			void loadSessionsAndProgress();
		}
		if (!open && book && currentPage !== latestDbPage) {
			void saveProgress();
		}
	});

	// The review belongs to the book id, not to the book object: saving a rating
	// replaces the book object, and that must not trigger another review fetch.
	const currentBookId = $derived(book?.id);

	$effect(() => {
		const id = open ? currentBookId : undefined;
		if (id === undefined || id === null) return;
		reviewExpanded = false;
		reviewEditorOpen = false;
		void loadReview(id);
	});

	// Close on Escape right away — the backdrop only receives key events
	// after it has been clicked, so listen at the window level instead.
	// The review editor brings its own Escape handler, so this one stays out of
	// its way while that modal is open; the progress log still closes first.
	$effect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== 'Escape') return;
			if (reviewEditorOpen) {
				return;
			} else if (logModalOpen) {
				logModalOpen = false;
			} else if (addSessionOpen) {
				addSessionOpen = false;
			} else {
				open = false;
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});
</script>

{#if open && book}
	<div class="fixed inset-0 bg-black/40 z-40"></div>

	<div role="dialog" aria-label={book.title} class="fixed top-0 right-0 h-full w-full max-w-md bg-base-100 shadow-xl z-50 flex flex-col overflow-hidden">
		<div class="flex items-center justify-between p-4 border-b border-base-200 shrink-0">
			<div class="min-w-0 flex-1">
				<h2 class="text-lg font-bold">{book.title}</h2>
				{#if book.subtitle}
					<p class="text-sm text-base-content/50 italic">{book.subtitle}</p>
				{/if}
			</div>
			<button
				class="btn btn-ghost btn-sm btn-circle shrink-0"
				onclick={() => (open = false)}
				aria-label={$_('common.close')}
			><X class="w-4 h-4" /></button>
		</div>

		{#if book.cover_url}
			<div class="shrink-0 px-4 pt-4 pb-2">
				<div class="rounded-lg bg-base-200 overflow-hidden aspect-[2/3] w-40 mx-auto">
					<img
						src={book.cover_url}
						alt={$_('book.coverOf', { values: { title: book.title } })}
						class="w-full h-full object-cover"
					/>
				</div>
			</div>
		{/if}

		<div class="px-4 pb-4 flex-1 min-h-0 overflow-y-auto flex flex-col gap-4">
			<div class="flex items-start justify-between gap-2">
				<div class="text-sm text-base-content/70 min-w-0 break-words">{formatAuthors(book.authors, book.author ?? '-')}</div>
				<div class="flex items-center gap-2 shrink-0">
					{#if (book.read_count ?? 0) >= 2}
						<span
							class="tooltip tooltip-bottom"
							data-tip={$_('book.readCount', { values: { count: book.read_count } })}
						>
							<span class="badge badge-sm badge-outline badge-primary">×{book.read_count}</span>
						</span>
					{/if}
					<span class="badge badge-sm {STATUS_BADGE[book.reading_status]} whitespace-nowrap">{$_(STATUS_LABEL_KEYS[book.reading_status])}</span>
				</div>
			</div>

			{#if showReadAgain}
				<div class="-mt-2">
					<button
						type="button"
						class="btn btn-ghost btn-xs text-primary"
						disabled={readAgainLoading}
						onclick={() => void readAgain()}
					>
						{readAgainLoading ? $_('common.loadingEllipsis') : $_('book.readAgain')}
					</button>
				</div>
			{/if}

			<div class="text-sm">
				<div class="text-xs text-base-content/60">{$_('book.isbn')}</div>
				<div class="font-mono break-all">{book.isbn ?? '-'}</div>
			</div>

			<div>
				<div class="text-xs text-base-content/60 mb-1">{$_('common.rating')}</div>
				<StarRating value={book.rating} onChange={(v) => saveRating(v)} />
			</div>

			<div class="grid grid-cols-2 gap-3 text-sm">
				<div>
					<div class="text-xs text-base-content/60">{$_('book.language')}</div>
					<div>{formatLanguageCode(book.language, $locale ?? 'en')}</div>
				</div>
				<div>
					<div class="text-xs text-base-content/60">{$_('book.publisher')}</div>
					<div>{book.publisher ?? '-'}</div>
				</div>
				<div>
					<div class="text-xs text-base-content/60">{$_('book.year')}</div>
					<div>{book.published_year ?? '-'}</div>
				</div>
				<div>
					<div class="text-xs text-base-content/60">{$_('book.pages')}</div>
					<div>{book.page_count ?? '-'}</div>
				</div>
				{#if book.series?.trim()}
					<div>
						<div class="text-xs text-base-content/60">{$_('book.series')}</div>
						<div>{book.series}</div>
					</div>
				{/if}
				<!-- An unset series, volume or tags value gets no cell at all, the way an
				     unset medium already does, so the grid holds only what the owner
				     actually filled in. The guards are independent: a name is worth
				     showing without a number beside it. The volume guard is a null check
				     and never truthiness, because a volume number of zero is a real
				     position (plan 93 D8) and a plain `{book.volume_number}` would drop
				     it. The series guard trims for the same reason the backend trims: a
				     name of spaces is no name. -->
				{#if book.volume_number != null}
					<div>
						<div class="text-xs text-base-content/60">{$_('book.volume')}</div>
						<div>{book.volume_number}</div>
					</div>
				{/if}
				<div>
					<div class="text-xs text-base-content/60">{$_('book.dateStarted')}</div>
					<div>{book.date_started ? formatDate(book.date_started, tz) : '-'}</div>
				</div>
				<div>
					<div class="text-xs text-base-content/60">{$_('book.dateFinished')}</div>
					<div>{book.date_finished ? formatDate(book.date_finished, tz) : '-'}</div>
				</div>
				<div>
					<div class="text-xs text-base-content/60">{$_('book.acquisitionStatus')}</div>
					<!-- Possession values are i18n key suffixes, so this badge builds its
					     key by hand; the medium badge below has to go through MEDIUM_OPTIONS
					     because medium values are display strings. Do not copy that lookup
					     here or bring back a switch over the enum. -->
					<div>{$_(`acquisition.${book.acquisition_status}`)}</div>
				</div>
				{#if book.medium}
					<div>
						<div class="text-xs text-base-content/60">{$_('book.medium')}</div>
						<div>{MEDIUM_LABEL_KEYS[book.medium] ? $_(MEDIUM_LABEL_KEYS[book.medium]) : book.medium}</div>
					</div>
				{/if}
				{#if splitTags(book.tags).length > 0}
					<div>
						<div class="text-xs text-base-content/60">{$_('book.tags')}</div>
						<div class="flex flex-wrap gap-1">
							{#each splitTags(book.tags) as tag (tag)}
								<span class="badge badge-outline badge-primary h-auto py-1 px-2 max-w-full whitespace-normal break-all leading-tight">{tag}</span>
							{/each}
						</div>
					</div>
				{/if}
			</div>

			<!-- Reading Progress Block -->
			<div class="border-t border-base-200 pt-4 {!book.page_count ? 'opacity-50 pointer-events-none' : ''}">
				<div class="text-xs text-base-content/60 mb-2">{$_('book.readingProgress')}</div>

				{#if !book.page_count}
					<p class="text-sm text-base-content/50 italic">{$_('book.setPageCountFirst')}</p>
				{:else if progressLoading}
					<div class="flex items-center gap-2 text-sm text-base-content/50">
						<span class="loading loading-spinner loading-xs"></span>
						{$_('common.loadingEllipsis')}
					</div>
				{:else}
					<div class="text-center mb-3">
						<span class="text-2xl font-bold text-primary">{progressPercent}%</span>
						<span class="text-sm text-base-content/50 ml-2">{currentPage} / {$_('book.pagesCount', { values: { count: book.page_count } })}</span>
					</div>

					<input
						type="range"
						name="progress-range"
						min="0"
						max={book.page_count}
						class="range range-primary"
						value={currentPage}
						oninput={handleSliderInput}
						onchange={handlePageBlur}
					/>

					<div class="flex items-center justify-between mt-2">
						<div class="flex items-center gap-2">
							<input
								type="text"
								inputmode="numeric"
								pattern="[0-9]*"
								name="current-page"
								class="input input-bordered input-sm w-20 text-center"
								value={currentPage}
								aria-label={$_('book.currentPage')}
								onfocus={selectAllPageInput}
								onpointerup={selectAllPageInput}
								onclick={selectAllPageInput}
								oninput={handlePageInput}
								onblur={handlePageBlur}
							/>
							<span class="text-sm text-base-content/50">/ {book.page_count}</span>
						</div>
						<button
							type="button"
							class="btn btn-ghost btn-xs"
							onclick={() => (logModalOpen = true)}
						>{$_('book.progressLog')}</button>
					</div>
				{/if}
			</div>

	{#if lineChartData.data.length >= 2}
		<div class="border-t border-base-200 pt-3">
			<div class="text-xs text-base-content/60 mb-2">{$_('book.progressGraph')}</div>
			<div class="border border-base-300 rounded-xl bg-base-100 p-2" style="height: 200px;">
				{#key chartRenderKey}
					<Line bind:chart={lineChart} data={lineChartConfig} options={lineChartOptions} />
				{/key}
			</div>
		</div>
	{/if}

			{#if sessions.length >= 1}
				<div class="border-t border-base-200 pt-3">
					<div class="flex items-center justify-between mb-2">
						<div class="text-xs text-base-content/60">{$_('book.readingHistory')}</div>
						<button type="button" class="btn btn-ghost btn-xs" onclick={openAddSession}>
							{$_('book.addPastReading')}
						</button>
					</div>
					<div class="flex flex-col gap-1">
						{#each sessions as s (s.id)}
							<div class="flex items-center gap-2 rounded-lg bg-base-200/50 px-2 py-1.5">
								<div class="text-xs text-base-content/70 min-w-0 flex-1">
									<span>{s.date_started ? formatDate(s.date_started, tz) : '-'} – {s.date_finished ? formatDate(s.date_finished, tz) : $_('book.sessionStarted')}</span>
								</div>
								<span class="badge badge-xs badge-ghost shrink-0">{sessionStatusLabel(s)}</span>
								{#if s.is_reread}
									<span class="badge badge-xs badge-outline badge-primary shrink-0">{$_('book.sessionReread')}</span>
								{/if}
								{#if confirmDeleteSession === s.id}
									<div class="flex items-center gap-1">
										<button type="button" class="btn btn-error btn-xs" disabled={deletingSessionId !== null} onclick={() => void deleteSession(s.id)}>
											{$_('common.confirm')}
										</button>
										<button type="button" class="btn btn-ghost btn-xs" onclick={() => (confirmDeleteSession = null)}>
											{$_('common.cancel')}
										</button>
									</div>
								{:else}
									<button type="button" class="btn btn-ghost btn-xs" onclick={() => openEditSession(s)}>
										{$_('common.edit')}
									</button>
									<button
										type="button"
										class="btn btn-ghost btn-xs text-error"
										aria-label={$_('book.sessionDelete')}
										onclick={() => (confirmDeleteSession = s.id)}
									>
										{$_('common.delete')}
									</button>
								{/if}
							</div>
						{/each}
					</div>
				</div>
			{/if}

			<div>
				<div class="text-xs text-base-content/60 mb-1">{$_('book.notes')}</div>
				<div class="text-sm whitespace-pre-wrap break-words bg-base-200/50 rounded-xl p-3 min-h-12">
					{book.notes ?? '-'}
				</div>
			</div>

			<!-- Review: one compact section, edited in its own modal -->
			<div>
				<div class="flex items-center justify-between gap-2 mb-1">
					<div class="text-xs text-base-content/60">{$_('book.reviewHeading')}</div>
					<!-- After a failed read there is no way to tell whether a review
					     exists, so neither action is offered until it can be read. -->
					{#if reviewLoaded && !review && !reviewError}
						<button
							type="button"
							class="btn btn-ghost btn-xs text-primary"
							onclick={openReviewEditor}
						>{$_('book.reviewWrite')}</button>
					{:else if review}
						<button
							type="button"
							class="btn btn-ghost btn-xs"
							onclick={openReviewEditor}
							aria-label={$_('book.reviewEdit')}>{$_('common.edit')}</button
						>
					{/if}
				</div>
				{#if !reviewLoaded}
					<div
						class="bg-base-200/50 rounded-xl p-3 min-h-12 animate-pulse"
						role="status"
						aria-label={$_('book.reviewLoading')}
					></div>
				{:else if reviewError}
					<div class="bg-base-200/50 rounded-xl p-3 flex flex-col items-start gap-2">
						<p class="text-sm text-error" role="alert">{$_('book.reviewLoadFailed')}</p>
						<button type="button" class="btn btn-outline btn-xs" onclick={retryReview}
							>{$_('common.retry')}</button
						>
					</div>
				{:else if !review}
					<p class="text-sm text-base-content/50">{$_('book.reviewEmpty')}</p>
				{:else}
					<div class="bg-base-200/50 rounded-xl p-3 flex flex-col gap-2">
						{#if review.title}
							<h4 class="text-sm font-semibold break-words">{review.title}</h4>
						{/if}
						<SpoilerGate spoiler={review.contains_spoiler}>
							{#if reviewPreviewTruncated && !reviewExpanded}
								<!-- A plain excerpt, not the raw source: the source
								     would print both the markdown markers and any
								     inline spoiler in clear text. -->
								<p class="text-sm break-words">
									{reviewExcerpt.slice(0, REVIEW_PREVIEW_LENGTH)} […]
								</p>
								<button
									type="button"
									class="link link-primary text-xs"
									onclick={() => (reviewExpanded = true)}
								>{$_('common.readMore')}</button>
							{:else}
								<MarkdownContent
									source={review.body}
									label={$_('book.reviewHeading')}
									spoilerLabel={$_('book.reviewSpoilerReveal')}
								/>
								{#if reviewPreviewTruncated}
									<button
										type="button"
										class="link link-primary text-xs"
										onclick={() => (reviewExpanded = false)}
									>{$_('common.readLess')}</button>
								{/if}
							{/if}
							{#if review.quote}
								<blockquote
									class="border-l-2 border-base-300 pl-3 italic text-sm text-base-content/70 break-words"
								>
									{review.quote}
								</blockquote>
							{/if}
						</SpoilerGate>
						<div class="text-xs text-base-content/50">
							{$_('book.reviewUpdated', { values: { date: formatDate(review.updated_at, tz) } })}
						</div>
					</div>
				{/if}
			</div>

			{#if book.blurb}
				<div class="divider my-1"></div>
				<h3 class="text-sm font-semibold mb-2">{$_('book.about')}</h3>
				{@const MAX_BLURB_LENGTH = 300}
				{@const isTruncated = book.blurb.length > MAX_BLURB_LENGTH}
				{@const displayBlurb = blurbExpanded || !isTruncated
					? book.blurb
					: book.blurb.slice(0, MAX_BLURB_LENGTH) + '...'}
				<div class="text-sm whitespace-pre-wrap break-words bg-base-200/50 rounded-xl p-3">
					{displayBlurb}
					{#if isTruncated}
						<button
							type="button"
							class="link link-primary text-xs ml-2"
							onclick={() => (blurbExpanded = !blurbExpanded)}
						>
							{blurbExpanded ? $_('common.readLess') : $_('common.readMore')}
						</button>
					{/if}
				</div>
			{/if}
		</div>

		<div class="sticky bottom-0 bg-base-100 p-4 border-t border-base-200 flex gap-2">
			<button type="button" class="btn btn-primary btn-sm flex-1" onclick={openEdit}>{$_('common.edit')}</button>
			{#if !confirmDelete}
				<button
					type="button"
					class="btn btn-error btn-outline btn-sm"
					onclick={() => (confirmDelete = true)}
				>{$_('common.delete')}</button>
			{:else}
				<button type="button" class="btn btn-error btn-sm" disabled={deleting} onclick={deleteBook}
					>{deleting ? $_('common.deleting') : $_('common.confirm')}</button
				>
				<button type="button" class="btn btn-ghost btn-sm" onclick={() => (confirmDelete = false)}
					>{$_('common.cancel')}</button
				>
			{/if}
		</div>
	</div>

	<!-- Progress Log Modal -->
	{#if logModalOpen}
		<div class="fixed inset-0 bg-black/40 z-50"></div>
		<div class="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
			<div class="bg-base-100 rounded-xl shadow-xl max-w-sm w-full max-h-96 overflow-y-auto pointer-events-auto" role="dialog" aria-label={$_('book.progressLog')}>
				<div class="sticky top-0 bg-base-100 z-10 flex items-center justify-between p-4 border-b border-base-200">
					<h3 class="font-bold text-sm">{$_('book.progressLog')}</h3>
					<button
						type="button"
						class="btn btn-ghost btn-xs btn-circle"
						onclick={() => (logModalOpen = false)}
						aria-label={$_('common.close')}
					><X class="w-4 h-4" /></button>
				</div>
				<div class="p-4">
					{#if progressEntries.length === 0}
						<p class="text-sm text-base-content/60 text-center py-4">{$_('book.progressLogEmpty')}</p>
					{:else}
						<table class="table table-xs">
							<thead>
								<tr>
									<th>{$_('book.logDate')}</th>
									<th>{$_('book.logPage')}</th>
									<th></th>
								</tr>
							</thead>
							<tbody>
								{#each progressEntries as entry (entry.id)}
									<tr>
										<td class="text-xs">
											{#if editingEntryId === entry.id}
												<input type="datetime-local" class="input input-bordered input-xs w-full" bind:value={editingDate} />
											{:else}
												{formatDateTime(entry.created_at, tz)}
											{/if}
										</td>
										<td class="font-mono text-sm">{entry.page}</td>
										<td class="text-right">
											{#if pendingDeleteEntry === entry.id}
												<div class="flex flex-col items-end gap-1">
													<span class="text-xs text-base-content/60">{$_('book.deleteEntryConfirm')}</span>
													<div class="flex gap-1">
														<button
															type="button"
															class="btn btn-error btn-xs"
															disabled={deletingEntry === entry.id}
															onclick={() => { pendingDeleteEntry = null; void deleteLogEntry(entry.id); }}
														>
															{deletingEntry === entry.id ? '...' : $_('common.confirm')}
														</button>
														<button
															type="button"
															class="btn btn-ghost btn-xs"
															disabled={deletingEntry === entry.id}
															onclick={cancelDeleteEntry}
														>{$_('common.cancel')}</button>
													</div>
												</div>
											{:else if editingEntryId === entry.id}
												<button
													type="button"
													class="btn btn-primary btn-xs"
													disabled={deletingEntry !== null}
													onclick={() => void saveEditEntry(entry)}
												>{$_('book.saveEntry')}</button>
												<button
													type="button"
													class="btn btn-ghost btn-xs"
													disabled={deletingEntry !== null}
													onclick={cancelEditEntry}
												>{$_('common.cancel')}</button>
											{:else}
												<button
													type="button"
													class="btn btn-ghost btn-xs"
													disabled={deletingEntry !== null || editingEntryId !== null}
													onclick={() => startEditEntry(entry)}
												>{$_('book.editEntry')}</button>
												<button
													type="button"
													class="btn btn-ghost btn-xs text-error"
													disabled={deletingEntry !== null || editingEntryId !== null}
													onclick={() => handleProgressLogDelete(entry.id)}
												>
													{$_('book.deleteEntry')}
												</button>
											{/if}
										</td>
									</tr>
								{/each}
							</tbody>
						</table>
					{/if}
				</div>
			</div>
		</div>
	{/if}

	<!-- Add past reading modal -->
	{#if addSessionOpen}
		<div class="fixed inset-0 bg-black/40 z-50"></div>
		<div class="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
			<div class="bg-base-100 rounded-xl shadow-xl max-w-sm w-full pointer-events-auto" role="dialog" aria-label={$_('book.addPastReading')}>
				<div class="flex items-center justify-between p-4 border-b border-base-200">
					<h3 class="font-bold text-sm">{editingSessionId !== null ? $_('common.edit') : $_('book.addPastReading')}</h3>
					<button type="button" class="btn btn-ghost btn-xs btn-circle" onclick={() => (addSessionOpen = false)} aria-label={$_('common.close')}><X class="w-4 h-4" /></button>
				</div>
				<div class="p-4 flex flex-col gap-3">
					<label class="flex flex-col gap-1">
						<span class="label label-text">{$_('book.status')}</span>
						<select class="select select-bordered select-sm" bind:value={addSessionStatus}>
							<option value="read">{$_('status.read')}</option>
							<option value="did_not_finish">{$_('status.did_not_finish')}</option>
						</select>
					</label>
					<label class="flex flex-col gap-1">
						<span class="label label-text">{$_('book.dateStarted')}</span>
						<AdaptiveDateInput name="session_date_started" bind:value={addSessionStarted} ariaLabel={$_('book.dateStarted')} />
					</label>
					<label class="flex flex-col gap-1">
						<span class="label label-text">{$_('book.dateFinished')}</span>
						<AdaptiveDateInput name="session_date_finished" bind:value={addSessionFinished} ariaLabel={$_('book.dateFinished')} />
					</label>
					<div class="modal-action">
						<button type="button" class="btn btn-ghost btn-sm" onclick={() => (addSessionOpen = false)}>{$_('common.cancel')}</button>
						<button type="button" class="btn btn-primary btn-sm" disabled={addSessionSaving} onclick={() => void saveNewSession()}>
							{addSessionSaving ? $_('common.saving') : $_('common.save')}
						</button>
					</div>
				</div>
			</div>
		</div>
	{/if}

	{#if reviewEditorOpen && book}
		<ReviewEditorModal
			book={book}
			review={review}
			onClose={() => (reviewEditorOpen = false)}
			onSaved={handleReviewSaved}
			onDeleted={() => {
				review = null;
				reviewLoaded = true;
			}}
		/>
	{/if}
{/if}
