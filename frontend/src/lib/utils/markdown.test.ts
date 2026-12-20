// DOMPurify needs a spec-compliant DOM: happy-dom silently keeps script
// elements and drops allowed ones, so the sanitizer is exercised under jsdom.
// The app itself only ever runs it in a real browser.
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import {
	SPOILER_CLASS,
	SPOILER_FALLBACK_LABEL,
	SPOILER_INNER_CLASS,
	isSafeReviewUrl,
	renderReviewMarkdown,
	sanitizeReviewHtml,
	spoilerSafeExcerpt
} from './markdown';

/** Convenience: render and read back the body of the single paragraph. */
function render(source: string): string {
	return renderReviewMarkdown(source);
}

/** The pill a review turns into, with its hidden words inside. */
function pill(words: string, attributes = ''): string {
	return (
		`<span class="${SPOILER_CLASS}" role="button" tabindex="0" data-spoiler="true" ` +
		`aria-expanded="false" aria-label="${SPOILER_FALLBACK_LABEL}"${attributes}>` +
		`<span class="${SPOILER_INNER_CLASS}" aria-hidden="true">${words}</span></span>`
	);
}

describe('renderReviewMarkdown formatting', () => {
	it('renders headings, emphasis, lists, code, quotes, tables and rules', () => {
		const html = render(
			[
				'# Title',
				'',
				'Body with **bold**, *italic*, ~~gone~~ and `inline`.',
				'',
				'- one',
				'- two',
				'',
				'1. first',
				'',
				'> quoted thought',
				'',
				'```',
				'fenced code',
				'```',
				'',
				'---',
				'',
				'| a | b |',
				'| - | - |',
				'| 1 | 2 |'
			].join('\n')
		);

		expect(html).toContain('<h1>Title</h1>');
		expect(html).toContain('<strong>bold</strong>');
		expect(html).toContain('<em>italic</em>');
		expect(html).toContain('<del>gone</del>');
		expect(html).toContain('<code>inline</code>');
		expect(html).toContain('<li>one</li>');
		expect(html).toContain('<blockquote>');
		expect(html).toContain('<pre><code>fenced code');
		expect(html).toContain('<hr>');
		expect(html).toContain('<table>');
		expect(html).toContain('<th');
	});

	it('keeps single newlines as line breaks in prose', () => {
		const html = render('line one\nline two');
		expect(html).toContain('<br');
	});

	it('returns an empty string for blank input', () => {
		expect(render('')).toBe('');
		expect(render('   \n  ')).toBe('');
	});
});

describe('renderReviewMarkdown inline spoilers', () => {
	it('wraps ||spoiler|| text in the revealable span', () => {
		const html = render('The killer is ||the butler|| at the end.');
		expect(html).toContain(pill('the butler'));
	});

	it('keeps the hidden words out of a screen reader until they are opened', () => {
		const html = render('The killer is ||the butler|| at the end.');
		// The words sit in a span of their own that is hidden, and the pill is a
		// named button, so the closed spoiler is announced without its contents.
		expect(html).toContain(`aria-label="${SPOILER_FALLBACK_LABEL}"`);
		expect(html).toContain(`<span class="${SPOILER_INNER_CLASS}" aria-hidden="true">the butler</span>`);
	});

	it('handles several spoilers on one line', () => {
		const html = render('||first|| and ||second||');
		const matches = html.match(new RegExp(`class="${SPOILER_CLASS}"`, 'g')) ?? [];
		expect(matches).toHaveLength(2);
		expect(html).toContain(pill('first'));
		expect(html).toContain(pill('second'));
	});

	it('keeps markdown formatting inside a spoiler', () => {
		const html = render('||**bold** inside||');
		expect(html).toContain(`<span class="${SPOILER_CLASS}"`);
		expect(html).toContain(pill('<strong>bold</strong> inside'));
	});

	it('keeps a link inside a spoiler a link', () => {
		const html = render('||read [this](https://example.com) now||');
		expect(html).toContain('href="https://example.com"');
		expect(html).toContain(pill('read <a href="https://example.com" target="_blank" rel="noopener noreferrer nofollow">this</a> now'));
	});

	it('does not pair a marker out of the leftovers of a longer pipe run', () => {
		// `||||` is not a pair of markers, so nothing here opens a spoiler: the
		// second `||` must not reach across to the `||` that follows `and`.
		const html = render('|||| and || ||');
		expect(html).not.toContain(SPOILER_CLASS);
		expect(html).toContain('|||| and || ||');
	});

	it('keeps a long pipe run out of the plain preview too', () => {
		// The preview and the rendered review have to agree about what is hidden,
		// or the excerpt would redact text the review shows in the clear.
		expect(spoilerSafeExcerpt('|||| and || ||')).toBe('|||| and || ||');
	});

	it('ignores an empty spoiler marker', () => {
		expect(render('nothing here ||||')).not.toContain(SPOILER_CLASS);
		expect(render('|| ||')).not.toContain(SPOILER_CLASS);
	});

	it('does not treat a spoiler as spanning a line break', () => {
		const html = render('||open on this line\nand closed here||');
		expect(html).not.toContain(SPOILER_CLASS);
	});

	it('leaves pipe pairs inside an inline code span alone', () => {
		const html = render('Use the `||` operator for ||real|| spoilers.');
		expect(html).toContain('<code>||</code>');
		// Only the genuine spoiler is wrapped.
		const matches = html.match(new RegExp(`class="${SPOILER_CLASS}"`, 'g')) ?? [];
		expect(matches).toHaveLength(1);
	});

	it('leaves pipe pairs inside a fenced code block alone', () => {
		const html = render(['```', 'if a || b then c', '```'].join('\n'));
		expect(html).not.toContain(SPOILER_CLASS);
		expect(html).toContain('a || b');
	});
});

