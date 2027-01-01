import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ACQUISITION_STATUS_VALUES, MEDIUM_VALUES } from './types';

// Static guard pinning the frontend's runtime enum value lists to the
// backend's SQLModel enums. Both lists feed validation (the add-book
// defaults store, batch medium updates), and a frontend value the backend
// cannot read back, or a backend value the frontend forgets to offer, is a
// silent drift no behavioural test in the frontend suite can see.
//
// The parser accepts the exact shape backend/app/models.py uses today: a
// `class <Name>(str, Enum):` block whose members are one-line string
// literal assignments at four-space indent. It would MISS members written
// any other way: aliased members (`a = b`, no literal), values built from
// constants or f-strings, functional Enum(...) syntax, or a re-indented
// class body. It deliberately ignores `_missing_`, which only widens what
// the API accepts, never what the enum stores. If the parser finds no
// members for a class (a rewrite changed the shape), the guard fails
// instead of vacuously passing.

// Vitest runs with frontend/ as its working directory (see vite.config.ts),
// same assumption error-comparison.guard.test.ts makes; a wrong cwd throws
// in readFileSync and the guard errors loudly instead of scanning nothing.
const MODELS_PATH = join(process.cwd(), '..', 'backend', 'app', 'models.py');

function enumValues(source: string, className: string): string[] {
	const lines = source.split('\n');
	const header = new RegExp(`^class ${className}\\(.*Enum.*\\):`);
	const headerIndex = lines.findIndex((line) => header.test(line));
	if (headerIndex === -1) {
		throw new Error(`enum-parity guard: class ${className} not found in backend/app/models.py`);
	}
	const values: string[] = [];
	for (const line of lines.slice(headerIndex + 1)) {
		if (line.trim() === '' || line.trim().startsWith('#')) continue;
		// Any non-indented line ends the class body (next top-level def or class).
		if (!/^[ \t]/.test(line)) break;
		const member = /^\s+\w+\s*=\s*"([^"]+)"\s*$/.exec(line);
		if (member) values.push(member[1]);
	}
	if (values.length === 0) {
		throw new Error(
			`enum-parity guard: parsed zero members for ${className}; ` +
				'the parser no longer matches the enum shape in backend/app/models.py'
		);
	}
	return values;
}

function firstDiff(expected: readonly string[], actual: readonly string[]): string {
	const missing = expected.filter((value) => !actual.includes(value));
	const extra = actual.filter((value) => !expected.includes(value));
	return `frontend has [${expected.join(', ')}], backend has [${actual.join(', ')}]` +
		(missing.length ? `; missing in backend: [${missing.join(', ')}]` : '') +
		(extra.length ? `; missing in frontend: [${extra.join(', ')}]` : '');
}

describe('frontend enum value lists match the backend enums', () => {
	const models = readFileSync(MODELS_PATH, 'utf8');

	it('ACQUISITION_STATUS_VALUES matches backend AcquisitionStatus', () => {
		const backend = enumValues(models, 'AcquisitionStatus');
		expect(
			[...ACQUISITION_STATUS_VALUES].sort(),
			`AcquisitionStatus drifted: ${firstDiff(ACQUISITION_STATUS_VALUES, backend)}`
		).toEqual([...backend].sort());
	});

	it('MEDIUM_VALUES matches backend Medium', () => {
		const backend = enumValues(models, 'Medium');
		expect(
			[...MEDIUM_VALUES].sort(),
			`Medium drifted: ${firstDiff(MEDIUM_VALUES, backend)}`
		).toEqual([...backend].sort());
	});
});
