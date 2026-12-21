import { writable } from 'svelte/store';

export type ToastLevel = 'error' | 'warning' | 'success' | 'info';

export interface Toast {
	id: number;
	message: string;
	level: ToastLevel;
	action?: { label: string; onClick: () => void };
}

let _id = 0;
const { subscribe, update } = writable<Toast[]>([]);

function add(message: string, level: ToastLevel = 'error', duration = 4000, action?: { label: string; onClick: () => void }): number {
	const id = ++_id;
	update((toasts) => [...toasts, { id, message, level, action }]);
	// Infinity means sticky: stay until dismissed via the toast's close
	// button (or its action). Passing it to setTimeout would clamp to 1ms.
	if (duration !== Infinity) {
		setTimeout(() => remove(id), duration);
	}
	return id;
}

function remove(id: number) {
	update((toasts) => toasts.filter((t) => t.id !== id));
}

export const toasts = { subscribe, add, remove };
