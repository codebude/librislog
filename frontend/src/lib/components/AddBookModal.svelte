	<script lang="ts">
	import type { AcquisitionStatus, BasketItem, Book, Medium, ReadingStatus } from '#lib/types.js';
	import { api } from '#lib/api.js';
	import { localizeError } from '#lib/errors.js';
	import { ACQUISITION_OPTIONS, MEDIUM_OPTIONS } from '#lib/constants.js';
	import { _ } from '#lib/i18n/index.js';
	import { toasts } from '#lib/toasts.js';
	import {
		isAcquisitionStatus,
		isMedium,
		loadAddBookAcquisitionStatus,
		loadAddBookMedium,
		saveAddBookAcquisitionStatus,
		saveAddBookMedium
	} from '#lib/stores/addBookDefaults.js';
	import ImportSearch from './ImportSearch.svelte';
	import BasketPanel from './BasketPanel.svelte';
	import BarcodeScanner from './BarcodeScanner.svelte';
	import CoverPicker from './CoverPicker.svelte';
	import TagInput from './TagInput.svelte';
	import SuggestionInput from './SuggestionInput.svelte';
	import StarRating from './StarRating.svelte';
	import { ScanBarcode, ShoppingBasket, X } from '@lucide/svelte';

	// `uid` makes every tab and panel id unique per instance: the library
	// page and the layout each keep an AddBookModal mounted, so static ids
	// would collide and aria references could cross instances.
	let {
		open = $bindable(false),
		defaultStatus = 'want_to_read' as ReadingStatus,
		onAdded
	}: {
		open?: boolean;
		defaultStatus?: ReadingStatus;
		onAdded?: (book: Book) => void;
	} = $props();
	const uid = $props.id();

	let activeTab = $state<'manual' | 'import' | 'basket'>('import');
	let submitting = $state(false);
	let scannerOpen = $state(false);
	let scannedIsbn = $state<string | null>(null);
	let basket = $state<BasketItem[]>([]);
	let basketImporting = $state(false);
	let searchSessionIds = $state<number[]>([1]);
	let nextSearchSessionId = 2;
	const searchPanelStyles = [
		'border-base-300 border-l-4 border-l-primary bg-primary/10',
		'border-base-300 border-l-4 border-l-secondary bg-secondary/10',
		'border-base-300 border-l-4 border-l-accent bg-accent/10',
		'border-base-300 border-l-4 border-l-info bg-info/10'
	];

	// Manual form state
	let title = $state('');
	let subtitle = $state('');
	let authors = $state<string[]>([]);
	let isbn = $state('');
	let publisher = $state('');
	let published_year = $state('');
	let series = $state('');
	let volume_number = $state('');
	let page_count = $state('');
	let language = $state('');
	let tags = $state('');
	let notes = $state('');
	let blurb = $state('');
	let rating = $state<number | null>(null);
	let status = $state<ReadingStatus>('want_to_read');
	// Invariant: acquisitionStatus is always a real AcquisitionStatus; only
	// the loader and the possession selects (empty option disabled) write
	// it.
	let acquisitionStatus = $state<AcquisitionStatus>(loadAddBookAcquisitionStatus());
	let medium = $state<Medium | ''>(loadAddBookMedium());
	let cover_url = $state<string | null>(null);
	$effect(() => { status = defaultStatus; });

	// Persist in the selects' own change handlers, not an $effect: a
	// preference must record a user choice, never a component mount (the
	// layout and the library page mount this dialog on every page load).
	// The value is read from the event target so what is stored is exactly
	// what the user just picked, and an abandoned dialog still informs the
	// next one.
	function choosePossession(event: Event) {
		const value = (event.currentTarget as HTMLSelectElement).value;
		if (isAcquisitionStatus(value)) saveAddBookAcquisitionStatus(value);
	}
	function chooseMedium(event: Event) {
		// The empty option is a deliberate choice, stored as '' so the next
		// dialog starts with no medium.
		const value = (event.currentTarget as HTMLSelectElement).value;
		saveAddBookMedium(isMedium(value) ? value : '');
	}

	// Close on Escape right away — the backdrop only receives key events
	// after it has been clicked, so listen at the window level instead.
	// Skip while the nested barcode scanner is open.
	$effect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape' && !scannerOpen) open = false;
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	// The dialog opens on the search and import tab every time, not only on
	// its first mount: the library page and the layout keep this component
	// mounted across opens and only toggle `open`, so the initial state
	// alone would leave a tab the user clicked last time in place. No
	// last-tab memory: every open lands here.
	// The else branch drops a barcode scan nobody consumed: the manual
	// form's scanner writes scannedIsbn, and only the import panel's
	// onScannedHandled clears it while the dialog is open. Without this a
	// scan taken on the manual form, never carried to a search, survives
	// the dismiss and, because the dialog now opens on import, fires a
	// search and a toast unasked on the next open. The effect reads only
	// `open`, so this never fires on a tab switch or any other change.
	// Every close path runs through `open` turning false: the close button
	// and the Escape handler both assign it, the library page and the
	// layout bind it, and importBasket and submitManual set it themselves.
	$effect(() => {
		if (open) {
			activeTab = 'import';
		} else {
			scannedIsbn = null;
		}
	});

	function reset() {
		title = '';
		subtitle = '';
		authors = [];
		isbn = '';
		publisher = '';
		published_year = '';
		series = '';
		volume_number = '';
		page_count = '';
		language = '';
		tags = '';
		notes = '';
		blurb = '';
		rating = null;
		status = defaultStatus;
		// Reset restores the remembered pair rather than blanking it, so the
		// form returns to exactly the state a fresh dialog open shows.
		acquisitionStatus = loadAddBookAcquisitionStatus();
		medium = loadAddBookMedium();
		cover_url = null;
		// A scan this dialog never turned into a search must not outlive a
		// reset either; the open effect above clears it on dismiss, this
		// covers the paths that reset without leaving the dialog (Clear
		// Form) and the ones that close and reset together.
		scannedIsbn = null;
		// The tab is deliberately not reset here. Clear Form sits on the
		// manual form and must not move the user off it; the tab a dialog
		// shows is decided when it opens (see the open effect above).
		basket = [];
		searchSessionIds = [1];
		nextSearchSessionId = 2;
	}

	function addSearchSession() {
		searchSessionIds = [nextSearchSessionId++, ...searchSessionIds];
	}

	function removeSearchSession(id: number) {
		// Unreachable from today's UI (see AddBookModal.test.ts), kept as an invariant for future callers.
		if (searchSessionIds.length === 1) return;
		searchSessionIds = searchSessionIds.filter((sessionId) => sessionId !== id);
	}

	function addToBasket(item: BasketItem) {
		basket = [...basket, item];
	}

	function removeFromBasket(id: string) {
		basket = basket.filter((item) => item.id !== id);
	}

	async function importBasket() {
		if (basket.length === 0 || basketImporting) return;
		basketImporting = true;
		const items = basket;
		const remaining: BasketItem[] = [];
		const imported: Book[] = [];
		let success = 0;
		let failed = 0;

		try {
			for (const item of items) {
				try {
					const book = await api.import.importBook(
						item.candidate,
						item.readingStatus,
						item.acquisitionStatus,
						item.medium
					);
					imported.push(book);
					success++;
				} catch (e: unknown) {
					remaining.push(item);
					failed++;
					toasts.add(localizeError(e, $_, $_('import.importFailed')), 'error');
				}
			}

			// Keep items added to the basket while the import was in flight.
			basket = [...remaining, ...basket.filter((item) => !items.includes(item))];

			// Notify the parent only after the whole run so a single-book
			// import or a parent that closes the dialog on onAdded cannot
			// interrupt the remaining items.
			for (const book of imported) {
				onAdded?.(book);
			}

			if (success > 0) {
				toasts.add($_('import.basketImportSuccess', { values: { count: success } }), 'success');
			}
			if (failed === 0 && success > 0) {
				open = false;
				reset();
			} else if (failed > 0) {
				activeTab = 'basket';
			}
		} finally {
			basketImporting = false;
		}
	}

	async function submitManual() {
		if (!title.trim()) return;
		if (authors.length === 0) return;
		if (!page_count) return;
		submitting = true;
		try {
			const book = await api.books.create({
				title: title.trim(),
				subtitle: subtitle || null,
				authors,
				isbn: isbn || null,
				publisher: publisher || null,
				published_year: published_year ? parseInt(published_year) : null,
				series: series || null,
				// Emptiness, not falsiness, so a volume of 0 is kept: the same
				// guard the edit drawer sends.
				volume_number:
					String(volume_number ?? '').trim() === '' ? null : parseInt(String(volume_number), 10),
				page_count: parseInt(page_count),
				language: language || null,
				tags: tags || null,
				notes: notes || null,
				blurb: blurb || null,
				rating,
				reading_status: status,
				acquisition_status: acquisitionStatus,
				medium: medium || null,
				cover_url: cover_url || null
			});
			onAdded?.(book);
			open = false;
			reset();
		} catch (e: unknown) {
			toasts.add(localizeError(e, $_, $_('addModal.failedAdd')), 'error');
		} finally {
			submitting = false;
		}
	}

	const STATUS_OPTIONS: { value: ReadingStatus; label: string }[] = [
		{ value: 'want_to_read', label: 'status.want_to_read' },
		{ value: 'currently_reading', label: 'status.currently_reading' },
		{ value: 'read', label: 'status.read' },
		{ value: 'did_not_finish', label: 'status.did_not_finish' }
	];