describe('renderReviewMarkdown sanitization', () => {
	it('shows typed raw HTML as text instead of an element', () => {
		const html = render('<script>alert(1)</script>');
		expect(html).not.toContain('<script');
		expect(html).toContain('&lt;script&gt;');
	});

	it('shows a typed img tag as text', () => {
		const html = render('<img src=x onerror="alert(1)">');
		expect(html).not.toContain('<img');
		expect(html).toContain('&lt;img');
	});

	it('drops a javascript: link target', () => {
		const html = render('[click me](javascript:alert(1))');
		expect(html).not.toContain('javascript:');
		expect(html).toContain('click me');
	});

	it('drops a link target with an obfuscated scheme', () => {
		// Through the markdown path the parser refuses the link at all, so the
		// text stays and no href is emitted.
		const html = render('[tricky](java\tscript:alert(1))');
		expect(html).not.toContain('href=');
		// Through the sanitizer layer the attribute is what gets removed.
		expect(sanitizeReviewHtml('<a href="java\tscript:alert(1)">x</a>')).not.toContain('href=');
	});

	it('drops data: and relative link targets', () => {
		expect(render('[a](data:text/html;base64,PHNjcmlwdD4=)')).not.toContain('data:');
		expect(render('[a](../secret)')).not.toContain('href=');
	});

	it('keeps http, https and mailto links and forces safe link attributes', () => {
		const html = render('[site](https://example.com)');
		expect(html).toContain('href="https://example.com"');
		expect(html).toContain('target="_blank"');
		expect(html).toContain('rel="noopener noreferrer nofollow"');

		expect(render('[mail](mailto:me@example.com)')).toContain('href="mailto:me@example.com"');
		expect(render('[plain](http://example.com)')).toContain('href="http://example.com"');
	});

	it('strips a class written on ordinary markup', () => {
		// Typed HTML is escaped to text by the parser, so the class never
		// becomes an attribute in the first place.
		const asText = render('<span class="private-hook">text</span>');
		expect(asText).not.toContain('<span class');
		// The sanitizer layer drops it when markup does reach it.
		const sanitized = sanitizeReviewHtml('<p class="private-hook">text</p>');
		expect(sanitized).not.toContain('private-hook');
		expect(sanitized).toContain('<p>');
	});

	it('allows only the spoiler classes, and only on the spoiler elements', () => {
		const html = render('||hidden||');
		const classes = html.match(/class="([^"]*)"/g) ?? [];
		expect(classes).toEqual([`class="${SPOILER_CLASS}"`, `class="${SPOILER_INNER_CLASS}"`]);
	});

	it('leaves a template-looking expression as the text it is', () => {
		// Nothing here evaluates templates, so mangling `{{` would only cost the
		// author characters they typed on purpose.
		expect(render('Value is {{x + 1}} today.')).toContain('{{x + 1}}');
		expect(render('cost ${{n}}')).toContain('${{n}}');
	});

	it('rebuilds a forged spoiler span with the pipeline own attributes', () => {
		const html = sanitizeReviewHtml(
			'<span data-spoiler="true" aria-label="evil" class="hook" data-track="1" aria-hidden="true">y</span>'
		);
		expect(html).not.toContain('evil');
		expect(html).not.toContain('hook');
		expect(html).not.toContain('data-track');
		// The forged aria-hidden is gone; only the inner words may carry one.
		expect(html).not.toContain('aria-hidden');
		expect(html).toContain(`aria-label="${SPOILER_FALLBACK_LABEL}"`);
		expect(html).toContain('aria-expanded="false"');
		expect(html).toContain(`class="${SPOILER_CLASS}"`);
	});

	it('normalizes a forged inner spoiler span', () => {
		const html = sanitizeReviewHtml(
			'<span class="inline-spoiler-text" id="x" style="color:red" aria-hidden="false">y</span>'
		);
		expect(html).not.toContain('id=');
		expect(html).not.toContain('style=');
		// A fresh render is collapsed, whatever the markup claimed.
		expect(html).toBe(`<span class="${SPOILER_INNER_CLASS}" aria-hidden="true">y</span>`);
	});

	it('refuses the spoiler classes to a span that dresses them up with others', () => {
		// The rebuild only recognises our own exact class list. A span that adds
		// a class of its own is ordinary markup, so it loses `class` entirely
		// rather than keeping a blurred look with no reveal handler behind it.
		expect(sanitizeReviewHtml('<span class="inline-spoiler-text extra">y</span>')).toBe(
			'<span>y</span>'
		);
		expect(sanitizeReviewHtml('<span class="inline-spoiler extra">y</span>')).toBe('<span>y</span>');
	});

	it('takes target and rel with a link it refuses to keep', () => {
		const html = sanitizeReviewHtml(
			'<a href="javascript:alert(1)" target="evil" rel="help">x</a>'
		);
		expect(html).not.toContain('javascript:');
		expect(html).not.toContain('href=');
		// Dead markup must not keep a window name or a link relation either.
		expect(html).not.toContain('target=');
		expect(html).not.toContain('rel=');
		expect(html).toContain('>x</a>');
	});

	it('drops event handler and id attributes', () => {
		// The parser escapes the typed tag, so no element carries the handler.
		const asText = render('<p onclick="alert(1)" id="x">text</p>');
		expect(asText).not.toContain('<p onclick');
		expect(asText).not.toContain('<p id');
		// The sanitizer layer drops the attributes when markup reaches it.
		const sanitized = sanitizeReviewHtml('<p onclick="alert(1)" id="x" style="x">text</p>');
		expect(sanitized).not.toContain('onclick');
		expect(sanitized).not.toContain('id=');
		expect(sanitized).not.toContain('style=');
		expect(sanitized).toContain('<p>text</p>');
	});

	it('drops img and iframe elements entirely', () => {
		const sanitized = sanitizeReviewHtml('<p><img src="https://example.com/a.png"><iframe></iframe></p>');
		expect(sanitized).not.toContain('<img');
		expect(sanitized).not.toContain('<iframe');
	});
});

