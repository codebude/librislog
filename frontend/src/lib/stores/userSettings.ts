import { get, writable } from 'svelte/store';
import type { UserSettings } from '#lib/types.js';
import { api } from '#lib/api.js';

export const userSettings = writable<UserSettings | null>(null);

// Every settings request (a `loadUserSettings()` load or a direct
// `api.profile.getSettings()` / `updateSettings()` call in a route) captures
// a monotonically increasing token before issuing the request and commits
// its response through `commitUserSettings()`. Two watermarks make commits
// safe across logout, account switching, and overlapping requests:
// - `minValidToken` is raised by `clearUserSettings()` on logout, so every
//   request captured before the logout is invalid forever.
// - `lastCommittedToken` records the newest request that has committed, so
//   an older request that resolves after a newer one cannot overwrite the
//   fresher settings it already wrote.
let nextToken = 1;
let minValidToken = 1;
let lastCommittedToken = 0;

let pendingLoad: Promise<UserSettings> | null = null;

export type UserSettingsToken = number;

// Capture before issuing a settings request. The token is only good for
// exactly one commit attempt.
export function captureUserSettingsToken(): UserSettingsToken {
	return nextToken++;
}

// Store a settings response only when the request is still valid: it must
// have started after the last logout or account switch, it must not have
// committed before, and no newer request may have committed in the
// meantime. Returns false when the response was dropped as stale; the
// caller keeps its response for local use either way.
export function commitUserSettings(token: UserSettingsToken, settings: UserSettings): boolean {
	if (token < minValidToken || token <= lastCommittedToken) {
		return false;
	}
	lastCommittedToken = token;
	userSettings.set(settings);
	return true;
}

export function loadUserSettings(force = false): Promise<UserSettings> {
	const current = get(userSettings);
	if (!force && current) return Promise.resolve(current);
	if (!force && pendingLoad) return pendingLoad;
	if (!api.profile?.getSettings) {
		return Promise.reject(new Error('User settings are unavailable'));
	}

	const token = captureUserSettingsToken();
	const request = api.profile.getSettings().then((settings) => {
		commitUserSettings(token, settings);
		return settings;
	}).finally(() => {
		if (pendingLoad === request) {
			pendingLoad = null;
		}
	});
	pendingLoad = request;
	return request;
}

export function clearUserSettings(): void {
	// Called on logout: the cached settings of the previous account must not
	// leak into the next session, and every request captured before this
	// point, direct or loaded, can no longer commit.
	minValidToken = nextToken;
	pendingLoad = null;
	userSettings.set(null);
}
