import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import SegmentedDateInput from './SegmentedDateInput.svelte';

describe('SegmentedDateInput', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('renders three segments and a hidden field', () => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '' }
		});

		expect(container.querySelectorAll('input[data-field]')).toHaveLength(3);
		expect(container.querySelector('input[type="hidden"][name="date_started"]')).toBeInTheDocument();
	});

	it('does not jump to next segment after first digit', async () => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '' }
		});

		const segments = container.querySelectorAll<HTMLInputElement>('input[data-field]');
		const first = segments[0];

		first.focus();
		await fireEvent.input(first, { target: { value: '9' } });

		expect(document.activeElement).toBe(first);
		expect(first.value).toBe('9');
	});

	it('moves to next segment on Tab only', async () => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '' }
		});

		const segments = container.querySelectorAll<HTMLInputElement>('input[data-field]');
		const first = segments[0];
		const second = segments[1];

		first.focus();
		await fireEvent.keyDown(first, { key: 'Tab' });

		expect(document.activeElement).toBe(second);
	});

	it('does not jump after a complete segment by default', async () => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '' }
		});

		const segments = container.querySelectorAll<HTMLInputElement>('input[data-field]');
		const first = segments[0];
		first.focus();
		await fireEvent.input(first, { target: { value: '09' } });

		expect(document.activeElement).toBe(first);
		expect(first.value).toBe('09');
	});

	it.each(['date_started', 'date_finished'])(
		'types through every segment when automatic advancement is enabled for %s',
		async (name) => {
			const { container } = render(SegmentedDateInput, {
				props: { name, value: '', autoAdvance: true }
			});

			const segments = container.querySelectorAll<HTMLInputElement>('input[data-field]');
			const values = { day: '09', month: '12', year: '2026' };
			for (const [index, segment] of Array.from(segments).entries()) {
				segment.focus();
				const field = segment.dataset.field as keyof typeof values;
				await fireEvent.input(segment, { target: { value: values[field] }, inputType: 'insertText' });
				if (index < segments.length - 1) {
					expect(document.activeElement).toBe(segments[index + 1]);
				}
			}

			const hidden = container.querySelector<HTMLInputElement>(`input[type="hidden"][name="${name}"]`);
			expect(hidden!.value).toBe('2026-12-09');
			expect(document.activeElement).toBe(segments[2]);
		}
	);

	it('zero-pads an unambiguous single digit before advancing automatically', async () => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '', autoAdvance: true }
		});

		const segments = container.querySelectorAll<HTMLInputElement>('input[data-field]');
		segments[0].focus();
		await fireEvent.input(segments[0], { target: { value: '9' }, inputType: 'insertText' });

		expect(segments[0].value).toBe('09');
		expect(document.activeElement).toBe(segments[1]);

		await fireEvent.input(segments[1], { target: { value: '9' }, inputType: 'insertText' });
		expect(segments[1].value).toBe('09');
		expect(document.activeElement).toBe(segments[2]);

		await fireEvent.input(segments[2], { target: { value: '2026' }, inputType: 'insertText' });
		const hidden = container.querySelector<HTMLInputElement>('input[type="hidden"][name="date_started"]');
		expect(hidden!.value).toBe('2026-09-09');
	});

	it.each(['deleteContentBackward', 'deleteContentForward', 'deleteByCut', 'historyUndo', 'historyRedo'])(
		'does not pad or advance for %s in automatic mode',
		async (inputType) => {
			const { container } = render(SegmentedDateInput, {
				props: { name: 'date_started', value: '2026-12-12', autoAdvance: true }
			});

			const first = container.querySelectorAll<HTMLInputElement>('input[data-field]')[0];
			first.focus();
			expect(first.value).toBe('12');
			await fireEvent.input(first, { target: { value: '2' }, inputType });

			expect(first.value).toBe('2');
			expect(document.activeElement).toBe(first);
		}
	);

	it('does not advance during composition in automatic mode', async () => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '2026-12-12', autoAdvance: true }
		});

		const first = container.querySelectorAll<HTMLInputElement>('input[data-field]')[0];
		first.focus();
		await fireEvent.input(first, {
			target: { value: '2' },
			inputType: 'insertCompositionText',
			isComposing: true
		});

		expect(first.value).toBe('2');
		expect(document.activeElement).toBe(first);
	});

	it.each([
		{ label: 'without inputType or data', data: undefined, advances: false },
		{ label: 'without inputType but with inserted data', data: '2', advances: true }
	])('handles a legacy input event $label conservatively in automatic mode', async ({ data, advances }) => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '', autoAdvance: true }
		});

		const segments = container.querySelectorAll<HTMLInputElement>('input[data-field]');
		const first = segments[0];
		first.focus();
		const init: { target: { value: string }; data?: string | null } = { target: { value: '12' } };
		if (data !== undefined) init.data = data;
		await fireEvent.input(first, init);

		expect(document.activeElement).toBe(advances ? segments[1] : first);
	});

	it('advances a committed mobile composition in automatic mode', async () => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '', autoAdvance: true }
		});

		const first = container.querySelectorAll<HTMLInputElement>('input[data-field]')[0];
		first.focus();
		await fireEvent.input(first, {
			target: { value: '9' },
			inputType: 'insertCompositionText',
			isComposing: false
		});

		expect(first.value).toBe('09');
		expect(document.activeElement).toBe(container.querySelectorAll<HTMLInputElement>('input[data-field]')[1]);
	});

	it('normalizes a manually left single digit on blur in automatic mode', async () => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '', autoAdvance: true }
		});

		const segments = container.querySelectorAll<HTMLInputElement>('input[data-field]');
		const day = segments[0];
		day.focus();
		// Day "1" can begin a two-digit day, so it must not advance or pad eagerly.
		await fireEvent.input(day, { target: { value: '1' }, inputType: 'insertText' });
		expect(day.value).toBe('1');
		expect(document.activeElement).toBe(day);

		await fireEvent.blur(day);
		expect(day.value).toBe('01');
	});

	it('keeps focus on the last segment and marks an invalid full date in automatic mode', async () => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '', autoAdvance: true }
		});

		const segments = container.querySelectorAll<HTMLInputElement>('input[data-field]');
		segments[0].focus();
		await fireEvent.input(segments[0], { target: { value: '31' }, inputType: 'insertText' });
		expect(document.activeElement).toBe(segments[1]);
		await fireEvent.input(segments[1], { target: { value: '02' }, inputType: 'insertText' });
		expect(document.activeElement).toBe(segments[2]);
		await fireEvent.input(segments[2], { target: { value: '2026' }, inputType: 'insertText' });

		// 2026-02-31 does not exist: focus stays on the year and the value is rejected.
		expect(document.activeElement).toBe(segments[2]);
		expect(container.firstElementChild).toHaveClass('border-error');
		const hidden = container.querySelector<HTMLInputElement>('input[type="hidden"][name="date_started"]');
		expect(hidden!.value).toBe('');
	});

	it.each(['Tab', '/'])('keeps %s navigation in automatic mode', async (key) => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '', autoAdvance: true }
		});

		const segments = container.querySelectorAll<HTMLInputElement>('input[data-field]');
		segments[0].focus();
		await fireEvent.keyDown(segments[0], { key });

		expect(document.activeElement).toBe(segments[1]);
	});

	it('keeps arrow navigation in automatic mode', async () => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '', autoAdvance: true }
		});

		const segments = container.querySelectorAll<HTMLInputElement>('input[data-field]');
		segments[0].focus();
		await fireEvent.input(segments[0], { target: { value: '1' } });
		segments[0].setSelectionRange(1, 1);
		await fireEvent.keyDown(segments[0], { key: 'ArrowRight' });

		expect(document.activeElement).toBe(segments[1]);
	});

	it('advances from year to month and day for a year-first locale order', async () => {
		vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(
			class {
				formatToParts() {
					return [
						{ type: 'year', value: '2001' },
						{ type: 'literal', value: '/' },
						{ type: 'month', value: '11' },
						{ type: 'literal', value: '/' },
						{ type: 'day', value: '22' }
					];
				}
			} as unknown as typeof Intl.DateTimeFormat
		);
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '', autoAdvance: true }
		});

		const segments = container.querySelectorAll<HTMLInputElement>('input[data-field]');
		expect(Array.from(segments).map((segment) => segment.dataset.field)).toEqual(['year', 'month', 'day']);
		await fireEvent.input(segments[0], { target: { value: '2026' }, inputType: 'insertText' });
		expect(document.activeElement).toBe(segments[1]);
		await fireEvent.input(segments[1], { target: { value: '12' }, inputType: 'insertText' });
		expect(document.activeElement).toBe(segments[2]);
		await fireEvent.input(segments[2], { target: { value: '09' }, inputType: 'insertText' });

		const hidden = container.querySelector<HTMLInputElement>('input[type="hidden"][name="date_started"]');
		expect(hidden!.value).toBe('2026-12-09');
		expect(document.activeElement).toBe(segments[2]);
	});

	it.each([false, true])('accepts a full pasted date without advancing focus (autoAdvance=%s)', async (autoAdvance) => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_finished', value: '', autoAdvance }
		});

		const first = container.querySelector<HTMLInputElement>('input[data-field]');
		const hidden = container.querySelector<HTMLInputElement>('input[type="hidden"][name="date_finished"]');
		expect(first).toBeTruthy();
		expect(hidden).toBeTruthy();
		first!.focus();

		const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
		Object.defineProperty(pasteEvent, 'clipboardData', {
			value: {
				getData: (type: string) => (type === 'text' ? '2026-09-04' : '')
			}
		});

		await fireEvent(first!, pasteEvent);

		expect(hidden!.value).toBe('2026-09-04');
		expect(document.activeElement).toBe(first);
	});

	it('copies the full date on Ctrl/Cmd+C', async () => {
		const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: { writeText }
		});

		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '2026-09-04' }
		});

		const first = container.querySelector<HTMLInputElement>('input[data-field]');
		expect(first).toBeTruthy();

		await fireEvent.keyDown(first!, { key: 'c', ctrlKey: true });

		expect(writeText).toHaveBeenCalledOnce();
		expect(writeText.mock.calls[0][0]).toContain('2026');
	});

	it('marks invalid on blur when date is incomplete', async () => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '' }
		});

		const day = container.querySelector<HTMLInputElement>('input[data-field="day"]');
		expect(day).toBeTruthy();

		await fireEvent.input(day!, { target: { value: '3' } });
		await fireEvent.blur(day!);

		expect(container.firstElementChild).toHaveClass('border-error');
	});

	it('marks invalid when full but impossible date is entered', async () => {
		const { container } = render(SegmentedDateInput, {
			props: { name: 'date_started', value: '' }
		});

		const day = container.querySelector<HTMLInputElement>('input[data-field="day"]');
		const month = container.querySelector<HTMLInputElement>('input[data-field="month"]');
		const year = container.querySelector<HTMLInputElement>('input[data-field="year"]');
		const hidden = container.querySelector<HTMLInputElement>('input[type="hidden"][name="date_started"]');
		expect(day).toBeTruthy();
		expect(month).toBeTruthy();
		expect(year).toBeTruthy();
		expect(hidden).toBeTruthy();

		await fireEvent.input(day!, { target: { value: '31' } });
		await fireEvent.input(month!, { target: { value: '44' } });
		await fireEvent.input(year!, { target: { value: '2026' } });

		expect(container.firstElementChild).toHaveClass('border-error');
		expect(hidden!.value).toBe('');
	});
});
