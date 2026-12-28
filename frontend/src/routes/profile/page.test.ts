import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent, within } from '@testing-library/svelte';
import { get } from 'svelte/store';
import ProfilePage from './+page.svelte';
import type { AvatarOptions, OidcLinkStatus } from '#lib/types.js';
import { userSettings, clearUserSettings } from '#lib/stores/userSettings.js';

const mockLinkStatus = vi.fn();
const mockUnlink = vi.fn();
const mockUpdateSettings = vi.fn();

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
	date_input_auto_advance: false,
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
			updateSettings: (data: unknown) => mockUpdateSettings(data),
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

describe('ProfilePage', () => {
	beforeEach(() => {
		cleanup();
		vi.clearAllMocks();
		clearUserSettings();
		mockUpdateSettings.mockImplementation(async (data: Partial<typeof settingsFixture>) => ({
			...settingsFixture,
			...data
		}));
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

	it('disables both Date Settings save buttons while either save is in flight', async () => {
		let resolveSave: ((value: unknown) => void) | undefined;
		mockUpdateSettings.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveSave = resolve;
				})
		);
		await renderWithStatus({
			linked: true,
			provider_name: 'Test SSO',
			oidc_email: null,
			oidc_name: null,
			can_unlink: true,
			unlink_blocked_reason: null
		});

		const inputSave = screen.getByRole('button', { name: 'Save date input settings' });
		const automationSave = screen.getByRole('button', { name: 'Save reading date automation settings' });
		expect(inputSave).toBeEnabled();
		expect(automationSave).toBeEnabled();

		await fireEvent.click(inputSave);
		await waitFor(() => expect(inputSave).toBeDisabled());
		// The other group's save is blocked while a full-settings PATCH is in
		// flight, so neither save can cache a stale snapshot of the other's edit.
		expect(automationSave).toBeDisabled();

		resolveSave!({ ...settingsFixture, date_input_auto_advance: true });
		await waitFor(() => expect(inputSave).toBeEnabled());
		expect(automationSave).toBeEnabled();
	});

	it('re-enables both Date Settings save buttons when a save fails', async () => {
		let rejectSave: ((reason: unknown) => void) | undefined;
		mockUpdateSettings.mockImplementationOnce(
			() =>
				new Promise((_resolve, reject) => {
					rejectSave = reject;
				})
		);
		await renderWithStatus({
			linked: true,
			provider_name: 'Test SSO',
			oidc_email: null,
			oidc_name: null,
			can_unlink: true,
			unlink_blocked_reason: null
		});

		const inputSave = screen.getByRole('button', { name: 'Save date input settings' });
		const automationSave = screen.getByRole('button', { name: 'Save reading date automation settings' });

		await fireEvent.click(automationSave);
		await waitFor(() => expect(automationSave).toBeDisabled());
		expect(inputSave).toBeDisabled();

		rejectSave!(new Error('Save request failed'));
		await waitFor(() => expect(automationSave).toBeEnabled());
		expect(inputSave).toBeEnabled();
	});

	it('keeps automatic date advancement opt-in and saves the selected behavior', async () => {
		await renderWithStatus({
			linked: true,
			provider_name: 'Test SSO',
			oidc_email: null,
			oidc_name: null,
			can_unlink: true,
			unlink_blocked_reason: null
		});

		const toggle = screen.getByRole('checkbox', { name: /Advance to the next segment automatically/ });
		expect(toggle).not.toBeChecked();
		await fireEvent.click(toggle);

		const save = document.querySelector<HTMLButtonElement>('#group-date-input button.btn-primary');
		expect(save).toBeTruthy();
		await fireEvent.click(save!);

		await waitFor(() => expect(mockUpdateSettings).toHaveBeenCalledWith({ date_input_auto_advance: true }));
		expect(await screen.findByText('Date input behavior saved')).toBeInTheDocument();
		// The profile save path commits through the guarded store API.
		await waitFor(() => expect(get(userSettings)?.date_input_auto_advance).toBe(true));
	});

	it('restores the checkbox and reports when the PATCH response omits the preference', async () => {
		mockUpdateSettings.mockImplementation(async () => {
			const { date_input_auto_advance: _omitted, ...withoutPreference } = settingsFixture;
			return withoutPreference;
		});
		await renderWithStatus({
			linked: true,
			provider_name: 'Test SSO',
			oidc_email: null,
			oidc_name: null,
			can_unlink: true,
			unlink_blocked_reason: null
		});

		const toggle = screen.getByRole('checkbox', { name: /Advance to the next segment automatically/ });
		expect(toggle).not.toBeChecked();
		await fireEvent.click(toggle);
		expect(toggle).toBeChecked();

		const save = document.querySelector<HTMLButtonElement>('#group-date-input button.btn-primary');
		await fireEvent.click(save!);

		await waitFor(() => expect(mockUpdateSettings).toHaveBeenCalledWith({ date_input_auto_advance: true }));
		expect(await screen.findByText(/did not confirm this setting/i)).toBeInTheDocument();
		expect(screen.queryByText('Date input behavior saved')).not.toBeInTheDocument();
		expect(toggle).not.toBeChecked();
	});

	it('refreshes the shared settings store after saving reading date automation', async () => {
		await renderWithStatus({
			linked: true,
			provider_name: 'Test SSO',
			oidc_email: null,
			oidc_name: null,
			can_unlink: true,
			unlink_blocked_reason: null
		});

		const started = screen.getByRole('checkbox', { name: /Set a start date when moving to Currently Reading/ });
		expect(started).toBeChecked();
		await fireEvent.click(started);

		const save = document.querySelector<HTMLButtonElement>('#group-reading-dates button.btn-primary');
		expect(save).toBeTruthy();
		await fireEvent.click(save!);

		await waitFor(() => expect(mockUpdateSettings).toHaveBeenCalledWith({
			auto_set_date_started: false,
			auto_set_date_finished: true
		}));
		// A later client-side navigation (e.g. to BookDrawer) must see the
		// new preference from the shared store, not the old cached value.
		await waitFor(() => expect(get(userSettings)?.auto_set_date_started).toBe(false));
	});

	it('restores the checkbox and shows the error when the settings save fails', async () => {
		mockUpdateSettings.mockRejectedValue(new Error('Save request failed'));
		await renderWithStatus({
			linked: true,
			provider_name: 'Test SSO',
			oidc_email: null,
			oidc_name: null,
			can_unlink: true,
			unlink_blocked_reason: null
		});

		const toggle = screen.getByRole('checkbox', { name: /Advance to the next segment automatically/ });
		await fireEvent.click(toggle);
		expect(toggle).toBeChecked();

		const save = document.querySelector<HTMLButtonElement>('#group-date-input button.btn-primary');
		await fireEvent.click(save!);

		expect(await screen.findByText('Save request failed')).toBeInTheDocument();
		expect(toggle).not.toBeChecked();
	});

	it('renders both date settings groups inside one Date Settings card with one nav entry', async () => {
		await renderWithStatus({
			linked: true,
			provider_name: 'Test SSO',
			oidc_email: null,
			oidc_name: null,
			can_unlink: true,
			unlink_blocked_reason: null
		});

		const card = document.getElementById('section-dates');
		expect(card).toBeTruthy();
		expect(document.getElementById('section-date-input')).toBeNull();
		expect(document.getElementById('section-reading-dates')).toBeNull();

		const inputGroup = document.getElementById('group-date-input');
		const automationGroup = document.getElementById('group-reading-dates');
		expect(card!.contains(inputGroup)).toBe(true);
		expect(card!.contains(automationGroup)).toBe(true);

		// Both settings live in their group with their own save button.
		expect(inputGroup!.querySelector('input[name="date-input-auto-advance"]')).toBeTruthy();
		expect(automationGroup!.querySelector('input[name="auto-set-date-started"]')).toBeTruthy();
		expect(automationGroup!.querySelector('input[name="auto-set-date-finished"]')).toBeTruthy();
		expect(within(card as HTMLElement).getByRole('button', { name: 'Save date input settings' })).toBeInTheDocument();
		expect(within(card as HTMLElement).getByRole('button', { name: 'Save reading date automation settings' })).toBeInTheDocument();

		// Each group names itself through aria-labelledby on its heading.
		expect(inputGroup).toHaveAttribute('aria-labelledby', 'group-date-input-heading');
		expect(automationGroup).toHaveAttribute('aria-labelledby', 'group-reading-dates-heading');

		// The side navigation links the merged section exactly once.
		const navLinks = Array.from(document.querySelectorAll('#profile-section-nav a')).filter(
			(link) => link.getAttribute('href') === '#section-dates'
		);
		expect(navLinks).toHaveLength(1);
		expect(navLinks[0]!.textContent).toBe('Date Settings');
	});
});
