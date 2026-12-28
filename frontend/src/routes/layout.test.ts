import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { createRawSnippet } from 'svelte';
import type { UserSettings } from '#lib/types.js';
import Layout from './+layout.svelte';

const mockSetupRequired = vi.fn();
const mockMe = vi.fn();
const mockCsrf = vi.fn();
const mockGetSettings = vi.fn();
const mockAppConfig = vi.fn();

vi.mock('#lib/api.js', () => ({
	api: {
		auth: {
			setupRequired: (...args: unknown[]) => mockSetupRequired(...args),
			me: (...args: unknown[]) => mockMe(...args),
			csrf: (...args: unknown[]) => mockCsrf(...args)
		},
		profile: {
			getSettings: (...args: unknown[]) => mockGetSettings(...args)
		},
		app: {
			config: (...args: unknown[]) => mockAppConfig(...args)
		}
	}
}));

vi.mock('#lib/stores/updateCheck.js', () => ({
	checkForUpdate: () => Promise.resolve(null)
}));

// Isolate the settings bootstrap under test: a local no-op setupI18n keeps
// the i18n module from consuming any mockGetSettings response, so every
// settings response in these tests belongs only to +layout.svelte, no
// matter the module initialization order or test order.
vi.mock('#lib/i18n/index.js', async () => {
	const { readable } = await import('svelte/store');
	const enTranslations = (await import('#lib/i18n/locales/en.json')).default as Record<string, unknown>;
	const translate = (key: string): string => {
		let value: unknown = enTranslations;
		for (const part of key.split('.')) {
			value = (value as Record<string, unknown>)?.[part];
		}
		return typeof value === 'string' ? value : key;
	};
	return {
		_: readable(translate),
		locale: readable('en'),
		setupI18n: () => Promise.resolve(),
		setLocale: () => {},
		getConfiguredDefaultLocale: () => 'en',
		SUPPORTED_LOCALES: ['en', 'de'] as const
	};
});

import { userSettings, clearUserSettings, captureUserSettingsToken, commitUserSettings } from '#lib/stores/userSettings.js';

function settingsFixture(language: string): UserSettings {
	return {
		user_id: 1,
		language,
		theme: 'light',
		custom_theme: null,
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

const noopChildren = createRawSnippet(() => ({
	render: () => '<div data-testid="layout-child"></div>'
}));

async function renderAuthenticatedLayout(getSettingsImpl: () => unknown) {
	mockSetupRequired.mockResolvedValue({ required: false });
	mockMe.mockResolvedValue({ id: 1, email: 'a@b.c', firstname: 'A', lastname: 'B', role: 'user' });
	mockCsrf.mockResolvedValue({ csrf_token: 'tok' });
	mockGetSettings.mockImplementationOnce(getSettingsImpl);
	mockAppConfig.mockResolvedValue({ dashboard_quote_enabled: false });

	const view = render(Layout, { props: { children: noopChildren } });
	await waitFor(() => expect(mockGetSettings).toHaveBeenCalled());
	return view;
}

describe('Authenticated layout settings bootstrap', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clearUserSettings();
		vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it('commits the settings fetched during the authenticated load', async () => {
		await renderAuthenticatedLayout(() => Promise.resolve(settingsFixture('de')));

		await waitFor(() => expect(get(userSettings)?.language).toBe('de'));
	});

	it('drops a layout settings response that resolves after a logout and a newer commit', async () => {
		const late = deferred<UserSettings>();
		await renderAuthenticatedLayout(() => late.promise);

		// The user logs out while the layout request is in flight, and a
		// newer account's settings commit before the stale response lands.
		clearUserSettings();
		const newerToken = captureUserSettingsToken();
		expect(commitUserSettings(newerToken, settingsFixture('fr'))).toBe(true);

		late.resolve(settingsFixture('de'));
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(get(userSettings)).toEqual(settingsFixture('fr'));
	});
});
