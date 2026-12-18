import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/svelte';
import SuggestionInput from './SuggestionInput.svelte';

describe('SuggestionInput', () => {
	beforeEach(() => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
	});

	afterEach(() => {
		vi.useRealTimers();
		cleanup();
	});

	it('renders with label', () => {
		render(SuggestionInput, { props: { value: '', label: 'Author' } });
		expect(screen.getByText('Author')).toBeInTheDocument();
	});

	it('renders with placeholder', () => {
		render(SuggestionInput, { props: { value: '', placeholder: 'Type to search...' } });
		expect(screen.getByPlaceholderText('Type to search...')).toBeInTheDocument();
	});

	it('shows suggestions after debounce', async () => {
		const fetchSuggestions = vi.fn(async () => ['Alice', 'Bob', 'Charlie']);
		render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		await fireEvent.input(input, { target: { value: 'Al' } });
		await vi.advanceTimersByTimeAsync(300);

		const options = screen.getAllByRole('option');
		expect(options).toHaveLength(3);
		expect(options[0]).toHaveTextContent('Alice');
	});

	it('selects suggestion on click', async () => {
		const fetchSuggestions = vi.fn(async () => ['Alice', 'Bob']);
		render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		await fireEvent.input(input, { target: { value: 'Al' } });
		await vi.advanceTimersByTimeAsync(300);

		const option = screen.getAllByRole('option')[0];
		await fireEvent.mouseDown(option);

		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
	});

	it('navigates suggestions with keyboard and selects with Enter', async () => {
		const fetchSuggestions = vi.fn(async () => ['Alpha', 'Beta']);
		render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		await fireEvent.input(input, { target: { value: 'Al' } });
		await vi.advanceTimersByTimeAsync(300);

		await fireEvent.keyDown(input, { key: 'ArrowDown' });
		const options = screen.getAllByRole('option');
		expect(options[0]).toHaveAttribute('aria-selected', 'true');

		await fireEvent.keyDown(input, { key: 'Enter' });
		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
	});

	it('closes suggestions on Escape', async () => {
		const fetchSuggestions = vi.fn(async () => ['result']);
		render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		await fireEvent.input(input, { target: { value: 'q' } });
		await vi.advanceTimersByTimeAsync(300);

		expect(screen.getByRole('listbox')).toBeInTheDocument();
		await fireEvent.keyDown(input, { key: 'Escape' });
		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
	});

	it('shows loading spinner while fetching', async () => {
		const fetchSuggestions = vi.fn(async () => {
			await new Promise((resolve) => setTimeout(resolve, 500));
			return ['result'];
		});
		render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		await fireEvent.input(input, { target: { value: 'q' } });
		await vi.advanceTimersByTimeAsync(300);

		// Loading spinner uses loading-spinner class
		expect(document.querySelector('.loading-spinner')).toBeInTheDocument();
	});

	it('is disabled when disabled prop is true', () => {
		render(SuggestionInput, { props: { value: '', disabled: true } });
		expect(screen.getByRole('searchbox')).toBeDisabled();
	});

	it('does not fetch suggestions for empty input', async () => {
		const fetchSuggestions = vi.fn(async () => ['result']);
		render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		await fireEvent.input(input, { target: { value: '' } });
		await vi.advanceTimersByTimeAsync(300);

		expect(fetchSuggestions).not.toHaveBeenCalled();
	});

	it('navigates suggestions with ArrowUp', async () => {
		const fetchSuggestions = vi.fn(async () => ['Alpha', 'Beta', 'Gamma']);
		render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		await fireEvent.input(input, { target: { value: 'a' } });
		await vi.advanceTimersByTimeAsync(300);

		// Go down three times to reach Gamma (index 2)
		await fireEvent.keyDown(input, { key: 'ArrowDown' });
		await fireEvent.keyDown(input, { key: 'ArrowDown' });
		await fireEvent.keyDown(input, { key: 'ArrowDown' });
		const options = screen.getAllByRole('option');
		expect(options[2]).toHaveAttribute('aria-selected', 'true');

		// Go up once to reach Beta (index 1)
		await fireEvent.keyDown(input, { key: 'ArrowUp' });
		expect(options[1]).toHaveAttribute('aria-selected', 'true');
	});

	it('handles fetchSuggestions error gracefully', async () => {
		const fetchSuggestions = vi.fn(async () => { throw new Error('Network error'); });
		render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		await fireEvent.input(input, { target: { value: 'test' } });
		await vi.advanceTimersByTimeAsync(300);

		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
	});

	it('closes suggestions on blur', async () => {
		const fetchSuggestions = vi.fn(async () => ['result']);
		render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		await fireEvent.input(input, { target: { value: 'test' } });
		await vi.advanceTimersByTimeAsync(300);

		expect(screen.getByRole('listbox')).toBeInTheDocument();
		await fireEvent.blur(input);
		await vi.advanceTimersByTimeAsync(250);

		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
	});

	it('highlights suggestion on mouse enter', async () => {
		const fetchSuggestions = vi.fn(async () => ['Alpha', 'Beta']);
		render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		await fireEvent.input(input, { target: { value: 'a' } });
		await vi.advanceTimersByTimeAsync(300);

		const options = screen.getAllByRole('option');
		await fireEvent.mouseEnter(options[1]);

		expect(options[1]).toHaveAttribute('aria-selected', 'true');
	});

	it('ignores keyboard navigation when suggestions are closed', async () => {
		const fetchSuggestions = vi.fn(async () => ['Alpha', 'Beta']);
		render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		// Press ArrowDown without opening suggestions
		await fireEvent.keyDown(input, { key: 'ArrowDown' });

		// No suggestions should appear
		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
	});

	it('uses fixed positioning to avoid overflow clipping', async () => {
		const fetchSuggestions = vi.fn(async () => ['Option 1', 'Option 2']);
		render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		await fireEvent.input(input, { target: { value: 'O' } });
		await vi.advanceTimersByTimeAsync(300);

		await vi.waitFor(() => {
			const lb = screen.getByRole('listbox');
			expect(lb.getAttribute('style')).toContain('position: fixed');
		});
		const listbox = screen.getByRole('listbox');
		const style = listbox.getAttribute('style') || '';
		expect(style).toContain('top:');
		expect(style).toContain('left:');
		expect(style).toContain('width:');
	});

	it('positions dropdown above when space below is insufficient', async () => {
		const fetchSuggestions = vi.fn(async () => ['Option 1', 'Option 2']);

		const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
		spy.mockImplementation(function (this: Element) {
			return {
				top: window.innerHeight - 30, bottom: window.innerHeight - 10,
				left: 0, right: 100, width: 100, height: 20,
				x: 0, y: 0, toJSON: () => ({}),
			} as DOMRect;
		});

		render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		await fireEvent.input(input, { target: { value: 'O' } });
		await vi.advanceTimersByTimeAsync(300);

		await vi.waitFor(() => {
			const lb = screen.getByRole('listbox');
			expect(lb.getAttribute('style')).toContain('position: fixed');
		});
		const listbox = screen.getByRole('listbox');
		const style = listbox.getAttribute('style') || '';
		expect(style).toContain('bottom:');

		spy.mockRestore();
	});

	it('points aria-controls at its own listbox when open', async () => {
		const fetchSuggestions = vi.fn(async () => ['Alice', 'Bob']);
		const { container } = render(SuggestionInput, { props: { value: '', fetchSuggestions } });

		const input = screen.getByRole('searchbox');
		await fireEvent.input(input, { target: { value: 'Al' } });
		await vi.advanceTimersByTimeAsync(300);
		await waitFor(() => expect(screen.getByRole('listbox')).toBeInTheDocument());

		const listbox = screen.getByRole('listbox');
		expect(listbox.id).toMatch(/^suggestion-list-.+/);
		// Both the combobox wrapper and the input must reference this instance's listbox.
		const controllers = container.querySelectorAll('[aria-controls]');
		expect(controllers).toHaveLength(2);
		for (const controller of controllers) {
			expect(controller.getAttribute('aria-controls')).toBe(listbox.id);
			expect(document.getElementById(listbox.id)).toBe(listbox);
		}
	});

	it('uses distinct listbox ids when multiple instances are open', async () => {
		const fetchSuggestions = vi.fn(async () => ['Alice', 'Bob']);
		const first = render(SuggestionInput, {
			props: { value: '', fetchSuggestions, ariaLabel: 'Author' }
		});
		const second = render(SuggestionInput, {
			props: { value: '', fetchSuggestions, ariaLabel: 'Publisher' }
		});

		const inputs = screen.getAllByRole('searchbox');
		await fireEvent.input(inputs[0], { target: { value: 'Al' } });
		await fireEvent.input(inputs[1], { target: { value: 'Bo' } });
		await vi.advanceTimersByTimeAsync(300);
		await waitFor(() => expect(screen.getAllByRole('listbox')).toHaveLength(2));

		const firstListbox = first.container.querySelector('[role="listbox"]');
		const secondListbox = second.container.querySelector('[role="listbox"]');
		expect(firstListbox?.id).toMatch(/^suggestion-list-.+/);
		expect(secondListbox?.id).toMatch(/^suggestion-list-.+/);
		expect(secondListbox?.id).not.toBe(firstListbox?.id);

		for (const [testRender, listbox] of [
			[first, firstListbox],
			[second, secondListbox]
		] as const) {
			expect(listbox).not.toBeNull();
			const controllers = testRender.container.querySelectorAll('[aria-controls]');
			expect(controllers).toHaveLength(2);
			for (const controller of controllers) {
				expect(controller.getAttribute('aria-controls')).toBe(listbox!.id);
				expect(document.getElementById(listbox!.id)).toBe(listbox);
			}
		}
	});
});
