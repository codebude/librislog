/**
 * Markdown rendering for user-written review text.
 *
 * Two layers keep review text from ever becoming markup:
 *
 * 1. The parser never emits raw HTML. The `html` renderer is overridden to
 *    escape whatever HTML the author typed, so `<script>` shows up as the text
 *    `<script>` instead of an element.
 * 2. A dedicated DOMPurify instance re-sanitizes the parser output with an
 *    explicit tag and attribute allowlist, plus hooks that enforce the URL
 *    scheme rules and keep the spoiler attributes on the spoiler span only.
 *
 * The instance is local on purpose: registering hooks on the shared DOMPurify
 * export would change how every other caller in the app sanitizes HTML.
 */

import DOMPurify from 'dompurify';
import { Marked, type Token, type Tokens, type TokenizerAndRendererExtension } from 'marked';

/** Class and data attribute of an inline `||spoiler||` span. */
export const SPOILER_CLASS = 'inline-spoiler';
export const SPOILER_DATA_ATTRIBUTE = 'data-spoiler';
/**
 * Class of the span that carries the hidden words inside the pill. It is the
 * only element allowed to hold `aria-hidden`, which is how a spoiler stays out
 * of a screen reader instead of merely out of sight.
 */
export const SPOILER_INNER_CLASS = 'inline-spoiler-text';
/**
 * Accessible name the pipeline gives a closed pill. The hidden words inside it
 * are `aria-hidden`, so without a name the control would be an unnamed button.
 * Components replace it with a localized label.
 */
export const SPOILER_FALLBACK_LABEL = 'Hidden spoiler';

/** Only these URL schemes survive on a link inside a review. */
const SAFE_URL_RE = /^(?:https?:|mailto:)/i;

const ALLOWED_TAGS = [
	'p',
	'br',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'strong',
	'em',
	'del',
	'code',
	'pre',
	'blockquote',
	'ul',
	'ol',
	'li',
	'a',
	'hr',
	'table',
	'thead',
	'tbody',
	'tr',
	'th',
	'td',
	'span'
];

const ALLOWED_ATTR = [
	'href',
	'title',
	'class',
	'role',
	'tabindex',
	SPOILER_DATA_ATTRIBUTE,
	'aria-expanded'
];

/**
 * Attributes that only the spoiler markup may carry. They are set by the hooks
 * below, never allowed in from the review: a hand-written `class`, `aria-*` or
 * `data-*` in review text is stripped everywhere, which keeps the app's own
 * styling and screen-reader announcements unreachable from review content.
 */
const SPOILER_ONLY_ATTR = ['class', 'role', 'tabindex', SPOILER_DATA_ATTRIBUTE, 'aria-expanded'];

/**
 * The body of `||text||`: at least one character that is neither a newline nor
 * the start of another pipe pair. Written once and reused by the anchored rule
 * the tokenizer matches with and the searching rule the spoiler hint uses, so
 * the two can never drift apart.
 */
const SPOILER_BODY = '(?!\\|)((?:[^|\\n]|\\|(?!\\|))+)';

/**
 * Anchored form: what the inline tokenizer matches at the current position.
 *
 * The lookahead behind the closing pair is what makes a marker a marker: a
 * `||` that only continues a longer pipe run closes nothing. The tokenizer
 * enforces the same rule at the opening end by consuming whole runs as text,
 * and `SPOILER_SEARCH` enforces both, so the renderer and the plain-text
 * preview can never disagree about what is hidden.
 */
const SPOILER_RULE = new RegExp(`^\\|\\|${SPOILER_BODY}\\|\\|(?!\\|)`);

/** A pipe run at the current position, however long. */
const PIPE_RUN = /^\|+/;

/**
 * Searching form, global: finds a spoiler anywhere in a line.
 *
 * The character in front of the opening marker and the lookahead behind the
 * closing one are what keep a `||` that only continues a longer pipe run from
 * opening a spoiler, so `|||| and || ||` has no spoiler in it at all. The
 * tokenizer gets the same guarantee from consuming whole pipe runs as text.
 */
const SPOILER_SEARCH = new RegExp(`(^|[^|])\\|\\|${SPOILER_BODY}\\|\\|(?!\\|)`, 'g');

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

