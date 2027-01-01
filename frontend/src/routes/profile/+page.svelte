<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { api } from '#lib/api.js';
	import PasswordRequirements from '#lib/components/PasswordRequirements.svelte';
	import { currentUser } from '#lib/stores/auth.js';
	import { BadgeCheck, Calendar, Check, Copy, ExternalLink, ImagePlus, Info, PawPrint, Pencil, RefreshCw, Trash2 } from '@lucide/svelte';
	import { _, SUPPORTED_LOCALES, setLocale } from '#lib/i18n/index.js';
	import { getPasswordChecks, passwordChecksPassed, passwordPattern } from '#lib/password.js';
	import { getTimezone, setTimezone, detectTimezone } from '#lib/stores/timezone.js';
	import { captureUserSettingsToken, commitUserSettings } from '#lib/stores/userSettings.js';
	import { getThemeMode, setThemeMode, getCustomTheme, setCustomTheme, getEffectiveTheme, applyThemeToDocument, saveThemeToStorage, sanitizeThemeMode, restoreFromPoint, saveRestorePoint, DAISYUI_THEMES, CATPPUCCIN_THEMES, isCatppuccinTheme } from '#lib/stores/theme.js';
	import { sidebarCollapsed } from '#lib/stores/sidebar.js';
	import Alert from '#lib/components/Alert.svelte';
	import ThemeSwatchPicker from '#lib/components/ThemeSwatchPicker.svelte';
	import SearchableSelect from '#lib/components/SearchableSelect.svelte';
	import AdaptiveDateInput from '#lib/components/AdaptiveDateInput.svelte';
	import UserAvatar from '#lib/components/UserAvatar.svelte';
	import AvatarCropper from '#lib/components/AvatarCropper.svelte';
