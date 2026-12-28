import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import LoginPage from './+page.svelte';

const mockOidcConfig = vi.fn();
const mockAppConfig = vi.fn();
const mockLogin = vi.fn();
const mockCsrf = vi.fn();
const mockGetSettings = vi.fn();
const mockUpdateSettings = vi.fn();

vi.mock('$app/navigation', () => ({
	goto: vi.fn(async () => {})
}));

vi.mock('#lib/api.js', () => ({
	api: {
		oidc: {
			config: (...args: unknown[]) => mockOidcConfig(...args),
			loginUrl: () => '/api/oidc/login'
		},
		app: {
			config: (...args: unknown[]) => mockAppConfig(...args)
		},
		auth: {
			login: (...args: unknown[]) => mockLogin(...args),
			csrf: (...args: unknown[]) => mockCsrf(...args),
			forgotPassword: vi.fn()
		},
		profile: {
			getSettings: (...args: unknown[]) => mockGetSettings(...args),
			updateSettings: (...args: unknown[]) => mockUpdateSettings(...args)
		}
	}
}));

import { userSettings, clearUserSettings } from '#lib/stores/userSettings.js';

function mockConfig({
	passwordLoginEnabled = true,
	oidcEnabled = true,
	trustedProxyAuthEnabled = false,
	autoRedirect = false
} = {}) {
	mockOidcConfig.mockResolvedValue({
		enabled: oidcEnabled,
		provider_id: oidcEnabled ? 'oidc' : null,
		provider_name: oidcEnabled ? 'Pocket ID' : null,
		auto_redirect: autoRedirect
	});
	mockAppConfig.mockResolvedValue({
		embed_enabled: true,
		dashboard_quote_enabled: true,
		thalia_cover_search_enabled: false,
		password_login_enabled: passwordLoginEnabled,
		trusted_proxy_auth_enabled: trustedProxyAuthEnabled
	});
}

describe('Login page authentication methods', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('shows the password form when password login is enabled', async () => {
		mockConfig();
		render(LoginPage);

		await waitFor(() => {
			expect(screen.getAllByLabelText('Email').length).toBeGreaterThan(0);
		});
		expect(screen.getByLabelText('Password')).toBeInTheDocument();
		expect(screen.getByText('Forgot password?')).toBeInTheDocument();
		expect(screen.getByText('Continue with Pocket ID')).toBeInTheDocument();
	});

	it('hides the password form and forgot-password link when disabled', async () => {
		mockConfig({ passwordLoginEnabled: false });
		render(LoginPage);

		await waitFor(() => {
			expect(screen.getByText('Continue with Pocket ID')).toBeInTheDocument();
		});
		expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();
		expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
		expect(screen.queryByText('Forgot password?')).not.toBeInTheDocument();
		expect(screen.getByText(/Password login is disabled/i)).toBeInTheDocument();
	});

	it('warns when no login method is available', async () => {
		mockConfig({ passwordLoginEnabled: false, oidcEnabled: false });
		render(LoginPage);

		await waitFor(() => {
			expect(screen.getByText(/No sign-in method is currently configured/i)).toBeInTheDocument();
		});
	});

	it('shows an error instead of the form when config cannot be loaded', async () => {
		mockOidcConfig.mockResolvedValue({
			enabled: false,
			provider_id: null,
			provider_name: null,
			auto_redirect: false
		});
		mockAppConfig.mockRejectedValue(new Error('config unavailable'));
		render(LoginPage);

		await waitFor(() => {
			expect(screen.getByText(/Could not load the sign-in configuration/i)).toBeInTheDocument();
		});
		expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
	});

	it('auto-redirects to OIDC when password login is disabled', async () => {
		mockConfig({ passwordLoginEnabled: false, oidcEnabled: true, autoRedirect: true });
		const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
		render(LoginPage);

		await waitFor(() => {
			expect(assign).toHaveBeenCalledWith('/api/oidc/login');
		});
		assign.mockRestore();
	});

	it('does not auto-redirect when password login is enabled', async () => {
		mockConfig({ passwordLoginEnabled: true, oidcEnabled: true, autoRedirect: true });
		const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
		render(LoginPage);

		await waitFor(() => {
			expect(screen.getByText('Continue with Pocket ID')).toBeInTheDocument();
		});
		expect(assign).not.toHaveBeenCalled();
		assign.mockRestore();
	});

	it('does not auto-redirect after an OIDC error', async () => {
		window.history.replaceState({}, '', '/login?oidc_error=OIDC%20failed');
		mockConfig({ passwordLoginEnabled: false, oidcEnabled: true, autoRedirect: true });
		const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
		render(LoginPage);

		await waitFor(() => {
			expect(screen.getByText(/OIDC failed/i)).toBeInTheDocument();
		});
		expect(assign).not.toHaveBeenCalled();
		assign.mockRestore();
		window.history.replaceState({}, '', '/login');
	});

	it('mentions proxy-managed access when proxy auth is enabled', async () => {
		mockConfig({ passwordLoginEnabled: false, oidcEnabled: false, trustedProxyAuthEnabled: true });
		render(LoginPage);

		await waitFor(() => {
			expect(screen.getByText(/managed by your reverse proxy/i)).toBeInTheDocument();
		});
		expect(screen.queryByText(/No sign-in method is currently configured/i)).not.toBeInTheDocument();
	});

	it('commits the fetched settings into the shared settings store after a successful login', async () => {
		clearUserSettings();
		const settings = {
			user_id: 1,
			language: 'en',
			timezone: 'Europe/Berlin',
			timezone_configured: true,
			theme: null,
			custom_theme: null,
			date_input_auto_advance: false
		};
		mockConfig({ oidcEnabled: false });
		mockLogin.mockResolvedValue({ user: { id: 1, email: 'a@b.c', firstname: 'A', lastname: 'B', role: 'user' } });
		mockCsrf.mockResolvedValue({ csrf_token: 'tok' });
		mockGetSettings.mockResolvedValue(settings);
		mockUpdateSettings.mockResolvedValue(settings);

		render(LoginPage);
		await waitFor(() => expect(screen.getByLabelText('Password')).toBeInTheDocument());

		await fireEvent.input(screen.getAllByLabelText('Email')[0]!, { target: { value: 'a@b.c' } });
		await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'secret123' } });
		await fireEvent.click(screen.getByRole('button', { name: /login/i }));

		await waitFor(() => expect(get(userSettings)).toEqual(expect.objectContaining({ timezone: 'Europe/Berlin' })));
		expect(get(userSettings)!.date_input_auto_advance).toBe(false);
	});
});