/** Whether a link target uses one of the three schemes a review may link to. */
export function isSafeReviewUrl(href: string): boolean {
	// Control characters and spaces are what hide a scheme from a naive check
	// (`java\nscript:`), so compare against the compressed value.
	const value = href.replace(/[\u0000-\u0020]+/g, '');
	if (!SAFE_URL_RE.test(value)) return false;
	try {
		return ['http:', 'https:', 'mailto:'].includes(new URL(value).protocol);
	} catch {
		return false;
	}
}

/** A `Tokens.Generic` whose shape this module controls end to end. */
interface SpoilerToken extends Tokens.Generic {
	type: 'spoiler';
	text: string;
	tokens: Token[];
}

/**
 * The inline `||spoiler||` rule, as a marked extension.
 *
 * `TokenizerAndRendererExtension` types the `this` of the tokenizer and the
 * renderer, which is how the extension reaches the lexer for child tokens and
 * the parser for the already rendered inside of the span.
 */
const spoilerExtension: TokenizerAndRendererExtension = {
	name: 'spoiler',
	level: 'inline',
	/** Tell the lexer where the next interesting markup starts, so text stops there. */
	start(src) {
		// Cut at whichever comes first. Cutting at the pipes alone would hand a
		// code span that sits before them to this tokenizer, and its backticks
		// would then be swallowed into the spoiler text.
		const pipes = src.indexOf('||');
		if (pipes < 0) return undefined;
		const tick = src.indexOf('`');
		return tick >= 0 && tick < pipes ? tick : pipes;
	},
	tokenizer(src) {
		// A whole pipe run at once. Consuming it here is what stops `|||| and
		// || ||` from pairing the second `||` of the run with the first `||` of
		// the next one: anything but a pair of pipes is text, so a marker can
		// only ever be a marker on its own.
		const run = PIPE_RUN.exec(src);
		if (run && run[0].length !== 2) {
			return { type: 'text', raw: run[0], text: run[0] };
		}
		const match = SPOILER_RULE.exec(src);
		if (!match) return undefined;
		const text = match[1];
		// `|| ||` carries nothing to hide.
		if (!text.trim()) return undefined;
		return { type: 'spoiler', raw: match[0], text, tokens: this.lexer.inlineTokens(text) };
	},
	renderer(token) {
		const spoiler = token as SpoilerToken;
		const inner = this.parser.parseInline(spoiler.tokens ?? []);
		// The words go in a span of their own so the reveal handler can hide
		// them from a screen reader (`aria-hidden`) while the pill itself stays
		// a button a keyboard can reach. The hook in this module gives the outer
		// span its name; nothing here is taken from the review text.
		return (
			`<span class="${SPOILER_CLASS}" role="button" tabindex="0" ` +
			`${SPOILER_DATA_ATTRIBUTE}="true" aria-expanded="false">` +
			`<span class="${SPOILER_INNER_CLASS}" aria-hidden="true">${inner}</span></span>`
		);
	}
};

const marked = new Marked({ gfm: true, breaks: true });

marked.use({
	extensions: [spoilerExtension],
	renderer: {
		/** Raw HTML from the author is shown as text, never as an element. */
		html(token) {
			const raw = 'text' in token && typeof token.text === 'string' ? token.text : token.raw;
			return escapeHtml(raw);
		}
	}
});

const purify = DOMPurify();

/**
 * Keep the spoiler markup's own attributes on the spoiler elements only, and
 * rebuild those attributes from scratch.
 *
 * This runs after every attribute of a node is settled, which matters: during
 * `uponSanitizeAttribute` the `data-spoiler` marker may not be there yet, and
 * deciding "is this our span" off a half-sanitized node would strip the wrong
 * elements.
 */
