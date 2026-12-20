import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';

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

describe('locale files', () => {
	const locales = readdirSync(LOCALE_DIR)
		.filter((name) => name.endsWith('.json'))
		.map((name) => name.replace(/\.json$/, ''));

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
