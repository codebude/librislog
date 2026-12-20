import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/svelte';
import { currentUser } from '#lib/stores/auth.js';
import type { User, UserRole } from '#lib/types.js';
import AdminPage from './+page.svelte';

interface SignInCase {
	id: number;
	firstname: string;
	lastname: string;
	has_local_password: boolean;
	has_oidc_linked: boolean;
	/** Badge labels the sign-in column is expected to show, in render order. */
	badges: string[];
}

const signInCases: SignInCase[] = [
	{ id: 1, firstname: 'Password', lastname: 'Only', has_local_password: true, has_oidc_linked: false, badges: ['Password'] },
	{ id: 2, firstname: 'Both', lastname: 'Methods', has_local_password: true, has_oidc_linked: true, badges: ['Password', 'SSO'] },
	{ id: 3, firstname: 'Sso', lastname: 'Only', has_local_password: false, has_oidc_linked: true, badges: ['SSO'] },
	{ id: 4, firstname: 'No', lastname: 'Method', has_local_password: false, has_oidc_linked: false, badges: ['None'] }
];

vi.mock('#lib/api.js', () => ({
	api: {
		users: {
			list: () =>
				Promise.resolve(
					[
						{ id: 1, firstname: 'Password', lastname: 'Only', email: 'pw@example.com', role: 'user', created_at: '2026-01-01T00:00:00Z', avatar_url: null, has_local_password: true, has_oidc_linked: false },
						{ id: 2, firstname: 'Both', lastname: 'Methods', email: 'both@example.com', role: 'user', created_at: '2026-01-02T00:00:00Z', avatar_url: null, has_local_password: true, has_oidc_linked: true },
						{ id: 3, firstname: 'Sso', lastname: 'Only', email: 'sso@example.com', role: 'user', created_at: '2026-01-03T00:00:00Z', avatar_url: null, has_local_password: false, has_oidc_linked: true },
						{ id: 4, firstname: 'No', lastname: 'Method', email: 'none@example.com', role: 'user', created_at: '2026-01-04T00:00:00Z', avatar_url: null, has_local_password: false, has_oidc_linked: false }
					] as User[]
				),
			create: vi.fn(),
			update: vi.fn(),
			delete: vi.fn()
		},
		admin: {
			stats: () => Promise.resolve({ users: { total: 4, admins: 1 } })
		}
	}
}));

/** The text block of one user's row in the existing-users list, holding their badges. */
function userRow(fullName: string): Element {
	const name = screen.getByText(fullName, { exact: true });
	const row = name.parentElement;
	expect(row).not.toBeNull();
	return row as Element;
}

function badgeLabels(row: Element): string[] {
	return Array.from(row.querySelectorAll('.badge')).map((badge) => badge.textContent?.trim() ?? '');
}

function badgeTitle(row: Element, label: string): string | null {
	const badge = Array.from(row.querySelectorAll('.badge')).find(
		(entry) => (entry.textContent ?? '').trim() === label
	);
	return badge?.getAttribute('title') ?? null;
}

async function renderAdmin(): Promise<void> {
	currentUser.set({
		id: 99,
		firstname: 'Ada',
		lastname: 'Admin',
		email: 'ada@example.com',
		role: 'admin' as UserRole,
		created_at: '2026-01-01T00:00:00Z',
		avatar_url: null
	});
	render(AdminPage);
	await waitFor(() => expect(screen.queryAllByText('Password Only').length).toBeGreaterThan(0));
}

describe('AdminPage sign-in column', () => {
	beforeEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it('labels every row with the sign-in column', async () => {
		await renderAdmin();
		expect(screen.getAllByText('Sign-in')).toHaveLength(signInCases.length);
	});

	it.each(signInCases)('shows $badges for $firstname $lastname', async (testCase) => {
		await renderAdmin();
		expect(badgeLabels(userRow(`${testCase.firstname} ${testCase.lastname}`))).toEqual(testCase.badges);
	});

	it('explains each badge in its tooltip', async () => {
		await renderAdmin();

		expect(badgeTitle(userRow('Both Methods'), 'Password')).toBe(
			'This account can sign in with a local password.'
		);
		expect(badgeTitle(userRow('Both Methods'), 'SSO')).toBe(
			'This account is linked to a single sign-on provider.'
		);
		expect(badgeTitle(userRow('No Method'), 'None')).toBe(
			'This account can currently sign in neither with a password nor with single sign-on.'
		);
	});

	it('marks an account without any sign-in method with a quiet None badge', async () => {
		await renderAdmin();
		const none = userRow('No Method').querySelector('.badge');
		expect(none?.className).toContain('badge-ghost');
	});
});
