import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import type { UserSettings } from '#lib/types.js';

const getSettings = vi.fn();
const updateSettings = vi.fn();

vi.mock('#lib/api.js', () => ({
	api: {
		profile: {
			getSettings: (...args: unknown[]) => getSettings(...args),
			updateSettings: (...args: unknown[]) => updateSettings(...args)
		}
	}
}));

import { api } from '#lib/api.js';
import {
	userSettings,
	loadUserSettings,
	clearUserSettings,
	captureUserSettingsToken,
	commitUserSettings
} from '#lib/stores/userSettings.js';

function settingsFixture(language: string): UserSettings {
	return {
		user_id: 1,
		language,
		theme: 'light',
		timezone: 'UTC',
		timezone_configured: true,
		gamification_enabled: true,
		auto_set_date_started: true,
		auto_set_date_finished: true,
		date_input_auto_advance: false,
		statistics_range: 'alltime',
		statistics_custom_from: null,
		statistics_custom_to: null
	} as UserSettings;
}

function deferred<T>() {
	let resolve: (value: T) => void = () => undefined;
	const promise = new Promise<T>((res) => { resolve = res; });
	return { promise, resolve };
}

describe('userSettings store lifecycle', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clearUserSettings();
	});

	it('caches the loaded settings and does not refetch on later calls', async () => {
		getSettings.mockResolvedValueOnce(settingsFixture('en'));

		const first = await loadUserSettings();
		const second = await loadUserSettings();

		expect(first).toEqual(settingsFixture('en'));
		expect(second).toEqual(first);
		expect(getSettings).toHaveBeenCalledTimes(1);
		expect(get(userSettings)).toEqual(first);
	});

	it('deduplicates concurrent loads into one request', async () => {
		getSettings.mockResolvedValueOnce(settingsFixture('en'));

		const [a, b] = await Promise.all([loadUserSettings(), loadUserSettings()]);

		expect(a).toEqual(b);
		expect(getSettings).toHaveBeenCalledTimes(1);
	});

	it('clearUserSettings empties the store so a new account triggers a fresh fetch', async () => {
		getSettings.mockResolvedValueOnce(settingsFixture('en'));
		await loadUserSettings();
		expect(get(userSettings)).not.toBeNull();

		clearUserSettings();
		expect(get(userSettings)).toBeNull();

		getSettings.mockResolvedValueOnce(settingsFixture('de'));
		const next = await loadUserSettings();

		expect(getSettings).toHaveBeenCalledTimes(2);
		expect(next).toEqual(settingsFixture('de'));
		expect(get(userSettings)).toEqual(settingsFixture('de'));
	});

	it('drops a delayed load response issued before logout instead of restoring stale settings', async () => {
		const stale = deferred<UserSettings>();
		getSettings.mockImplementationOnce(() => stale.promise);
		const inflight = loadUserSettings();

		clearUserSettings();
		stale.resolve(settingsFixture('en'));
		await inflight;

		expect(get(userSettings)).toBeNull();

		getSettings.mockResolvedValueOnce(settingsFixture('de'));
		await loadUserSettings();
		expect(get(userSettings)).toEqual(settingsFixture('de'));
	});

	it('a direct profile-style GET resolving after logout cannot repopulate the store', async () => {
		// Mirrors profile/+page.svelte load(): capture, fetch, commit.
		const token = captureUserSettingsToken();
		const late = deferred<UserSettings>();
		getSettings.mockImplementationOnce(() => late.promise);
		const request = getSettings();

		clearUserSettings();
		late.resolve(settingsFixture('en'));
		const settings = await request;

		expect(commitUserSettings(token, settings)).toBe(false);
		expect(get(userSettings)).toBeNull();
	});

	it('a direct PATCH-style response resolving after logout cannot reach the store', async () => {
		const token = captureUserSettingsToken();
		updateSettings.mockResolvedValueOnce(settingsFixture('en'));
		const settings = await updateSettings({ date_input_auto_advance: true });

		clearUserSettings();

		expect(commitUserSettings(token, settings)).toBe(false);
		expect(get(userSettings)).toBeNull();
	});

	it('an older request resolving after a newer account committed cannot overwrite it (with logout)', async () => {
		const olderToken = captureUserSettingsToken();

		clearUserSettings(); // logout of the old account

		const newerToken = captureUserSettingsToken(); // the new account logs in
		expect(commitUserSettings(newerToken, settingsFixture('de'))).toBe(true);

		expect(commitUserSettings(olderToken, settingsFixture('en'))).toBe(false);
		expect(get(userSettings)).toEqual(settingsFixture('de'));
	});

	it('an older request resolving after a newer request committed cannot overwrite it (same session)', async () => {
		const olderToken = captureUserSettingsToken();
		const newerToken = captureUserSettingsToken();

		expect(commitUserSettings(newerToken, settingsFixture('de'))).toBe(true);
		expect(commitUserSettings(olderToken, settingsFixture('en'))).toBe(false);
		expect(get(userSettings)).toEqual(settingsFixture('de'));
	});

	it('a newer request resolving after an older one still commits', async () => {
		const olderToken = captureUserSettingsToken();
		const newerToken = captureUserSettingsToken();

		expect(commitUserSettings(olderToken, settingsFixture('en'))).toBe(true);
		expect(commitUserSettings(newerToken, settingsFixture('de'))).toBe(true);
		expect(get(userSettings)).toEqual(settingsFixture('de'));
	});

	it('a direct save commits the current request to the store', async () => {
		updateSettings.mockResolvedValueOnce({
			...settingsFixture('en'),
			date_input_auto_advance: true
		});

		const token = captureUserSettingsToken();
		const settings = await updateSettings({ date_input_auto_advance: true });

		expect(commitUserSettings(token, settings)).toBe(true);
		expect(get(userSettings)!.date_input_auto_advance).toBe(true);
	});

	it('rejects a repeated commit attempt from the same token', () => {
		const token = captureUserSettingsToken();

		expect(commitUserSettings(token, settingsFixture('en'))).toBe(true);
		expect(commitUserSettings(token, settingsFixture('de'))).toBe(false);
		expect(get(userSettings)).toEqual(settingsFixture('en'));
	});

	it('an old-account GET and a direct PATCH started before logout cannot overwrite the new account', async () => {
		// Start both old-account requests for real, with pending responses.
		const oldGetToken = captureUserSettingsToken();
		const oldGet = deferred<UserSettings>();
		getSettings.mockReturnValueOnce(oldGet.promise);
		const oldGetRequest = api.profile.getSettings();

		const oldPatchToken = captureUserSettingsToken();
		const oldPatch = deferred<UserSettings>();
		updateSettings.mockReturnValueOnce(oldPatch.promise);
		const oldPatchRequest = api.profile.updateSettings({ date_input_auto_advance: true });

		// The user logs out and a new account signs in and loads settings.
		clearUserSettings();
		const newToken = captureUserSettingsToken();
		expect(commitUserSettings(newToken, settingsFixture('de'))).toBe(true);

		// The stale responses arrive late.
		oldGet.resolve({ ...settingsFixture('en'), date_input_auto_advance: true });
		oldPatch.resolve({ ...settingsFixture('en'), auto_set_date_started: false });

		expect(commitUserSettings(oldGetToken, await oldGetRequest)).toBe(false);
		expect(commitUserSettings(oldPatchToken, await oldPatchRequest)).toBe(false);
		expect(get(userSettings)).toEqual(settingsFixture('de'));
	});

	it('a direct commit supersedes an older in-flight load', async () => {
		const stale = deferred<UserSettings>();
		getSettings.mockImplementationOnce(() => stale.promise);
		const inflight = loadUserSettings();

		const token = captureUserSettingsToken();
		expect(commitUserSettings(token, settingsFixture('de'))).toBe(true);

		stale.resolve(settingsFixture('en'));
		await inflight;

		expect(get(userSettings)).toEqual(settingsFixture('de'));
	});
});