purify.addHook('afterSanitizeAttributes', (node) => {
	const el = node as Element;
	if (typeof el.getAttribute !== 'function' || typeof el.removeAttribute !== 'function') return;

	const isSpoiler = el.tagName === 'SPAN' && el.getAttribute(SPOILER_DATA_ATTRIBUTE) === 'true';
	const isSpoilerText = el.tagName === 'SPAN' && el.getAttribute('class') === SPOILER_INNER_CLASS;

	if (isSpoiler || isSpoilerText) {
		// Nothing the review carried survives on our own markup: every attribute
		// is removed and only the ones the reveal handler needs are put back,
		// with the values this module chose.
		for (const name of [...el.attributes].map((a) => a.name)) el.removeAttribute(name);
		if (isSpoiler) {
			el.setAttribute('class', SPOILER_CLASS);
			el.setAttribute('role', 'button');
			el.setAttribute('tabindex', '0');
			el.setAttribute(SPOILER_DATA_ATTRIBUTE, 'true');
			// A freshly rendered review is always collapsed, and the words inside
			// are hidden from assistive tech until the pill is activated, so the
			// button needs a name of its own.
			el.setAttribute('aria-expanded', 'false');
			el.setAttribute('aria-label', SPOILER_FALLBACK_LABEL);
		} else {
			el.setAttribute('class', SPOILER_INNER_CLASS);
			el.setAttribute('aria-hidden', 'true');
		}
		return;
	}

	for (const attr of SPOILER_ONLY_ATTR) el.removeAttribute(attr);
	for (const name of [...el.attributes].map((a) => a.name)) {
		if (name.startsWith('data-') || name.startsWith('aria-')) el.removeAttribute(name);
	}

	if (el.tagName === 'A') {
		const href = el.getAttribute('href');
		if (href === null || !isSafeReviewUrl(href)) {
			// No target, so no window to aim at either: `target` and `rel` go
			// with the link rather than being left behind on dead markup.
			el.removeAttribute('href');
			el.removeAttribute('target');
			el.removeAttribute('rel');
		} else {
			el.setAttribute('target', '_blank');
			el.setAttribute('rel', 'noopener noreferrer nofollow');
		}
	}
});

/** Last-resort output when no DOM is available to sanitize with. */
function escapedPlainText(source: string): string {
	return `${escapeHtml(source).replace(/\n/g, '<br>')}`;
}

/**
 * A fresh sanitize config for one call.
 *
 * DOMPurify rewrites the `ALLOWED_TAGS` and `ALLOWED_ATTR` values it is handed
 * into lookup maps, so reusing one array across calls would leave the second
 * call with a corrupt allowlist. Build a new object with copied arrays every
 * time instead.
 */
function sanitizeConfig() {
	return {
		ALLOWED_TAGS: [...ALLOWED_TAGS],
		ALLOWED_ATTR: [...ALLOWED_ATTR],
		ALLOW_ARIA_ATTR: false,
		ALLOW_DATA_ATTR: false
	};
}

/**
 * Run the HTML sanitizer over markup on its own.
 *
 * Review text normally arrives through `renderReviewMarkdown`, which escapes
 * typed HTML before this ever sees a tag. The function is exported because the
 * allowlist and the hooks are the security boundary, and testing them needs a
 * way in that does not depend on the parser passing something through.
 */
export function sanitizeReviewHtml(html: string): string {
	if (!purify.isSupported) return escapedPlainText(html);
	return purify.sanitize(html, sanitizeConfig());
}

/**
 * Render review markdown to sanitized HTML.
 *
 * Returns HTML that is safe to inject with `{@html}`: every element comes from
 * the allowlist above, and the only interactive markup is the spoiler span.
 */
export function renderReviewMarkdown(source: string): string {
	if (!source.trim()) return '';
	const parsed = marked.parse(source, { async: false }) as string;
	if (!purify.isSupported) return escapedPlainText(source);
	return purify.sanitize(parsed, sanitizeConfig());
}

/**
 * Reduce review markdown to one line of plain text with inline spoilers
 * replaced by a placeholder.
 *
 * A collapsed preview is shown before the reader asked for anything, and the
 * raw source would print the hidden words in clear text. Markdown markers go
 * too: a preview is not the place to show `**` and `#`.
 *
 * A pair that only holds whitespace is left as written, because the renderer
 * does not treat it as a spoiler either.
 *
 * `maxLength` shortens the result for a card or a preview. Hiding happens
 * before any cutting, so a cut-off teaser can never end up printing the words
 * of a spoiler that sit inside the kept range.
 */
export function spoilerSafeExcerpt(source: string, maxLength?: number): string {
	const plain = source
		.replace(SPOILER_SEARCH, (whole: string, lead: string, body: string) =>
			body.trim() ? `${lead} […] ` : whole
		)
		.replace(/[#>*_`~]/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	if (maxLength === undefined || maxLength <= 0 || plain.length <= maxLength) return plain;
	// End on a word where one is close enough, then mark the cut the same way a
	// hidden spoiler is marked: what follows is there, just not here.
	const head = plain.slice(0, maxLength);
	const boundary = head.lastIndexOf(' ');
	const kept = boundary > 0 ? head.slice(0, boundary) : head;
	return `${kept.trimEnd()} […]`;
}