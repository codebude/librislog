	<script lang="ts">
	import { goto } from '$app/navigation';
	import { api } from '#lib/api.js';
	import { broadcastLogout, currentUser, csrfToken } from '#lib/stores/auth.js';
	import { clearUserSettings } from '#lib/stores/userSettings.js';
	import type { UpdateInfo } from '#lib/stores/updateCheck.js';
	import { _ } from '#lib/i18n/index.js';
	import { cycleTheme, applyThemeToDocument, saveThemeToStorage, getThemeMode, getThemeIcon, getCustomTheme, getThemeVersion, themeLabel as formatThemeLabel, clearRestorePoint } from '#lib/stores/theme.js';
	import UserAvatar from '#lib/components/UserAvatar.svelte';
	import { Sun, Moon, Palette, CloudDownload, ExternalLink } from '@lucide/svelte';

	let { floating = true, updateInfo = null }: { floating?: boolean; updateInfo?: UpdateInfo | null } = $props();

	let open = $state(false);
	let themeIcon = $state(getThemeIcon());
	let themeMode = $state(getThemeMode());
	let themeVersion = $state(getThemeVersion());
	const user = $derived($currentUser);
	const initials = $derived(
		user ? `${user.firstname.charAt(0)}${user.lastname.charAt(0)}`.toUpperCase() : '??'
	);

	const themeLabel = $derived.by(() => {
		void themeVersion;
		switch (themeMode) {
			case 'light': return $_('settings.themeLight');
			case 'dark': return $_('settings.themeDark');
			case 'custom': return getCustomTheme() ? formatThemeLabel(getCustomTheme()!) : $_('settings.themeCustom');
		}
	});

	function onMenuToggle() {
		if (!open) {
			themeIcon = getThemeIcon();
			themeMode = getThemeMode();
			themeVersion = getThemeVersion();
		}
		open = !open;
	}

	async function logout() {
		try {
			await api.auth.logout();
		} catch {
			// local logout still proceeds when server logout fails
		}
		currentUser.set(null);
		csrfToken.set(null);
		clearUserSettings();
		broadcastLogout();
		open = false;
		await goto('/login');
	}

	async function toggleTheme() {
		cycleTheme();
		themeIcon = getThemeIcon();
		themeMode = getThemeMode();
		themeVersion = getThemeVersion();
		// This change is persisted here, so the profile page must not revert it.
		clearRestorePoint();
		applyThemeToDocument();
		saveThemeToStorage();
		if ($currentUser) {
			try {
				const mode = getThemeMode();
				await api.profile.updateSettings({
					theme: mode,
					custom_theme: mode === 'custom' ? getCustomTheme() : null,
				});
			} catch {
				// silent fail — localStorage is primary
			}
		}
	}
</script>

<div class="{floating ? 'fixed top-4 right-4 z-50' : 'relative'}">
	<div class="indicator">
		{#if updateInfo}
			<span class="indicator-item badge badge-success badge-xs border-base-100 shadow-sm mt-1 mr-1"></span>
		{/if}
		<button
			type="button"
			class="btn btn-ghost btn-circle"
			onclick={onMenuToggle}
			aria-label={$_('user.menu')}
		>
			{#if user}
				<UserAvatar avatarUrl={user.avatar_url} seed={user.email} size={36} class="w-9 h-9" />
			{:else}
				<div class="w-9 h-9 rounded-full bg-primary text-primary-content text-xs grid place-items-center font-semibold">
					{initials}
				</div>
			{/if}
		</button>
	</div>

	{#if open}
		<ul
			tabindex="-1"
			class="menu menu-sm dropdown-content absolute right-0 mt-3 w-48 rounded-xl bg-base-100 shadow z-50 p-2"
		>
			{#if updateInfo}
				<li>
					<a href={updateInfo.releaseUrl} target="_blank" rel="noopener noreferrer" class="text-success font-medium" onclick={() => (open = false)}>
						<CloudDownload class="w-4 h-4" />
						{$_('toasts.newVersion', { values: { version: updateInfo.latestVersion } })}
					</a>
				</li>
				<li><hr class="menu-divider opacity-30 mt-2 mb-2 rounded-none" style="padding: 0;"></li>
			{/if}
			<li><a href="/profile" onclick={() => (open = false)}>{$_('user.profile')}</a></li>
			<li><a href="/about" onclick={() => (open = false)}>{$_('user.about')}</a></li>
			<li>
				<a href="https://codebude.github.io/librislog/" target="_blank" rel="noopener noreferrer" onclick={() => (open = false)}>
					<ExternalLink class="w-4 h-4" />
					{$_('user.docs')}
				</a>
			</li>
			<li><hr class="menu-divider opacity-30 mt-2 mb-2 rounded-none" style="padding: 0;"></li>
			<li>
				<button type="button" class="cursor-pointer flex items-center gap-2" onclick={toggleTheme}>
					{#if themeIcon === 'Sun'}<Sun class="w-4 h-4" />
					{:else if themeIcon === 'Moon'}<Moon class="w-4 h-4" />
					{:else}<Palette class="w-4 h-4" />
					{/if}
					<span>{$_('user.theme')}: {themeLabel}</span>
				</button>
			</li>
			<li><hr class="menu-divider opacity-30 mt-2 mb-2 rounded-none" style="padding: 0;"></li>
			<li><button type="button" class="cursor-pointer" onclick={logout}>{$_('user.logout')}</button></li>
		</ul>
	{/if}
</div>