</script>

{#if open}
	<div class="modal modal-open">
		<div class="modal-box w-full max-w-3xl max-h-[90dvh] overflow-y-auto p-0">
			<!-- The modal-box is the scroll container. It carries no padding of its own so
				that this header can stick flush to the top edge and fully cover the content
				that scrolls underneath it; the body below restores the p-6 inset. -->
			<div class="sticky top-0 z-10 flex items-center justify-between bg-base-100 px-6 pt-6 pb-3 border-b border-base-200">
				<h3 class="text-lg font-bold">{$_('app.addBook')}</h3>
				<button class="btn btn-ghost btn-sm btn-circle" onclick={() => { open = false; }} aria-label={$_('common.close')}><X class="w-4 h-4" /></button>
			</div>

			<div class="p-6">

			<!-- Tabs. aria-selected follows the same activeTab state that
				drives the tab-active class, never a per-button constant.
				aria-controls is set only on the selected tab: the {#if} chain
				below keeps exactly one panel in the DOM, so an aria-controls
				on an unselected tab would point at a panel that does not
				exist, which is a lie assistive tech could act on. Each panel
				points back at its button with aria-labelledby, and that
				button is always present. Arrow-key navigation between tabs is
				deliberately not part of this wiring. -->
			<div role="tablist" class="tabs tabs-boxed mb-4">
				<button
					id={`${uid}-tab-manual`}
					role="tab"
					aria-selected={activeTab === 'manual'}
					aria-controls={activeTab === 'manual' ? `${uid}-panel-manual` : undefined}
					class="tab {activeTab === 'manual' ? 'tab-active' : ''}"
					onclick={() => (activeTab = 'manual')}
				>{$_('addModal.manual')}</button>
				<button
					id={`${uid}-tab-import`}
					role="tab"
					aria-selected={activeTab === 'import'}
					aria-controls={activeTab === 'import' ? `${uid}-panel-import` : undefined}
					class="tab {activeTab === 'import' ? 'tab-active' : ''}"
					onclick={() => (activeTab = 'import')}
				>{$_('addModal.searchImport')}</button>
				<button
					id={`${uid}-tab-basket`}
					role="tab"
					aria-selected={activeTab === 'basket'}
					aria-controls={activeTab === 'basket' ? `${uid}-panel-basket` : undefined}
					class="tab {activeTab === 'basket' ? 'tab-active' : ''}"
					onclick={() => (activeTab = 'basket')}
				>
					<span class="flex items-center gap-1">
						<ShoppingBasket class="w-4 h-4" />
						{$_('addModal.basket')}
						{#if basket.length > 0}
							<span class="badge badge-sm badge-primary ml-0.5">{basket.length}</span>
						{/if}
					</span>
				</button>
			</div>

			{#if activeTab === 'manual'}
				<!-- The panel role sits on a wrapper div: Svelte refuses
					role="tabpanel" on the form element itself (a11y warning). -->
				<div id={`${uid}-panel-manual`} role="tabpanel" aria-labelledby={`${uid}-tab-manual`}>
				<form onsubmit={(e) => { e.preventDefault(); submitManual(); }} class="flex flex-col gap-4">
					<label class="flex flex-col gap-1">
						<span class="label label-text">{$_('book.title')} <span class="text-error">*</span></span>
						<input class="input input-bordered" name="title" bind:value={title} required />
					</label>
					<label class="flex flex-col gap-1">
						<span class="label label-text">{$_('book.subtitle')}</span>
						<input class="input input-bordered" name="subtitle" bind:value={subtitle} />
					</label>
					<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
								<input class="input input-bordered flex-1" name="isbn" bind:value={isbn} />
								<button
									type="button"
									class="btn btn-outline"
									onclick={() => (scannerOpen = true)}
									title={$_('import.scanIsbn')}
									aria-label={$_('import.scanIsbn')}
								>
									<ScanBarcode class="w-4 h-4" />
								</button>
							</div>
						</label>
						<SuggestionInput
							bind:value={publisher}
							name="publisher"
							label={$_('book.publisher')}
							placeholder={$_('book.publisher')}
							fetchSuggestions={(q) => api.books.suggestions.publishers(q)}
						/>
						<label class="flex flex-col gap-1">
							<span class="label label-text">{$_('book.year')}</span>
							<input type="number" class="input input-bordered" name="published_year" bind:value={published_year} max="2100" />
						</label>
						<label class="flex flex-col gap-1">
							<span class="label label-text">{$_('book.series')}</span>
							<input type="text" class="input input-bordered" name="series" bind:value={series} maxlength="255" />
						</label>
						<label class="flex flex-col gap-1">
							<span class="label label-text">{$_('book.volume')}</span>
							<input type="number" class="input input-bordered" name="volume_number" bind:value={volume_number} min="0" />
						</label>
						<label class="flex flex-col gap-1">
							<span class="label label-text">{$_('book.pages')} <span class="text-error">*</span></span>
							<input type="number" class="input input-bordered" name="page_count" bind:value={page_count} min="1" required />
						</label>
						<label class="flex flex-col gap-1">
							<span class="label label-text">{$_('book.language')}</span>
							<input
								type="text"
								class="input input-bordered"
								name="language"
								bind:value={language}
								maxlength="2"
								placeholder="EN, DE, FR..."
							/>
						</label>
						<div class="flex flex-col gap-1">
							<span class="label label-text">{$_('common.rating')}</span>
							<StarRating value={rating} onChange={(v) => (rating = v)} />
						</div>
					</div>
				<TagInput bind:value={tags} name="tags" disabled={submitting} fetchSuggestions={(q) => api.books.suggestions.tags(q)} />
				<label class="flex flex-col gap-1">
					<span class="label label-text">{$_('book.status')}</span>
					<select class="select select-bordered" name="status" bind:value={status}>
						{#each STATUS_OPTIONS as opt}
							<option value={opt.value}>{$_(opt.label)}</option>
						{/each}
				</select>
				</label>
				<label class="flex flex-col gap-1">
					<span class="label label-text">{$_('book.medium')}</span>
					<select class="select select-bordered" name="medium" bind:value={medium} onchange={chooseMedium}>
						<option value="">{$_('book.selectMedium')}</option>
						{#each MEDIUM_OPTIONS as opt}
							<option value={opt.value}>{$_(opt.labelKey)}</option>
						{/each}
					</select>
				</label>
				<label class="flex flex-col gap-1">
					<span class="label label-text">{$_('book.acquisitionStatus')} <span class="text-error">*</span></span>
					<select class="select select-bordered" name="acquisition_status" bind:value={acquisitionStatus} onchange={choosePossession} required>
						<option value="" disabled>{$_('book.selectAcquisitionStatus')}</option>
						{#each ACQUISITION_OPTIONS as opt}
							<option value={opt.value}>{$_(opt.labelKey)}</option>
						{/each}
					</select>
				</label>
				<label class="flex flex-col gap-1">
					<span class="label label-text">{$_('book.notes')}</span>
					<textarea class="textarea textarea-bordered" name="notes" rows="2" bind:value={notes}></textarea>
				</label>
				<label class="flex flex-col gap-1">
					<span class="label label-text">{$_('book.blurb')}</span>
					<textarea class="textarea textarea-bordered" name="blurb" rows="3" bind:value={blurb}></textarea>
				</label>

				<CoverPicker bind:value={cover_url} disabled={submitting} />

				<div class="modal-action mt-2">
					<button type="button" class="btn btn-ghost btn-sm" onclick={reset}>
						{$_('common.clearForm')}
					</button>
					<button type="submit" class="btn btn-primary btn-sm" disabled={submitting}>
						{submitting ? $_('addModal.adding') : $_('app.addBook')}
					</button>
				</div>
				</form>
				</div>
		{:else if activeTab === 'import'}
			<div id={`${uid}-panel-import`} role="tabpanel" aria-labelledby={`${uid}-tab-import`}>
			<div class="flex items-center justify-between gap-3 mb-3 rounded-lg bg-base-200/60 p-3">
				<p class="text-sm text-base-content/70">{$_('import.parallelSearchDescription')}</p>
				<button class="btn btn-outline btn-sm shrink-0" type="button" onclick={addSearchSession}>
					{$_('import.newParallelSearch')}
				</button>
			</div>
			<div class="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
				<label class="flex flex-col gap-1 text-sm">
					<span>{$_('book.medium')}</span>
					<select class="select select-bordered select-sm" name="import-medium" bind:value={medium} onchange={chooseMedium}>
						<option value="">{$_('book.selectMedium')}</option>
						{#each MEDIUM_OPTIONS as opt}
							<option value={opt.value}>{$_(opt.labelKey)}</option>
						{/each}
					</select>
				</label>
				<label class="flex flex-col gap-1 text-sm">
					<span>{$_('book.acquisitionStatus')} <span class="text-error">*</span></span>
					<select class="select select-bordered select-sm" name="import-acquisition-status" bind:value={acquisitionStatus} onchange={choosePossession}>
						<option value="" disabled>{$_('book.selectAcquisitionStatus')}</option>
						{#each ACQUISITION_OPTIONS as opt}
							<option value={opt.value}>{$_(opt.labelKey)}</option>
						{/each}
					</select>
				</label>
			</div>
			<div class="flex flex-col gap-4">
				{#each searchSessionIds as sessionId, index (sessionId)}
					<section class={`rounded-xl border p-3 ${searchPanelStyles[index % searchPanelStyles.length]}`}>
						{#if searchSessionIds.length > 1}
							<div class="flex items-center justify-between mb-2">
								<h4 class="text-sm font-semibold">{$_('import.parallelSearchLabel', { values: { number: sessionId } })}</h4>
								<button
									class="btn btn-ghost btn-xs"
									type="button"
									onclick={() => removeSearchSession(sessionId)}
									aria-label={$_('import.removeParallelSearch')}
								>
									{$_('import.removeParallelSearch')}
								</button>
							</div>
						{/if}
						<ImportSearch
							defaultStatus={defaultStatus}
							showMetadataControls={false}
							acquisitionStatus={acquisitionStatus}
							medium={medium}
							focusOnMount={sessionId !== 1 && sessionId === searchSessionIds[0]}
							basket={basket}
							onAddToBasket={addToBasket}
							onOpenScanner={() => {
								scannerOpen = true;
							}}
							scannedIsbn={index === 0 ? scannedIsbn : null}
							onScannedHandled={index === 0 ? () => { scannedIsbn = null; } : undefined}
							onImport={(book) => {
								onAdded?.(book);
								open = false;
								reset();
							}}
						/>
					</section>
				{/each}
			</div>
			<div class="mt-3 text-center">
				<a href="/data?tab=import" class="link link-primary text-sm">{$_('addModal.importFromFile')}</a>
			</div>
			</div>
		{:else}
			<div id={`${uid}-panel-basket`} role="tabpanel" aria-labelledby={`${uid}-tab-basket`}>
			<BasketPanel
				basket={basket}
				importing={basketImporting}
				onRemove={removeFromBasket}
				onImport={importBasket}
			/>
			</div>
		{/if}
			</div>
		</div>
	<BarcodeScanner
		bind:open={scannerOpen}
		onDetected={(detected) => {
			scannedIsbn = detected;
			isbn = detected;
		}}
	/>
		<div class="modal-backdrop"></div>
	</div>
{/if}
