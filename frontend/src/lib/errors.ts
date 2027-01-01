// Maintenance contract: the two tables below match the backend's error
// sentences as plain text. When the backend rewords a message or adds a new
// one that the UI should translate, add or fix the entry here and pin the
// exact sentence in frontend/src/lib/errors.test.ts. A miss fails open: the
// user sees the raw server text instead of a translation, nothing breaks.
const BACKEND_ERROR_MAP: Record<string, string> = {
	'Email already registered': 'error.emailAlreadyRegistered',
	'User not found': 'error.userNotFound',
	'Cannot change your own admin role': 'error.cannotChangeOwnRole',
	'This ISBN is already used by another book.': 'error.isbnAlreadyExists',
	'Date cannot be in the future.': 'error.dateInFuture',
	'Start date cannot be after finish date.': 'error.dateStartedAfterFinished',
	'A finished book must have an end date. Change the status if you want to remove the finish date.': 'error.dateFinishedRequiredForRead',
	'Language must be a 2-letter ISO code (for example: EN, DE, FR).': 'error.invalidLanguageCode',
	'Select at least one dataset to export.': 'error.exportNoDatasets',
	'Unsupported upload content type. Use CSV, JSON, or Excel (.xlsx) files.': 'error.importUnsupportedContentType',
	'A mapping with this name already exists.': 'error.importMappingNameConflict',
	'Import mapping not found.': 'error.importMappingNotFound',
	'Confirmation phrase does not match.': 'error.invalidConfirmationPhrase',
	'Batch update failed due to a database error': 'error.batchUpdateFailed',
	'Medium must be one of: Print, eBook, Audiobook, Comic / Graphic Novel, Magazine / Newspaper.': 'error.invalidMediumValue',
	'published_year must be an integer no greater than 2099': 'error.publishedYearRange',
	'Cannot delete the last administrator account.': 'error.cannotDeleteLastAdmin',
	'You cannot delete your own account here. Use Profile > Danger Zone.': 'error.cannotDeleteOwnAccountHere',
};

const BACKEND_ERROR_REGEX: [RegExp, string, string[]][] = [
	[/^At most (\d+) books can be updated at once$/, 'error.tooManyBooksSelected', ['max']],
	[
		// The import pre-check (app/routers/import_.py) embeds the candidate ISBN
		// and the internal row id; both are dropped in favour of the shared
		// conflict sentence. Matched on the sentence shape, not the HTTP status,
		// because the backend answers 409 for non-ISBN conflicts elsewhere. The
		// ISBN slot is `.+` (not `\S+`) because the endpoint interpolates the
		// submitted string unvalidated, which can contain whitespace.
		/^A book with ISBN .+ already exists \(id=\d+\)\.$/,
		'error.isbnAlreadyExists',
		[]
	]
];

type TranslationValue = string | number | boolean | Date | null | undefined;

export function localizeBackendError(err: unknown): { id: string; values?: Record<string, TranslationValue> } {
	// api.ts assigns the backend `detail` verbatim, and FastAPI returns
	// array-shaped details for Pydantic validation errors, so Error.message is
	// not necessarily a string here. Anything non-string is unknowable and
	// falls through to the caller's fallback.
	if (err instanceof Error && typeof err.message === 'string') {
		if (err.message.startsWith('error.')) {
			return { id: err.message };
		}
		const exactKey = BACKEND_ERROR_MAP[err.message];
		if (exactKey) {
			return { id: exactKey };
		}
		for (const [pattern, key, names] of BACKEND_ERROR_REGEX) {
			const match = err.message.match(pattern);
			if (match) {
				if (names.length === 0) {
					return { id: key };
				}
				const values: Record<string, TranslationValue> = {};
				for (let i = 0; i < names.length; i++) {
					values[names[i]] = match[i + 1];
				}
				return { id: key, values };
			}
		}
		return { id: err.message };
	}
	return { id: 'Unknown error' };
}

export function localizeError(err: unknown, translate: (key: string, options?: any) => string, fallback: string): string {
	const { id, values } = localizeBackendError(err);
	if (id.startsWith('error.')) {
		return translate(id, values ? { values } : undefined);
	}
	if (id !== 'Unknown error') {
		return id;
	}
	return fallback;
}

export function shouldShowActionToast(message: string): boolean {
	return message !== 'Missing API key' && message !== 'Not authenticated';
}
