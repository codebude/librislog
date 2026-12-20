// Spoilers are revealed by clicking markup the sanitizer produced, which only
// behaves the way a browser behaves under jsdom.
// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import MarkdownContent from './MarkdownContent.svelte';

function spoilerSpans(container: HTMLElement) {
	return [...container.querySelectorAll('span[data-spoiler="true"]')];
}

function hiddenWords(spoiler: Element | undefined) {
	return spoiler?.querySelector('span.inline-spoiler-text') ?? null;
}

describe('MarkdownContent', () => {
	afterEach(() => {
		cleanup();
	});

	it('renders markdown as elements, not as literal markers', () => {
		const { container } = render(MarkdownContent, { props: { source: 'A **classic**.' } });
		const strong = container.querySelector('strong');
		expect(strong?.textContent).toBe('classic');
		expect(container.textContent).not.toContain('**');
	});

	it('shows typed HTML as text', () => {
		const { container } = render(MarkdownContent, {
			props: { source: '<img src="https://example.com/a.png">' }
		});
		expect(container.querySelector('img')).toBeNull();
		expect(container.textContent).toContain('<img');
	});

	it('gives a link the attributes a review needs and nothing more', () => {
		const { container } = render(MarkdownContent, {
			props: { source: '[More](https://example.com/review)' }
		});
		const link = container.querySelector('a');
		expect(link?.getAttribute('href')).toBe('https://example.com/review');
		expect(link?.getAttribute('rel')).toContain('noopener');
		expect(link?.target).toBe('_blank');
	});

	it('hides a spoiler behind a pill and reveals it on click', async () => {
		const { container } = render(MarkdownContent, {
			props: { source: 'The killer is ||the butler||.' }
		});
		const [spoiler] = spoilerSpans(container);
		expect(spoiler?.textContent).toBe('the butler');
		expect(spoiler).toHaveAttribute('aria-expanded', 'false');

		await fireEvent.click(spoiler as HTMLElement);
		expect(spoiler).toHaveAttribute('data-revealed', 'true');
		expect(spoiler).toHaveAttribute('aria-expanded', 'true');

		await fireEvent.click(spoiler as HTMLElement);
		expect(spoiler).toHaveAttribute('data-revealed', 'false');
		expect(spoiler).toHaveAttribute('aria-expanded', 'false');
	});

	it('reveals a spoiler with Enter and with Space', async () => {
		const { container } = render(MarkdownContent, { props: { source: '||one|| and ||two||' } });
		const [first, second] = spoilerSpans(container);

		await fireEvent.keyDown(first as HTMLElement, { key: 'Enter' });
		expect(first).toHaveAttribute('data-revealed', 'true');

		await fireEvent.keyDown(second as HTMLElement, { key: ' ' });
		expect(second).toHaveAttribute('data-revealed', 'true');

		// An unrelated key must not open anything.
		await fireEvent.keyDown(first as HTMLElement, { key: 'a' });
		expect(first).toHaveAttribute('data-revealed', 'true');
	});

	it('leaves each spoiler independent of the others', async () => {
		const { container } = render(MarkdownContent, { props: { source: '||one|| and ||two||' } });
		const [first, second] = spoilerSpans(container);
		await fireEvent.click(first as HTMLElement);
		expect(first).toHaveAttribute('data-revealed', 'true');
		expect(second?.hasAttribute('data-revealed')).toBe(false);
	});

	it('keeps formatting inside a spoiler readable once it is open', async () => {
		const { container } = render(MarkdownContent, { props: { source: '||**bold** inside||' } });
		const [spoiler] = spoilerSpans(container);
		expect(spoiler?.querySelector('strong')?.textContent).toBe('bold');
		await fireEvent.click(spoiler as HTMLElement);
		expect(spoiler?.textContent).toBe('bold inside');
	});

	it('keeps the hidden words from a screen reader until the pill is opened', async () => {
		const { container } = render(MarkdownContent, { props: { source: '||one||' } });
		const [spoiler] = spoilerSpans(container);
		const words = hiddenWords(spoiler);
		expect(words?.textContent).toBe('one');
		expect(words).toHaveAttribute('aria-hidden', 'true');
		// The words are hidden, so the pill needs a name of its own to be a
		// button a keyboard reader can use.
		expect(spoiler).toHaveAttribute('aria-label', 'Hidden spoiler');

		await fireEvent.click(spoiler as HTMLElement);
		expect(words).toHaveAttribute('aria-hidden', 'false');
		expect(spoiler).toHaveAttribute('aria-expanded', 'true');

		await fireEvent.click(spoiler as HTMLElement);
		expect(words).toHaveAttribute('aria-hidden', 'true');
	});

	it('takes the accessible pill name from the caller', () => {
		const { container } = render(MarkdownContent, {
			props: { source: '||one|| and ||two||', spoilerLabel: 'Spoiler anzeigen' }
		});
		for (const pill of spoilerSpans(container)) {
			expect(pill).toHaveAttribute('aria-label', 'Spoiler anzeigen');
		}
	});

	it('leaves a click on a link inside a spoiler a click on the link', async () => {
		const { container } = render(MarkdownContent, {
			props: { source: '||read [this](https://example.com) now||' }
		});
		const [spoiler] = spoilerSpans(container);
		const link = spoiler?.querySelector('a') as HTMLAnchorElement;
		expect(link).toBeTruthy();

		await fireEvent.click(link);
		// The pill is only a wrapper here: following the link must not open it.
		expect(spoiler?.hasAttribute('data-revealed')).toBe(false);
		expect(spoiler).toHaveAttribute('aria-expanded', 'false');
	});

	it('leaves a key press on a link inside a spoiler to the link', async () => {
		const { container } = render(MarkdownContent, {
			props: { source: '||read [this](https://example.com) now||' }
		});
		const [spoiler] = spoilerSpans(container);
		const link = spoiler?.querySelector('a') as HTMLAnchorElement;

		await fireEvent.keyDown(link, { key: 'Enter' });
		expect(spoiler?.hasAttribute('data-revealed')).toBe(false);
	});

	it('names the block when the caller asks for a label', () => {
		render(MarkdownContent, { props: { source: 'Text', label: 'Review' } });
		expect(screen.getByRole('region', { name: 'Review' })).toBeInTheDocument();
	});

	it('renders nothing for an empty review', () => {
		const { container } = render(MarkdownContent, { props: { source: '   ' } });
		expect(container.querySelector('.markdown-content')?.innerHTML).toBe('');
	});

	it('re-renders when the source changes and drops the old reveal state', async () => {
		const { container, rerender } = render(MarkdownContent, { props: { source: '||one||' } });
		const [spoiler] = spoilerSpans(container);
		await fireEvent.click(spoiler as HTMLElement);
		expect(spoiler).toHaveAttribute('data-revealed', 'true');

		rerender({ source: '||two||' });
		const [next] = spoilerSpans(container);
		expect(next?.textContent).toBe('two');
		expect(next?.hasAttribute('data-revealed')).toBe(false);
	});
});
