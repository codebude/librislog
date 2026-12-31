	<script lang="ts">
	import type { AcquisitionStatus, Book, DateConflict, Medium, ReadingStatus, StatusTransitionRequest, LibraryStats, SortField, SortOrder } from '#lib/types.js';
	import { api } from '#lib/api.js';
	import { ACQUISITION_OPTIONS, MEDIUM_OPTIONS } from '#lib/constants.js';
	import { _ } from '#lib/i18n/index.js';
	import { formatDate } from '#lib/date.js';
	import { getTimezone } from '#lib/stores/timezone.js';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { onMount, onDestroy, tick } from 'svelte';
	import { toasts } from '#lib/toasts.js';
	import { shouldShowActionToast } from '#lib/errors.js';
	import BookCard from '#lib/components/BookCard.svelte';
	import BookListItem from '#lib/components/BookListItem.svelte';
	import BookDetailDialog from '#lib/components/BookDetailDialog.svelte';
	import BookDrawer from '#lib/components/BookDrawer.svelte';
	import DateConflictDialog from '#lib/components/DateConflictDialog.svelte';
	import AddBookModal from '#lib/components/AddBookModal.svelte';
	import SearchBar from '#lib/components/SearchBar.svelte';
	import SearchHelp from '#lib/components/SearchHelp.svelte';
	import { BookOpen as BookOpenIcon, Book as BookIcon, Check, Library, X } from '@lucide/svelte';

	type Tab = { 
		status: ReadingStatus | 'all';
		labelKey: string;
		Icon: typeof BookOpenIcon;
	};

	const TABS: Tab[] = [
		{ status: 'want_to_read', labelKey: 'status.want_to_read', Icon: BookOpenIcon },
		{ status: 'currently_reading', labelKey: 'status.currently_reading', Icon: BookIcon },
		{ status: 'read', labelKey: 'status.read', Icon: Check },
		{ status: 'did_not_finish', labelKey: 'status.did_not_finish', Icon: X },
		{ status: 'all', labelKey: 'status.all', Icon: Library }
	];

	const STATUS_LABEL_KEYS: Record<string, string> = {
		want_to_read: 'status.want_to_read',
		currently_reading: 'status.currently_reading',
		read: 'status.read',
		did_not_finish: 'status.did_not_finish',
		all: 'status.all'
	};

	const PAGE_SIZE = 40;
	let activeStatus = $derived<ReadingStatus | 'all'>(page.url.searchParams.get('status') as ReadingStatus | 'all' ?? 'want_to_read');

	let requestedBookId = $derived.by(() => {
		const raw = page.url.searchParams.get('bookId');
		if (!raw) return null;
		const parsed = Number.parseInt(raw, 10);
		return Number.isNaN(parsed) ? null : parsed;
	});

	let books = $state<Book[]>([]);
	let progressMap = $state<Record<number, number>>({});
	let quickActionBookIds = $state<Set<number>>(new Set());
	// Sticky conflict toasts created by this page, keyed by book id so a
	// repeat conflict for the same book replaces rather than stacks. Their
	// Details actions capture Library-local state (openDetailView), so they
	// must not outlive this page: removed in onDestroy below.
	const stickyConflictToastIds = new Map<number, number>();
	let libraryRootEl = $state<HTMLDivElement | null>(null);
	let statusCounts = $state<LibraryStats | null>(null);
	let loading = $state(false);

	let loadingMore = $state(false);
	let hasMore = $state(true);
	let nextOffset = $state(0);

	let viewMode = $state<'large' | 'small' | 'list'>(typeof window !== 'undefined' && (localStorage.getItem('libraryViewMode') === 'small' || localStorage.getItem('libraryViewMode') === 'list')
		? localStorage.getItem('libraryViewMode') as 'large' | 'small' | 'list'
		: 'large');

	function setViewMode(mode: 'large' | 'small' | 'list') {
		viewMode = mode;
		if (typeof window !== 'undefined') {
			localStorage.setItem('libraryViewMode', mode);
		}
	}
	let totalCount = $state(0);
	let searchQuery = $state('');
	let acquisitionFilter = $state<AcquisitionStatus | ''>('');
	let mediumFilter = $state<Medium | ''>('');
	let smartSort = $state(true);
	let sort = $state<SortField>('date_added');
	let order = $state<SortOrder>('desc');
	let loadMoreAnchor = $state<HTMLDivElement | null>(null);
	let requestVersion = 0;
	let observer: IntersectionObserver | null = null;
	const numberFormatter = new Intl.NumberFormat();

	function formatCount(value: number | null): string {
		if (value === null) return '...';
		return numberFormatter.format(value);
	}

	function getStatusCount(status: ReadingStatus | 'all'): number | null {
		if (!statusCounts) return null;
		switch (status) {
			case 'want_to_read':
				return statusCounts.books_want_to_read;
			case 'currently_reading':
				return statusCounts.books_reading;
			case 'read':
				return statusCounts.books_read;
			case 'did_not_finish':
				return statusCounts.books_did_not_finish;
			case 'all':
				return statusCounts.total_books;
		}
	}

	async function refreshStatusCounts() {
		try {
			statusCounts = await api.books.stats();
		} catch {
			statusCounts = null;
		}
	}

	let selectedBook = $state<Book | null>(null);
	let detailOpen = $state(false);
	let drawerOpen = $state(false);
	let addBookOpen = $state(false);

	function changeTab(status: ReadingStatus | 'all') {
		if (status === activeStatus) return;
		void goto(`/library?status=${status}`);
	}

	async function fetchProgressForBatch(batch: Book[], version: number, replace = false) {
		const ids = batch.map((b) => b.id);
		if (ids.length === 0) {
			if (replace) {
				progressMap = {};
			}
			return;
		}

		const results = await api.books.progress.latest(ids);
		if (version !== requestVersion) return;

		const map: Record<number, number> = replace ? {} : { ...progressMap };
		for (const p of results) {
			map[p.book_id] = p.current_page;
		}
		progressMap = map;
	}

	async function maybePrefillViewport(version: number) {
		if (typeof window === 'undefined') return;
		let safety = 0;
		while (
			version === requestVersion &&
			hasMore &&
			!loadingMore &&
			document.documentElement.scrollHeight <= window.innerHeight + 240 &&
			safety < 4
		) {
			safety += 1;
			await loadMoreBooks();
		}
	}

	async function fetchBooks() {
		const version = ++requestVersion;
		// A load-more started under the previous version is now stale and its
		// finally block will not clear loadingMore (version guard), so reset it
		// here. The stale finally must stay guarded: clearing there could
		// clobber a newer load-more that legitimately started after this reset.
		loadingMore = false;
		loading = true;
		try {
			const response = await api.books.list({
				status: activeStatus === 'all' ? undefined : activeStatus,
				acquisition_status: acquisitionFilter || undefined,
				medium: mediumFilter || undefined,
				q: searchQuery || undefined,
				smart_sort: smartSort,
				sort,
				order,
				offset: 0,
				limit: PAGE_SIZE
			});
			if (version !== requestVersion) return;

			totalCount = response.total;
			books = response.books;
			nextOffset = response.books.length;
			hasMore = response.books.length === PAGE_SIZE;
			await fetchProgressForBatch(response.books, version, true);
			await maybePrefillViewport(version);
		} catch (e: unknown) {
			if (version !== requestVersion) return;
			const message = e instanceof Error ? e.message : $_('import.searchFailed');
			if (shouldShowActionToast(message)) {
				toasts.add(message, 'error');
			}
		} finally {
			// Guarded like loadMoreBooks: a stale fetch finishing late must not
			// clear the loading state of the newer fetch still in flight.
			if (version === requestVersion) {
				loading = false;
			}
		}
	}

	async function loadMoreBooks() {
		if (loadingMore || loading || !hasMore) return;
		const version = requestVersion;
		loadingMore = true;
		try {
			const response = await api.books.list({
				status: activeStatus === 'all' ? undefined : activeStatus,
				acquisition_status: acquisitionFilter || undefined,
				medium: mediumFilter || undefined,
				q: searchQuery || undefined,
				smart_sort: smartSort,
				sort,
				order,
				offset: nextOffset,
				limit: PAGE_SIZE
			});
			if (version !== requestVersion) return;

			books = [...books, ...response.books];
			nextOffset += response.books.length;
			hasMore = response.books.length === PAGE_SIZE;
			await fetchProgressForBatch(response.books, version);
		} catch (e: unknown) {
			if (version !== requestVersion) return;
			const message = e instanceof Error ? e.message : $_('import.searchFailed');
			if (shouldShowActionToast(message)) {
				toasts.add(message, 'error');
			}
		} finally {
			if (version === requestVersion) {
				loadingMore = false;
			}
		}
	}

	$effect(() => {
		void activeStatus;
		void searchQuery;
		void smartSort;
		void sort;
		void order;
		void acquisitionFilter;
		void mediumFilter;
		fetchBooks();
	});

	$effect(() => {
		const bookId = requestedBookId;
		if (!bookId) return;
		const match = books.find((b) => b.id === bookId);
		if (!match) return;
		selectedBook = match;
		detailOpen = true;
		drawerOpen = false;
	});

	function openDetailView(book: Book) {
		selectedBook = book;
		detailOpen = true;
		drawerOpen = false;
	}

	function openEditFromDetail(book: Book) {
		selectedBook = book;
		detailOpen = false;
		drawerOpen = true;
	}

	// List-only application of a book update: removes the book when it no
	// longer matches the active tab/filter, otherwise updates it in place,
	// and refreshes status counts. Returns whether the book was removed.
	// This deliberately does not touch selectedBook/detailOpen/drawerOpen,
	// so async completions (like the quick mark-read action) can never
	// rewrite or close a dialog the user has since opened for another book.
	function applyBookUpdateToList(updated: Book): boolean {
		const possessionMismatch =
			acquisitionFilter !== '' && updated.acquisition_status !== acquisitionFilter;
		const removed =
			(activeStatus !== 'all' && updated.reading_status !== activeStatus) ||
			possessionMismatch;
		if (removed) {
			books = books.filter((b) => b.id !== updated.id);
		} else {
			books = books.map((b) => b.id === updated.id ? updated : b);
		}
		void refreshStatusCounts();
		return removed;
	}

	function handleSave(updated: Book) {
		selectedBook = updated;
		if (applyBookUpdateToList(updated)) {
			detailOpen = false;
			drawerOpen = false;
		}
	}

	function handleProgressChange(bookId: number, currentPage: number) {
		progressMap = { ...progressMap, [bookId]: currentPage };
	}

	function setQuickActionPending(bookId: number, pending: boolean) {
		const next = new Set(quickActionBookIds);
		if (pending) {
			next.add(bookId);
		} else {
			next.delete(bookId);
		}
		quickActionBookIds = next;
	}

	// After a quick mark-read, the acted-on card either leaves the filtered
	// list or loses its menu trigger (its status is now read). Support
	// repetitive batch processing by moving focus deterministically to the
	// next eligible card's overflow trigger, else the previous eligible
	// one, else the results heading. Focus that the user deliberately moved
	// somewhere else in the meantime (for example via the toast's Details
	// action) is left alone.
	// Only focus on the acted-on card's own trigger (or nowhere, i.e. body
	// after it unmounted) counts as focus still owned by this quick action.
	// Focus deliberately moved to any other element, including another
	// card's trigger, must never be overridden.
	function focusIsOursFor(actedBookId: number): boolean {
		const active = document.activeElement;
		if (!active || active === document.body) return true;
		return (
			active.hasAttribute('data-overflow-trigger') &&
			active.getAttribute('data-overflow-trigger') === String(actedBookId)
		);
	}

	async function moveFocusAfterQuickAction(actedBookId: number, candidateIds: number[]) {
		await tick();
		if (!libraryRootEl) return;
		const actedTrigger = libraryRootEl.querySelector(
			`[data-overflow-trigger="${actedBookId}"]`
		);
		if (actedTrigger && document.activeElement === actedTrigger) return;
		if (!focusIsOursFor(actedBookId)) return;
		for (const candidateId of candidateIds) {
			const trigger = libraryRootEl.querySelector(
				`[data-overflow-trigger="${candidateId}"]`
			);
			// Skip disabled triggers (e.g. a card whose own quick action is
			// still pending) and continue to the next viable candidate.
			if (trigger instanceof HTMLButtonElement && !trigger.disabled) {
				trigger.focus();
				return;
			}
		}
		const heading = libraryRootEl.querySelector('#library-results-heading');
		if (heading instanceof HTMLElement) heading.focus();
	}

	// On failure the acted-on card stays put, but pending had disabled its
	// trigger and dropped focus to body. Give focus back to that trigger
	// once pending clears, unless the user deliberately moved it elsewhere.
	async function restoreFocusToActedTrigger(actedBookId: number) {
		await tick();
		if (!libraryRootEl || !focusIsOursFor(actedBookId)) return;
		const trigger = libraryRootEl.querySelector(
			`[data-overflow-trigger="${actedBookId}"]`
		);
		if (trigger instanceof HTMLButtonElement && !trigger.disabled) {
			trigger.focus();
		}
	}

	async function handleQuickMarkRead(book: Book) {
		if (quickActionBookIds.has(book.id)) return;
		const eligibleIds = books
			.filter(
				(b) => b.reading_status === 'want_to_read' || b.reading_status === 'currently_reading'
			)
			.map((b) => b.id);
		const actedIndex = eligibleIds.indexOf(book.id);
		const focusCandidates =
			actedIndex >= 0
				? [
						...eligibleIds.slice(actedIndex + 1),
						...eligibleIds.slice(0, actedIndex).reverse()
					]
				: eligibleIds;
		setQuickActionPending(book.id, true);
		let actionFailed = false;
		try {
			// Always resolve real progress before mutating anything when the
			// book has pages: the cached map can be stale (or not loaded
			// yet), and guessing would duplicate a 100% entry or skip a
			// needed one. A failed lookup aborts without a status change.
			let knownProgress = progressMap[book.id];
			if (book.page_count && book.page_count > 0) {
				try {
					const [latest] = await api.books.progress.latest([book.id]);
					knownProgress = latest?.current_page ?? 0;
					handleProgressChange(book.id, knownProgress);
				} catch (e: unknown) {
					actionFailed = true;
					const message =
						e instanceof Error
							? e.message
							: $_('common.actionFailed', { values: { action: $_('common.save') } });
					if (shouldShowActionToast(message)) {
						toasts.add(message, 'error');
					}
					return;
				}
			}

			const transition = await api.books.transitionStatus(book.id, { new_status: 'read' });
			if (transition.date_conflict) {
				// Nothing was mutated server-side. Open the existing detail
				// flow instead of forcing a date, unless the user has since
				// opened a detail/drawer for a book: never re-target it here,
				// just offer the book via the toast's Details action.
				const conflictMessage = $_('book.quickMarkReadConflict', {
					values: { title: book.title }
				});
				if (detailOpen || drawerOpen) {
					// Another book's dialog/drawer is open: leave it untouched
					// and use a persistent (sticky) toast whose Details action
					// lets the user switch to the conflicted book deliberately.
					// Track its id (replacing any previous sticky toast for
					// this book) so onDestroy can remove exactly this page's
					// sticky toasts; ordinary toasts are untouched.
					const previousToastId = stickyConflictToastIds.get(book.id);
					if (previousToastId !== undefined) toasts.remove(previousToastId);
					const toastId = toasts.add(conflictMessage, 'info', Infinity, {
						label: $_('book.quickMarkReadDetails'),
						onClick: () => {
							stickyConflictToastIds.delete(book.id);
							openDetailView(transition.book);
						}
					});
					stickyConflictToastIds.set(book.id, toastId);
				} else {
					openDetailView(transition.book);
					toasts.add(conflictMessage, 'info', 6000);
				}
				return;
			}

			const updated = transition.book;
			let progressRecorded = false;
			let progressFailed = false;
			if (
				updated.page_count &&
				updated.page_count > 0 &&
				knownProgress !== undefined &&
				knownProgress < updated.page_count
			) {
				try {
					await api.books.progress.create(book.id, updated.page_count);
					progressRecorded = true;
				} catch {
					progressFailed = true;
				}
			}

			applyBookUpdateToList(updated);
			// If this same book's detail dialog was opened while the action
			// was in flight, refresh it to the returned book. An open edit
			// drawer (even for the same book) keeps its unsaved state
			// untouched, and another book's dialog is never re-targeted.
			if (detailOpen && !drawerOpen && selectedBook?.id === updated.id) {
				selectedBook = updated;
			}
			if (progressRecorded) handleProgressChange(book.id, updated.page_count!);
			await moveFocusAfterQuickAction(book.id, focusCandidates);

			const detailsAction = {
				label: $_('book.quickMarkReadDetails'),
				onClick: () => openDetailView(updated)
			};
			if (progressFailed) {
				toasts.add(
					$_('book.quickMarkReadPartial', { values: { title: book.title } }),
					'warning',
					6000,
					detailsAction
				);
			} else if (!updated.page_count) {
				toasts.add(
					$_('book.quickMarkReadNoPages', { values: { title: book.title } }),
					'success',
					6000,
					detailsAction
				);
			} else {
				toasts.add(
					$_('book.quickMarkReadDone', { values: { title: book.title } }),
					'success',
					6000,
					detailsAction
				);
			}
		} catch (e: unknown) {
			actionFailed = true;
			const message =
				e instanceof Error ? e.message : $_('common.actionFailed', { values: { action: $_('common.save') } });
			if (shouldShowActionToast(message)) {
				toasts.add(message, 'error');
			}
		} finally {
			setQuickActionPending(book.id, false);
			if (actionFailed) await restoreFocusToActedTrigger(book.id);
		}
	}

	// Quick "mark as currently reading" (Library menu, want_to_read books
	// only). The behaviour mirrors the edit drawer's status transition:
	// same endpoint, same payloads, and on a date_conflict the same shared
	// DateConflictDialog with the same keep/use-suggested resolutions.
	type CurrentlyReadingResolution = {
		forceDateStarted?: string;
		skipAutoDateStarted?: boolean;
		clearDateStarted?: boolean;
	};

	let quickConflictOpen = $state(false);
	let quickConflictField = $state<DateConflict['field']>('date_started');
	let quickConflictExisting = $state<string | null>(null);
	let quickConflictSuggested = $state<string | null>(null);
	// Settles the in-flight handler with the user's dialog decision
	// (null = cancel). Set when the dialog opens, cleared when it closes.
	let quickConflictResolve: ((resolution: CurrentlyReadingResolution | null) => void) | null =
		null;

	function requestCurrentlyReading(
		book: Book,
		resolution: CurrentlyReadingResolution = {}
	): Promise<Awaited<ReturnType<typeof api.books.transitionStatus>>> {
		const body: StatusTransitionRequest = { new_status: 'currently_reading' };
		if (resolution.forceDateStarted !== undefined) {
			body.force_date_started = resolution.forceDateStarted;
		}
		if (resolution.skipAutoDateStarted) {
			body.skip_auto_date_started = true;
		}
		if (resolution.clearDateStarted) {
			body.clear_date_started = true;
		}
		return api.books.transitionStatus(book.id, body);
	}

	// Opens the shared conflict dialog for a conflict reported by a quick
	// currently-reading transition and waits for the decision. While it is
	// open the acting card stays pending, the page-level single flight in
	// handleQuickMarkCurrentlyReading holds off every other quick
	// currently-reading action, and the server has mutated nothing.
	function awaitQuickConflictResolution(conflict: DateConflict): Promise<CurrentlyReadingResolution | null> {
		quickConflictField = conflict.field;
		quickConflictExisting = conflict.existing_date;
		quickConflictSuggested = conflict.suggested_date;
		quickConflictOpen = true;
		return new Promise((resolve) => {
			quickConflictResolve = (resolution) => {
				quickConflictResolve = null;
				quickConflictOpen = false;
				quickConflictExisting = null;
				quickConflictSuggested = null;
				resolve(resolution);
			};
		});
	}

	function resolveQuickConflict(resolution: CurrentlyReadingResolution | null) {
		quickConflictResolve?.(resolution);
	}

	// Page-level single flight for the quick currently-reading action. The
	// dialog and its resolver slot are shared page state, so two books'
	// actions must never be in flight at once: the second would overwrite
	// (orphan) the first book's resolver and leave its card pending until
	// reload. This flag is set synchronously on entry, before the first
	// await, because the dangerous window is the first request still being
	// in flight, when quickConflictResolve is still null; guarding on
	// quickConflictResolve alone would not cover it. A refused second
	// action starts nothing (no pending, no request), so the second card
	// is left completely untouched and the action can simply be retried
	// once the dialog closes. Quick mark-read needs no such guard: its
	// conflict branch never opens a shared dialog or awaits the user, it
	// routes to the detail view or a toast and returns.
	let quickConflictInFlight = false;

	async function handleQuickMarkCurrentlyReading(book: Book) {
		if (quickConflictInFlight || quickActionBookIds.has(book.id)) return;
		let actionFailed = false;
		let cancelled = false;
		try {
			// Check (above) and set stay adjacent and synchronous, before
			// the first await, so no second action can slip through the
			// guard. The assignment sits inside the try so that every
			// statement that follows it is covered by the finally clearing
			// the flag: a synchronous throw before the first await (for
			// example in the focus-candidate computation below) cannot
			// strand the flag and disable the action for every card.
			quickConflictInFlight = true;
			const eligibleIds = books
				.filter(
					(b) => b.reading_status === 'want_to_read' || b.reading_status === 'currently_reading'
				)
				.map((b) => b.id);
			const actedIndex = eligibleIds.indexOf(book.id);
			const focusCandidates =
				actedIndex >= 0
					? [
							...eligibleIds.slice(actedIndex + 1),
							...eligibleIds.slice(0, actedIndex).reverse()
						]
					: eligibleIds;
			setQuickActionPending(book.id, true);
			let transition = await requestCurrentlyReading(book);
			while (transition.date_conflict) {
				// Nothing was mutated server-side; mirror the drawer's
				// dialog resolutions until one succeeds or the user
				// cancels. A resolution re-issuing the transition can
				// report another conflict, which reopens the dialog with
				// the new dates (as BookDrawer.applyPendingTransition does).
				const resolution = await awaitQuickConflictResolution(transition.date_conflict);
				if (!resolution) {
					cancelled = true;
					return;
				}
				transition = await requestCurrentlyReading(book, resolution);
			}

			const updated = transition.book;
			applyBookUpdateToList(updated);
			// Same detail-dialog refresh rule as quick mark-read: never
			// re-target another book's dialog, never touch an open drawer.
			if (detailOpen && !drawerOpen && selectedBook?.id === updated.id) {
				selectedBook = updated;
			}
			await moveFocusAfterQuickAction(book.id, focusCandidates);
			toasts.add(
				$_('book.quickMarkCurrentlyReadingDone', { values: { title: book.title } }),
				'success',
				6000
			);
		} catch (e: unknown) {
			actionFailed = true;
			const message =
				e instanceof Error ? e.message : $_('common.actionFailed', { values: { action: $_('common.save') } });
			if (shouldShowActionToast(message)) {
				toasts.add(message, 'error');
			}
		} finally {
			quickConflictInFlight = false;
			setQuickActionPending(book.id, false);
			if (actionFailed || cancelled) await restoreFocusToActedTrigger(book.id);
		}
	}

	function handleDelete(id: number) {
		detailOpen = false;
		drawerOpen = false;
		books = books.filter((b) => b.id !== id);
		void refreshStatusCounts();
	}

	function handleAdded(book: Book) {
		const matchesStatus = activeStatus === 'all' || book.reading_status === activeStatus;
		const matchesPossession =
			acquisitionFilter === '' || book.acquisition_status === acquisitionFilter;
		if (matchesStatus && matchesPossession) {
			books = [book, ...books];
		}
		addBookOpen = false;
		void refreshStatusCounts();
	}

	onMount(() => {
		void refreshStatusCounts();

		if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') {
			return;
		}

		observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					void loadMoreBooks();
				}
			},
			{ root: null, rootMargin: '300px 0px', threshold: 0 }
		);

		return () => {
			observer?.disconnect();
			observer = null;
		};
	});

	onDestroy(() => {
		for (const toastId of stickyConflictToastIds.values()) {
			toasts.remove(toastId);
		}
		stickyConflictToastIds.clear();
		// A quick currently-reading action waiting on its conflict dialog
		// must not hang on a destroyed page: settle it as a cancel.
		resolveQuickConflict(null);
	});

	$effect(() => {
		const anchor = loadMoreAnchor;
		if (!anchor || !observer) return;
		observer.observe(anchor);
		return () => observer?.unobserve(anchor);
	});
