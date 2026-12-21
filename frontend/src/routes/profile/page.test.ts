import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/svelte';
import ProfilePage from './+page.svelte';
import type { AvatarOptions, OidcLinkStatus } from '#lib/types.js';

const mockLinkStatus = vi.fn();
const mockUnlink = vi.fn();

const settingsFixture = {
	user_id: 1,
	language: 'en',
	timezone: 'UTC',
	timezone_configured: true,
	theme: 'corporate',
	custom_theme: null,
	goal_pages_per_day_enabled: false,
	goal_pages_per_day: 0,
	goal_pages_per_month_enabled: false,
	goal_pages_per_month: 0,
	goal_books_per_month_enabled: false,
	goal_books_per_month: 0,
	goal_books_per_year_enabled: false,
	goal_books_per_year: 0,
	gamification_enabled: true,
	auto_set_date_started: true,
	auto_set_date_finished: true,
	statistics_range: 'year' as const,
	statistics_custom_from: null,
	statistics_custom_to: null
};

const avatarFixture: AvatarOptions = {
	source: 'animal',
	avatar_url: null,
	has_uploaded_avatar: false,
	has_oidc_avatar: false,
	oidc_linked: true
};

vi.mock('#lib/api.js', () => ({
	api: {
		app: {
			config: () =>
				Promise.resolve({
					embed_enabled: true,
					dashboard_quote_enabled: true,
					thalia_cover_search_enabled: false,
					password_login_enabled: true,
					trusted_proxy_auth_enabled: false,
					avatar_max_upload_mb: 10,
					avatar_max_dimension: 512
				})
		},
		oidc: {
			config: () =>
				Promise.resolve({ enabled: true, provider_id: 'test', provider_name: 'Test SSO', auto_redirect: false }),
			linkStatus: (...args: unknown[]) => mockLinkStatus(...args),
			unlink: (...args: unknown[]) => mockUnlink(...args),
			startLink: () => Promise.resolve({ redirect_url: 'https://issuer.example/auth' })
		},
		profile: {
			getSettings: () => Promise.resolve(settingsFixture),
			getAvatarOptions: () => Promise.resolve(avatarFixture),
			listApiKeys: () => Promise.resolve([]),
			listEmbedTokens: () => Promise.resolve([]),
			listShareLinks: () => Promise.resolve([])
		},
		auth: {
			me: () => Promise.resolve({ id: 1, firstname: 'Test', lastname: 'User', email: 'test@example.com' })
		}
	}
}));

function unlinkButton(): HTMLButtonElement {
	const button = screen.getByRole('button', { name: 'Unlink account' });
	return button as HTMLButtonElement;
}

async function renderWithStatus(status: OidcLinkStatus) {
	mockLinkStatus.mockResolvedValue(status);
	render(ProfilePage);
	await waitFor(() => expect(unlinkButton()).toBeInTheDocument());
}

describe('ProfilePage single sign-on unlink guard', () => {
	beforeEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it('disables Unlink and explains the block for a single sign-on only account', async () => {
		await renderWithStatus({
			linked: true,
			provider_name: 'Test SSO',
			oidc_email: 'sso@example.com',
			oidc_name: 'SSO User',
			can_unlink: false,
			unlink_blocked_reason: 'no_local_password'
		});

		expect(unlinkButton()).toBeDisabled();
		expect(
			screen.getByText(/This account has no password of its own/)
		).toBeInTheDocument();
	});

	it('disables Unlink when password login is disabled', async () => {
		await renderWithStatus({
			linked: true,
			provider_name: 'Test SSO',
			oidc_email: null,
			oidc_name: null,
			can_unlink: false,
			unlink_blocked_reason: 'password_login_disabled'
		});

		expect(unlinkButton()).toBeDisabled();
		expect(
			screen.getByText(/Password login is disabled on this instance/)
		).toBeInTheDocument();
	});

	it('keeps Unlink usable when the account has another way to sign in', async () => {
		await renderWithStatus({
			linked: true,
			provider_name: 'Test SSO',
			oidc_email: 'sso@example.com',
			oidc_name: 'SSO User',
			can_unlink: true,
			unlink_blocked_reason: null
		});

		expect(unlinkButton()).toBeEnabled();
		expect(screen.queryByText(/no way to sign in/)).not.toBeInTheDocument();
	});
});
