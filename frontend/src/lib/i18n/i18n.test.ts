import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi } from 'vitest';

/**
 * The five locale files and every translation key an interface asks for.
 *
 * A missing key does not fail a build: svelte-i18n falls back to printing the
 * key itself, so the mistake only shows up as a screen of `book.reviewBody` in
 * the language the owner happens to use. These checks are what keep a key added
 * in one file from being quietly absent in the other four.
 */
const LOCALE_DIR = resolve(process.cwd(), 'src/lib/i18n/locales');
const REFERENCE = 'en';

function load(locale: string): Record<string, unknown> {
	return JSON.parse(readFileSync(resolve(LOCALE_DIR, `${locale}.json`), 'utf-8'));
}

function flatten(source: Record<string, unknown>, prefix = ''): Set<string> {
	const keys = new Set<string>();
	for (const [key, value] of Object.entries(source)) {
		const path = prefix ? `${prefix}.${key}` : key;
		if (value !== null && typeof value === 'object') {
			for (const nested of flatten(value as Record<string, unknown>, path)) keys.add(nested);
		} else if (typeof value === 'string') {
			keys.add(path);
		}
	}
	return keys;
}

/** The same tree walked as `flatten`, but keeping the message text. */
function flatValues(source: Record<string, unknown>, prefix = ''): Record<string, string> {
	const values: Record<string, string> = {};
	for (const [key, value] of Object.entries(source)) {
		const path = prefix ? `${prefix}.${key}` : key;
		if (value !== null && typeof value === 'object') {
			Object.assign(values, flatValues(value as Record<string, unknown>, path));
		} else if (typeof value === 'string') {
			values[path] = value;
		}
	}
	return values;
}

function allFlatValues(): Record<string, Record<string, string>> {
	const byLocale: Record<string, Record<string, string>> = {};
	for (const localeName of LOCALES) byLocale[localeName] = flatValues(load(localeName));
	return byLocale;
}

