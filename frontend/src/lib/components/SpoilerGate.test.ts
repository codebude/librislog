import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import SpoilerGate from './SpoilerGate.svelte';

const SECRET = 'The butler did it';

/** The content the gate wraps. A raw snippet is enough: the gate never inspects it. */
const content = createRawSnippet(() => ({
	render: () => `<p data-secret="true">${SECRET}</p>`
}));

function renderGate(spoiler: boolean) {
	return render(SpoilerGate, { props: { spoiler, children: content } });
}

function controlsOf(button: HTMLElement): HTMLElement | null {
	return document.getElementById(button.getAttribute('aria-controls') ?? '');
}

describe('SpoilerGate', () => {
	afterEach(() => {
		cleanup();
	});

	it('passes content straight through when the review is not flagged', () => {
		renderGate(false);
		expect(screen.getByText(SECRET)).toBeInTheDocument();
		expect(screen.queryByRole('button')).toBeNull();
		expect(screen.queryByText('Contains spoilers')).toBeNull();
	});

	it('hides the content behind a warning and a reveal button when flagged', () => {
		renderGate(true);
		expect(screen.getByText('Contains spoilers')).toBeInTheDocument();
		const show = screen.getByRole('button', { name: 'Show review' });
		expect(show).toHaveAttribute('aria-expanded', 'false');
		expect(screen.queryByText(SECRET)).toBeNull();
	});

	it('reveals the content on click and lets it be hidden again', async () => {
		renderGate(true);
		const show = screen.getByRole('button', { name: 'Show review' });
		await fireEvent.click(show);

		const hide = screen.getByRole('button', { name: 'Hide review' });
		expect(hide).toHaveAttribute('aria-expanded', 'true');
		// The button describes the region that holds the content, so a screen
		// reader can tell what is being expanded.
		expect(controlsOf(hide)?.textContent).toContain(SECRET);

		await fireEvent.click(hide);
		expect(screen.queryByText(SECRET)).toBeNull();
		expect(screen.getByRole('button', { name: 'Show review' })).toHaveAttribute(
			'aria-expanded',
			'false'
		);
	});

	it('keeps the flagged content out of the tab order while it is hidden', () => {
		renderGate(true);
		// Nothing but the reveal button is focusable, so tabbing through a
		// spoiled review cannot land inside it.
		expect(document.querySelectorAll('button')).toHaveLength(1);
		expect(document.querySelector('[data-secret]')).toBeNull();
	});

	it('shows the content again when the flag is cleared while the gate is open', async () => {
		const { rerender } = renderGate(true);
		await fireEvent.click(screen.getByRole('button', { name: 'Show review' }));
		expect(screen.getByText(SECRET)).toBeInTheDocument();

		// A review that stops being flagged must never stay hidden.
		rerender({ spoiler: false, children: content });
		expect(screen.getByText(SECRET)).toBeInTheDocument();
		expect(screen.queryByRole('button')).toBeNull();
	});
});