</script>

<div class="flex flex-col gap-4" bind:this={libraryRootEl}>
	<div role="tablist" class="tabs tabs-boxed bg-base-100 overflow-x-auto">
		{#each TABS as tab}
			<button
				type="button"
				role="tab"
				aria-selected={activeStatus === tab.status}
				class="tab whitespace-nowrap {activeStatus === tab.status ? 'tab-active' : ''}"
				onclick={() => changeTab(tab.status)}
			>
				<tab.Icon class="w-4 h-4 mr-1" />
				{$_(tab.labelKey)} ({formatCount(getStatusCount(tab.status))})
			</button>
		{/each}
	</div>
	<label class="flex items-center gap-2 text-sm">
		<span>{$_('book.acquisitionStatus')}</span>
		<select class="select select-bordered select-sm pr-8 min-w-fit" name="acquisition_filter" bind:value={acquisitionFilter}>
			<option value="">{$_('common.all')}</option>
			{#each ACQUISITION_OPTIONS as opt}
				<option value={opt.value}>{$_(opt.labelKey)}</option>
			{/each}
		</select>
	</label>
	<label class="flex items-center gap-2 text-sm">
		<span>{$_('book.medium')}</span>
		<select class="select select-bordered select-sm pr-8 min-w-fit" name="medium_filter" bind:value={mediumFilter}>
			<option value="">{$_('common.all')}</option>
			{#each MEDIUM_OPTIONS as opt}
				<option value={opt.value}>{$_(opt.labelKey)}</option>
			{/each}
		</select>
	</label>

	<div class="flex flex-col sm:flex-row sm:items-center gap-4">
		<h1 id="library-results-heading" tabindex="-1" class="text-xl font-bold focus:outline-none">{$_(STATUS_LABEL_KEYS[activeStatus])}</h1>

		<div class="flex items-center gap-2 flex-1">
			<SearchBar
				bind:value={searchQuery}
				placeholder={$_('common.searchBooks')}
				onSearch={(q) => searchQuery = q}
			/>
			<SearchHelp />
			{#if searchQuery}
				<span class="text-sm text-base-content/50 whitespace-nowrap shrink-0">
					{$_('common.resultCount', { values: { count: totalCount } })}
				</span>
			{/if}
		</div>
		<div class="join" role="group" aria-label="View mode">
			<button
				class="btn btn-sm join-item"
				class:btn-active={viewMode === 'large'}
				onclick={() => setViewMode('large')}
				aria-label="Large cards"
			>
				<svg
					class="w-4 h-4"
					viewBox="0 0 16 16"
					fill="currentColor"
				>
					<rect x="1" y="1" width="6" height="6" rx="1"></rect>
					<rect x="9" y="1" width="6" height="6" rx="1"></rect>
					<rect x="1" y="9" width="6" height="6" rx="1"></rect>
					<rect x="9" y="9" width="6" height="6" rx="1"></rect>
				</svg>
			</button>
			<button
				class="btn btn-sm join-item"
				class:btn-active={viewMode === 'small'}
				onclick={() => setViewMode('small')}
				aria-label="Small cards"
			>
				<svg
					class="w-4 h-4"
					viewBox="0 0 16 16"
					fill="currentColor"
				>
					<rect x="1" y="1" width="4" height="4" rx="0.5"></rect>
					<rect x="6" y="1" width="4" height="4" rx="0.5"></rect>
					<rect x="11" y="1" width="4" height="4" rx="0.5"></rect>
					<rect x="1" y="6" width="4" height="4" rx="0.5"></rect>
					<rect x="6" y="6" width="4" height="4" rx="0.5"></rect>
					<rect x="11" y="6" width="4" height="4" rx="0.5"></rect>
					<rect x="1" y="11" width="4" height="4" rx="0.5"></rect>
					<rect x="6" y="11" width="4" height="4" rx="0.5"></rect>
					<rect x="11" y="11" width="4" height="4" rx="0.5"></rect>
				</svg>
			</button>
			<button
				class="btn btn-sm join-item"
				class:btn-active={viewMode === 'list'}
				onclick={() => setViewMode('list')}
				aria-label="List view"
			>
				<svg
					class="w-4 h-4"
					viewBox="0 0 16 16"
					fill="currentColor"
				>
					<rect x="1" y="2" width="14" height="2" rx="0.5"></rect>
					<rect x="1" y="7" width="14" height="2" rx="0.5"></rect>
					<rect x="1" y="12" width="14" height="2" rx="0.5"></rect>
				</svg>
			</button>
		</div>
		<div class="flex items-center gap-2 text-sm">
			{#if activeStatus !== 'all'}
				<label class="label cursor-pointer gap-2">
					<span class="label-text text-xs">{$_('sort.smart')}</span>
					<input type="checkbox" class="toggle toggle-xs" name="smart-sort" bind:checked={smartSort} />
				</label>
			{/if}
			<select class="select select-bordered select-xs pr-8 min-w-fit" name="sort-field" bind:value={sort} disabled={smartSort && activeStatus !== 'all'}>
				<option value="date_added">{$_('common.dateAdded')}</option>
				<option value="title">{$_('book.title')}</option>
				<option value="date_started">{$_('book.dateStarted')}</option>
				<option value="date_finished">{$_('book.dateFinished')}</option>
				<option value="rating">{$_('common.rating')}</option>
				<option value="series">{$_('book.series')}</option>
			</select>
			<select class="select select-bordered select-xs pr-8 min-w-fit" name="sort-order" bind:value={order} disabled={smartSort && activeStatus !== 'all'}>
				<option value="desc">{$_('common.desc')}</option>
				<option value="asc">{$_('common.asc')}</option>
			</select>
		</div>

		<button
			class="btn btn-primary btn-sm"
			onclick={() => addBookOpen = true}
		>+ {$_('app.addBook')}</button>
	</div>

	{#if loading}
		<div class="flex justify-center py-16">
			<span class="loading loading-spinner loading-lg"></span>
		</div>
	{:else if books.length === 0}
		<div class="text-center py-16 text-base-content/40">
			<BookOpenIcon class="w-12 h-12 mx-auto mb-2 opacity-50" />
			<p>{$_('common.noBooksYet')}</p>

			<button
				class="btn btn-primary btn-sm mt-4"
				onclick={() => addBookOpen = true}
			>{$_('common.addFirstBook')}</button>
		</div>
	{:else if viewMode === 'list'}
		<div class="flex flex-col gap-1.5">
			{#each books as book (book.id)}
				<BookListItem
					book={book}
					onClick={openDetailView}
					currentPage={progressMap[book.id] ?? 0}
					onMarkRead={handleQuickMarkRead}
					onMarkCurrentlyReading={handleQuickMarkCurrentlyReading}
					quickActionPending={quickActionBookIds.has(book.id)}
				/>
			{/each}
		</div>
		<div bind:this={loadMoreAnchor} class="h-1"></div>
		{#if loadingMore}
			<div class="flex justify-center py-4">
				<span class="loading loading-spinner loading-md"></span>
			</div>
		{/if}
	{:else}
		<div
			class="grid gap-4 {viewMode === 'small'
				? 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-3'
				: 'grid-cols-2 sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'}"
		>
			{#each books as book (book.id)}
				<BookCard
					book={book}
					onClick={openDetailView}
					currentPage={progressMap[book.id] ?? 0}
					compact={viewMode === 'small'}
					onMarkRead={handleQuickMarkRead}
					onMarkCurrentlyReading={handleQuickMarkCurrentlyReading}
					quickActionPending={quickActionBookIds.has(book.id)}
				/>
			{/each}
		</div>
		<div bind:this={loadMoreAnchor} class="h-1"></div>
		{#if loadingMore}
			<div class="flex justify-center py-4">
				<span class="loading loading-spinner loading-md"></span>
			</div>
		{/if}
	{/if}
</div>

<BookDetailDialog
	bind:book={selectedBook}
	bind:open={detailOpen}
	onEdit={openEditFromDetail}
	onDelete={handleDelete}
	onProgress={handleProgressChange}
	onSave={handleSave}
/>

<BookDrawer
	bind:book={selectedBook}
	bind:open={drawerOpen}
	onSave={handleSave}
/>

<!-- Conflict dialog for the quick "mark as currently reading" action, the
     same shared prop-driven component the edit drawer mounts. The keep and
     use-suggested payloads replicate BookDrawer's onKeep/onUseSuggested for
     this transition. rereadAvailable is false on purpose: the backend
     read-again endpoint (backend/app/routers/sessions.py, read_again)
     rejects books whose status is not read or did_not_finish with a 422,
     and a quick-conflicted book here is always want_to_read, so that
     button could only ever fail. Do not "fix" this to mirror the drawer's
     read_count gate. -->
<DateConflictDialog
	open={quickConflictOpen}
	field={quickConflictField}
	existingDate={formatDate(quickConflictExisting, getTimezone())}
	suggestedDate={formatDate(quickConflictSuggested, getTimezone())}
	rereadAvailable={false}
	onCancel={() => resolveQuickConflict(null)}
	onKeep={() =>
		resolveQuickConflict(
			quickConflictField === 'started_after_finished'
				? { skipAutoDateStarted: true, clearDateStarted: true }
				: { forceDateStarted: quickConflictExisting ?? undefined }
		)}
	onUseSuggested={() =>
		resolveQuickConflict(
			quickConflictField === 'started_after_finished'
				? { forceDateStarted: quickConflictSuggested ?? undefined, skipAutoDateStarted: true }
				: { forceDateStarted: quickConflictSuggested ?? undefined }
		)}
/>

<AddBookModal
	bind:open={addBookOpen}
	defaultStatus={activeStatus === 'all' ? 'want_to_read' : activeStatus}
	onAdded={handleAdded}
/>
