import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// Static guard against the anti-pattern that hid issue #154's dead error
// mapping for its whole life: production code comparing a server error's
// message against an `error.*` translation-key literal. The frontend's api.ts
// copies the backend `detail` verbatim into Error.message, so such a
// comparison can never fire, the branch is dead, and the suite stayed green
// because its mocks carried the same fictional shape.
//
// Two patterns are flagged in any production source under src/lib:
//   1. (message|detail) === / !== / ==  a string literal starting 'error.',
//      in either operand order. This is the exact dead-branch shape.
//   2. (message|detail).startsWith( / .includes(  an 'error.' literal: the
//      same idea via prefix matching, only legitimate for keys the frontend
//      synthesizes itself (see the allowlist).
// Line comments are stripped before matching so an explanatory comment that
// quotes the anti-pattern cannot fail the guard.

// Vitest is configured in frontend/ and always runs with that directory as
// its working directory (see vite.config.ts), so the production sources
// resolve from there. A wrong cwd throws in readdirSync below: the guard
// errors loudly instead of silently scanning nothing.
const LIB_DIR = join(process.cwd(), 'src', 'lib');

// src/lib/errors.ts IS the mapping layer: its table maps backend sentences to
// error.* keys and localizeBackendError passes already-keyed (client-synthesized)
// messages through with startsWith('error.'). Flagging it would be flagging the
// cure.
// src/lib/components/DataImport.svelte matches keys like 'error.fileTooLarge'
// that src/lib/api.ts itself throws for client-side import failures, so those
// two startsWith sites are live code, not a dead server-message comparison;
// migrating them is a recorded follow-up, not this round's work.
const ALLOWED_STARTS_WITH = new Set(['errors.ts', join('components', 'DataImport.svelte')]);

function productionSources(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) {
			out.push(...productionSources(full));
		} else if (
			(entry.endsWith('.ts') || entry.endsWith('.svelte')) &&
			!entry.endsWith('.test.ts')
		) {
			out.push(full);
		}
	}
	return out;
}

const EQUALITY =
	/(?:message|detail)\s*(?:===|!==|==)\s*['"`]error\.|['"`]error\.[^'"`\n]*['"`]\s*(?:===|!==|==)/;
const PREFIX = /(?:message|detail)\s*\.(?:startsWith|includes)\(\s*['"`]error\./;

describe('no production code compares error messages to error.* keys', () => {
	const offenders: string[] = [];
	for (const file of productionSources(LIB_DIR)) {
		const rel = relative(LIB_DIR, file);
		const lines = readFileSync(file, 'utf8').split('\n');
		lines.forEach((raw, i) => {
			const line = raw.split('//')[0];
			if (EQUALITY.test(line)) {
				offenders.push(`${rel}:${i + 1} equality comparison: ${raw.trim()}`);
			}
			if (PREFIX.test(line) && !ALLOWED_STARTS_WITH.has(rel)) {
				offenders.push(`${rel}:${i + 1} prefix comparison: ${raw.trim()}`);
			}
		});
	}

	it('finds no message/detail equality comparison against an error.* literal', () => {
		expect(offenders).toEqual([]);
	});
});
