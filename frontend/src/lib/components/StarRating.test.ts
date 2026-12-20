import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/svelte';
import StarRating from './StarRating.svelte';

function mockTrackRect(el: HTMLElement, width = 1000, left = 0) {
	vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
		x: left,
		y: 0,
		left,
		top: 0,
		width,
		height: 20,
		right: left + width,
		bottom: 20,
		toJSON: () => ({})
	} as DOMRect);
}

describe('StarRating', () => {
	beforeEach(() => {
		// happy-dom does not implement pointer capture; the widget calls it
		// on pointerdown, so stub it as a no-op for these tests.
		Element.prototype.setPointerCapture = vi.fn();
		Element.prototype.releasePointerCapture = vi.fn();
	});

	it('renders partial fill for a fractional readonly value', () => {
		const { container } = render(StarRating, { props: { value: 4.3, readonly: true } });
		const img = screen.getByRole('img', { name: '4.3 out of 5 stars' });
		expect(img).toBeInTheDocument();
		const overlay = container.querySelector('[style*="width"]') as HTMLElement;
		expect(overlay.style.width).toBe('86%');
	});

	it('formats integral values without a decimal point', () => {
		render(StarRating, { props: { value: 4, readonly: true } });
		expect(screen.getByRole('img', { name: '4 out of 5 stars' })).toBeInTheDocument();
	});

	it('shows no rating text when value is null', () => {
		render(StarRating, { props: { value: null, readonly: true } });
		expect(screen.getByRole('img', { name: 'No rating' })).toBeInTheDocument();
		expect(document.querySelectorAll('input[type="radio"]')).toHaveLength(0);
	});

	it('exposes slider aria attributes in interactive mode', () => {
		render(StarRating, { props: { value: 4.5, onChange: vi.fn() } });
		const slider = screen.getByRole('slider');
		expect(slider).toHaveAttribute('aria-valuemin', '0');
		expect(slider).toHaveAttribute('aria-valuemax', '5');
		expect(slider).toHaveAttribute('aria-valuenow', '4.5');
		expect(slider).toHaveAttribute('aria-valuetext', '4.5 out of 5 stars');
		expect(slider).toHaveAttribute('tabindex', '0');
	});

	it('shows aria-valuenow 0 and No rating text when cleared', () => {
		render(StarRating, { props: { value: null, onChange: vi.fn() } });
		const slider = screen.getByRole('slider');
		expect(slider).toHaveAttribute('aria-valuenow', '0');
		expect(slider).toHaveAttribute('aria-valuetext', 'No rating');
	});

	it('arrows and Home from no rating land exactly on 1.0, End on 5.0', async () => {
		const onChange = vi.fn();
		render(StarRating, { props: { value: null, onChange } });
		const slider = screen.getByRole('slider');
		for (const key of ['ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'Home']) {
			await fireEvent.keyDown(slider, { key });
			expect(onChange).toHaveBeenLastCalledWith(1);
		}
		await fireEvent.keyDown(slider, { key: 'End' });
		expect(onChange).toHaveBeenLastCalledWith(5);
	});

	it('does not emit no-op commits at the bounds or when already cleared', async () => {
		const onChange = vi.fn();
		const { unmount } = render(StarRating, { props: { value: 5, onChange } });
		const slider = screen.getByRole('slider');
		await fireEvent.keyDown(slider, { key: 'ArrowRight' });
		await fireEvent.keyDown(slider, { key: 'End' });
		expect(onChange).not.toHaveBeenCalled();
		unmount();

		render(StarRating, { props: { value: null, onChange } });
		const nullSlider = screen.getByRole('slider');
		await fireEvent.keyDown(nullSlider, { key: 'Delete' });
		expect(onChange).not.toHaveBeenCalled();
	});

	it('ignores right-click and secondary pointers while dragging', async () => {
		const onChange = vi.fn();
		render(StarRating, { props: { value: 4, onChange } });
		const slider = screen.getByRole('slider');
		mockTrackRect(slider, 1000);

		// Right button down starts nothing.
		await fireEvent.pointerDown(slider, { clientX: 800, pointerId: 1, button: 2, isPrimary: true });
		await fireEvent.pointerMove(slider, { clientX: 860, pointerId: 1, isPrimary: true });
		await fireEvent.pointerUp(slider, { clientX: 860, pointerId: 1, button: 2, isPrimary: true });
		expect(onChange).not.toHaveBeenCalled();

		// Primary drag, then a secondary pointer joins and is ignored.
		await fireEvent.pointerDown(slider, { clientX: 800, pointerId: 1, button: 0, isPrimary: true });
		await fireEvent.pointerDown(slider, { clientX: 200, pointerId: 2, button: 0, isPrimary: false });
		await fireEvent.pointerMove(slider, { clientX: 200, pointerId: 2, isPrimary: false });
		await fireEvent.pointerUp(slider, { clientX: 200, pointerId: 2, button: 0, isPrimary: false });
		expect(onChange).not.toHaveBeenCalled();
		await fireEvent.pointerMove(slider, { clientX: 860, pointerId: 1, isPrimary: true });
		await fireEvent.pointerUp(slider, { clientX: 860, pointerId: 1, button: 0, isPrimary: true });
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith(4.3);
	});

	it('abandons the drag on lost pointer capture without committing', async () => {
		const onChange = vi.fn();
		const { container } = render(StarRating, { props: { value: 4, onChange } });
		const slider = screen.getByRole('slider');
		mockTrackRect(slider, 1000);

		await fireEvent.pointerDown(slider, { clientX: 800, pointerId: 1, button: 0, isPrimary: true });
		await fireEvent.pointerMove(slider, { clientX: 860, pointerId: 1, isPrimary: true });
		expect(container.textContent).toContain('4.3');

		slider.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 1, bubbles: true }));
		await fireEvent.pointerUp(slider, { clientX: 860, pointerId: 1, button: 0, isPrimary: true });
		expect(onChange).not.toHaveBeenCalled();
	});

	it('click commits the nearest half star', async () => {
		const onChange = vi.fn();
		render(StarRating, { props: { value: null, onChange } });
		const slider = screen.getByRole('slider');
		mockTrackRect(slider, 1000);

		// 65% across the track is inside the left half of star 4: 3.5.
		await fireEvent.pointerDown(slider, { clientX: 650, pointerId: 1, button: 0, isPrimary: true });
		await fireEvent.pointerUp(slider, { clientX: 650, pointerId: 1, button: 0, isPrimary: true });
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith(3.5);
	});

	it('drag fine-tunes in 0.1 steps and commits once on release', async () => {
		const onChange = vi.fn();
		const { container } = render(StarRating, { props: { value: 4, onChange } });
		const slider = screen.getByRole('slider');
		mockTrackRect(slider, 1000);

		await fireEvent.pointerDown(slider, { clientX: 800, pointerId: 1, button: 0, isPrimary: true });
		await fireEvent.pointerMove(slider, { clientX: 860, pointerId: 1, isPrimary: true });
		// Live readout shows the dragged value before committing.
		expect(container.textContent).toContain('4.3');
		expect(onChange).not.toHaveBeenCalled();

		await fireEvent.pointerUp(slider, { clientX: 860, pointerId: 1, button: 0, isPrimary: true });
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith(4.3);
	});

	it('keyboard arrows step by 0.1 and Shift+arrow by 0.5', async () => {
		const onChange = vi.fn();
		render(StarRating, { props: { value: 4.5, onChange } });
		const slider = screen.getByRole('slider');

		await fireEvent.keyDown(slider, { key: 'ArrowRight' });
		expect(onChange).toHaveBeenCalledWith(4.6);
		await fireEvent.keyDown(slider, { key: 'ArrowLeft' });
		// The widget is stateless: each press computes from the value prop
		// (parents apply optimistic updates synchronously, see dialog tests).
		expect(onChange).toHaveBeenCalledWith(4.4);
		await fireEvent.keyDown(slider, { key: 'ArrowRight', shiftKey: true });
		expect(onChange).toHaveBeenCalledWith(5);
	});

	it('Home and End jump to 1.0 and 5.0', async () => {
		const onChange = vi.fn();
		render(StarRating, { props: { value: 3, onChange } });
		const slider = screen.getByRole('slider');

		await fireEvent.keyDown(slider, { key: 'Home' });
		expect(onChange).toHaveBeenCalledWith(1);
		await fireEvent.keyDown(slider, { key: 'End' });
		expect(onChange).toHaveBeenCalledWith(5);
	});

	it('Delete, Backspace and 0 clear the rating', async () => {
		const onChange = vi.fn();
		render(StarRating, { props: { value: 4, onChange } });
		const slider = screen.getByRole('slider');

		for (const key of ['Delete', 'Backspace', '0']) {
			await fireEvent.keyDown(slider, { key });
		}
		expect(onChange).toHaveBeenCalledTimes(3);
		expect(onChange).toHaveBeenCalledWith(null);
	});

	it('shows a clear button only when a value is set and clears on click', async () => {
		const onChange = vi.fn();
		const { unmount } = render(StarRating, { props: { value: 4.5, onChange } });
		await fireEvent.click(screen.getByLabelText('Clear rating'));
		expect(onChange).toHaveBeenCalledWith(null);
		unmount();

		render(StarRating, { props: { value: null, onChange } });
		expect(screen.queryByLabelText('Clear rating')).toBeNull();
	});

	it('is inert in readonly mode', async () => {
		const onChange = vi.fn();
		render(StarRating, { props: { value: 2, readonly: true, onChange } });
		expect(screen.queryByRole('slider')).toBeNull();

		const img = screen.getByRole('img', { name: '2 out of 5 stars' });
		await fireEvent.click(img);
		await fireEvent.keyDown(img, { key: 'ArrowRight' });
		expect(onChange).not.toHaveBeenCalled();
	});

	it('multiple instances render independently with no shared inputs', () => {
		render(StarRating, { props: { value: 3, readonly: true } });
		render(StarRating, { props: { value: 4.5, readonly: true } });
		expect(screen.getAllByRole('img')).toHaveLength(2);
		expect(screen.getByRole('img', { name: '3 out of 5 stars' })).toBeInTheDocument();
		expect(screen.getByRole('img', { name: '4.5 out of 5 stars' })).toBeInTheDocument();
		expect(document.querySelectorAll('input')).toHaveLength(0);
	});
});
