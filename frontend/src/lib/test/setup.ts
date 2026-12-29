import { vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import '#lib/chartjs/register.js';

// --- Polyfill crypto.randomUUID for happy-dom ---
if (typeof crypto !== 'undefined' && !crypto.randomUUID) {
	Object.defineProperty(crypto, 'randomUUID', {
		value: () => '00000000-0000-0000-0000-000000000000',
		configurable: true,
		writable: true
	});
}

// --- Mock svelte-i18n ($lib/i18n) ---
// The app's own setup needs a settings request and a locale store, so tests get
// a stand-in module instead. Its translator is the real svelte-i18n formatter
// fed with the English catalogue: a hand-written `{key}` substitution would not
// understand the ICU `{count, plural, ...}` messages, and the component tests
// would then assert on text no browser ever renders.
const { readable } = await import('svelte/store');
const svelteI18n = await import('svelte-i18n');
const enTranslations: Record<string, unknown> = (await import('#lib/i18n/locales/en.json')).default;

svelteI18n.init({ fallbackLocale: 'en', initialLocale: 'en' });
svelteI18n.addMessages('en', enTranslations as never);
await svelteI18n.waitLocale('en');
const formatMessage = svelteI18n.unwrapFunctionStore(svelteI18n._);

vi.mock('#lib/i18n/index.js', () => ({
	_: readable((key: string, options?: { values?: Record<string, unknown> }) =>
		formatMessage(key, options as never)
	),
	locale: readable('en'),
	setupI18n: () => Promise.resolve(),
	setLocale: () => {},
	getConfiguredDefaultLocale: () => 'en',
	SUPPORTED_LOCALES: ['en', 'de'] as const
}));

// --- Mock $app/state and $app/navigation ---
// SvelteKit 3 removed $app/stores; `page` is now a plain reactive object rather
// than a store, so the mock exposes an object instead of a `subscribe` wrapper.
vi.mock('$app/state', () => ({
	page: {
		url: new URL('http://localhost:5173/'),
		params: {},
		route: { id: null },
		status: 200,
		error: null,
		data: {},
		state: {},
		form: null
	},
	updated: { current: false },
	navigating: {
		from: null,
		to: null,
		type: null,
		willUnload: false,
		delta: undefined,
		complete: Promise.resolve()
	}
}));

vi.mock('$app/navigation', () => ({
	goto: () => Promise.resolve(),
	pushState: () => {},
	replaceState: () => {},
	beforeNavigate: () => {},
	afterNavigate: () => {},
	onNavigate: () => () => {}
}));

// --- Mock animal-avatar-generator (ESM resolution issues in vitest) ---
vi.mock('animal-avatar-generator', () => ({
	default: () => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#8a9aae"/></svg>'
}));

// --- Reset DOM between tests ---
import { cleanup } from '@testing-library/svelte';

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});