import ShareLinkDialog from '#lib/components/ShareLinkDialog.svelte';
	import { toasts } from '#lib/toasts.js';
	import { localizeError } from '#lib/errors.js';
	import { toDateInputValue, today } from '#lib/date.js';
	import type {
	ApiKeyMeta,
	AppConfig,
	AvatarOptions,
	AvatarSource,
	EmbedTokenMeta,
	OidcConfig,
	OidcLinkStatus,
	PublicProfileAudience,
	PublicProfileLink,
	PublicProfileVisibilityConfig
} from '#lib/types.js';

	let firstname = $state('');
	let lastname = $state('');
	let password = $state('');
	let showPassword = $state(false);
	let profileMessage = $state<{ type: 'success' | 'error'; text: string } | null>(null);
	let language = $state('en');
	let languageMessage = $state<{ type: 'success' | 'error'; text: string } | null>(null);
	let timezone = $state(getTimezone());
	let timezoneConfigured = $state(true);
	let timezoneMessage = $state<{ type: 'success' | 'error'; text: string } | null>(null);
	let dateInputAutoAdvance = $state(false);
	let dateInputPersistedAutoAdvance = $state(false);
	let dateInputMessage = $state<{ type: 'success' | 'error'; text: string } | null>(null);
	let dateInputSaving = $state(false);
	let description = $state('');
	let createdKey = $state<string | null>(null);
	let keyCopied = $state(false);
	let keys = $state<ApiKeyMeta[]>([]);
	let pendingDeleteKeyId = $state<number | null>(null);
	let oidcConfig = $state<OidcConfig>({ enabled: false, provider_id: null, provider_name: null, auto_redirect: false });
	let appConfig = $state<AppConfig>({ embed_enabled: true, dashboard_quote_enabled: true, thalia_cover_search_enabled: false, password_login_enabled: true, trusted_proxy_auth_enabled: false, avatar_max_upload_mb: 10, avatar_max_dimension: 512 });
	let oidcLink = $state<OidcLinkStatus>({ linked: false, provider_name: null, oidc_email: null, oidc_name: null });
	let oidcLoading = $state(false);
	let oidcMessage = $state<{ type: 'success' | 'error'; text: string } | null>(null);
	let avatarOptions = $state<AvatarOptions | null>(null);
	let avatarMessage = $state<{ type: 'success' | 'error'; text: string } | null>(null);
	let avatarSaving = $state(false);
	let cropperOpen = $state(false);
	let cropperFile = $state<File | null>(null);
	let cropperError = $state<string | null>(null);
	let avatarInput: HTMLInputElement | undefined = $state();
	let themeMode = $state(getThemeMode());
	let customTheme = $state<string>(getCustomTheme() ?? getEffectiveTheme());
	let themeMessage = $state<{ type: 'success' | 'error'; text: string } | null>(null);

	const themeGroups = [
		{ label: 'Catppuccin', themes: CATPPUCCIN_THEMES },
		{ label: 'DaisyUI', themes: [...DAISYUI_THEMES].sort().filter((t) => !isCatppuccinTheme(t)) }
	];
	let goalPagesPerDayEnabled = $state(false);
	let goalPagesPerDay = $state(20);
	let goalPagesPerMonthEnabled = $state(false);
	let goalPagesPerMonth = $state(300);
	let goalBooksPerMonthEnabled = $state(false);
	let goalBooksPerMonth = $state(2);
	let goalBooksPerYearEnabled = $state(false);
	let goalBooksPerYear = $state(25);
	let gamificationEnabled = $state(true);
	let autoSetDateStarted = $state(true);
	let autoSetDateFinished = $state(true);
	let goalsMessage = $state<{ type: 'success' | 'error'; text: string } | null>(null);
	let goalsSaving = $state(false);
	let readingDatesMessage = $state<{ type: 'success' | 'error'; text: string } | null>(null);
	let readingDatesSaving = $state(false);
	let resetDataConfirmation = $state('');
	let resetDataMessage = $state<{ type: 'success' | 'error'; text: string } | null>(null);
	let deleteAccountConfirmation = $state('');
	let deleteAccountMessage = $state<{ type: 'success' | 'error'; text: string } | null>(null);
	let dangerLoading = $state(false);
	let activeSection = $state('');
	let navTop = $state(32);
	let navLeft = $state(0);

	$effect(() => {
		if ($currentUser) {
			firstname = $currentUser.firstname;
			lastname = $currentUser.lastname;
		}
	});

	function positionNav() {
		if (window.innerWidth < 1280) return;
		const nav = document.getElementById('profile-section-nav');
		const content = document.querySelector('#profile-content') as HTMLElement | null;
		const firstSection = document.querySelector('#section-profile') as HTMLElement | null;
		if (!nav || !content) return;
		const cr = content.getBoundingClientRect();
		const desiredLeft = cr.right + 32;
		const maxLeft = window.innerWidth - nav.offsetWidth - 16;
		navLeft = Math.min(desiredLeft, maxLeft);
		if (firstSection) {
			navTop = Math.max(16, firstSection.getBoundingClientRect().top);
		}
	}

	// The fixed section nav is positioned from the content box, so it has to
	// follow the sidebar width transition rather than run once.
	$effect(() => {
		void $sidebarCollapsed;
		positionNav();
		const aside = document.getElementById('app-sidebar');
		const onTransitionEnd = (event: TransitionEvent) => {
			if (event.target === aside && event.propertyName === 'width') positionNav();
		};
		aside?.addEventListener('transitionend', onTransitionEnd);
		const fallback = setTimeout(positionNav, 300);
		return () => {
			aside?.removeEventListener('transitionend', onTransitionEnd);
			clearTimeout(fallback);
		};
	});

	function updateActiveSection() {
		const sections = document.querySelectorAll('[id^="section-"]');
		if (sections.length === 0) return;
		const scrollY = window.scrollY;
		const nav = document.getElementById('profile-section-nav');
		const offset = nav ? nav.getBoundingClientRect().height + 32 : 150;
		let selected = sections[0];
		for (let i = sections.length - 1; i >= 0; i--) {
			const section = sections[i] as HTMLElement;
			if (section.offsetTop <= scrollY + offset) {
				selected = section;
				break;
			}
		}
		activeSection = selected.id;
	}

	$effect(() => {
		void oidcConfig; // re-run when OIDC config loads (adds/removes OIDC section in DOM)

		positionNav();
		window.addEventListener('resize', positionNav);

		updateActiveSection();

		let rAFId: number | null = null;
		const onScroll = () => {
			if (rAFId === null) {
				rAFId = requestAnimationFrame(() => {
					updateActiveSection();
					rAFId = null;
				});
			}
		};
		window.addEventListener('scroll', onScroll, { passive: true });

		return () => {
			if (rAFId !== null) cancelAnimationFrame(rAFId);
			window.removeEventListener('resize', positionNav);
			window.removeEventListener('scroll', onScroll);
		};
	});



	async function load() {
		const token = captureUserSettingsToken();
		const settings = await api.profile.getSettings();
		commitUserSettings(token, settings);
		language = settings.language;
		timezone = settings.timezone;
		timezoneConfigured = settings.timezone_configured;
		dateInputAutoAdvance = settings.date_input_auto_advance ?? false;
		dateInputPersistedAutoAdvance = dateInputAutoAdvance;
		setTimezone(settings.timezone);
		themeMode = sanitizeThemeMode(settings.theme);
		setThemeMode(themeMode);
		const storedCustom =
			settings.custom_theme && (DAISYUI_THEMES as readonly string[]).includes(settings.custom_theme)
				? settings.custom_theme
				: null;
		if (storedCustom) {
			customTheme = storedCustom;
			setCustomTheme(storedCustom);
		}
		goalPagesPerDayEnabled = settings.goal_pages_per_day_enabled;
		goalPagesPerDay = settings.goal_pages_per_day;
		goalPagesPerMonthEnabled = settings.goal_pages_per_month_enabled;
		goalPagesPerMonth = settings.goal_pages_per_month;
		goalBooksPerMonthEnabled = settings.goal_books_per_month_enabled;
		goalBooksPerMonth = settings.goal_books_per_month;
		goalBooksPerYearEnabled = settings.goal_books_per_year_enabled;
		goalBooksPerYear = settings.goal_books_per_year;
		gamificationEnabled = settings.gamification_enabled;
		autoSetDateStarted = settings.auto_set_date_started;
		autoSetDateFinished = settings.auto_set_date_finished;
		applyThemeToDocument();
		saveThemeToStorage();
		saveRestorePoint();
		keys = await api.profile.listApiKeys();
		embedTokens = await api.profile.listEmbedTokens();
		await loadShareLinks();
		appConfig = await api.app.config();
		oidcConfig = await api.oidc.config();
		if (oidcConfig.enabled) {
			oidcLink = await api.oidc.linkStatus();
		}
		avatarOptions = await api.profile.getAvatarOptions();
	}

	onMount(() => {
		void load();
	});

	$effect(() => {
		return () => {
			if (restoreFromPoint()) {
				applyThemeToDocument();
				saveThemeToStorage();
			}
		};
	});

	async function saveProfile() {
		profileMessage = null;
		const nextPassword = password.trim();
		if (nextPassword && !passwordChecksPassed(getPasswordChecks(nextPassword))) {
			profileMessage = { type: 'error', text: $_('auth.passwordComplexityError') };
			return;
		}
		const payload: { firstname?: string; lastname?: string; password?: string } = { firstname, lastname };
		if (nextPassword) payload.password = nextPassword;
		try {
			const updated = await api.profile.update(payload);
			currentUser.set(updated);
			password = '';
			profileMessage = {
				type: 'success',
				text: nextPassword ? $_('profile.passwordChangeSuccess') : $_('profile.profileSaveSuccess')
			};
		} catch (e: unknown) {
			profileMessage = {
				type: 'error',
				text: e instanceof Error ? e.message : nextPassword ? $_('profile.passwordChangeFailed') : $_('profile.profileSaveFailed')
			};
		}
	}

	async function refreshCurrentUser() {
		const me = await api.auth.me();
		currentUser.set(me);
	}

	function avatarErrorText(error: unknown, fallbackKey: string): string {
		if (error instanceof Error && (error as Error & { status?: number }).status === 429) {
			return $_('avatar.rateLimited');
		}
		return error instanceof Error ? error.message : $_(fallbackKey);
	}

	function avatarSourceCardClass(selected: boolean, available: boolean): string {
		return [
			'group flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors',
			selected ? 'border-primary/50 bg-primary/5' : 'border-base-200 bg-base-100 hover:border-base-300',
			available ? '' : 'cursor-not-allowed opacity-50'
		].join(' ');
	}

	function avatarSourceIconClass(selected: boolean): string {
		return `grid h-8 w-8 shrink-0 place-items-center rounded-lg ${
			selected ? 'bg-primary/10 text-primary' : 'bg-base-200 text-base-content/70'
		}`;
	}

	function pickAvatarFile() {
		avatarInput?.click();
	}

	function onAvatarFileChange(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const selected = input.files?.[0];
		input.value = '';
		if (!selected) return;

		avatarMessage = null;
		const allowed = ['image/jpeg', 'image/png', 'image/webp'];
		if (!allowed.includes(selected.type)) {
			avatarMessage = { type: 'error', text: $_('avatar.invalidFormat') };
			return;
		}
		if (selected.size > appConfig.avatar_max_upload_mb * 1024 * 1024) {
			avatarMessage = { type: 'error', text: $_('avatar.tooLarge') };
			return;
		}

		cropperFile = selected;
		cropperError = null;
		cropperOpen = true;
	}

	async function saveCroppedAvatar(blob: Blob) {
		avatarSaving = true;
		avatarMessage = null;
		cropperError = null;
		try {
			avatarOptions = await api.profile.uploadAvatar(blob, 'avatar.webp');
			await refreshCurrentUser();
			cropperOpen = false;
			cropperFile = null;
			avatarMessage = { type: 'success', text: $_('avatar.uploadSuccess') };
		} catch (e: unknown) {
			cropperError = avatarErrorText(e, 'avatar.uploadFailed');
		} finally {
			avatarSaving = false;
		}
	}

	async function setAvatarSource(source: AvatarSource) {
		if (!avatarOptions || avatarOptions.source === source) return;
		avatarSaving = true;
		avatarMessage = null;
		try {
			avatarOptions = await api.profile.setAvatarSource(source);
			await refreshCurrentUser();
			avatarMessage = { type: 'success', text: $_('avatar.sourceUpdated') };
		} catch (e: unknown) {
			avatarMessage = {
				type: 'error',
				text: avatarErrorText(e, 'avatar.sourceUpdateFailed')
			};
		} finally {
			avatarSaving = false;
		}
	}

	async function removeUploadedAvatar() {
		avatarSaving = true;
		avatarMessage = null;
		try {
			avatarOptions = await api.profile.removeUploadedAvatar();
			await refreshCurrentUser();
			avatarMessage = { type: 'success', text: $_('common.saved') };
		} catch (e: unknown) {
			avatarMessage = {
				type: 'error',
				text: avatarErrorText(e, 'avatar.uploadFailed')
			};
		} finally {
			avatarSaving = false;
		}
	}

	async function refreshOidcAvatar() {
		avatarSaving = true;
		avatarMessage = null;
		try {
			avatarOptions = await api.profile.refreshOidcAvatar();
			await refreshCurrentUser();
			avatarMessage = { type: 'success', text: $_('avatar.sourceUpdated') };
		} catch (e: unknown) {
			avatarMessage = {
				type: 'error',
				text: avatarErrorText(e, 'avatar.refreshFailed')
			};
		} finally {
			avatarSaving = false;
		}
	}

	async function saveLanguage() {
		const updated = await api.profile.updateSettings({ language });
		if (SUPPORTED_LOCALES.includes(updated.language as (typeof SUPPORTED_LOCALES)[number])) {
			setLocale(updated.language as (typeof SUPPORTED_LOCALES)[number]);
		}
		languageMessage = { type: 'success', text: $_('common.saved') };
	}

	const supportedTimezones: string[] = typeof Intl.supportedValuesOf === 'function'
		? Intl.supportedValuesOf('timeZone')
		: [];
	// V8 omits UTC from supportedValuesOf, but it is a valid profile choice.
	const allTimezones: string[] = supportedTimezones.includes('UTC')
		? supportedTimezones
		: ['UTC', ...supportedTimezones];

	const browserTz = detectTimezone();

	async function saveTimezone() {
		if (!allTimezones.includes(timezone)) {
			timezoneMessage = { type: 'error', text: $_('settings.timezoneInvalid') };
			return;
		}
		timezoneMessage = null;
		await api.profile.updateSettings({ timezone });
		timezoneConfigured = true;
		setTimezone(timezone);
		timezoneMessage = { type: 'success', text: $_('common.saved') };
	}

	async function useDetectedTimezone() {
		const detected = detectTimezone();
		timezoneMessage = null;
		try {
			await api.profile.updateSettings({ timezone: detected, timezone_configured: false });
			timezone = detected;
			timezoneConfigured = false;
			setTimezone(detected);
			timezoneMessage = { type: 'success', text: $_('common.saved') };
		} catch (e) {
			timezoneMessage = {
				type: 'error',
				text: e instanceof Error ? e.message : $_('common.saveFailed')
			};
		}
	}

	async function saveDateInputBehavior() {
		dateInputMessage = null;
		dateInputSaving = true;
		const token = captureUserSettingsToken();
		try {
			const settings = await api.profile.updateSettings({
				date_input_auto_advance: dateInputAutoAdvance
			});
			if (typeof settings.date_input_auto_advance !== 'boolean') {
				dateInputAutoAdvance = dateInputPersistedAutoAdvance;
				dateInputMessage = { type: 'error', text: $_('profile.dateInput.saveUnsupported') };
				return;
			}
			commitUserSettings(token, settings);
			dateInputAutoAdvance = settings.date_input_auto_advance;
			dateInputPersistedAutoAdvance = settings.date_input_auto_advance;
			dateInputMessage = { type: 'success', text: $_('profile.dateInput.saveSuccess') };
		} catch (e: unknown) {
			dateInputAutoAdvance = dateInputPersistedAutoAdvance;
			dateInputMessage = { type: 'error', text: e instanceof Error ? e.message : $_('common.saveFailed') };
		} finally {
			dateInputSaving = false;
		}
	}

	$effect(() => {
		if (typeof window !== 'undefined') {
			setCustomTheme(customTheme);
			if (getThemeMode() === 'custom') {
				applyThemeToDocument();
			}
		}
	});

	function previewTheme(theme: string) {
		customTheme = theme;
		themeMessage = null;
		if (getThemeMode() !== 'custom') {
			setThemeMode('custom');
			themeMode = 'custom';
		}
	}

	async function saveTheme() {
		themeMessage = null;
		setThemeMode('custom');
		setCustomTheme(customTheme);
		themeMode = 'custom';
		applyThemeToDocument();
		try {
			await api.profile.updateSettings({
				theme: 'custom',
				custom_theme: customTheme,
			});
			saveThemeToStorage();
			// The saved theme becomes the new revert target for later previews.
			saveRestorePoint();
			themeMessage = { type: 'success', text: $_('common.saved') };
		} catch (e: unknown) {
			if (restoreFromPoint()) {
				applyThemeToDocument();
				saveThemeToStorage();
			}
			themeMessage = { type: 'error', text: e instanceof Error ? e.message : $_('common.saveFailed') };
		}
	}

	async function saveGoals() {
		goalsMessage = null;
		const targets = [
			{ enabled: goalPagesPerDayEnabled, value: goalPagesPerDay, key: $_('profile.goals.pagesPerDay') },
			{ enabled: goalPagesPerMonthEnabled, value: goalPagesPerMonth, key: $_('profile.goals.pagesPerMonth') },
			{ enabled: goalBooksPerMonthEnabled, value: goalBooksPerMonth, key: $_('profile.goals.booksPerMonth') },
			{ enabled: goalBooksPerYearEnabled, value: goalBooksPerYear, key: $_('profile.goals.booksPerYear') }
		];
		const invalid = targets.find((t) => t.enabled && (!Number.isInteger(t.value) || t.value < 1));
		if (invalid) {
			goalsMessage = { type: 'error', text: $_('profile.goals.invalidTarget', { values: { name: invalid.key } }) };
			return;
		}
		goalsSaving = true;
		try {
			await api.profile.updateSettings({
				goal_pages_per_day_enabled: goalPagesPerDayEnabled,
				goal_pages_per_day: goalPagesPerDay,
				goal_pages_per_month_enabled: goalPagesPerMonthEnabled,
				goal_pages_per_month: goalPagesPerMonth,
				goal_books_per_month_enabled: goalBooksPerMonthEnabled,
				goal_books_per_month: goalBooksPerMonth,
				goal_books_per_year_enabled: goalBooksPerYearEnabled,
				goal_books_per_year: goalBooksPerYear,
				gamification_enabled: gamificationEnabled
			});
			goalsMessage = { type: 'success', text: $_('profile.goals.saveSuccess') };
		} catch (e: unknown) {
			goalsMessage = { type: 'error', text: e instanceof Error ? e.message : $_('common.saveFailed') };
		} finally {
			goalsSaving = false;
		}
	}

	async function saveReadingDateAutomation() {
		readingDatesMessage = null;
		readingDatesSaving = true;
		const token = captureUserSettingsToken();
		try {
			const settings = await api.profile.updateSettings({
				auto_set_date_started: autoSetDateStarted,
				auto_set_date_finished: autoSetDateFinished
			});
			commitUserSettings(token, settings);
			readingDatesMessage = { type: 'success', text: $_('profile.readingDates.saveSuccess') };
		} catch (e: unknown) {
			readingDatesMessage = { type: 'error', text: e instanceof Error ? e.message : $_('common.saveFailed') };
		} finally {
			readingDatesSaving = false;
		}
	}

	async function createKey() {
		const result = await api.profile.createApiKey({ description: description || null });
		createdKey = result.key;
		keyCopied = false;
		description = '';
		keys = await api.profile.listApiKeys();
	}

	async function copyCreatedKey() {
		if (!createdKey) return;
		await navigator.clipboard.writeText(createdKey);
		keyCopied = true;
	}

	function requestDeleteKey(id: number) {
		pendingDeleteKeyId = id;
	}

	function cancelDeleteKey() {
		pendingDeleteKeyId = null;
	}

	async function confirmDeleteKey() {
		if (pendingDeleteKeyId === null) return;
		const id = pendingDeleteKeyId;
		pendingDeleteKeyId = null;
		await api.profile.deleteApiKey(id);
		keys = await api.profile.listApiKeys();
	}

	let embedTokens = $state<EmbedTokenMeta[]>([]);
	let embedTokenName = $state('');
	let embedTokenOrigins = $state('');
	let embedTokenExpires = $state('');
	let embedTokenExpiresInvalid = $state(false);
	let embedTokenExpiresHasInput = $state(false);
	let createdEmbedToken = $state<string | null>(null);
	let embedTokenCopied = $state(false);
	let pendingRotateTokenId = $state<number | null>(null);
	let pendingSaveExpiryTokenId = $state<number | null>(null);
	let pendingDeleteEmbedTokenId = $state<number | null>(null);
	let embedTokenMessage = $state<{ type: 'success' | 'error'; text: string } | null>(null);
	let editExpiryTokenId = $state<number | null>(null);
	let editExpiryValue = $state('');
	let editExpiryInvalid = $state(false);
	let editExpiryHasInput = $state(false);

	async function loadEmbedTokens() {
		embedTokens = await api.profile.listEmbedTokens();
	}

	async function createEmbedToken() {
		embedTokenMessage = null;
		if (embedTokenExpiresInvalid && embedTokenExpiresHasInput) {
			embedTokenMessage = { type: 'error', text: $_('error.invalidDate') };
			return;
		}
		try {
			const payload: { name: string; allowed_origins?: string | null; expires_at?: string | null } = { name: embedTokenName };
			if (embedTokenOrigins.trim()) payload.allowed_origins = embedTokenOrigins.trim();
			if (embedTokenExpires) {
				payload.expires_at = new Date(embedTokenExpires + 'T23:59:59').toISOString();
			}
			const result = await api.profile.createEmbedToken(payload);
			createdEmbedToken = result.token;
			embedTokenCopied = false;
			embedTokenName = '';
			embedTokenOrigins = '';
			embedTokenExpires = '';
			await loadEmbedTokens();
		} catch (e: unknown) {
			embedTokenMessage = { type: 'error', text: e instanceof Error ? e.message : $_('common.actionFailed', { values: { action: $_('common.create') } }) };
		}
	}

	async function copyCreatedEmbedToken() {
		if (!createdEmbedToken) return;
		await navigator.clipboard.writeText(createdEmbedToken);
		embedTokenCopied = true;
	}

	async function rotateEmbedToken(id: number) {
		pendingRotateTokenId = id;
		try {
			const result = await api.profile.rotateEmbedToken(id);
			createdEmbedToken = result.token;
			embedTokenCopied = false;
			await loadEmbedTokens();
		} catch (e: unknown) {
			embedTokenMessage = { type: 'error', text: e instanceof Error ? e.message : $_('common.actionFailed', { values: { action: $_('common.rotate') } }) };
		} finally {
			pendingRotateTokenId = null;
		}
	}

	async function saveEmbedTokenExpiry(id: number, dateValue: string) {
		pendingSaveExpiryTokenId = id;
		embedTokenMessage = null;
		try {
			if (!dateValue || dateValue.length !== 10) return;
			const expiresAt = new Date(dateValue + 'T23:59:59').toISOString();
			await api.profile.updateEmbedToken(id, { expires_at: expiresAt });
			embedTokens = embedTokens.map((t) => t.id === id ? { ...t, expires_at: expiresAt } : t);
			embedTokenMessage = { type: 'success', text: $_('common.saved') };
		} catch (e: unknown) {
			embedTokens = await api.profile.listEmbedTokens();
			embedTokenMessage = {
				type: 'error',
				text: e instanceof Error ? e.message : $_('common.actionFailed', { values: { action: $_('common.save') } })
			};
		} finally {
			pendingSaveExpiryTokenId = null;
		}
	}


	async function confirmExpirySave() {
		if (editExpiryInvalid && editExpiryHasInput) {
			embedTokenMessage = { type: 'error', text: $_('error.invalidDate') };
			return;
		}
		if (editExpiryTokenId !== null && editExpiryValue.length === 10) {
			await saveEmbedTokenExpiry(editExpiryTokenId, editExpiryValue);
		}
		editExpiryTokenId = null;
	}

	function cancelExpiryEdit() {
		editExpiryTokenId = null;
	}

	function requestDeleteEmbedToken(id: number) {
		pendingDeleteEmbedTokenId = id;
	}

	function cancelDeleteEmbedToken() {
		pendingDeleteEmbedTokenId = null;
	}

	async function confirmDeleteEmbedToken() {
		if (pendingDeleteEmbedTokenId === null) return;
		const id = pendingDeleteEmbedTokenId;
		pendingDeleteEmbedTokenId = null;
		await api.profile.deleteEmbedToken(id);
		embedTokens = await api.profile.listEmbedTokens();
	}

	let shareLinks = $state<PublicProfileLink[]>([]);
		let shareLinkDialogOpen = $state(false);
		let editingShareLink = $state<PublicProfileLink | null>(null);
		let createdShareToken = $state<string | null>(null);
		let shareTokenCopied = $state(false);
		let pendingDeleteShareLinkId = $state<number | null>(null);
		let shareLinkMessage = $state<{ type: 'success' | 'error'; text: string } | null>(null);
		let revealedTokens = $state<Record<number, string>>({});
		let copiedShareLinkId = $state<number | null>(null);

	async function loadShareLinks() {
		const links = await api.profile.listShareLinks();
		shareLinks = links;

			const tokens = await Promise.all(
				links.map(async (link) => {
			try {
				const result = await api.profile.revealShareLink(link.id);
				return [link.id, result.token] as const;
			} catch {
				return null;
			}
				})
			);
		revealedTokens = Object.fromEntries(tokens.filter((entry): entry is [number, string] => entry !== null));
	}

	function openCreateShareLink() {
		editingShareLink = null;
		shareLinkDialogOpen = true;
	}

	function openEditShareLink(link: PublicProfileLink) {
		editingShareLink = link;
		shareLinkDialogOpen = true;
	}

	function publicShareUrl(token: string): string {
		return `${window.location.origin}${resolve('/p/[token]', { token })}`;
	}

		async function saveShareLink(payload: {
			name: string;
			audience: PublicProfileAudience;
			visibility_config: PublicProfileVisibilityConfig;
			expires_at: string | null;
			language: string | null;
		}) {
		shareLinkMessage = null;
		try {
			if (editingShareLink) {
				await api.profile.updateShareLink(editingShareLink.id, payload);
			} else {
				const result = await api.profile.createShareLink(payload);
				createdShareToken = result.token;
				shareTokenCopied = false;
			}
			shareLinkDialogOpen = false;
			editingShareLink = null;
			await loadShareLinks();
			} catch (e: unknown) {
				shareLinkMessage = { type: 'error', text: e instanceof Error ? e.message : $_('publicProfile.saveFailed') };
		}
	}

	async function copyShareToken() {
		if (!createdShareToken) return;
		await navigator.clipboard.writeText(publicShareUrl(createdShareToken));
		shareTokenCopied = true;
	}

	function requestDeleteShareLink(id: number) {
		pendingDeleteShareLinkId = id;
	}

	function cancelDeleteShareLink() {
		pendingDeleteShareLinkId = null;
	}

	async function confirmDeleteShareLink() {
		if (pendingDeleteShareLinkId === null) return;
		const id = pendingDeleteShareLinkId;
		pendingDeleteShareLinkId = null;
		try {
			await api.profile.deleteShareLink(id);
			await loadShareLinks();
			} catch (e: unknown) {
				shareLinkMessage = { type: 'error', text: e instanceof Error ? e.message : $_('publicProfile.saveFailed') };
		}
	}

	async function ensureRevealedToken(link: PublicProfileLink): Promise<string | null> {
		if (revealedTokens[link.id]) return revealedTokens[link.id];
		try {
			const result = await api.profile.revealShareLink(link.id);
			revealedTokens = { ...revealedTokens, [link.id]: result.token };
			return result.token;
		} catch {
			return null;
		}
	}

	async function copyShareLinkUrl(link: PublicProfileLink) {
		const token = await ensureRevealedToken(link);
		if (!token) return;
		await navigator.clipboard.writeText(publicShareUrl(token));
		copiedShareLinkId = link.id;
			setTimeout(() => { copiedShareLinkId = null; }, 1500);
	}

	async function openShareLinkUrl(link: PublicProfileLink) {
		const token = await ensureRevealedToken(link);
		if (!token) return;
		window.open(publicShareUrl(token), '_blank', 'noopener');
	}

	async function startOidcLink() {
		oidcMessage = null;
		try {
			const response = await api.oidc.startLink();
			window.location.href = response.redirect_url;
		} catch (e: unknown) {
			oidcMessage = { type: 'error', text: e instanceof Error ? e.message : $_('oidc.linkStartFailed') };
		}
	}

	async function unlinkOidc() {
		oidcMessage = null;
		oidcLoading = true;
		try {
			await api.oidc.unlink();
			oidcLink = await api.oidc.linkStatus();
			oidcMessage = { type: 'success', text: $_('oidc.unlinkSuccess') };
		} catch (e: unknown) {
			oidcMessage = { type: 'error', text: e instanceof Error ? e.message : $_('oidc.unlinkFailed') };
		} finally {
			oidcLoading = false;
		}
	}

	/**
	 * Why the unlink button is disabled, or an empty string when it is usable.
	 *
	 * The backend reports the lockout risk (`can_unlink` plus a reason code) so
	 * the button can be disabled before a click that the server would refuse
	 * with 409: an account with no local password, or one on an instance with
	 * password login turned off, would have no way left to sign in.
	 */
	function oidcUnlinkBlockedMessage(): string {
		if (oidcLink.can_unlink !== false) return '';
		if (oidcLink.unlink_blocked_reason === 'password_login_disabled') {
			return $_('oidc.unlinkBlockedPasswordDisabled');
		}
		return $_('oidc.unlinkBlockedNoPassword');
	}

	async function confirmResetData() {
		if (resetDataConfirmation.trim() !== $_('profile.dangerZone.resetData.confirmationPhrase')) {
			return;
		}
		resetDataMessage = null;
		dangerLoading = true;
		try {
			const result = await api.profile.resetData(resetDataConfirmation.trim());
			resetDataMessage = {
				type: 'success',
				text: $_('profile.dangerZone.resetData.success', {
					values: {
						books: result.deleted.books,
						tags: result.deleted.tags,
						entries: result.deleted.progress_entries
					}
				})
			};
			toasts.add($_('profile.dangerZone.resetData.success', {
				values: {
					books: result.deleted.books,
					tags: result.deleted.tags,
					entries: result.deleted.progress_entries
				}
			}), 'success');
			resetDataConfirmation = '';
			setTimeout(() => {
				window.location.href = '/dashboard';
			}, 1500);
		} catch (e: unknown) {
			const message = localizeError(e, $_, $_('profile.dangerZone.resetData.failed'));
			resetDataMessage = { type: 'error', text: message };
			toasts.add(message, 'error');
		} finally {
			dangerLoading = false;
		}
	}

	async function confirmDeleteAccount() {
		if (deleteAccountConfirmation.trim() !== $_('profile.dangerZone.deleteAccount.confirmationPhrase')) {
			return;
		}
		deleteAccountMessage = null;
		dangerLoading = true;
		try {
			await api.profile.deleteOwnAccount(deleteAccountConfirmation.trim());
			deleteAccountMessage = { type: 'success', text: $_('profile.dangerZone.deleteAccount.success') };
			toasts.add($_('profile.dangerZone.deleteAccount.success'), 'success');
			setTimeout(() => {
				window.location.href = '/login';
			}, 1000);
		} catch (e: unknown) {
			const message = localizeError(e, $_, $_('profile.dangerZone.deleteAccount.failed'));
			deleteAccountMessage = { type: 'error', text: message };
			toasts.add(message, 'error');
		} finally {
			dangerLoading = false;
		}
	}

	$effect(() => {
		const params = new URLSearchParams(window.location.search);
		if (params.get('oidc_linked') === '1') {
			oidcMessage = { type: 'success', text: $_('oidc.linkSuccess') };
			void load();
		}
	});
