import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import ImportSearch from './ImportSearch.svelte';
import { api } from '#lib/api.js';
import type { BookImportCandidate, SearchStage } from '#lib/types.js';

// Error-localisation coverage for the import path in German. The suite-wide
// i18n mock in src/lib/test/setup.ts is English-only, and the plain backend
// conflict sentence is byte-identical to the English catalogue string, so an
// English-only test of that shape passes by coincidence. This file follows the
// switchable English/German mock pattern of src/routes/data-hygiene/page.test.ts
// and asserts on the rich import conflict sentence, which is not identical to
// any catalogue string in any locale.

const mockSearchStream = vi.fn();
const mockImportBook = vi.fn();
const mockToastsAdd = vi.fn();

vi.mock('#lib/api.js', () => ({
	api: {
		import: {
			searchStream: (...args: unknown[]) => mockSearchStream(...args),
			importBook: (...args: unknown[]) => mockImportBook(...args)
		},
		books: {
			list: vi.fn(async () => ({ books: [], total: 0 }))
		}
	}
}));

vi.mock('#lib/toasts.js', () => ({
	toasts: {
		add: (...args: unknown[]) => mockToastsAdd(...args),
		remove: vi.fn(),
		subscribe: vi.fn()
	}
}));

let activeLocale: 'en' | 'de' = 'en';

function useLocale(locale: 'en' | 'de') {
	activeLocale = locale;
}

vi.mock('#lib/i18n/index.js', async () => {
	const { readable } = await import('svelte/store');
	const messages: Record<'en' | 'de', Record<string, unknown>> = {
		en: (await import('#lib/i18n/locales/en.json')).default as Record<string, unknown>,
		de: (await import('#lib/i18n/locales/de.json')).default as Record<string, unknown>
	};

	function translate(key: string, options?: { values?: Record<string, unknown> }): string {
		let value: unknown = messages[activeLocale];
		for (const part of key.split('.')) {
			value = (value as Record<string, unknown>)?.[part];
		}
		let result = typeof value === 'string' ? value : key;
		if (options?.values) {
			for (const [k, v] of Object.entries(options.values)) {
				result = result.replace(new RegExp(`{${k}}`, 'g'), String(v));
			}
		}
		return result;
	}

	return {
		_: readable(translate),
		// Not `activeLocale`: the factory is hoisted above its declaration, so it
		// may only read that variable from inside `translate`, at render time.
		locale: readable('en'),
		setupI18n: () => Promise.resolve(),
		setLocale: () => {},
		getConfiguredDefaultLocale: () => 'en',
		SUPPORTED_LOCALES: ['en', 'de'] as const
	};
});

function candidate(id: number, title: string): BookImportCandidate {
	return {
		title,
		subtitle: null,
		author: 'Frank Herbert',
		authors: ['Frank Herbert'],
		isbn: `978000000000${id}`,
		cover_url: null,
		publisher: null,
		published_year: null,
		page_count: null,
		language: null,
		tags: null,
		blurb: null,
		source: 'open_library'
	};
}

function stageComplete(results: BookImportCandidate[]): SearchStage {
	return { stage: 'complete', results };
}

function makeStreamFinishing(results: BookImportCandidate[]) {
	return async function* () {
		yield stageComplete(results);
	};
}

async function typeQueryAndSearch() {
	const input = screen.getByPlaceholderText(/Search by title or author|Nach Titel oder Autor/);
	await fireEvent.input(input, { target: { value: 'Dune' } });
	await fireEvent.click(
		screen.getByRole('button', { name: /^(Search|Suchen)$/ })
	);
}

async function importFailsWith(err: Error) {
	mockSearchStream.mockImplementation(makeStreamFinishing([candidate(1, 'Dune')]));
	mockImportBook.mockRejectedValue(err);
	render(ImportSearch, { props: { basket: [], acquisitionStatus: 'owned' } });
	await typeQueryAndSearch();
	// The direct-import button carries $_('app.add'): "Add" in English,
	// "Hinzufügen" in German.
	const add = await screen.findByRole('button', { name: /^(Add|Hinzufügen)$/ });
	await fireEvent.click(add);
}

// The exact sentence produced by the import pre-check in
// backend/app/routers/import_.py:119-128 for a known ISBN.
const RICH_CONFLICT = 'A book with ISBN 9780441013593 already exists (id=42).';

describe('ImportSearch import conflict error localisation', () => {
	beforeEach(() => {
		useLocale('en');
		mockToastsAdd.mockClear();
		vi.mocked(api.books.list).mockResolvedValue({ books: [], total: 0 });
	});

	afterEach(() => {
		cleanup();
	});

	it('localizes the rich import conflict to the shared sentence in English', async () => {
		await importFailsWith(new Error(RICH_CONFLICT));
		await waitFor(() => {
			expect(mockToastsAdd).toHaveBeenCalledWith(
				'This ISBN is already used by another book.',
				'error'
			);
		});
	});

	it('localizes the rich import conflict to the German sentence in German', async () => {
		useLocale('de');
		await importFailsWith(new Error(RICH_CONFLICT));
		await waitFor(() => {
			expect(mockToastsAdd).toHaveBeenCalledWith(
				'Diese ISBN wird bereits von einem anderen Buch verwendet.',
				'error'
			);
		});
	});
});
