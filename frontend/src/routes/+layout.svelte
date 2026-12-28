<script lang="ts">
	import '../app.css';
	import '#lib/chartjs/register.js';
	import { page } from '$app/state';
	import { onDestroy, onMount } from 'svelte';
	import AddBookModal from '#lib/components/AddBookModal.svelte';
	import Logo from '#lib/components/Logo.svelte';
	import Toaster from '#lib/components/Toaster.svelte';
	import UserMenu from '#lib/components/UserMenu.svelte';
	import { api } from '#lib/api.js';
	import { currentUser, csrfToken, loadAuthFromStorage, initAuthSync } from '#lib/stores/auth.js';
	import { _, setupI18n } from '#lib/i18n/index.js';
	import { setTimezone, setQuoteServiceEnabled } from '#lib/stores/timezone.js';
	import { captureUserSettingsToken, commitUserSettings, clearUserSettings } from '#lib/stores/userSettings.js';
	import { loadThemeFromStorage, applyThemeToDocument, setThemeMode, setCustomTheme, saveThemeToStorage, sanitizeThemeMode, THEME_MODE_KEY, CUSTOM_THEME_KEY } from '#lib/stores/theme.js';
	import { sidebarCollapsed, loadSidebarFromStorage, toggleSidebar, SIDEBAR_COLLAPSED_KEY } from '#lib/stores/sidebar.js';
	import { isActivePath } from '#lib/utils/nav.js';
	import { LayoutDashboard, BookOpen, ScrollText, BarChart3, Settings, PanelLeftClose, PanelLeftOpen } from '@lucide/svelte';
	import { version } from '#lib/version.js';
	import VersionLink from '#lib/components/VersionLink.svelte';
	import { checkForUpdate, type UpdateInfo } from '#lib/stores/updateCheck.js';
	import { toasts } from '#lib/toasts.js';
	import '@fontsource/inter/300.css';
	import '@fontsource/inter/400.css';
	import '@fontsource/inter/500.css';
	import '@fontsource/inter/600.css';
	import '@fontsource/inter/700.css';

	let { children } = $props();

	if (typeof window !== 'undefined') {
		loadThemeFromStorage();
		applyThemeToDocument();
		loadSidebarFromStorage();
	}

	let addBookOpen = $state(false);
	let i18nReady = $state(false);
	let authReady = $state(false);
	let backendReady = $state(false);
	let versionInterval: ReturnType<typeof setInterval> | undefined;
	let updateInfo: UpdateInfo | null = $state(null);

	function _isPublicAuthRoute(pathname: string): boolean {
		return pathname.startsWith('/setup') || pathname.startsWith('/login') || pathname.startsWith('/reset-password') || pathname.startsWith('/auth/oidc') || pathname.startsWith('/p/');
	}

	const isPublicAuthRoute = $derived(_isPublicAuthRoute(page.url.pathname));
	const showAppChrome = $derived(!isPublicAuthRoute && $currentUser !== null);

	// Expose a way for pages to trigger open
	// We use context to share this across routes
	import { setContext } from 'svelte';
	setContext('openAddBook', () => addBookOpen = true);

	async function waitForBackend(): Promise<void> {
		for (let i = 0; i < 30; i++) {
			try {
				const res = await fetch('/api/auth/setup-required');
				if (res.ok) return;
			} catch {
				// backend not ready yet
			}
			await new Promise((r) => setTimeout(r, 2000));
		}
	}

		onMount(async () => {
		window.addEventListener('storage', handleSidebarStorage);
		initAuthSync(() => {
			currentUser.set(null);
			csrfToken.set(null);
			clearUserSettings();
			window.location.href = '/login';
		});

		loadAuthFromStorage();
		await setupI18n();
		i18nReady = true;

		// Wait for backend on public auth routes so the page doesn't
		// render before the server is ready (e.g. OIDC config fetch).
		const path = page.url.pathname;
		const isPublic = _isPublicAuthRoute(path);
		if (isPublic) {
			await waitForBackend();
		}
		backendReady = true;
		const isSetupRoute = path.startsWith('/setup');
		const isLoginRoute = path.startsWith('/login');

		try {
			const setup = await api.auth.setupRequired();
			if (setup.required && !isSetupRoute) {
				window.location.href = '/setup';
				return;
			}

			if (!setup.required && isSetupRoute) {
				try {
					const me = await api.auth.me();
					currentUser.set(me);
					const csrf = await api.auth.csrf();
					csrfToken.set(csrf.csrf_token);
					window.location.href = '/';
					return;
				} catch {
					currentUser.set(null);
					csrfToken.set(null);
					window.location.href = '/login';
					return;
				}
			}

			if (!setup.required && isLoginRoute) {
				try {
					const me = await api.auth.me();
					currentUser.set(me);
					const csrf = await api.auth.csrf();
					csrfToken.set(csrf.csrf_token);
					window.location.href = '/';
					return;
				} catch {
					currentUser.set(null);
					csrfToken.set(null);
				}
			}

			if (!setup.required && !isPublic) {
				try {
					const settingsToken = captureUserSettingsToken();
					const me = await api.auth.me();
					currentUser.set(me);
					const csrf = await api.auth.csrf();
					csrfToken.set(csrf.csrf_token);
					const settings = await api.profile.getSettings();
					commitUserSettings(settingsToken, settings);
					setTimezone(settings.timezone);
					const appConfig = await api.app.config();
					setQuoteServiceEnabled(appConfig.dashboard_quote_enabled);
					if (settings.theme) {
						const dbMode = sanitizeThemeMode(settings.theme);
						const storedMode = localStorage.getItem(THEME_MODE_KEY);
						const storedCustom = localStorage.getItem(CUSTOM_THEME_KEY);
						if (!storedMode || storedMode !== dbMode || storedCustom !== (settings.custom_theme ?? null)) {
							setThemeMode(dbMode);
							setCustomTheme(settings.custom_theme);
							applyThemeToDocument();
							saveThemeToStorage();
						}
					}
				} catch {
					csrfToken.set(null);
					window.location.href = '/login';
					return;
				}
			}
		} catch {
			if (!isPublic) {
				csrfToken.set(null);
				window.location.href = '/login';
				return;
			}
		} finally {
			authReady = true;
		}

		// Version change detection: poll for new deployments
		const checkVersion = async () => {
			try {
				const res = await fetch('/version.json');
				if (!res.ok) return;
				const data: { version?: string } = await res.json();
				if (data.version && data.version !== version) {
					toasts.add(
						$_('toasts.newVersion', { values: { version: data.version } }),
						'info',
						120000,
						{ label: $_('toasts.reload'), onClick: () => window.location.reload() }
					);
				}
			} catch {
				// network errors, retry later
			}
		};
		checkVersion();
		versionInterval = setInterval(checkVersion, 300000);

		checkForUpdate().then((info) => {
			updateInfo = info;
		});
	});

	onDestroy(() => {
		window.removeEventListener('storage', handleSidebarStorage);
		clearInterval(versionInterval);
	});

	const NAV_ITEMS = $derived.by(() => {
		const items = [
			{ href: '/dashboard', labelKey: 'nav.dashboard', Icon: LayoutDashboard },
			{ href: '/library', labelKey: 'nav.library', Icon: BookOpen },
			{ href: '/timeline', labelKey: 'nav.timeline', Icon: ScrollText },
			{ href: '/statistics', labelKey: 'nav.statistics', Icon: BarChart3 }
		];
		if ($currentUser?.role === 'admin') {
			items.push({ href: '/admin', labelKey: 'admin.title', Icon: Settings });
		}
		return items;
	});

	function handleSidebarStorage(event: StorageEvent): void {
		if (event.key === SIDEBAR_COLLAPSED_KEY) {
			loadSidebarFromStorage();
		}
	}

	function pageTitle() {
		if (!i18nReady) return 'LibrisLog';

		if (page.url.pathname.startsWith('/dashboard')) {
			return `${$_('app.title')} - ${$_('nav.dashboard')}`;
		}

		if (page.url.pathname.startsWith('/library')) {
			return `${$_('app.title')} - ${$_('nav.library')}`;
		}

		if (page.url.pathname.startsWith('/api-docs')) {
			return `${$_('app.title')} - ${$_('settings.apiDocsTitle')}`;
		}

		if (page.url.pathname.startsWith('/timeline')) {
			return `${$_('app.title')} - ${$_('nav.timeline')}`;
		}

		if (page.url.pathname.startsWith('/statistics')) {
			return `${$_('app.title')} - ${$_('nav.statistics')}`;
		}

		if (page.url.pathname.startsWith('/data') && !page.url.pathname.startsWith('/data-hygiene')) {
			return `${$_('app.title')} - ${$_('nav.data')}`;
		}

		if (page.url.pathname.startsWith('/data-hygiene')) {
			return `${$_('app.title')} - ${$_('dataHygiene.title')}`;
		}

		if (page.url.pathname.startsWith('/tag-editor')) {
			return `${$_('app.title')} - ${$_('tagEditor.title')}`;
		}

		if (page.url.pathname.startsWith('/admin')) {
			return `${$_('app.title')} - ${$_('admin.title')}`;
		}

		if (page.url.pathname.startsWith('/about')) {
			return `${$_('app.title')} - ${$_('user.about')}`;
		}

		if (page.url.pathname.startsWith('/login')) {
			return `${$_('app.title')} - ${$_('auth.login')}`;
		}

		if (page.url.pathname.startsWith('/setup')) {
			return `${$_('app.title')} - ${$_('auth.setupTitle')}`;
		}

		return $_('app.title');
	}
