<script lang="ts">
	import {
		SPOILER_CLASS,
		SPOILER_DATA_ATTRIBUTE,
		SPOILER_INNER_CLASS,
		renderReviewMarkdown
	} from '#lib/utils/markdown.js';

	/**
	 * Renders review markdown as sanitized HTML.
	 *
	 * The sanitizing happens in `#lib/utils/markdown.js`; this component only
	 * adds the typography and the reveal interaction for inline `||spoiler||`
	 * spans. The words of a spoiler are marked `aria-hidden` until the pill is
	 * activated, so they are kept from a screen reader as well as out of sight.
	 * Both are a courtesy to whoever is reading, not protection against a reader
	 * who goes looking: the text stays in the page.
	 */
	let {
		source = '',
		label = undefined,
		spoilerLabel = undefined
	}: {
		/** The markdown source, exactly as stored. */
		source?: string;
		/** Accessible name for the rendered block. */
		label?: string;
		/**
		 * Accessible name for a closed spoiler pill, in the reader's language.
		 * Without it the name the sanitizer put in place stands, which is
		 * English.
		 */
		spoilerLabel?: string;
	} = $props();

	const html = $derived(renderReviewMarkdown(source));

	/** The pill the sanitizer emits, matched again to find what was clicked. */
	const SPOILER_SELECTOR = `span.${SPOILER_CLASS}[${SPOILER_DATA_ATTRIBUTE}="true"]`;

	let content = $state<HTMLDivElement | null>(null);

	// The markup comes from `{@html}`, so this is the only place a localized
	// name can be put on the pills. Reading `html` here is what makes the effect
	// run again after each re-render, so a new source cannot keep an old label.
	$effect(() => {
		const markup = html;
		const name = spoilerLabel;
		if (!content || !name || !markup.includes(SPOILER_CLASS)) return;
		for (const pill of content.querySelectorAll(SPOILER_SELECTOR)) {
			pill.setAttribute('aria-label', name);
		}
	});

	function spoilerFrom(target: EventTarget | null): HTMLElement | null {
		if (!(target instanceof HTMLElement)) return null;
		// A link inside a pill is still a link: it has to be followable without
		// the same click or key press also opening the spoiler around it.
		if (target.closest('a')) return null;
		return target.closest<HTMLElement>(SPOILER_SELECTOR);
	}

	function spoilerWords(pill: HTMLElement): HTMLElement | null {
		return pill.querySelector<HTMLElement>(`span.${SPOILER_INNER_CLASS}`);
	}

	function toggle(pill: HTMLElement) {
		const revealed = pill.dataset.revealed === 'true';
		const next = revealed ? 'false' : 'true';
		pill.dataset.revealed = next;
		pill.setAttribute('aria-expanded', next);
		// The name of the control is a fixed label, so the words themselves have
		// to be what is hidden from and shown to assistive technology.
		spoilerWords(pill)?.setAttribute('aria-hidden', next === 'true' ? 'false' : 'true');
	}

	function handleClick(event: MouseEvent) {
		const pill = spoilerFrom(event.target);
		if (pill) toggle(pill);
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
		const pill = spoilerFrom(event.target);
		if (!pill) return;
		// Both keys act on a role="button" span, and Space must not scroll.
		event.preventDefault();
		toggle(pill);
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
	class="markdown-content"
	bind:this={content}
	{...label ? { 'aria-label': label, role: 'region' } : {}}
	onclick={handleClick}
	onkeydown={handleKeydown}
	>{@html html}</div
>

<style>
	/*
	 * The rendered markup comes from `{@html}`, so it carries no scoped-style
	 * attribute of this component. Every rule below therefore reaches through
	 * `:global()` while staying anchored on `.markdown-content`, which keeps
	 * review text from styling anything outside its own block.
	 */
	.markdown-content {
		font-size: 0.875rem;
		line-height: 1.625;
		overflow-wrap: break-word;
	}

	.markdown-content :global(p) {
		margin: 0.5rem 0;
	}

	.markdown-content :global(h1),
	.markdown-content :global(h2),
	.markdown-content :global(h3),
	.markdown-content :global(h4),
	.markdown-content :global(h5),
	.markdown-content :global(h6) {
		font-weight: 600;
		margin: 0.75rem 0 0.375rem;
	}

	.markdown-content :global(h1) {
		font-size: 1rem;
	}

	.markdown-content :global(h2),
	.markdown-content :global(h3) {
		font-size: 0.875rem;
	}

	.markdown-content :global(ul),
	.markdown-content :global(ol) {
		margin: 0.5rem 0;
		padding-left: 1.25rem;
	}

	.markdown-content :global(ul) {
		list-style: disc;
	}

	.markdown-content :global(ol) {
		list-style: decimal;
	}

	.markdown-content :global(li) {
		margin: 0.125rem 0;
	}

	.markdown-content :global(blockquote) {
		margin: 0.5rem 0;
		border-left: 2px solid var(--color-base-300);
		padding-left: 0.75rem;
		font-style: italic;
		color: color-mix(in oklab, var(--color-base-content) 70%, transparent);
	}

	.markdown-content :global(code) {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.8125rem;
		background-color: var(--color-base-200);
		border-radius: 0.25rem;
		padding: 0.0625rem 0.25rem;
	}

	.markdown-content :global(pre) {
		margin: 0.5rem 0;
		background-color: var(--color-base-200);
		border-radius: 0.5rem;
		padding: 0.75rem;
		overflow-x: auto;
	}

	.markdown-content :global(pre code) {
		background-color: transparent;
		padding: 0;
	}

	.markdown-content :global(hr) {
		margin: 0.75rem 0;
		border: none;
		border-top: 1px solid var(--color-base-300);
	}

	.markdown-content :global(a) {
		color: var(--color-primary);
		text-decoration: underline;
		text-underline-offset: 2px;
	}

	.markdown-content :global(table) {
		width: 100%;
		margin: 0.5rem 0;
		border-collapse: collapse;
		font-size: 0.75rem;
	}

	.markdown-content :global(th),
	.markdown-content :global(td) {
		border: 1px solid var(--color-base-300);
		padding: 0.25rem 0.5rem;
		text-align: left;
	}

	.markdown-content :global(strong) {
		font-weight: 600;
	}

	.markdown-content :global(del) {
		text-decoration: line-through;
		color: color-mix(in oklab, var(--color-base-content) 60%, transparent);
	}

	/*
	 * The inline spoiler pill. The text is only blurred, never removed, so a
	 * reader who wants it can have it: this shields a page from an accidental
	 * first glance, not from someone who goes looking.
	 */
	.markdown-content :global(.inline-spoiler) {
		cursor: pointer;
		filter: blur(0.375rem);
		background-color: color-mix(in oklab, var(--color-base-content) 12%, transparent);
		border-radius: 0.25rem;
		padding: 0 0.2rem;
		transition: filter 120ms ease, background-color 120ms ease;
		user-select: none;
	}

	.markdown-content :global(.inline-spoiler:hover),
	.markdown-content :global(.inline-spoiler:focus-visible) {
		outline: 2px solid var(--color-primary);
		outline-offset: 1px;
	}

	.markdown-content :global(.inline-spoiler[data-revealed='true']) {
		filter: none;
		background-color: transparent;
		user-select: auto;
	}
</style>
