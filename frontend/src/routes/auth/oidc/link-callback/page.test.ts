import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/svelte';
import { get } from 'svelte/store';
import type { UserSettings } from '#lib/types.js';
import LinkCallbackPage from './+page.svelte';

const mockMe = vi.fn();
const mockCsrf = vi.fn();
const mockGoto = vi.fn(async (_path: string) => {});

vi.mock('$app/navigation', () => ({
	goto: (path: string) => mockGoto(path)
}));

vi.mock('#lib/api.js', () => ({
	api: {
		auth: {
			me: (...args: unknown[]) => mockMe(...args),
			csrf: (...args: unknown[]) => mockCsrf(...args)
		}
	}
}));

import { currentUser, csrfToken } from '#lib/stores/auth.js';
import { userSettings, clearUserSettings, captureUserSettingsToken, commitUserSettings } from '#lib/stores/userSettings.js';

describe('OIDC link callback', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		currentUser.set(null);
		csrfToken.set(null);
		clearUserSettings();
	});

	it('clears auth and settings stores and redirects to login when the session check fails', async () => {
		// Seed a signed-in state so the failure path has something to clear.
		currentUser.set({ id: 1, email: 'a@b.c', firstname: 'A', lastname: 'B', role: 'user', created_at: '2026-01-01T00:00:00Z', avatar_url: null });
		csrfToken.set('tok');
		commitUserSettings(captureUserSettingsToken(), { language: 'en', user_id: 1 } as UserSettings);
		expect(get(userSettings)).not.toBeNull();

		mockMe.mockRejectedValue(new Error('401 Unauthorized'));
		render(LinkCallbackPage);

		await waitFor(() => expect(mockGoto).toHaveBeenCalledWith('/login'));
		expect(get(currentUser)).toBeNull();
		expect(get(csrfToken)).toBeNull();
		expect(get(userSettings)).toBeNull();
	});

	it('keeps the settings store intact when the session check succeeds', async () => {
		commitUserSettings(captureUserSettingsToken(), { language: 'en', user_id: 1 } as UserSettings);
		mockMe.mockResolvedValue({ id: 1, email: 'a@b.c', firstname: 'A', lastname: 'B', role: 'user' });
		mockCsrf.mockResolvedValue({ csrf_token: 'tok' });

		render(LinkCallbackPage);

		await waitFor(() => expect(mockGoto).toHaveBeenCalledWith('/profile?oidc_linked=1'));
		expect(get(currentUser)).not.toBeNull();
		expect(get(csrfToken)).toBe('tok');
		expect(get(userSettings)).toEqual({ language: 'en', user_id: 1 });
	});
});