</script>

<svelte:head>
	<title>{pageTitle()}</title>
</svelte:head>

{#if !i18nReady}
	<div class="min-h-screen bg-base-200 flex items-center justify-center">
		<span class="loading loading-spinner loading-lg"></span>
	</div>
{:else if !backendReady}
	<div class="min-h-screen bg-base-200 flex flex-col items-center justify-center gap-4 px-4">
		<Logo class="w-20 h-20" />
		<div class="text-center">
			<p class="text-lg font-medium">{$_('common.serverStarting')}</p>
			<p class="text-sm text-base-content/60 mt-1">{$_('common.serverStartingDesc')}</p>
		</div>
		<span class="loading loading-spinner loading-md"></span>
	</div>
{:else if !authReady}
	<div class="min-h-screen bg-base-200 flex items-center justify-center">
		<span class="loading loading-spinner loading-lg"></span>
	</div>
{:else if !showAppChrome || isPublicAuthRoute}
	{@render children()}
{:else}
	<div class="min-h-screen bg-base-200 flex">
		<!-- Floating user menu (desktop) -->
		<div class="hidden md:block"><UserMenu updateInfo={updateInfo} /></div>
		<!-- Sidebar (desktop) -->
	<aside
		id="app-sidebar"
		class="hidden md:flex flex-col {$sidebarCollapsed ? 'w-20' : 'w-56'} bg-base-100 shadow-md fixed top-0 left-0 h-full z-30 p-4 gap-4 transition-[width] duration-200 motion-reduce:transition-none"
		aria-label={$_('nav.sidebar')}
	>
			<a href="/" class="flex items-center gap-2 py-2 px-1 {$sidebarCollapsed ? 'justify-center' : ''}">
				<Logo class="w-8 h-8" />
				<div class="text-xl font-bold tracking-tight" class:sr-only={$sidebarCollapsed}>{$_('app.title')}</div>
			</a>
			<button
				type="button"
				class="btn btn-ghost btn-sm text-xs font-normal {$sidebarCollapsed ? 'justify-center px-0' : 'justify-start gap-2'}"
				class:tooltip={$sidebarCollapsed}
				class:tooltip-right={$sidebarCollapsed}
				aria-controls="app-sidebar"
				aria-expanded={!$sidebarCollapsed}
				aria-label={$sidebarCollapsed ? $_('nav.expandSidebar') : $_('nav.collapseSidebar')}
				onclick={toggleSidebar}
			>
				{#if $sidebarCollapsed}
					<PanelLeftOpen class="w-4 h-4 shrink-0" />
					<span class="tooltip-content" aria-hidden="true">{$_('nav.expandSidebar')}</span>
				{:else}
					<PanelLeftClose class="w-4 h-4 shrink-0" />
					<span class="truncate">{$_('nav.collapse')}</span>
				{/if}
			</button>
			<nav class="flex flex-col gap-1 flex-1" aria-label={$_('nav.mainNavigation')}>
				{#each NAV_ITEMS as item}
					<a
						href={item.href}
						class="btn btn-ghost btn-sm font-normal rounded-xl {$sidebarCollapsed ? 'justify-center px-0' : 'justify-start gap-2'}"
						class:btn-active={isActivePath(page.url.pathname, item.href)}
						class:tooltip={$sidebarCollapsed}
						class:tooltip-right={$sidebarCollapsed}
						aria-current={isActivePath(page.url.pathname, item.href) ? 'page' : undefined}
					>
						<item.Icon class="w-4 h-4 shrink-0" />
						<span class:sr-only={$sidebarCollapsed}>{$_(item.labelKey)}</span>
						{#if $sidebarCollapsed}
							<span class="tooltip-content" aria-hidden="true">{$_(item.labelKey)}</span>
						{/if}
					</a>
				{/each}
			</nav>
		<div class="flex {$sidebarCollapsed ? 'flex-col items-center gap-1' : 'items-center gap-2'} text-[10px] text-base-content/40 px-1 mt-auto">
				<a
					href="https://github.com/codebude/librislog"
					target="_blank"
					rel="noopener noreferrer"
					class="link link-neutral"
					aria-label="GitHub"
				>
					<svg
						class="w-3.5 h-3.5"
						viewBox="0 0 24 24"
						fill="currentColor"
					>
						<path
							d="M12 0C5.37 0 0 5.37 0 12c0 5.3 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.385-1.335-1.755-1.335-1.755-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 21.795 24 17.295 24 12 24 5.37 18.63 0 12 0"
						></path>
					</svg>
				</a>
				{#if $sidebarCollapsed && updateInfo}
					<div class="tooltip tooltip-right">
						<a
							href={updateInfo.releaseUrl}
							target="_blank"
							rel="noopener noreferrer"
							aria-label={$_('toasts.newVersion', { values: { version: updateInfo.latestVersion } })}
						>
							<span class="w-1.5 h-1.5 rounded-full bg-green-500 inline-block"></span>
						</a>
						<span class="tooltip-content" aria-hidden="true"
							>{$_('toasts.newVersion', { values: { version: updateInfo.latestVersion } })}</span
						>
					</div>
				{/if}
				{#if !$sidebarCollapsed}
					<span><VersionLink updateInfo={updateInfo} /></span>
				{/if}
			</div>
		</aside>

		<!-- Main content -->
	<div class="flex-1 flex flex-col {$sidebarCollapsed ? 'md:ml-20' : 'md:ml-56'} min-h-screen min-w-0 transition-[margin-left] duration-200 motion-reduce:transition-none">
			<!-- Mobile top bar with navbar -->
		<div class="navbar md:hidden bg-base-100 shadow-sm sticky top-0 z-20">
				<div class="navbar-start">
					<a href="/" class="btn btn-ghost text-lg px-3 py-2">
						<Logo class="w-10 h-10 shrink-0" />
						<span class="font-bold tracking-tight hidden sm:inline">{$_('app.title')}</span>
					</a>
				</div>

				<div class="navbar-end gap-1"><UserMenu floating={false} updateInfo={updateInfo} /></div>
			</div>

			<!-- Page content -->
		<main class="flex-1 p-4 pb-24 sm:pr-24 md:p-8 md:pb-4">
			{@render children()}
		</main>

			<!-- Mobile bottom tab bar -->
		<nav id="mobile-nav" class="md:hidden fixed bottom-0 left-0 right-0 bg-base-100 border-t border-base-200 z-20 flex" aria-label={$_('nav.mainNavigation')}>
				{#each NAV_ITEMS as item}
					<a
						href={item.href}
						class="flex flex-col items-center justify-center flex-1 py-2 text-xs gap-0.5 hover:text-base-content {isActivePath(page.url.pathname, item.href) ? 'text-primary' : 'text-base-content/60'}"
						aria-current={isActivePath(page.url.pathname, item.href) ? 'page' : undefined}
					>
						<item.Icon class="w-5 h-5" />
						<span>{$_(item.labelKey)}</span>
					</a>
				{/each}
			</nav>
		</div>
	</div>
{/if}

<AddBookModal bind:open={addBookOpen} onAdded={() => {}} />
<Toaster />