describe('link and spoiler predicates', () => {
	it.each([
		['https://example.com/a', true],
		['http://example.com', true],
		['mailto:read@example.com', true],
		['/internal', false],
		['#anchor', false],
		['javascript:alert(1)', false],
		['java\tscript:alert(1)', false],
		['JaVaScRiPt:alert(1)', false],
		['data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==', false],
		['vbscript:msgbox', false],
		['', false]
	])('classifies %s as %s', (href, allowed) => {
		expect(isSafeReviewUrl(href)).toBe(allowed);
	});

	it('keeps a spoiler out of a plain preview', () => {
		const excerpt = spoilerSafeExcerpt('A great opener. The killer is ||the butler||.');
		expect(excerpt).not.toContain('butler');
		expect(excerpt).toContain('[…]');
		expect(excerpt).toContain('A great opener.');
	});

	it('flattens a review to one line without its markers', () => {
		const excerpt = spoilerSafeExcerpt('## Title\n\nSome **bold** words.\n- a point');
		expect(excerpt).toBe('Title Some bold words. - a point');
		expect(excerpt).not.toContain('\n');
		expect(excerpt).not.toContain('**');
	});

	it('leaves ordinary text alone', () => {
		expect(spoilerSafeExcerpt('Plain  sentence.')).toBe('Plain sentence.');
	});

	it('cuts a long review at a word for a card teaser', () => {
		const source = 'One two three four five six seven eight nine ten';
		// The word straddling the cut goes: half a word reads like a typo.
		expect(spoilerSafeExcerpt(source, 18)).toBe('One two three […]');
	});

	it('leaves a review that already fits untouched', () => {
		expect(spoilerSafeExcerpt('Short and sweet.', 160)).toBe('Short and sweet.');
		expect(spoilerSafeExcerpt('Short and sweet.')).toBe('Short and sweet.');
	});

	it('cuts a spoiler out before it cuts the length, never the other way', () => {
		// The whole point of the teaser: the hidden words sit inside the range
		// that survives the cut, and they are still gone.
		const source = 'A fine opening chapter. ||the butler did it|| and more text follows here.';
		const teaser = spoilerSafeExcerpt(source, 40);
		expect(teaser).not.toContain('butler');
		expect(teaser).toContain('[…]');
		expect(teaser.length).toBeLessThan(source.length);
	});

	it('cuts mid-word when the first word alone is too long', () => {
		// There is no word boundary to fall back on, so some of it is shown
		// rather than an empty teaser.
		expect(spoilerSafeExcerpt('antidisestablishmentarianism and more', 10)).toBe(
			'antidisest […]'
		);
	});
});
