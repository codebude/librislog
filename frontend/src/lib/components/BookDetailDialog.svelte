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

	// The book whose open-to-closed transition still owes a progress save.
	// Plain `let`, deliberately untracked rather than `$state`: the close
	// effect both reads and writes it, and a tracked signal written inside
	// the effect that reads it invites a self-trigger loop. Being untracked
	// is also what keeps that effect re-running on `open` alone. It holds a
	// captured book id, never a live reference.
	let closeSavePendingForId: number | null = null;

	// What the page field's current `currentPage` value belongs to: the
	// book on screen when the value was stamped AND the reading session
	// that was active at that moment. Both halves travel as one object
	// assigned as a unit at every stamp site: the hazard this component
	// keeps hitting is a stamp site setting one half and forgetting the
	// other, and a single assignment cannot drift. Stamped whenever the
	// field takes a book's page (load, save-seed, reset, log recompute,
	// and the request-issuance moment for sites that stamp after an
	// await, so the record names the session whose server data painted
	// the field) and whenever a reader gesture writes it (the page input
	// and the slider claim the book and the active session on screen).
	// Invalidated to null by the two session operations, whose server-side
	// session change the client cannot see until the reload's sessions
	// answer lands. `null` means no provenance, and every comparison is
	// strict because page 0 and a session-less book (session id `null`)
	// are both legal here. Plain `let` like the record above: bookkeeping
	// read by `loadProgress` and by the two save triggers, never rendered,
	// and stamping it must not re-trigger any effect.
	type PageFieldProvenance = { bookId: number; sessionId: number | null };
	let pageFieldProvenance: PageFieldProvenance | null = null;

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

	// True while a save for this book is running or owes a queued page. Until
	// it settles that save is the single writer of `currentPage` and
	// `latestDbPage`, so a stale progress read must not move the fields back
	// to a page the pending POST is about to supersede.
	function progressSavePendingFor(bookId: number): boolean {
		const state = progressSaveStates.get(bookId);
		return state !== undefined && (state.inFlight || state.queued !== null);
	}

	// True while a save or load may not paint over the field's value: the
	// value must carry a complete provenance record (one exists, names
	// this book, and names the session this component currently considers
	// active) and disagree with this book's on-screen baseline (strict
	// inequality; page 0 is a legal page on either side). The session
	// half is what retires the record when a session change lands by any
	// route, this dialog's own operations aside: `activeSessionId` is
	// assigned only by `loadSessions`, so a takeover reflected from the
	// server makes every held page fail this comparison without the
	// record itself being touched. Such a field holds a keystroke no
	// trigger has committed yet, or a page whose save failed and whose
	// baseline rolled back, so nothing fetched can prove it stored, and a
	// reload may not erase the reader's intent. A field equal to the
	// baseline is committed (or the newest stored page is already on
	// screen, a remote write included), and one whose record names
	// another book or another session is a stale value that must be
	// painted over, never saved into what replaced either.
	function holdsOwnUnprovenPage(bookId: number): boolean {
		return (
			pageFieldProvenance !== null &&
			pageFieldProvenance.bookId === bookId &&
			pageFieldProvenance.sessionId === activeSessionId &&
			currentPage !== latestDbPage
		);
	}

	// Bumped on every progress-save settle for a book. A list response may
	// only be applied while the counter sits where it was at issue: once a
	// save for the book settles, the entry merge in saveProgress has already
	// put the new entry into the list this component holds, so any response
	// spanning that settle is older than what is on screen.
	const progressLoadSeq = new Map<number, number>();

	async function loadProgress(allowRetry = true) {
		if (!book) return;
		const bookId = book.id;
		// The session whose server data every value this call may paint
		// into the field comes from. Captured at issuance and stamped at
		// every stamp site below: if a concurrent sessions answer moves
		// the active session while this request is out, the record must
		// still name the session the painted value was actually read
		// under, so the consumers refuse it instead of trusting it.
		const requestSessionId = activeSessionId;
		const seq = progressLoadSeq.get(bookId) ?? 0;
		progressLoading = true;
		let entries: ReadingProgressEntry[];
		try {
			entries = await api.books.progress.list(bookId, requestSessionId);
		} catch {
			// Only a list that still belongs to this book, with no save of it
			// pending and no save of it settled mid-flight, may clear the log
			// or zero the fields the save owns.
			if (
				book?.id === bookId &&
				(progressLoadSeq.get(bookId) ?? 0) === seq &&
				!progressSavePendingFor(bookId)
			) {
				progressEntries = [];
				// A failed reload erases the log, but the reader's own
				// unproven page stays in the field: an error on the list
				// request is no more evidence that a typed page is stored
				// than a successful one (see `holdsOwnUnprovenPage`).
				// Field, baseline, and record move as one block: zeroing
				// the baseline under a kept field turns a kept page 0 (a
				// legal page, so every comparison stays strict) against a
				// baseline of 0 into what the next successful reload reads
				// as committed, and it would paint the stored top back
				// over the reader's page. Where the page is kept its
				// baseline is kept with it, and the record already names
				// this book and session: the guard's ownership halves mean
				// the held page's record was this book's and this
				// request's session all along.
				if (!holdsOwnUnprovenPage(bookId)) {
					currentPage = 0;
					latestDbPage = 0;
					pageFieldProvenance = { bookId, sessionId: requestSessionId };
				}
			}
			return;
		} finally {
			// The flag belongs to the book on screen. Only that book's own
			// response may clear it, the same identity rule as the apply
			// gate below: a late answer for a book the reader left must
			// not hide the current book's spinner and put the old page
			// field on screen under the wrong title.
			if (book?.id === bookId) progressLoading = false;
		}
		// A list that arrives after the reader moved on belongs to a book
		// nobody is looking at, the way a late review answer already is.
		if (book?.id !== bookId) return;
		if ((progressLoadSeq.get(bookId) ?? 0) !== seq) {
			// A save settled while this request was out: the snapshot predates
			// its entry, so it goes unread. One bounded retry refetches a list
			// that postdates the settle; a second stale answer is simply
			// dropped, leaving the merged list and the published baseline,
			// both already current for this dialog.
			if (allowRetry) return loadProgress(false);
			return;
		}
		if (progressSavePendingFor(bookId)) {
			// Until the save settles it is the single writer of this book's
			// list and fields, so the snapshot never overwrites them with
			// stored state alone. The field seeds to the newest committed
			// page, the queued one if any (page 0 is a legal commit; null
			// is the only empty sentinel), else the page on the wire. A
			// no-edit blur on that seed re-queues the same value or hits
			// the equality return, never a second send. The baseline seeds
			// to the fetched top even though it can trail the wire page:
			// that deliberate mismatch is coupled to the close effect's
			// unconditional saveProgress call (see there). The log seeds
			// from this book's snapshot rows: the sequence check above
			// proves no settle for this book landed since the request, so
			// those rows hold everything already merged, and seeding stops
			// a round trip through another book from parking that book's
			// rows on this screen until the next reopen.
			const state = progressSaveStates.get(bookId);
			if (state) {
				currentPage = state.queued ?? state.confirmed;
				latestDbPage = entries[0]?.page ?? 0;
				pageFieldProvenance = { bookId, sessionId: requestSessionId };
				progressEntries = entries.filter((e) => e.book_id === bookId);
			}
			return;
		}
		progressEntries = entries;
		// The list and the baseline always follow the fetch. The field only
		// follows when it holds nothing of the reader's own (see
		// `holdsOwnUnprovenPage`): a same-book reload triggered by the
		// parent reassigning the book object must not paint the stored top
		// over a page the reader typed and has not committed. The stamp
		// moves with the field write it proves, as in the catch branch: a
		// kept page keeps the record it was established under, and
		// re-homing it to this request's captured session could claim the
		// reader's page for a session that is no longer active, which both
		// save consumers then refuse until a later reload paints over it.
		if (progressEntries.length > 0) {
			if (!holdsOwnUnprovenPage(bookId)) {
				currentPage = progressEntries[0].page;
				pageFieldProvenance = { bookId, sessionId: requestSessionId };
			}
			latestDbPage = progressEntries[0].page;
		} else {
			if (!holdsOwnUnprovenPage(bookId)) {
				currentPage = 0;
				pageFieldProvenance = { bookId, sessionId: requestSessionId };
			}
			latestDbPage = 0;
		}
	}

	async function loadSessions() {
		if (!book) return;
		sessionsLoading = true;
		// This function reflects server session state and nothing else. It
		// never stamps the page-field record (a reflected answer is not a
		// field write) and deliberately never touches it either: when a
		// passive reload moves `activeSessionId` under a held page, the
		// record's session half simply stops matching the comparisons in
		// `holdsOwnUnprovenPage` and the two consumer guards, which is the
		// invalidation, asked at the moment of use. Nulling the record
		// here instead would erase the distinction between "this page
		// belongs to a session that just lost" and "this field never had
		// provenance", and would leave those comparisons dead code that a
		// future edit could delete without any test noticing.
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
		const targetId = book.id;
		// A reset while a save for this book is on its way cannot win the
		// field: that save's settle publishes its page as the baseline right
		// after, leaving a 0 against that baseline with nothing typed, and
		// the next close then files a page 0 entry nobody asked for. The
		// button simply does nothing for the duration of one request, which
		// beats a reset the in-flight save would overwrite.
		if (progressSavePendingFor(targetId)) return;
		readAgainLoading = true;
		try {
			const result = await api.books.sessions.readAgain(targetId);
			book = result.book;
			// The entry is still on its way: a save can have started during
			// the request, the close effect is not gated by the disabled
			// inputs. For such a book the reset is abandoned, field,
			// baseline, log, and the page 0 report to the parent alike:
			// that save owns them and publishes its page on settling. The
			// re-check and the reset run with no await between them, so no
			// save can start in between.
			if (!progressSavePendingFor(targetId)) {
				currentPage = 0;
				latestDbPage = 0;
				// The session active at this moment is the pre-read-again
				// one (the client has not reloaded sessions yet); its
				// id retires this record as soon as the reload's
				// `loadSessions` moves the active session, and the
				// progress load that follows stamps the value it paints.
				pageFieldProvenance = { bookId: targetId, sessionId: activeSessionId };
				progressEntries = [];
				// The new session retires any progress list issued against
				// the old one: advance the sequence so those snapshots go
				// unread instead of repainting the reset screen.
				progressLoadSeq.set(targetId, (progressLoadSeq.get(targetId) ?? 0) + 1);
				onProgress?.(targetId, 0);
			}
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
		const targetId = book.id;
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
			// The session set changed under any progress list for this
			// book still in flight: retire those snapshots.
			progressLoadSeq.set(targetId, (progressLoadSeq.get(targetId) ?? 0) + 1);
			// Creating or editing a session can change which session is
			// active on the server right now, while the client's
			// `activeSessionId` still shows the pre-operation one until
			// the reload's sessions answer lands below. Through that
			// window the record's session half matches a stale client
			// view, so no comparison can catch the move: invalidate the
			// record here, where the operation is the only known cause.
			// A page held unsaved under the previous active session must
			// not be re-homed into whatever session this operation
			// promoted. (Passive session changes need no invalidation
			// here: they arrive through `loadSessions`, and the record's
			// session half stops matching at the guards on its own.
			// `readAgain` below keeps its own stamp because it pairs the
			// field with a value it wrote itself.)
			// The discard is deliberate even when the operation only
			// touched a past session and the held page was a failed
			// save's retry value: the client cannot know how the server
			// re-derives the active session from an edit to a past
			// session's dates, and filing a page into the wrong session
			// is the worse direction here, so the blanket invalidation
			// stays and a lost retry is its accepted cost.
			pageFieldProvenance = null;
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
		const targetId = book.id;
		try {
			const updated = await api.books.sessions.remove(book.id, sessionId);
			book = { ...updated };
			confirmDeleteSession = null;
			onSave?.(updated);
			// The session set changed under any progress list for this
			// book still in flight: retire those snapshots.
			progressLoadSeq.set(targetId, (progressLoadSeq.get(targetId) ?? 0) + 1);
			// The active session may have been deleted, and the next load
			// belongs to whatever session replaced it. Same invalidation,
			// and the same window it closes, as `saveNewSession`: from
			// this response until the reload's sessions answer moves the
			// client's `activeSessionId`, the record's session half still
			// matches the stale client view, so a page held unsaved for
			// the deleted session must be invalidated here, not by the
			// later comparison.
			// The discard is deliberate even when the deleted session was
			// not the active one and the held page was a failed save's
			// retry value: dropping one such page beats any risk of
			// filing it into the wrong session.
			pageFieldProvenance = null;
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

	// Progress saves are serialized and coalesced per book, the way the rating
	// saves below are. One gesture can reach this twice: the page field's blur and
	// the effect that saves when the dialog closes both call it, and the progress
	// log is append-only, so two sends of one page store two entries for it. The
	// confirmed baseline therefore moves when a send starts, not when it settles,
	// which is what closes that window, and a page typed during a send waits in
	// `queued` so it goes out next rather than being lost. Each book keeps its own
	// state entry, so a failure can only roll back the book it belongs to.
	type ProgressSaveState = {
		inFlight: boolean;
		queued: number | null;
		confirmed: number;
	};
	const progressSaveStates = new Map<number, ProgressSaveState>();

	// The page and the target book are both parameters, captured by whoever
	// triggers the save: a value typed into the field afterwards cannot ride
	// along on this request, and neither can a later change to the `book`
	// prop retarget this save at another book. Callers that hold the book on
	// screen (the blur) pass only the page and keep saving the live book.
	async function saveProgress(page: number, targetId: number = book?.id ?? -1) {
		if (!book || !book.page_count || !Number.isInteger(page)) return;
		// `latestDbPage` is the shared baseline of whichever book is on
		// screen. Every read of it must happen only while the book on screen
		// is this save's own target, so one book's fresh state can never be
		// seeded from another book's baseline. (The writes at the publish
		// below carry the same `book?.id === targetId` guard.)
		const onScreenIsTarget = book.id === targetId;
		let state = progressSaveStates.get(targetId);
		if (!state) {
			// A target that is not on screen has no trustworthy baseline
			// here. Seeding its confirmed page with its own page makes this
			// save a deliberate no-op (the equality check below refuses it),
			// rather than a write against another book's numbers.
			// Note: the not-on-screen seed is unreachable in the current
			// call graph. Blur calls this with the default target, which is
			// the on-screen book by definition, and the close effect's call
			// sits inside a check that its captured id equals the on-screen
			// id. It stays because it fails safe: a future caller that
			// reaches this off-screen would get a refused no-op instead of a
			// save seeded from the wrong book's baseline.
			state = {
				inFlight: false,
				queued: null,
				confirmed: onScreenIsTarget ? latestDbPage : page
			};
			progressSaveStates.set(targetId, state);
		}
		if (!state.inFlight && state.queued === null && onScreenIsTarget) {
			// Idle for this book: adopt the baseline the loader or a log delete
			// last established, in case progress changed outside this dialog.
			state.confirmed = latestDbPage;
		}
		if (page === state.confirmed) {
			// The newest intent is the page already on the wire, so whatever
			// older page waited in the queue is stale and must not drain into
			// the append-only log behind the reader's back.
			if (state.inFlight) state.queued = null;
			return;
		}
		if (state.inFlight) {
			// Newer intent than the page already on its way. The running send
			// picks it up when it settles, so no second request races it.
			state.queued = page;
			return;
		}
		// `settled` is the page known to be stored, and what this save rolls its
		// baseline back to if its own send fails.
		let settled = state.confirmed;
		state.confirmed = page;
		state.inFlight = true;
		let sending = page;
		try {
			for (;;) {
				const sent = sending;
				try {
					const entry = await api.books.progress.create(targetId, sent);
					settled = sent;
					if (book?.id === targetId) {
						// The list stays the book's own: while this save ran
						// the reader may have opened another book, whose
						// entries are still sitting in it.
						progressEntries = [
							entry,
							...progressEntries.filter(
								(e) => e.id !== entry.id && e.book_id === entry.book_id
							)
						];
						chartRenderKey += 1;
					}
					onProgress?.(targetId, sent);
				} catch (e: unknown) {
					// The page whose send just failed was never stored, so the
					// baseline always rolls back to `settled`, the last page
					// known to be in the log. Only the toast waits: with a newer
					// page queued, the send below decides the outcome, and this
					// superseded failure stays silent.
					state.confirmed = settled;
					if (state.queued === null) {
						// Nothing newer is waiting, so this failure is the final
						// word and the page goes back to unsaved. That is what lets
						// a later blur retry it instead of hiding it.
						toasts.add(
							e instanceof Error
								? e.message
								: $_('common.actionFailed', { values: { action: $_('common.save') } }),
							'error'
						);
					}
				}
				// Publish only what the server holds: on a success `settled` is
				// the page just stored, and on a failure it is the last page
				// known stored, never the page whose send just failed.
				// No await between here and the finally, so a call arriving in this
				// stretch can neither miss the queue check nor outrun the flush.
				if (book?.id === targetId) latestDbPage = settled;
				// This settle is a fact that every progress list still in
				// flight for this book is now older than: the merge above has
				// already put its entry into the list this dialog holds.
				progressLoadSeq.set(targetId, (progressLoadSeq.get(targetId) ?? 0) + 1);
				if (state.queued === null) break;
				sending = state.queued;
				state.queued = null;
				state.confirmed = sending;
			}
		} finally {
			state.inFlight = false;
		}
	}

	function handlePageBlur(event: Event) {
		// The numeric text is transient while typing (see handlePageInput):
		// restore the last committed value in the DOM, then save only if a
		// valid committed change is pending. The page is handed over here,
		// at the trigger, rather than read back after the request. The
		// provenance guard, with the reason each half is required, is at
		// the record check below the assignment.
		(event.currentTarget as HTMLInputElement).value = String(currentPage);
		// The record check is the provenance guard, both halves. The book
		// half: switching books awaits the sessions list before the
		// progress load, so for one request's length the on-screen book is
		// the new one while the field still holds the previous book's page
		// and the record still names that previous book; saving then would
		// log the old book's page under the wrong book. The session half:
		// a progress POST is filed by the server under the book's active
		// session at filing time, so a field whose record names a session
		// this component no longer considers active describes the old
		// session's position, and shipping it now would file that page
		// into the session that took over. That half is load-bearing at
		// this consumer for the window between a passive sessions answer
		// moving `activeSessionId` and the progress answer that follows,
		// which is the only thing that re-stamps the field. A save always
		// goes to the active session anyway, which is exactly why a save
		// whose value does not belong to that active session must not run
		// at all. Before the first stamp the record is null and nothing
		// saves; the field then holds the initial 0, which the equality
		// check would refuse a save for anyway.
		if (
			book &&
			pageFieldProvenance !== null &&
			pageFieldProvenance.bookId === book.id &&
			pageFieldProvenance.sessionId === activeSessionId
		) {
			void saveProgress(currentPage);
		}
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
		// The keystroke belongs to the book on screen under the session
		// active right now: claim the field for that pair, even mid-switch
		// before this book's own load has stamped it.
		pageFieldProvenance = book ? { bookId: book.id, sessionId: activeSessionId } : null;
	}

	function handleSliderInput(event: Event) {
		const target = event.target as HTMLInputElement;
		currentPage = parseInt(target.value, 10);
		// The gesture claims the field for the on-screen book under the
		// session active right now, as in `handlePageInput`.
		pageFieldProvenance = book ? { bookId: book.id, sessionId: activeSessionId } : null;
	}

	async function deleteLogEntry(entryId: number) {
		if (!book || deletingEntry !== null) return;
		deletingEntry = entryId;
		const bookId = book.id;
		// The session this delete is performed under, captured at issuance
		// like `loadProgress` does: the recomputed field below is built
		// from the on-screen list that session's data produced.
		const sessionAtIssue = activeSessionId;
		try {
			await api.books.progress.delete(bookId, entryId);
			progressEntries = progressEntries.filter((e) => e.id !== entryId);
			// The log changed under any list for this book still in
			// flight: advance the sequence so a pre-delete snapshot goes
			// unread instead of putting the deleted row back on screen.
			progressLoadSeq.set(bookId, (progressLoadSeq.get(bookId) ?? 0) + 1);
			// While a save is on its way this book's fields belong to it, and
			// its drain publishes the baseline once the entry is stored.
			// Recomputing here from the list that predates that entry would
			// regress the reader.
			if (!progressSavePendingFor(bookId)) {
				if (progressEntries.length > 0) {
					currentPage = progressEntries[0].page;
					latestDbPage = progressEntries[0].page;
				} else {
					currentPage = 0;
					latestDbPage = 0;
				}
				pageFieldProvenance = { bookId, sessionId: sessionAtIssue };
			}
			// Report what the log holds after the delete, the filtered list's
			// top, never `currentPage`: while a save is pending that field is
			// a typed page the log does not contain yet, and the save's own
			// report to the parent corrects it once the page is stored. When
			// nothing is pending the recompute above already made the two
			// equal.
			onProgress?.(book.id, progressEntries[0]?.page ?? 0);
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
			// The book is gone, so the close below owes no progress save:
			// drop the recorded id before the parent handler and before
			// `open = false`, so even a parent that flushes inside its
			// delete handler cannot observe the transition with the record
			// still armed. Not the `deleting` flag as the guard: its finally
			// runs in the same synchronous block that sets `open = false`,
			// so it may already read false by the time the close effect
			// flushes.
			closeSavePendingForId = null;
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

	// The close save is edge-triggered and capture-bound: it runs on the
	// open-to-closed transition, for the book the dialog was actually open
	// for, and at most once per close. `closeSavePendingForId` is a plain
	// untracked let written by the open branch below: a tracked signal
	// written inside the effect that reads it invites a self-trigger loop,
	// and untracked is what keeps this effect re-running on `open` alone.
	// If the effect stayed level-triggered on `!open && book`, any later
	// change to the `book` prop while the dialog is closed would re-run the
	// save against the *live* book id and seed a fresh per-book state from
	// the current `latestDbPage`, fields captured not from the moment the
	// reader edited them.
	$effect(() => {
		if (open && book) {
			closeSavePendingForId = book.id;
			confirmDelete = false;
			blurbExpanded = false;
			addSessionOpen = false;
			confirmDeleteSession = null;
			void loadSessionsAndProgress();
		}
		if (!open && closeSavePendingForId !== null) {
			const closeSaveId = closeSavePendingForId;
			closeSavePendingForId = null;
			// An unopened state always consumes the record, even when the
			// parent has already nulled the book out from under the close:
			// an armed record left behind could later fire a save with a
			// stale field value the moment the same id is assigned again
			// while closed. A recorded id that does not match the book now
			// on screen, or no book at all, means the recorded book has
			// departed (a parent cleared it after a delete, say), and a
			// departed book must never get its pending save applied to
			// whoever replaced it. Consume the record and save nothing.
			// The record check adds the provenance halves: a close that
			// lands while a book switch still owes the field its record
			// (the sessions request of the new book's load has not
			// finished) finds the field holding the previous book's page,
			// and saving that into the captured book would file a page the
			// reader never asked for under the wrong book. The session
			// half guards the same shape of window one level down: a close
			// that lands after a passive sessions answer moved the active
			// session but before the progress answer that re-stamps the
			// field finds the field holding the old session's uncommitted
			// page, and saveProgress below reaches whichever session the
			// server now considers active, so the close must consume the
			// record and save nothing rather than re-home that page. A
			// close whose record does not name the captured book, or does
			// not name the session this component considers active, saves
			// nothing.
			if (
				book &&
				closeSaveId === book.id &&
				pageFieldProvenance !== null &&
				pageFieldProvenance.bookId === closeSaveId &&
				pageFieldProvenance.sessionId === activeSessionId
			) {
				// A page the reader typed but never blurred belongs to this
				// book, so the close hands the field and the captured id to
				// saveProgress and lets that function alone decide, against
				// the confirmed page, whether anything is owed: it sends
				// nothing when the field still holds a stored page, and its
				// per-book guard keeps this second trigger from duplicating
				// a save already running (a queued page is flushed by that
				// running save). This call is coupled to the pending
				// branch's seeded baseline in loadProgress: removing either
				// half loses a page the reader committed.
				void saveProgress(currentPage, closeSaveId);
			}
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
						disabled={readAgainLoading}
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
								disabled={readAgainLoading}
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