/** Every `$_('literal')` in the sources, so a typo is caught before a render. */
function usedKeys(): Set<string> {
	const keys = new Set<string>();
	const walk = (dir: string) => {
		for (const entry of readdirSync(resolve(process.cwd(), dir), { withFileTypes: true })) {
			const path = `${dir}/${entry.name}`;
			if (entry.isDirectory()) {
				if (entry.name !== 'i18n' && entry.name !== 'node_modules') walk(path);
				continue;
			}
			if (!/\.(svelte|ts)$/.test(entry.name) || entry.name.endsWith('.test.ts')) continue;
			const source = readFileSync(resolve(process.cwd(), path), 'utf-8');
			for (const match of source.matchAll(/\$_\(\s*['"]([\w.]+)['"]/g)) keys.add(match[1]);
		}
	};
	walk('src');
	return keys;
}

const reference = load(REFERENCE);
const referenceKeys = flatten(reference);

const LOCALES = readdirSync(LOCALE_DIR)
	.filter((name) => name.endsWith('.json'))
	.map((name) => name.replace(/\.json$/, ''))
	.sort();

describe('locale files', () => {
	const locales = LOCALES;

	it('ships the five supported locales', () => {
		expect([...locales].sort()).toEqual(['de', 'en', 'es', 'fr', 'zh']);
	});

	it('every locale has exactly the keys en has', () => {
		const report: Record<string, string[]> = {};
		for (const locale of locales) {
			const keys = flatten(load(locale));
			const missing = [...referenceKeys].filter((key) => !keys.has(key));
			const extra = [...keys].filter((key) => !referenceKeys.has(key));
			if (missing.length || extra.length) report[locale] = [...missing, ...extra];
		}
		expect(report).toEqual({});
	});

	it('no locale leaves a value empty', () => {
		const empty: string[] = [];
		for (const locale of locales) {
			const walk = (source: Record<string, unknown>, prefix: string) => {
				for (const [key, value] of Object.entries(source)) {
					const path = prefix ? `${prefix}.${key}` : key;
					if (value !== null && typeof value === 'object') {
						walk(value as Record<string, unknown>, path);
					} else if (typeof value !== 'string' || !value.trim()) {
						empty.push(`${locale}:${path}`);
					}
				}
			};
			walk(load(locale), '');
		}
		expect(empty).toEqual([]);
	});
});

describe('translation keys the interface asks for', () => {
	it('every key used in a component or route exists in en', () => {
		const missing = [...usedKeys()].filter((key) => !referenceKeys.has(key)).sort();
		expect(missing).toEqual([]);
	});
});

/**
 * Rendered counts.
 *
 * Key-set checks cannot see a wrong plural: `{count} edition{suffix}` is a
 * perfectly present key whose German output reads "1 Ausgaben". So these
 * checks run the real svelte-i18n formatter, the one behind the `$_` store the
 * components call, and compare the finished sentence for counts 0, 1 and 2 in
 * all five languages. Every message this change converted is here, so a
 * rewording that drops a plural form has to pass through this table first.
 *
 * The counts are chosen from `Intl.PluralRules`, which is what the formatter
 * consults, and they differ per language: German and English count only 1 as
 * `one`, French counts 0 as `one` too, and Chinese has a single category. A key
 * whose message declines an argument other than `{count}`, or which needs a
 * second value to tell its arguments apart, lists its own `counts`.
 */
type CountedMessage = {
	/** The message values, given the count whose forms are pinned. */
	values: (count: number) => Record<string, string | number>;
	/** The counts pinned, 0, 1 and 2 unless a message needs other ones. */
	counts?: number[];
	/** The finished sentence per locale, in the order `counts` gives. */
	expected: Record<string, string[]>;
};

const COUNTED_MESSAGES: Record<string, CountedMessage> = {
	'import.resultCount': {
		values: (count) => ({ source: 'Google Books', count }),
		expected: {
			en: ['Google Books - 0 results', 'Google Books - 1 result', 'Google Books - 2 results'],
			de: ['Google Books - 0 Ergebnisse', 'Google Books - 1 Ergebnis', 'Google Books - 2 Ergebnisse'],
			es: ['Google Books - 0 resultados', 'Google Books - 1 resultado', 'Google Books - 2 resultados'],
			fr: ['Google Books - 0 résultat', 'Google Books - 1 résultat', 'Google Books - 2 résultats'],
			zh: ['Google Books - 0 个结果', 'Google Books - 1 个结果', 'Google Books - 2 个结果']
		}
	},
	'book.metadataExhaustedCount': {
		values: (count) => ({ count }),
		expected: {
			en: ['0 editions with nothing new', '1 edition with nothing new', '2 editions with nothing new'],
			de: ['0 Ausgaben ohne neue Inhalte', '1 Ausgabe ohne neue Inhalte', '2 Ausgaben ohne neue Inhalte'],
			es: ['0 ediciones sin nada nuevo', '1 edición sin nada nuevo', '2 ediciones sin nada nuevo'],
			fr: ['0 édition sans rien de nouveau', '1 édition sans rien de nouveau', '2 éditions sans rien de nouveau'],
			zh: ['0 个版本没有新内容', '1 个版本没有新内容', '2 个版本没有新内容']
		}
	},
	'common.resultCount': {
		values: (count) => ({ count }),
		expected: {
			en: ['0 results', '1 result', '2 results'],
			de: ['0 Ergebnisse', '1 Ergebnis', '2 Ergebnisse'],
			es: ['0 resultados', '1 resultado', '2 resultados'],
			fr: ['0 résultat', '1 résultat', '2 résultats'],
			zh: ['0 个结果', '1 个结果', '2 个结果']
		}
	},
	'import.groupResultCount': {
		values: (count) => ({ count }),
		expected: {
			en: ['0 results', '1 result', '2 results'],
			de: ['0 Ergebnisse', '1 Ergebnis', '2 Ergebnisse'],
			es: ['0 resultados', '1 resultado', '2 resultados'],
			fr: ['0 résultat', '1 résultat', '2 résultats'],
			zh: ['0 个结果', '1 个结果', '2 个结果']
		}
	},
	'book.pagesCount': {
		values: (count) => ({ count }),
		expected: {
			en: ['0 pages', '1 page', '2 pages'],
			de: ['0 Seiten', '1 Seite', '2 Seiten'],
			es: ['0 páginas', '1 página', '2 páginas'],
			fr: ['0 page', '1 page', '2 pages'],
			zh: ['0 页', '1 页', '2 页']
		}
	},
	'dataHygiene.total': {
		values: (count) => ({ count }),
		expected: {
			en: ['0 books found', '1 book found', '2 books found'],
			de: ['0 Bücher gefunden', '1 Buch gefunden', '2 Bücher gefunden'],
			es: ['0 libros encontrados', '1 libro encontrados', '2 libros encontrados'],
			fr: ['0 livre trouvés', '1 livre trouvés', '2 livres trouvés'],
			zh: ['找到 0 本书', '找到 1 本书', '找到 2 本书']
		}
	},
	'dataHygiene.nSelected': {
		values: (count) => ({ count }),
		expected: {
			en: ['0 books selected', '1 book selected', '2 books selected'],
			de: ['0 Bücher ausgewählt', '1 Buch ausgewählt', '2 Bücher ausgewählt'],
			es: ['0 libros seleccionados', '1 libro seleccionados', '2 libros seleccionados'],
			fr: ['0 livre sélectionnés', '1 livre sélectionnés', '2 livres sélectionnés'],
			zh: ['已选 0 本书', '已选 1 本书', '已选 2 本书']
		}
	},
	'dataHygiene.confirmTitle': {
		values: (count) => ({ count }),
		expected: {
			en: ['Update 0 books?', 'Update 1 book?', 'Update 2 books?'],
			de: ['0 Bücher aktualisieren?', '1 Buch aktualisieren?', '2 Bücher aktualisieren?'],
			es: ['¿Actualizar 0 libros?', '¿Actualizar 1 libro?', '¿Actualizar 2 libros?'],
			fr: ['Mettre à jour 0 livre ?', 'Mettre à jour 1 livre ?', 'Mettre à jour 2 livres ?'],
			zh: ['更新 0 本书？', '更新 1 本书？', '更新 2 本书？']
		}
	},
	// The message takes two numbers and declines only `updated`, so `skipped`
	// is pinned at 5: a value that is `other` in every locale here, which keeps
	// it from standing in for a plural the message has lost.
	'dataHygiene.success': {
		values: (updated) => ({ updated, skipped: 5 }),
		expected: {
			en: [
				'Updated 0 books. 5 already had this value.',
				'Updated 1 book. 5 already had this value.',
				'Updated 2 books. 5 already had this value.'
			],
			de: [
				'0 Bücher aktualisiert. 5 hatten bereits diesen Wert.',
				'1 Buch aktualisiert. 5 hatten bereits diesen Wert.',
				'2 Bücher aktualisiert. 5 hatten bereits diesen Wert.'
			],
			es: [
				'0 libros actualizados. 5 ya tenían este valor.',
				'1 libro actualizados. 5 ya tenían este valor.',
				'2 libros actualizados. 5 ya tenían este valor.'
			],
			fr: [
				'0 livre mis à jour. 5 avaient déjà cette valeur.',
				'1 livre mis à jour. 5 avaient déjà cette valeur.',
				'2 livres mis à jour. 5 avaient déjà cette valeur.'
			],
			zh: ['已更新 0 本书。5 本已为此值。', '已更新 1 本书。5 本已为此值。', '已更新 2 本书。5 本已为此值。']
		}
	},
	// The noun agrees with `total`, not with `shown`, so the pinned pairs keep
	// the two apart: a message that swapped them would read "Showing 1 of 1"
	// where the page means two of five.
	'dataHygiene.showingCount': {
		values: (total) => ({ shown: total === 5 ? 2 : total, total }),
		counts: [0, 1, 5],
		expected: {
			en: ['Showing 0 of 0 books', 'Showing 1 of 1 book', 'Showing 2 of 5 books'],
			de: ['0 von 0 Büchern angezeigt', '1 von 1 Buch angezeigt', '2 von 5 Büchern angezeigt'],
			es: ['Mostrando 0 de 0 libros', 'Mostrando 1 de 1 libro', 'Mostrando 2 de 5 libros'],
			fr: ['Affichage de 0 sur 0 livre', 'Affichage de 1 sur 1 livre', 'Affichage de 2 sur 5 livres'],
			zh: ['显示 0 本，共 0 本', '显示 1 本，共 1 本', '显示 2 本，共 5 本']
		}
	},
	// No screen calls this one today, so it is a catalogue entry rather than a
	// visible string. It is pinned because it is declined: an unwatched
	// `{star} Stern` is the exact bug this change set out to fix, and a call
	// site will appear eventually.
	'common.starLabel': {
		values: (star) => ({ star }),
		expected: {
			en: ['0 stars', '1 star', '2 stars'],
			de: ['0 Sterne', '1 Stern', '2 Sterne'],
			es: ['0 estrellas', '1 estrella', '2 estrellas'],
			fr: ['0 étoile', '1 étoile', '2 étoiles'],
			zh: ['0 星', '1 星', '2 星']
		}
	}
};

/**
 * Render `key` in `localeName` through a freshly imported copy of svelte-i18n,
 * the same store the components call.
 *
 * The fresh copy is not paranoia. Version 4.0.1 memoises its compiled messages
 * by message text alone (`monadicMemoize` reads only its first argument), so a
 * message spelled identically in two languages is compiled once and afterwards
 * declined with the plural rules of whichever language asked first. Each
 * language gets its own copy here, so a test pins that language's own
 * declension rather than the order the suite happened to run in.
 *
 * Read that for what it is and no more: a fresh module per locale proves how a
 * locale declines a message in isolation. It deliberately does not prove what
 * a live session renders, because a session keeps one module and therefore one
 * message cache for every locale it switches between. `findSharedPluralTexts`
 * below is the guard that covers the shared-cache case, and it is a static read
 * of the catalogues precisely because no per-locale render can see it.
 */
async function render(localeName: string, key: string, values: Record<string, string | number>): Promise<string> {
	vi.resetModules();
	const i18n = await import('svelte-i18n');
	const { get } = await import('svelte/store');
	for (const name of LOCALES) i18n.addMessages(name, load(name) as Parameters<typeof i18n.addMessages>[1]);
	i18n.init({ fallbackLocale: 'en', initialLocale: localeName });
	await i18n.waitLocale(localeName);
	return get(i18n._)(key, { values });
}

describe('counted messages as the formatter renders them', () => {
	for (const [key, { values, counts = [0, 1, 2], expected }] of Object.entries(COUNTED_MESSAGES)) {
		for (const localeName of LOCALES) {
			it(`${key} declines in ${localeName}`, async () => {
				// Sequential on purpose: `render` resets the module registry, so
				// two renders in flight would compile against whichever copy of
				// svelte-i18n survived the last reset.
				const rendered: string[] = [];
				for (const count of counts) rendered.push(await render(localeName, key, values(count)));
				expect(rendered).toEqual(expected[localeName]);
			});
		}
	}
});

/**
 * Spanish and French have a `many` category, which these nouns never earned a
 * separate form for. That is a translation decision, so it is recorded: one
 * million pages is a `many` in both, and both answer with the ordinary plural.
 * A future edit that adds a `many` branch lands here as a failure.
 */
describe('the many category falls back to the ordinary plural', () => {
	const cases = [
		{ locale: 'es', expected: '1.000.000 páginas' },
		{ locale: 'fr', expected: '1\u202f000\u202f000 pages' }
	];
	for (const { locale, expected } of cases) {
		it(`book.pagesCount reads ${expected} in ${locale}`, async () => {
			expect(await render(locale, 'book.pagesCount', { count: 1000000 })).toBe(expected);
		});
	}
});

/**
 * Guards against a hand-rolled plural coming back.
 *
 * Each check reads the locale files as data, so a broken fixture can be pushed
 * through it; that is what proves it guards anything at all. Every finding ends
 * in the same two ways out, so a failure in a message nobody has time for reads
 * as a decision rather than a wall.
 */

/** A placeholder that exists only to carry a hardcoded "s" onto a noun. */
const HAND_ROLLED_PLURAL = /\{\s*(?:suffix|pluralSuffix|ending)\s*[},]/;

/** The two allowed answers, named in every finding of the declension guards. */
const FIX_HINT =
	'Fix: give every locale with more than one plural category an ICU plural form, or add the key to COUNT_AGREEMENT_DEBT with a reason if the wording is pre-existing translation debt.';

/** The two allowed answers for a message pair that shares one compiled formatter. */
const SHARED_TEXT_FIX_HINT =
	'Fix: give one of the two locales its own wording, which an explicit `many` or `other` branch does without changing what a speaker reads, or add the key to COUNT_AGREEMENT_DEBT with a reason.';

/** The value an ICU `{name, plural, ...}` or `{name, selectordinal, ...}` argument declines. */
function pluralArguments(value: string): Set<string> {
	const names = new Set<string>();
	for (const match of value.matchAll(/\{\s*([A-Za-z_][\w.]*)\s*,\s*(?:plural|selectordinal)\s*,/g)) names.add(match[1]);
	return names;
}

/** The CLDR plural categories of a locale, which is what decides its forms. */
function pluralCategories(localeName: string): string[] {
	return new Intl.PluralRules(localeName).resolvedOptions().pluralCategories;
}

/** Locales whose CLDR data distinguishes more than one plural category. */
function declinesByNumber(localeName: string): boolean {
	return pluralCategories(localeName).length > 1;
}

function findHandRolledPlurals(messages: Record<string, Record<string, string>>): string[] {
	const findings: string[] = [];
	for (const [localeName, values] of Object.entries(messages)) {
		for (const [key, value] of Object.entries(values)) {
			if (HAND_ROLLED_PLURAL.test(value)) findings.push(`${localeName}:${key} = ${value}. ${FIX_HINT}`);
		}
	}
	return findings;
}

/**
 * A count message that one language declines has to be declined by every
 * language that can decline it. Chinese, whose CLDR data has a single category,
 * may keep one form. A locale that answers "3 ohne neue Inhalte" because the
 * noun was dropped to dodge the plural is exactly what this catches.
 */
function findUndeclinedCounts(messages: Record<string, Record<string, string>>): string[] {
	const findings: string[] = [];
	const keys = new Set(Object.values(messages).flatMap((values) => Object.keys(values)));
	for (const key of keys) {
		const declinedArguments = new Set<string>();
		for (const values of Object.values(messages)) {
			for (const name of pluralArguments(values[key] ?? '')) declinedArguments.add(name);
		}
		if (!declinedArguments.size) continue;
		for (const [localeName, values] of Object.entries(messages)) {
			const value = values[key];
			if (value === undefined || !declinesByNumber(localeName)) continue;
			const present = pluralArguments(value);
			for (const name of declinedArguments) {
				if (!present.has(name)) {
					findings.push(`${localeName}:${key} never declines {${name}} = ${value}. ${FIX_HINT}`);
				}
			}
		}
	}
	return findings;
}

/**
 * Two locales that spell a plural message with byte-identical text do not get
 * two plural rules. svelte-i18n 4.0.1 builds its message cache with
 * `monadicMemoize`, which keys on `JSON.stringify` of its one argument, and
 * `getMessageFormatter` never forwards the locale it was handed: the compiled
 * message keeps the plural rules of whichever locale compiled it first, and
 * every locale with the same text is declined by those rules. The interface
 * switches language with `setLocale` and no reload, so one browser session
 * shares that cache across all five languages.
 *
 * Two locales with the same plural categories are safe: whichever compiled the
 * text first, the categories it picks are the ones both languages use. Only a
 * pair whose `Intl.PluralRules` categories differ can be read wrong, which is
 * also why the pair cannot simply be given identical translations.
 */
function findSharedPluralTexts(messages: Record<string, Record<string, string>>): string[] {
	const findings: string[] = [];
	const keys = new Set(Object.values(messages).flatMap((values) => Object.keys(values)));
	for (const key of keys) {
		const byText = new Map<string, string[]>();
		for (const [localeName, values] of Object.entries(messages)) {
			const value = values[key];
			if (value === undefined || !pluralArguments(value).size) continue;
			byText.set(value, [...(byText.get(value) ?? []), localeName]);
		}
		for (const [text, localeNames] of byText) {
			for (const [index, first] of localeNames.entries()) {
				for (const second of localeNames.slice(index + 1)) {
					const firstCategories = pluralCategories(first);
					const secondCategories = pluralCategories(second);
					if (firstCategories.join() === secondCategories.join()) continue;
					findings.push(
						`${key}: ${first} and ${second} carry the identical plural text ${text}, so one compiled ` +
							`formatter serves both, and the locale that renders first declines both. ${first} counts ` +
							`${firstCategories.join('/')}; ${second} counts ${secondCategories.join('/')}. ${SHARED_TEXT_FIX_HINT}`
					);
				}
			}
		}
	}
	return findings;
}

/**
 * Placeholder names whose number a noun has to agree with.
 *
 * Curated on purpose. Reading every placeholder as a count would flag
 * `{source}`, `{title}` and `{value}` sitting next to ordinary words, and the
 * first honest run of such a guard is a list of nonsense long enough that
 * somebody loosens it until it says nothing. These are the names that already
 * carry an ICU plural somewhere in the five catalogues (`count`, `updated`,
 * `star`, `authors`) plus the names a new count message conventionally reaches
 * for (`n`, `num`, `number`, `total`, `shown`). A new placeholder name that
 * counts something has to be added here, which is a two second edit and a
 * visible one.
 */
const COUNT_ARGUMENT_NAMES = ['authors', 'count', 'n', 'num', 'number', 'shown', 'star', 'total', 'updated'];

/**
 * Words that sit between two numbers rather than naming what one of them
 * counts: "Showing {shown} of {total}". They are closed-class words, so
 * treating them as a candidate noun only invents findings. Nothing here is a
 * word a number could count.
 */
const CONNECTIVES = new Set(['of', 'and', 'to', 'in', 'for', 'with', 'von', 'vom', 'zu', 'mit', 'und', 'de', 'del', 'du', 'des', 'con', 'sur', 'et', 'à']);

/** A count placeholder with a word standing where its noun would. */
function countedNounAfter(value: string, name: string): string | null {
	const match = new RegExp(`\\{\\s*${name}\\s*\\}\\s*(\\p{L}+)`, 'u').exec(value);
	if (!match) return null;
	return CONNECTIVES.has(match[1].toLowerCase()) ? null : match[1];
}

/** Whether this message declines the named argument. */
function declinesArgument(value: string, name: string): boolean {
	return new RegExp(`\\{\\s*${name}\\s*,\\s*(?:plural|selectordinal)\\s*,`).test(value);
}

/**
 * Count messages that predate this change and still show a bare or parenthesised
 * noun next to the number, so "1 books" for one. Each needs a translation pass
 * of its own rather than a mechanical fix, so they are named here instead of
 * silently allowed: a new count message that is not on this list has to carry a
 * plural form. The `andXMore` and `timelineMore` entries are listed only because
 * the rule cannot tell "and 5 more", which is right as it stands, from "5 books",
 * which is not. The last two are the same reading problem with a widened name:
 * `progress` has the German verb "wird" where a noun would be, and
 * `updateFailedPartial` is one untranslated English string in all five files.
 */
const COUNT_AGREEMENT_DEBT = new Set([
	'data.import.coverWarningsMore',
	'data.import.mappingMissingFields',
	'dataHygiene.andXMore',
	'import.basketImportSuccess',
	'publicProfile.page.timelineMore',
	'tagEditor.allMatchingSelected',
	'tagEditor.andXMore',
	'tagEditor.changed',
	'tagEditor.confirmAllMatching',
	'tagEditor.confirmTitle',
	'tagEditor.linksAdded',
	'tagEditor.linksRemoved',
	'tagEditor.nSelected',
	'tagEditor.progress',
	'tagEditor.selectAllMatching',
	'tagEditor.updateFailedPartial'
]);

/**
 * The literal rule: a message that puts a counted noun next to a number carries
 * a plural form in every locale whose CLDR data has more than one plural
 * category. A count at the end, as in "Show all issues ({count})", carries no
 * noun and is left alone.
 */
function findUnpluralisedCounts(
	messages: Record<string, Record<string, string>>,
	exempt: ReadonlySet<string> = new Set()
): string[] {
	const findings: string[] = [];
	const keys = new Set(Object.values(messages).flatMap((values) => Object.keys(values)));
	for (const key of keys) {
		if (exempt.has(key)) continue;
		for (const [localeName, values] of Object.entries(messages)) {
			const value = values[key];
			if (value === undefined || !declinesByNumber(localeName)) continue;
			for (const name of COUNT_ARGUMENT_NAMES) {
				const noun = countedNounAfter(value, name);
				if (noun !== null && !declinesArgument(value, name)) {
					findings.push(
						`${localeName}:${key} puts "${noun}" after {${name}} without declining {${name}} = ${value}. ${FIX_HINT}`
					);
				}
			}
		}
	}
	return findings;
}

/** The part of a finding a broken fixture pins, without the fixed remedy text. */
function findingHeads(findings: string[]): string[] {
	return findings.map((finding) => finding.split('. Fix: ')[0]);
}

describe('plural guards', () => {
	const messages = allFlatValues();

	it('no locale carries a plural suffix placeholder', () => {
		expect(findHandRolledPlurals(messages)).toEqual([]);
	});

	it('every locale declines the counts another locale declines', () => {
		expect(findUndeclinedCounts(messages)).toEqual([]);
	});

	it('no two locales with different plural categories share one plural text', () => {
		expect(findSharedPluralTexts(messages)).toEqual([]);
	});

	it('every count message pluralises, apart from the named translation debt', () => {
		expect(findUnpluralisedCounts(messages, COUNT_AGREEMENT_DEBT)).toEqual([]);
	});

	// Every guard names the two ways out, so the remedy text is pinned once
	// rather than assumed.
	const remedy = /Fix: .*COUNT_AGREEMENT_DEBT/;

	// The fixtures are the shapes this codebase actually shipped, so a guard
	// that stopped working would fail here rather than in a locale file.
	it('the suffix guard fails on a hand-rolled plural', () => {
		const broken = {
			en: { 'import.resultCount': '{source} - {count} result{suffix}' },
			de: { 'import.resultCount': '{source} - {count} Ergebnis{suffix}' }
		};
		const findings = findHandRolledPlurals(broken);
		expect(findingHeads(findings)).toEqual([
			'en:import.resultCount = {source} - {count} result{suffix}',
			'de:import.resultCount = {source} - {count} Ergebnis{suffix}'
		]);
		expect(findings.every((finding) => remedy.test(finding))).toBe(true);
	});

	it('the declension guard fails on a locale that dropped the noun', () => {
		const broken = {
			en: { 'book.metadataExhaustedCount': '{count, plural, one {# edition} other {# editions}} with nothing new' },
			de: { 'book.metadataExhaustedCount': '{count} ohne neue Inhalte' },
			zh: { 'book.metadataExhaustedCount': '{count} 个版本没有新内容' }
		};
		const findings = findUndeclinedCounts(broken);
		expect(findingHeads(findings)).toEqual([
			'de:book.metadataExhaustedCount never declines {count} = {count} ohne neue Inhalte'
		]);
		expect(findings.every((finding) => remedy.test(finding))).toBe(true);
	});

	// Chinese alone would prove nothing: with no other locale in the fixture the
	// helper finds no declined argument and returns before it ever reaches the
	// exemption. English declining the same key is what makes this test about
	// Chinese, and deleting the exemption turns it red.
	it('the declension guard exempts a language with one plural category', () => {
		const singleCategory = {
			en: { 'book.pagesCount': '{count, plural, one {# page} other {# pages}}' },
			zh: { 'book.pagesCount': '{count} 页' }
		};
		expect(findUndeclinedCounts(singleCategory)).toEqual([]);
	});

	it('the shared text guard fails on two locales that would share one formatter', () => {
		// The pair this catalogue actually shipped for a while: the English and
		// French page count were spelled identically, and French has a `many`
		// category English does not.
		const broken = {
			en: { 'book.pagesCount': '{count, plural, one {# page} other {# pages}}' },
			fr: { 'book.pagesCount': '{count, plural, one {# page} other {# pages}}' }
		};
		const findings = findSharedPluralTexts(broken);
		expect(findings).toHaveLength(1);
		expect(findings[0]).toContain('book.pagesCount: en and fr carry the identical plural text');
		expect(findings[0]).toContain('en counts one/other; fr counts one/many/other');
		expect(remedy.test(findings[0])).toBe(true);
	});

	it('the shared text guard leaves two locales with the same categories alone', () => {
		// English and German count the same categories here, so one compiled
		// formatter for identical text cannot read a count wrong.
		const sameCategories = {
			en: { 'book.reviewCount': '{count, plural, one {# review} other {# reviews}}' },
			de: { 'book.reviewCount': '{count, plural, one {# review} other {# reviews}}' }
		};
		expect(findSharedPluralTexts(sameCategories)).toEqual([]);
	});

	it('the plural guard fails on a count message without a plural form', () => {
		const broken = {
			en: { 'import.newCount': '{count} editions added' },
			de: { 'import.newCount': '{count} Ausgaben hinzugefügt' },
			zh: { 'import.newCount': '{count} 个版本已添加' }
		};
		const findings = findUnpluralisedCounts(broken);
		expect(findingHeads(findings)).toEqual([
			'en:import.newCount puts "editions" after {count} without declining {count} = {count} editions added',
			'de:import.newCount puts "Ausgaben" after {count} without declining {count} = {count} Ausgaben hinzugefügt'
		]);
		expect(findings.every((finding) => remedy.test(finding))).toBe(true);
	});

	// The same shape under a placeholder nobody named `count`, which is how the
	// old name-only rule let a counted noun through untouched.
	it('the plural guard fails on a counted noun under another placeholder name', () => {
		const broken = {
			en: { 'import.shelfCount': '{n} shelves moved' },
			de: { 'import.shelfCount': '{n} Regale verschoben' },
			zh: { 'import.shelfCount': '{n} 个书架已移动' }
		};
		const findings = findUnpluralisedCounts(broken);
		expect(findingHeads(findings)).toEqual([
			'en:import.shelfCount puts "shelves" after {n} without declining {n} = {n} shelves moved',
			'de:import.shelfCount puts "Regale" after {n} without declining {n} = {n} Regale verschoben'
		]);
		expect(findings.every((finding) => remedy.test(finding))).toBe(true);
	});

	// The other half of the name set working: a declined argument is not a
	// finding, and a connective is not a noun.
	it('the plural guard accepts a declined argument and a connective', () => {
		const fine = {
			en: { 'dataHygiene.showingCount': 'Showing {shown} of {total, plural, one {# book} other {# books}}' },
			de: { 'dataHygiene.showingCount': '{shown} von {total, plural, one {# Buch} other {# Büchern}} angezeigt' }
		};
		expect(findUnpluralisedCounts(fine)).toEqual([]);
	});
});