</script>

<div id="profile-content" class="max-w-5xl mx-auto flex flex-col gap-6">
	<h1 class="text-2xl font-bold">{$_('user.profile')}</h1>

	<div id="section-profile" class="scroll-mt-24 card bg-base-100 border border-base-200 shadow-sm rounded-2xl">
		<form class="card-body gap-3" onsubmit={(e) => { e.preventDefault(); saveProfile(); }}>
			<h2 class="text-lg font-semibold">{$_('user.profile')}</h2>
			{#if profileMessage}
				<Alert
					type={profileMessage.type === 'success' ? 'success' : 'error'}
					onClose={() => profileMessage = null}
				>{profileMessage.text}</Alert>
			{/if}
			<input
				class="input input-bordered"
				name="firstname"
				bind:value={firstname}
				placeholder={$_('auth.firstname')}
				autocomplete="given-name"
			/>
			<input
				class="input input-bordered"
				name="lastname"
				bind:value={lastname}
				placeholder={$_('auth.lastname')}
				autocomplete="family-name"
			/>
			{#if appConfig.password_login_enabled}
				<input
					class="input input-bordered validator"
					name="password"
					type={showPassword ? 'text' : 'password'}
					bind:value={password}
					placeholder={$_('user.newPassword')}
					autocomplete="new-password"
					minlength="8"
					pattern={passwordPattern}
					title={$_('password.requirementsTitle')}
				/>
				<label class="label cursor-pointer justify-start gap-2">
					<input type="checkbox" class="checkbox checkbox-xs" name="show-password" bind:checked={showPassword} />
					<span class="label-text text-xs">{$_('common.showPassword')}</span>
				</label>

				<PasswordRequirements password={password} />
			{/if}

			<button
				type="submit"
				class="btn btn-primary btn-sm self-start"
			>{$_('common.save')}</button>
		</form>
	</div>

	<div id="section-avatar" class="scroll-mt-24 card bg-base-100 border border-base-200 shadow-sm rounded-2xl">
		<div class="card-body gap-5">
			<div class="flex flex-col gap-1">
				<h2 class="text-lg font-semibold">{$_('avatar.title')}</h2>
				<p class="text-sm text-base-content/60">{$_('avatar.uploadHint')}</p>
			</div>
			{#if avatarMessage}
				<Alert
					type={avatarMessage.type === 'success' ? 'success' : 'error'}
					onClose={() => avatarMessage = null}
				>{avatarMessage.text}</Alert>
			{/if}

			<div class="grid gap-6 md:grid-cols-[9rem_minmax(0,1fr)] md:items-start">
				<div class="flex flex-col items-center gap-2">
					<UserAvatar
						avatarUrl={avatarOptions?.avatar_url ?? $currentUser?.avatar_url ?? null}
						seed={$currentUser?.email ?? ''}
						size={128}
						class="h-32 w-32"
					/>
				</div>

				<div class="min-w-0 space-y-4">
					<div class="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label={$_('avatar.title')}>
						<label class={avatarSourceCardClass(avatarOptions?.source === 'animal', true)}>
							<input
								type="radio"
								class="radio radio-primary radio-sm mt-0.5"
								name="avatar-source"
								checked={avatarOptions?.source === 'animal'}
								disabled={avatarSaving}
								onchange={() => setAvatarSource('animal')}
							/>
							<span class={avatarSourceIconClass(avatarOptions?.source === 'animal')}>
								<PawPrint class="h-4 w-4" />
							</span>
							<span class="min-w-0">
								<span class="block text-sm font-medium">{$_('avatar.sourceAnimal')}</span>
								<span class="mt-0.5 hidden text-xs leading-snug text-base-content/55 sm:block">{$_('avatar.sourceAnimalHint')}</span>
							</span>
						</label>

						<label class={avatarSourceCardClass(avatarOptions?.source === 'oidc', !!avatarOptions?.has_oidc_avatar)}>
							<input
								type="radio"
								class="radio radio-primary radio-sm mt-0.5"
								name="avatar-source"
								checked={avatarOptions?.source === 'oidc'}
								disabled={avatarSaving || !avatarOptions?.has_oidc_avatar}
								onchange={() => setAvatarSource('oidc')}
							/>
							<span class={avatarSourceIconClass(avatarOptions?.source === 'oidc')}>
								<BadgeCheck class="h-4 w-4" />
							</span>
							<span class="min-w-0">
								<span class="block text-sm font-medium">{$_('avatar.sourceOidc')}</span>
								<span class="mt-0.5 hidden text-xs leading-snug text-base-content/55 sm:block">{$_('avatar.sourceOidcHint')}</span>
							</span>
						</label>

						<label class={avatarSourceCardClass(avatarOptions?.source === 'upload', !!avatarOptions?.has_uploaded_avatar)}>
							<input
								type="radio"
								class="radio radio-primary radio-sm mt-0.5"
								name="avatar-source"
								checked={avatarOptions?.source === 'upload'}
								disabled={avatarSaving || !avatarOptions?.has_uploaded_avatar}
								onchange={() => setAvatarSource('upload')}
							/>
							<span class={avatarSourceIconClass(avatarOptions?.source === 'upload')}>
								<ImagePlus class="h-4 w-4" />
							</span>
							<span class="min-w-0">
								<span class="block text-sm font-medium">{$_('avatar.sourceUpload')}</span>
								<span class="mt-0.5 hidden text-xs leading-snug text-base-content/55 sm:block">{$_('avatar.sourceUploadHint')}</span>
							</span>
						</label>
					</div>

					{#if avatarOptions && !avatarOptions.has_oidc_avatar}
						<div class="flex items-start gap-2 rounded-lg bg-base-200/60 px-3 py-2 text-xs leading-relaxed text-base-content/60">
							<Info class="mt-0.5 h-3.5 w-3.5 shrink-0" />
							<span>{$_('avatar.oidcUnavailable')}</span>
						</div>
					{/if}

					<div class="flex flex-wrap items-center gap-2">
						<input
							bind:this={avatarInput}
							type="file"
							accept="image/jpeg,image/png,image/webp"
							class="hidden"
							onchange={onAvatarFileChange}
						/>
						<button type="button" class="btn btn-sm btn-primary" onclick={pickAvatarFile} disabled={avatarSaving}>
							<ImagePlus class="w-4 h-4" />
							{$_('avatar.upload')}
						</button>
						{#if avatarOptions?.has_uploaded_avatar}
							<button type="button" class="btn btn-sm btn-ghost" onclick={removeUploadedAvatar} disabled={avatarSaving}>
								<Trash2 class="w-4 h-4" />
								{$_('avatar.removeUpload')}
							</button>
						{/if}
						{#if avatarOptions?.has_oidc_avatar}
							<button type="button" class="btn btn-sm btn-ghost" onclick={refreshOidcAvatar} disabled={avatarSaving}>
								<RefreshCw class="w-4 h-4" />
								{$_('avatar.refreshOidc')}
							</button>
						{/if}
					</div>

					<p class="text-xs leading-relaxed text-base-content/50">{$_('avatar.oidcRefreshHint')}</p>
				</div>
			</div>
		</div>
	</div>

	<div id="section-language" class="scroll-mt-24 card bg-base-100 border border-base-200 shadow-sm rounded-2xl">
		<div class="card-body gap-3">
			<h2 class="text-lg font-semibold">{$_('settings.languageTitle')}</h2>
			{#if languageMessage}
				<Alert
					type={languageMessage.type === 'success' ? 'success' : 'error'}
					onClose={() => languageMessage = null}
				>{languageMessage.text}</Alert>
			{/if}
			<select class="select select-bordered max-w-xs" name="language" bind:value={language}>
				{#each SUPPORTED_LOCALES as code}
					<option value={code}>{$_(`languages.${code}`)}</option>
				{/each}
			</select>
			<button class="btn btn-primary btn-sm self-start" onclick={saveLanguage}>{$_('common.save')}</button>
		</div>
	</div>

	<div id="section-timezone" class="scroll-mt-24 card bg-base-100 border border-base-200 shadow-sm rounded-2xl">
		<div class="card-body gap-3">
			<h2 class="text-lg font-semibold">{$_('settings.timezone')}</h2>
			<p class="text-sm text-base-content/70">{$_('settings.timezoneHelp')}</p>
			{#if timezoneMessage}
				<Alert
					type={timezoneMessage.type === 'success' ? 'success' : 'error'}
					onClose={() => timezoneMessage = null}
				>{timezoneMessage.text}</Alert>
			{/if}
			<div class="flex flex-wrap items-center gap-2">
				<SearchableSelect
					bind:value={timezone}
					options={allTimezones}
					name="timezone"
					ariaLabel={$_('settings.timezone')}
					placeholder={$_('settings.timezonePlaceholder')}
					noResultsText={$_('settings.timezoneNoResults')}
					selectClass="select select-bordered select-sm max-w-xs"
				/>
				<button class="btn btn-outline btn-sm" onclick={useDetectedTimezone}>
					{$_('settings.timezoneUseDetected')}
				</button>
			</div>
			<p class="text-xs text-base-content/50">{$_('settings.timezoneDetected', { values: { tz: browserTz } })}</p>
			<p class="text-xs text-base-content/50">
				{timezoneConfigured
					? $_('settings.timezoneSelected', { values: { tz: timezone } })
					: $_('settings.timezoneAuto', { values: { tz: timezone } })}
			</p>
			<button class="btn btn-primary btn-sm self-start" onclick={saveTimezone}>{$_('common.save')}</button>
		</div>
	</div>

	<div id="section-dates" class="scroll-mt-24 card bg-base-100 border border-base-200 shadow-sm rounded-2xl">
		<div class="card-body gap-4">
			<h2 class="text-lg font-semibold">{$_('profile.dates.title')}</h2>
			<p class="text-sm text-base-content/70">{$_('profile.dates.subtitle')}</p>

			<section id="group-date-input" class="flex flex-col gap-3" aria-labelledby="group-date-input-heading">
				<h3 id="group-date-input-heading" class="font-medium">{$_('profile.dateInput.title')}</h3>
				<p class="text-xs text-base-content/60">{$_('profile.dateInput.subtitle')}</p>
				{#if dateInputMessage}
					<Alert
						type={dateInputMessage.type === 'success' ? 'success' : 'error'}
						onClose={() => dateInputMessage = null}
					>{dateInputMessage.text}</Alert>
				{/if}
				<label class="flex items-start gap-3 border border-base-200 rounded-xl p-3 cursor-pointer">
					<input
						type="checkbox"
						class="toggle toggle-sm toggle-primary mt-0.5"
						name="date-input-auto-advance"
						bind:checked={dateInputAutoAdvance}
					/>
					<span>
						<span class="block text-sm font-medium">{$_('profile.dateInput.autoAdvance')}</span>
						<span class="block text-xs text-base-content/60 mt-1">{$_('profile.dateInput.autoAdvanceDescription')}</span>
					</span>
				</label>
				<button class="btn btn-primary btn-sm self-start" aria-label={$_('profile.dates.saveDateInput')} onclick={saveDateInputBehavior} disabled={dateInputSaving || readingDatesSaving}>
					{dateInputSaving ? $_('common.saving') : $_('common.save')}
				</button>
			</section>

			<section id="group-reading-dates" class="flex flex-col gap-3" aria-labelledby="group-reading-dates-heading">
				<h3 id="group-reading-dates-heading" class="font-medium">{$_('profile.readingDates.title')}</h3>
				<p class="text-xs text-base-content/60">{$_('profile.readingDates.subtitle')}</p>
				{#if readingDatesMessage}
					<Alert
						type={readingDatesMessage.type === 'success' ? 'success' : 'error'}
						onClose={() => readingDatesMessage = null}
					>{readingDatesMessage.text}</Alert>
				{/if}
				<div class="flex flex-col gap-3">
					<label class="flex items-start gap-3 border border-base-200 rounded-xl p-3 cursor-pointer">
						<input type="checkbox" class="toggle toggle-sm toggle-primary mt-0.5" name="auto-set-date-started" bind:checked={autoSetDateStarted} />
						<span>
							<span class="block text-sm font-medium">{$_('profile.readingDates.autoStart')}</span>
							<span class="block text-xs text-base-content/60 mt-1">{$_('profile.readingDates.autoStartDescription')}</span>
						</span>
					</label>
					<label class="flex items-start gap-3 border border-base-200 rounded-xl p-3 cursor-pointer">
						<input type="checkbox" class="toggle toggle-sm toggle-primary mt-0.5" name="auto-set-date-finished" bind:checked={autoSetDateFinished} />
						<span>
							<span class="block text-sm font-medium">{$_('profile.readingDates.autoFinish')}</span>
							<span class="block text-xs text-base-content/60 mt-1">{$_('profile.readingDates.autoFinishDescription')}</span>
						</span>
					</label>
				</div>
				<p class="text-xs text-base-content/60">
					{$_('profile.readingDates.documentationPrefix')}
				<a class="link link-primary" href="https://docs.librislog.app/guide/using-librislog/profile.html#reading-date-automation" target="_blank" rel="noopener noreferrer">{$_('profile.readingDates.documentationLink')}</a>
				</p>
				<button class="btn btn-primary btn-sm self-start" aria-label={$_('profile.dates.saveReadingAutomation')} onclick={saveReadingDateAutomation} disabled={dateInputSaving || readingDatesSaving}>
					{readingDatesSaving ? $_('common.saving') : $_('common.save')}
				</button>
			</section>
		</div>
	</div>

	<div id="section-theme" class="scroll-mt-24 card bg-base-100 border border-base-200 shadow-sm rounded-2xl">
		<div class="card-body gap-3">
			<h2 class="text-lg font-semibold">{$_('settings.themeTitle')}</h2>
			{#if themeMessage}
				<Alert
					type={themeMessage.type === 'success' ? 'success' : 'error'}
					onClose={() => themeMessage = null}
				>{themeMessage.text}</Alert>
			{/if}
			<span class="label">
				<span class="label-text" id="theme-select-label">{$_('settings.themeSelect')}</span>
			</span>
			<ThemeSwatchPicker
				selected={themeMode === 'custom' ? customTheme : null}
				groups={themeGroups}
				labelledBy="theme-select-label"
				onSelect={previewTheme}
			/>
			<button class="btn btn-primary btn-sm self-start" onclick={saveTheme}>{$_('common.save')}</button>
		</div>
	</div>

	<div id="section-goals" class="scroll-mt-24 card bg-base-100 border border-base-200 shadow-sm rounded-2xl">
		<div class="card-body gap-3">
			<h2 class="text-lg font-semibold">{$_('profile.goals.title')}</h2>
			<p class="text-sm text-base-content/70">{$_('profile.goals.subtitle')}</p>
			{#if goalsMessage}
				<Alert
					type={goalsMessage.type === 'success' ? 'success' : 'error'}
					onClose={() => goalsMessage = null}
				>{goalsMessage.text}</Alert>
			{/if}
			<div class="flex items-center justify-between gap-4 border border-base-200 rounded-xl p-3">
				<label class="flex items-center gap-2 cursor-pointer">
					<input type="checkbox" class="toggle toggle-sm toggle-primary" name="gamification-enabled" bind:checked={gamificationEnabled} />
					<span class="text-sm font-medium">{$_('profile.goals.dashboardToggle')}</span>
				</label>
			</div>
			<div class="flex flex-col gap-3">
				<div class="flex items-center justify-between gap-4 border border-base-200 rounded-xl p-3">
					<label class="flex items-center gap-2 cursor-pointer">
						<input type="checkbox" class="toggle toggle-sm toggle-primary" name="goal-pages-per-day-enabled" bind:checked={goalPagesPerDayEnabled} />
						<span class="text-sm font-medium">{$_('profile.goals.pagesPerDay')}</span>
					</label>
					<label class="flex items-center gap-2">
						<span class="text-xs text-base-content/50">{$_('profile.goals.target')}</span>
						<input
							type="number"
							class="input input-bordered input-sm w-24"
							name="goal-pages-per-day"
							min="1"
							aria-label={$_('profile.goals.pagesPerDayTarget')}
							bind:value={goalPagesPerDay}
							disabled={!goalPagesPerDayEnabled}
						/>
					</label>
				</div>

				<div class="flex items-center justify-between gap-4 border border-base-200 rounded-xl p-3">
					<label class="flex items-center gap-2 cursor-pointer">
						<input type="checkbox" class="toggle toggle-sm toggle-info" name="goal-pages-per-month-enabled" bind:checked={goalPagesPerMonthEnabled} />
						<span class="text-sm font-medium">{$_('profile.goals.pagesPerMonth')}</span>
					</label>
					<label class="flex items-center gap-2">
						<span class="text-xs text-base-content/50">{$_('profile.goals.target')}</span>
						<input
							type="number"
							class="input input-bordered input-sm w-24"
							name="goal-pages-per-month"
							min="1"
							aria-label={$_('profile.goals.pagesPerMonthTarget')}
							bind:value={goalPagesPerMonth}
							disabled={!goalPagesPerMonthEnabled}
						/>
					</label>
				</div>

				<div class="flex items-center justify-between gap-4 border border-base-200 rounded-xl p-3">
					<label class="flex items-center gap-2 cursor-pointer">
						<input type="checkbox" class="toggle toggle-sm toggle-warning" name="goal-books-per-month-enabled" bind:checked={goalBooksPerMonthEnabled} />
						<span class="text-sm font-medium">{$_('profile.goals.booksPerMonth')}</span>
					</label>
					<label class="flex items-center gap-2">
						<span class="text-xs text-base-content/50">{$_('profile.goals.target')}</span>
						<input
							type="number"
							class="input input-bordered input-sm w-24"
							name="goal-books-per-month"
							min="1"
							aria-label={$_('profile.goals.booksPerMonthTarget')}
							bind:value={goalBooksPerMonth}
							disabled={!goalBooksPerMonthEnabled}
						/>
					</label>
				</div>

				<div class="flex items-center justify-between gap-4 border border-base-200 rounded-xl p-3">
					<label class="flex items-center gap-2 cursor-pointer">
						<input type="checkbox" class="toggle toggle-sm toggle-success" name="goal-books-per-year-enabled" bind:checked={goalBooksPerYearEnabled} />
						<span class="text-sm font-medium">{$_('profile.goals.booksPerYear')}</span>
					</label>
					<label class="flex items-center gap-2">
						<span class="text-xs text-base-content/50">{$_('profile.goals.target')}</span>
						<input
							type="number"
							class="input input-bordered input-sm w-24"
							name="goal-books-per-year"
							min="1"
							aria-label={$_('profile.goals.booksPerYearTarget')}
							bind:value={goalBooksPerYear}
							disabled={!goalBooksPerYearEnabled}
						/>
					</label>
				</div>
			</div>
			<button class="btn btn-primary btn-sm self-start" onclick={saveGoals} disabled={goalsSaving}>
				{goalsSaving ? $_('common.saving') : $_('common.save')}
			</button>
		</div>
	</div>

	<div id="section-api-keys" class="scroll-mt-24 card bg-base-100 border border-base-200 shadow-sm rounded-2xl">
		<div class="card-body gap-3">
			<h2 class="text-lg font-semibold">{$_('user.apiKeys')}</h2>
			<p class="text-sm text-base-content/70">
				<a
					href={resolve('/api-docs')}
					class="link link-primary"
				>{$_('settings.apiDocsTitle')}</a>
			</p>
			<div class="flex gap-2">
				<input class="input input-bordered flex-1" name="key-description" bind:value={description} autocomplete="off" placeholder={$_('user.keyDescription')} />
				<button class="btn btn-primary btn-sm" onclick={createKey}>{$_('user.addKey')}</button>
			</div>
			{#if createdKey}
				<Alert
					type="success"
					onClose={() => createdKey = null}
					duration={0}
				>
					<div class="flex flex-col items-start gap-2 text-xs">
						<span>{$_('user.newKeyShownOnce')}</span>
						<div class="w-full rounded border border-success/30 bg-base-300/70 px-3 py-2 font-mono text-[11px] break-all">
							{createdKey}
						</div>
						<button type="button" class="btn btn-success btn-xs" onclick={copyCreatedKey}>
							{keyCopied ? $_('common.copied') : $_('common.copy')}
						</button>
					</div>
				</Alert>
			{/if}
			<ul class="flex flex-col gap-2">
				{#each keys as key}
					<li class="flex items-center justify-between border border-base-200 rounded p-2 text-sm">
						<div class="min-w-0">
							<p class="font-mono">{key.key_prefix}...</p>
							<p class="text-base-content/70 truncate">{key.description ?? $_('user.noDescription')}</p>
						</div>
						<button class="btn btn-error btn-outline btn-xs" onclick={() => requestDeleteKey(key.id)}>{$_('common.delete')}</button>
					</li>
				{/each}
			</ul>
		</div>
	</div>

	{#if appConfig.embed_enabled}
	<div id="section-embed-tokens" class="scroll-mt-24 card bg-base-100 border border-base-200 shadow-sm rounded-2xl">
			<div class="card-body gap-3">
				<h2 class="text-lg font-semibold">{$_('user.embedTokens')}</h2>
				<p class="text-sm text-base-content/70">{$_('user.embedTokenDescription')}</p>
				{#if embedTokenMessage}
					<Alert
						type={embedTokenMessage.type === 'success' ? 'success' : 'error'}
						onClose={() => embedTokenMessage = null}
					>{embedTokenMessage.text}</Alert>
				{/if}
				<div class="flex gap-2">
				<input class="input input-bordered flex-1" name="embed-token-name" bind:value={embedTokenName} autocomplete="off" placeholder={$_('user.embedTokenNamePlaceholder')} />
				<button class="btn btn-primary btn-sm" onclick={createEmbedToken} disabled={!embedTokenName.trim()}>{$_('user.addEmbedToken')}</button>
				</div>
				<div class="flex gap-2">
				<input class="input input-bordered flex-1" name="embed-token-origins" bind:value={embedTokenOrigins} autocomplete="off" placeholder={$_('user.embedTokenOriginsPlaceholder')} />
				</div>
			<p class="text-xs text-base-content/50 flex items-start gap-1">
					<Info class="w-3 h-3 shrink-0" />
					{$_('user.embedTokenOriginsTooltip')}
				</p>
				<AdaptiveDateInput
					inputClass="input input-bordered max-w-48"
					name="embed-token-expires"
					bind:value={embedTokenExpires}
					bind:invalid={embedTokenExpiresInvalid}
					bind:hasInput={embedTokenExpiresHasInput}
					min={today(timezone)}
					ariaLabel={$_('user.embedTokenExpiresAt')}
				/>
				{#if embedTokenExpiresInvalid && embedTokenExpiresHasInput}
					<p class="text-xs text-error -mt-1">{$_('error.invalidDate')}</p>
				{/if}
				<p class="text-xs text-base-content/50 -mt-1">{$_('user.embedTokenExpiresAt')}</p>
				{#if createdEmbedToken}
					<Alert
						type="success"
						onClose={() => createdEmbedToken = null}
						duration={0}
					>
						<div class="flex flex-col items-start gap-2 text-xs">
							<span>{$_('user.embedTokenNewShownOnce')}</span>

							<div
								class="w-full rounded border border-success/30 bg-base-300/70 px-3 py-2 font-mono text-[11px] break-all"
							>{createdEmbedToken}</div>

							<button
								type="button"
								class="btn btn-success btn-xs"
								onclick={copyCreatedEmbedToken}
							>{embedTokenCopied ? $_('common.copied') : $_('common.copy')}</button>
						</div>
					</Alert>
				{/if}
				{#if embedTokens.length === 0}
					<p class="text-sm text-base-content/50">{$_('user.noEmbedTokens')}</p>
				{:else}
					<ul class="flex flex-col gap-2">
						{#each embedTokens as t}
						<li class="flex items-center justify-between border border-base-200 rounded p-2 text-sm">
								<div class="min-w-0 flex-1">
									<p class="font-medium">{t.name}</p>
									<p class="font-mono text-xs text-base-content/60">{t.token_prefix}...</p>
								<p class="text-xs text-base-content/50">
									{t.allowed_origins ?? $_('user.embedTokenNoOrigins')}
								</p>
									{#if t.expires_at}
									<p class="text-xs text-base-content/50 flex items-center gap-1 flex-wrap">
											{$_('user.embedTokenExpiresAtLabel')}: {new Date(t.expires_at).toLocaleDateString()} 
											{#if new Date(t.expires_at) < new Date()}
												<span class="badge badge-error badge-xs">{$_('user.embedTokenExpired')}</span>
											{/if}
											<button
												type="button"
												class="btn btn-ghost btn-sm"
												disabled={pendingSaveExpiryTokenId === t.id}
												title={$_('user.embedTokenEditExpiry')}
											onclick={() => { editExpiryTokenId = t.id; editExpiryValue = toDateInputValue(t.expires_at, timezone); }}
										>
											<Calendar class="w-4 h-4" />
										</button>
										</p>
									{/if}
									<p class="text-xs text-base-content/50">
										{#if t.last_used_at}
										{$_('user.embedTokenLastUsed')}: {new Date(t.last_used_at).toLocaleDateString()}
										{new Date(t.last_used_at) < new Date(Date.now() - 90 * 86400000)
											? ' · ' + $_('user.embedTokenStale')
											: ''}
										{:else}
											{$_('user.embedTokenNeverUsed')}
										{/if}
									</p>
								</div>
								<div class="flex gap-1 shrink-0">
									{#if t.expires_at && new Date(t.expires_at) < new Date()}
									<div class="tooltip tooltip-left" data-tip={$_('user.embedTokenRotateExpiredHint')}>
										<button class="btn btn-ghost btn-xs" disabled>
											{$_('user.rotateEmbedToken')}
										</button>
									</div>
									{:else}
									<button class="btn btn-ghost btn-xs" onclick={() => rotateEmbedToken(t.id)} disabled={pendingRotateTokenId === t.id}>
										{$_('user.rotateEmbedToken')}
									</button>
									{/if}
								<button class="btn btn-error btn-outline btn-xs" onclick={() => requestDeleteEmbedToken(t.id)}>{$_('common.delete')}</button>
								</div>
							</li>
						{/each}
					</ul>
				{/if}
				{#if editExpiryTokenId !== null}
				<dialog class="modal modal-open" onclick={(e) => { if (e.target === e.currentTarget) cancelExpiryEdit(); }}>
						<div class="modal-box">
							<form method="dialog">
							<button class="btn btn-sm btn-circle btn-ghost absolute right-2 top-2" onclick={cancelExpiryEdit}>✕</button>
							</form>
							<h3 class="font-bold text-lg">{$_('user.embedTokenEditExpiry')}</h3>
							<p class="text-sm text-base-content/70 mt-1">{$_('user.embedTokenEditExpiryDescription')}</p>
							<div class="py-4">
								<AdaptiveDateInput
									inputClass="input input-bordered w-full"
									bind:value={editExpiryValue}
									bind:invalid={editExpiryInvalid}
									bind:hasInput={editExpiryHasInput}
									min={today(timezone)}
									ariaLabel={$_('user.embedTokenEditExpiry')}
								/>
								{#if editExpiryInvalid && editExpiryHasInput}
									<p class="text-xs text-error mt-1">{$_('error.invalidDate')}</p>
								{/if}
							</div>
							<div class="modal-action">
								<button class="btn btn-sm" onclick={cancelExpiryEdit}>{$_('common.cancel')}</button>
							<button class="btn btn-primary btn-sm" onclick={confirmExpirySave} disabled={editExpiryValue.length !== 10}>{$_('common.save')}</button>
							</div>
						</div>
					</dialog>
				{/if}
			</div>
		</div>
	{/if}

	<div id="section-share-profile" class="scroll-mt-24 card bg-base-100 border border-base-200 shadow-sm rounded-2xl">
		<div class="card-body gap-3">
			<h2 class="text-lg font-semibold">{$_('profile.shareProfile.title')}</h2>
			<p class="text-sm text-base-content/70">{$_('profile.shareProfile.subtitle')}</p>
			{#if shareLinkMessage}
				<Alert
					type={shareLinkMessage.type === 'success' ? 'success' : 'error'}
					onClose={() => shareLinkMessage = null}
				>{shareLinkMessage.text}</Alert>
			{/if}
			<div>
				<button class="btn btn-primary btn-sm" onclick={openCreateShareLink}>{$_('profile.shareProfile.createLink')}</button>
			</div>
			{#if createdShareToken}
				<Alert
					type="success"
					onClose={() => createdShareToken = null}
					duration={0}
				>
					<div class="flex flex-col items-start gap-2 text-xs">
						<span>{$_('publicProfile.tokenShownOnce')}</span>
						<div class="w-full rounded border border-success/30 bg-base-300/70 px-3 py-2 font-mono text-[11px] text-base-content break-all">
							{publicShareUrl(createdShareToken)}
						</div>
						<div class="flex gap-2">
							<button type="button" class="btn btn-xs border-base-content/60 bg-base-100/20 text-base-content hover:bg-base-100/40" onclick={copyShareToken}>
								{shareTokenCopied ? $_('common.copied') : $_('publicProfile.copyLink')}
							</button>
							<a class="btn btn-xs border-base-content/60 bg-base-100/20 text-base-content hover:bg-base-100/40" href={publicShareUrl(createdShareToken)} target="_blank" rel="noopener noreferrer">
								{$_('publicProfile.openLink')}
							</a>
						</div>
					</div>
				</Alert>
			{/if}
			{#if shareLinks.length === 0}
				<p class="text-sm text-base-content/50">{$_('profile.shareProfile.empty')}</p>
			{:else}
				<ul class="flex flex-col gap-3">
					{#each shareLinks as link}
						<li class="flex items-center justify-between border border-base-200 rounded p-2 text-sm">
							<div class="min-w-0 flex flex-1 flex-col gap-1">
								<p class="font-medium flex items-center gap-3 flex-wrap">
									{link.name}
									<span class={`badge badge-sm ${link.audience === 'public' ? 'badge-ghost' : 'badge-info'}`}>
										{link.audience === 'public' ? $_('publicProfile.audiencePublic') : $_('publicProfile.audienceAuthenticated')}
									</span>
									{#if link.expires_at && new Date(link.expires_at) < new Date()}
										<span class="badge badge-error badge-sm">{$_('publicProfile.expired')}</span>
									{:else}
										<span class="badge badge-success badge-sm">{$_('publicProfile.active')}</span>
									{/if}
								</p>
								{#if revealedTokens[link.id]}
									<p class="font-mono text-xs text-base-content/60 break-all">{publicShareUrl(revealedTokens[link.id])}</p>
								{:else}
									<p class="font-mono text-xs text-base-content/60">{link.token_prefix}...</p>
								{/if}
								<p class="text-xs text-base-content/50">
									{#if link.expires_at}
										{$_('publicProfile.expiresAt')}: {new Date(link.expires_at).toLocaleDateString()}
									{:else}
										{$_('publicProfile.unlimited')}
									{/if}
								</p>
							</div>
							<div class="flex gap-1 shrink-0">
								<button class="btn btn-ghost btn-xs" onclick={() => copyShareLinkUrl(link)} aria-label={copiedShareLinkId === link.id ? $_('common.copied') : $_('publicProfile.copyLink')}>
									{#if copiedShareLinkId === link.id}
										<Check class="w-4 h-4" />
									{:else}
										<Copy class="w-4 h-4" />
									{/if}
								</button>
								<button class="btn btn-ghost btn-xs" onclick={() => openShareLinkUrl(link)} aria-label={$_('publicProfile.openLink')}>
									<ExternalLink class="w-4 h-4" />
								</button>
								<button class="btn btn-ghost btn-xs" onclick={() => openEditShareLink(link)} aria-label={$_('publicProfile.edit')}>
									<Pencil class="w-4 h-4" />
								</button>
								<button class="btn btn-error btn-outline btn-xs" onclick={() => requestDeleteShareLink(link.id)} aria-label={$_('publicProfile.delete')}>
									<Trash2 class="w-4 h-4" />
								</button>
							</div>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</div>

	<ShareLinkDialog
		bind:open={shareLinkDialogOpen}
		link={editingShareLink}
		defaultLanguage={language}
		onSave={saveShareLink}
		onClose={() => shareLinkDialogOpen = false}
	/>

	{#if pendingDeleteShareLinkId !== null}
		<dialog class="modal modal-open" onclick={(e) => { if (e.target === e.currentTarget) cancelDeleteShareLink(); }}>
			<div class="modal-box">
				<form method="dialog">
					<button class="btn btn-sm btn-circle btn-ghost absolute right-2 top-2" onclick={cancelDeleteShareLink}>✕</button>
				</form>
				<h3 class="font-bold text-lg">{$_('publicProfile.delete')}</h3>
				<p class="text-sm text-base-content/70 mt-1">{$_('publicProfile.deleteConfirm')}</p>
				<div class="modal-action">
					<button class="btn btn-sm" onclick={cancelDeleteShareLink}>{$_('common.cancel')}</button>
					<button class="btn btn-error btn-sm" onclick={confirmDeleteShareLink}>{$_('common.delete')}</button>
				</div>
			</div>
		</dialog>
	{/if}

	<div id="section-data" class="scroll-mt-24 card bg-base-100 border border-base-200 shadow-sm rounded-2xl">
		<div class="card-body gap-3">
			<h2 class="text-lg font-semibold">{$_('profile.dataManagement.title')}</h2>
			<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
				<div class="border border-base-300 rounded-xl p-4 flex flex-col gap-2">
					<p class="text-sm text-base-content/70">{$_('profile.dataManagement.description')}</p>
					<a class="btn btn-outline btn-sm self-start" href="/data?tab=export">{$_('profile.dataManagement.link')}</a>
				</div>
				<div class="border border-base-300 rounded-xl p-4 flex flex-col gap-2">
					<p class="text-sm text-base-content/70">{$_('dataHygiene.description')}</p>
					<a class="btn btn-outline btn-sm self-start" href="/data-hygiene">{$_('dataHygiene.title')}</a>
				</div>
				<div class="border border-base-300 rounded-xl p-4 flex flex-col gap-2">
					<p class="text-sm text-base-content/70">{$_('profile.dataManagement.missingCoversDescription')}</p>
					<a class="btn btn-outline btn-sm self-start" href="/missing-covers">{$_('profile.dataManagement.missingCoversLink')}</a>
				</div>
				<div class="border border-base-300 rounded-xl p-4 flex flex-col gap-2">
					<p class="text-sm text-base-content/70">{$_('profile.dataManagement.tagEditorDescription')}</p>
					<a class="btn btn-outline btn-sm self-start" href="/tag-editor">{$_('profile.dataManagement.tagEditorLink')}</a>
				</div>
			</div>
		</div>
	</div>

	{#if oidcConfig.enabled}
		<div id="section-oidc" class="scroll-mt-24 card bg-base-100 border border-base-200 shadow-sm rounded-2xl">
			<div class="card-body gap-3">
				<h2 class="text-lg font-semibold">{$_('oidc.profileTitle')}</h2>
				{#if oidcMessage}
					<Alert
						type={oidcMessage.type === 'success' ? 'success' : 'error'}
						onClose={() => oidcMessage = null}
					>{oidcMessage.text}</Alert>
				{/if}
				{#if oidcLink.linked}
					<p class="text-sm text-base-content/70">
						{$_('oidc.linkedAs', { values: { provider: oidcLink.provider_name ?? oidcConfig.provider_name ?? '' } })}
						{#if oidcLink.oidc_email} ({oidcLink.oidc_email}){/if}
					</p>
					<div class="flex flex-col items-start gap-1">
						<button
							class="btn btn-outline btn-sm self-start"
							onclick={unlinkOidc}
							disabled={oidcLoading || oidcLink.can_unlink === false}
							title={oidcUnlinkBlockedMessage()}
						>
							{$_('oidc.unlinkButton')}
						</button>
						{#if oidcLink.can_unlink === false}
							<p class="text-xs text-base-content/60 max-w-md">{oidcUnlinkBlockedMessage()}</p>
						{/if}
					</div>
				{:else}
					<p class="text-sm text-base-content/70">{$_('oidc.notLinked')}</p>
					<button class="btn btn-outline btn-sm self-start" onclick={startOidcLink}>
						{$_('oidc.linkButton', { values: { provider: oidcConfig.provider_name ?? '' } })}
					</button>
				{/if}
			</div>
		</div>
	{/if}

	<div id="section-danger-zone" class="scroll-mt-24 card bg-error/10 border border-error/30 shadow-sm">
		<div class="card-body gap-4">
			<h2 class="text-lg font-semibold text-error">{$_('profile.dangerZone.title')}</h2>
			<p class="text-sm text-base-content/70">{$_('profile.dangerZone.subtitle')}</p>

			<div class="border border-error/20 rounded-xl p-4 flex flex-col gap-3">
				<h3 class="font-medium">{$_('profile.dangerZone.resetData.title')}</h3>
				<p class="text-sm text-base-content/70">{$_('profile.dangerZone.resetData.description')}</p>
				<p class="text-xs font-semibold text-warning">{$_('profile.dangerZone.resetData.warning')}</p>
				<input
					class="input input-bordered max-w-md"
					name="reset-data-confirmation"
					bind:value={resetDataConfirmation}
					autocomplete="off"
					placeholder={$_('profile.dangerZone.resetData.placeholder')}
				/>
				<p class="text-xs text-base-content/60">{$_('profile.dangerZone.resetData.hint')}</p>
				{#if resetDataMessage}
					<Alert
						type={resetDataMessage.type === 'success' ? 'success' : 'error'}
						onClose={() => resetDataMessage = null}
					>{resetDataMessage.text}</Alert>
				{/if}
				<button
					type="button"
					class="btn btn-error btn-sm self-start"
					disabled={
						dangerLoading ||
						resetDataConfirmation.trim() !== $_('profile.dangerZone.resetData.confirmationPhrase')
					}
					onclick={confirmResetData}
				>
					{$_('profile.dangerZone.resetData.button')}
				</button>
			</div>

			<div class="border border-error/20 rounded-xl p-4 flex flex-col gap-3">
				<h3 class="font-medium">{$_('profile.dangerZone.deleteAccount.title')}</h3>
				<p class="text-sm text-base-content/70">{$_('profile.dangerZone.deleteAccount.description')}</p>
				<p class="text-xs font-semibold text-error">{$_('profile.dangerZone.deleteAccount.warning')}</p>
				<input
					class="input input-bordered max-w-md"
					name="delete-account-confirmation"
					bind:value={deleteAccountConfirmation}
					autocomplete="off"
					placeholder={$_('profile.dangerZone.deleteAccount.placeholder')}
				/>
				<p class="text-xs text-base-content/60">{$_('profile.dangerZone.deleteAccount.hint')}</p>
				{#if deleteAccountMessage}
					<Alert
						type={deleteAccountMessage.type === 'success' ? 'success' : 'error'}
						onClose={() => deleteAccountMessage = null}
					>{deleteAccountMessage.text}</Alert>
				{/if}
				<button
					type="button"
					class="btn btn-error btn-sm self-start"
					disabled={
						dangerLoading ||
						deleteAccountConfirmation.trim() !== $_('profile.dangerZone.deleteAccount.confirmationPhrase')
					}
					onclick={confirmDeleteAccount}
				>
					{$_('profile.dangerZone.deleteAccount.button')}
				</button>
			</div>
		</div>
	</div>
</div>

<!--
	Uses xl instead of lg because at lg (1024px) the sidebar (224px, or 80px
	collapsed) + content (max-w-5xl) + nav (208px) doesn't fit without
	horizontal overflow either way.
-->
<nav
	id="profile-section-nav"
	class="hidden xl:block fixed w-52"
	style:top="{navTop}px"
	style:left="{navLeft}px"
	aria-label={$_('profile.sectionNav')}
>
	<ul class="menu menu-sm bg-base-200 rounded-xl border border-base-300">
		<li class="menu-title"><span>{$_('profile.sectionNav')}</span></li>
		<li><a href="#section-profile" class:menu-active={activeSection === 'section-profile'}>{$_('user.profile')}</a></li>
		<li><a href="#section-avatar" class:menu-active={activeSection === 'section-avatar'}>{$_('avatar.title')}</a></li>
		<li><a href="#section-language" class:menu-active={activeSection === 'section-language'}>{$_('settings.languageTitle')}</a></li>
		<li><a href="#section-timezone" class:menu-active={activeSection === 'section-timezone'}>{$_('settings.timezone')}</a></li>
		<li><a href="#section-dates" class:menu-active={activeSection === 'section-dates'}>{$_('profile.dates.title')}</a></li>
		<li><a href="#section-theme" class:menu-active={activeSection === 'section-theme'}>{$_('settings.themeTitle')}</a></li>
		<li><a href="#section-goals" class:menu-active={activeSection === 'section-goals'}>{$_('profile.goals.title')}</a></li>
		<li><a href="#section-api-keys" class:menu-active={activeSection === 'section-api-keys'}>{$_('user.apiKeys')}</a></li>
		<li><a href="#section-embed-tokens" class:menu-active={activeSection === 'section-embed-tokens'}>{$_('user.embedTokens')}</a></li>
		<li><a href="#section-share-profile" class:menu-active={activeSection === 'section-share-profile'}>{$_('profile.shareProfile.title')}</a></li>
		<li><a href="#section-data" class:menu-active={activeSection === 'section-data'}>{$_('profile.dataManagement.title')}</a></li>
		{#if oidcConfig.enabled}
			<li><a href="#section-oidc" class:menu-active={activeSection === 'section-oidc'}>{$_('oidc.profileTitle')}</a></li>
		{/if}
		<li><a href="#section-danger-zone" class:menu-active={activeSection === 'section-danger-zone'}>{$_('profile.dangerZone.title')}</a></li>
	</ul>
</nav>

<dialog class="modal" class:modal-open={pendingDeleteKeyId !== null}>
	<div class="modal-box">
		<h3 class="text-lg font-bold">Do you really want to delete?</h3>
		<p class="py-3 text-sm text-base-content/70">{$_('common.confirm')}</p>
		<div class="modal-action">
			<button type="button" class="btn btn-ghost" onclick={cancelDeleteKey}>{$_('common.cancel')}</button>
			<button type="button" class="btn btn-error" onclick={confirmDeleteKey}>{$_('common.delete')}</button>
		</div>
	</div>
	<form method="dialog" class="modal-backdrop">
		<button type="button" onclick={cancelDeleteKey}>{$_('common.close')}</button>
	</form>
</dialog>

<dialog class="modal" class:modal-open={pendingDeleteEmbedTokenId !== null}>
	<div class="modal-box">
		<h3 class="text-lg font-bold">Do you really want to delete?</h3>
		<p class="py-3 text-sm text-base-content/70">{$_('common.confirm')}</p>
		<div class="modal-action">
			<button type="button" class="btn btn-ghost" onclick={cancelDeleteEmbedToken}>{$_('common.cancel')}</button>
			<button type="button" class="btn btn-error" onclick={confirmDeleteEmbedToken}>{$_('common.delete')}</button>
		</div>
	</div>
	<form method="dialog" class="modal-backdrop">
		<button type="button" onclick={cancelDeleteEmbedToken}>{$_('common.close')}</button>
	</form>
</dialog>

<AvatarCropper
	open={cropperOpen}
	file={cropperFile}
	busy={avatarSaving}
	maxDimension={appConfig.avatar_max_dimension}
	errorText={cropperError}
	onsave={saveCroppedAvatar}
	oncancel={() => {
		cropperOpen = false;
		cropperFile = null;
		cropperError = null;
	}}
/>
