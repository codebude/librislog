export type ReadingStatus = 'want_to_read' | 'currently_reading' | 'read' | 'did_not_finish';
export const ACQUISITION_STATUS_VALUES = [
	'owned',
	'borrowed',
	'digital_access',
	'to_acquire',
	'not_owned_anymore'
] as const;
export type AcquisitionStatus = (typeof ACQUISITION_STATUS_VALUES)[number];
// Values are the display strings the API and the selects use verbatim.
export const MEDIUM_VALUES = [
	'Print',
	'eBook',
	'Audiobook',
	'Comic / Graphic Novel',
	'Magazine / Newspaper'
] as const;
export type Medium = (typeof MEDIUM_VALUES)[number];

export interface Book {
	id: number;
	title: string;
	subtitle: string | null;
	author: string | null;
	authors: string[];
	isbn: string | null;
	cover_url: string | null;
	publisher: string | null;
	published_year: number | null;
	series: string | null;
	volume_number: number | null;
	page_count: number | null;
	language: string | null;
	tags: string | null;
	notes: string | null;
	blurb: string | null;
	rating: number | null; // 1.0-5.0 in 0.1 steps
	reading_status: ReadingStatus;
	acquisition_status: AcquisitionStatus;
	medium: Medium | null;
	date_added: string; // ISO datetime
	date_started: string | null;
	date_finished: string | null;
	read_count?: number;
	session_count?: number;
}

export interface BookListResponse {
	books: Book[];
	total: number;
}

export interface BookImportCandidate {
	title: string;
	subtitle: string | null;
	/**
	 * Series name the source reports, when it reports one: Open Library answers
	 * `series_name` and Hardcover `book_series` (7.1 and 7.2). Optional because
	 * most docs carry neither, and a candidate that carries nothing offers
	 * nothing, which the metadata panel reads as "no row".
	 */
	series?: string | null;
	/** Position in a series, from `series_position` or a `book_series` position. */
	volume_number?: number | null;
	author: string | null;
	authors: string[] | null;
	isbn: string | null;
	cover_url: string | null;
	publisher: string | null;
	published_year: number | null;
	page_count: number | null;
	language: string | null;
	tags: string | null;
	blurb: string | null;
	source: string;
}

export interface BookImportCandidateGroup {
	key: string;
	title: string;
	authors: string[] | null;
	coverUrl: string | null;
	variants: BookImportCandidate[];
}

/**
 * Fields the book drawer copies from a chosen import candidate into its form.
 *
 * A key is present only when the user ticked that field, so applying metadata
 * can never blank a field the candidate happens to lack. `cover_url` holds the
 * already imported local cover URL, never the external candidate URL.
 * `authors` replaces the whole author list of the book.
 */
export interface BookMetadataPatch {
	title?: string;
	subtitle?: string;
	authors?: string[];
	publisher?: string;
	published_year?: number;
	series?: string;
	volume_number?: number;
	page_count?: number;
	language?: string;
	blurb?: string;
	cover_url?: string;
}

export interface BasketItem {
	id: string;
	candidate: BookImportCandidate;
	readingStatus: ReadingStatus;
	acquisitionStatus: AcquisitionStatus;
	medium: Medium | null;
	/**
	 * Advisory duplicate flag stamped when the item was added to the basket
	 * (issue #154). Optional so items created without it show no badge.
	 */
	possiblyAlreadyImported?: boolean;
}

export interface CoverCandidate {
	source: 'abebooks' | 'openlibrary' | 'amazon' | 'hardcover' | 'thalia';
	url: string;
	available: boolean;
	width: number | null;
	height: number | null;
	filesize: number | null;
	content_type: string | null;
}

export interface CoverCandidateList {
	candidates: CoverCandidate[];
	query_isbn: string;
}

export interface TagCloudEntry {
	tag: string;
	count: number;
}

export type ImportSearchMode = 'auto' | 'google_only';

export type SortField = 'title' | 'date_added' | 'date_started' | 'date_finished' | 'rating' | 'series';
export type SortOrder = 'asc' | 'desc';

export interface StatusTransitionRequest {
	new_status: ReadingStatus;
	force_date_started?: string | null;
	force_date_finished?: string | null;
	skip_auto_date_started?: boolean;
	clear_date_started?: boolean;
	clear_date_finished?: boolean;
}

export interface DateConflict {
	field: 'date_started' | 'date_finished' | 'started_after_finished';
	existing_date: string;
	suggested_date: string;
}

export interface StatusTransitionResponse {
	book: Book;
	date_conflict: DateConflict | null;
}

export interface LibraryStats {
	total_books: number;
	books_read: number;
	books_reading: number;
	books_want_to_read: number;
	books_did_not_finish: number;
}

export interface DashboardQuote {
	quote: string;
	author: string | null;
}

export interface LanguageDistribution {
	language: string | null;
	count: number;
}

export interface StatusDistribution {
	want_to_read: number;
	currently_reading: number;
	read: number;
	did_not_finish: number;
}

export interface AcquisitionStatusDistribution {
	owned: number;
	borrowed: number;
	digital_access: number;
	to_acquire: number;
	not_owned_anymore: number;
}

export interface MediumDistribution {
	medium: Medium | null;
	count: number;
}

export interface PageBuckets {
	pages_to_read: number;
	pages_read: number;
	pages_wasted: number;
}

export interface MonthlyPages {
	month: string;
	pages: number;
}

export interface MonthlyBooks {
	month: string;
	count: number;
}

export interface YearlyBooks {
	year: number;
	count: number;
}

export interface TopAuthor {
	author: string;
	book_count: number;
	covers: TopAuthorCover[];
}

export interface TopAuthorCover {
	book_id: number;
	title: string;
	reading_status: ReadingStatus;
	cover_url: string;
}

export interface TopRatedBook {
	book_id: number;
	title: string;
	author: string | null;
	authors: string[];
	rating: number;
	reading_status: ReadingStatus;
	cover_url: string | null;
}

export interface StatisticsResponse {
	total_books: number;
	total_authors: number;
	avg_books_per_month: number | null;
	busiest_month: string | null;
	busiest_month_count: number | null;
	avg_page_count: number | null;
	most_popular_language: string | null;
	most_popular_language_count: number | null;
	language_distribution: LanguageDistribution[];
	status_distribution: StatusDistribution;
	acquisition_status_distribution: AcquisitionStatusDistribution;
	medium_distribution: MediumDistribution[];
	page_buckets: PageBuckets;
	pages_read_per_month: MonthlyPages[];
	books_finished_per_month: MonthlyBooks[];
	books_finished_per_year: YearlyBooks[];
	top_authors: TopAuthor[];
	books_with_rating: number;
	books_without_rating: number;
	average_rating: number | null;
	top_rated_books: TopRatedBook[];
	worst_rated_books: TopRatedBook[];
	total_reads?: number;
	reread_books?: number;
}

export type StatisticsRange = 'alltime' | 'this_year' | 'last_year' | '3years' | 'custom';

export type UserRole = 'admin' | 'user';

export type AvatarSource = 'animal' | 'oidc' | 'upload';

export interface AvatarOptions {
	source: AvatarSource;
	avatar_url: string | null;
	has_uploaded_avatar: boolean;
	has_oidc_avatar: boolean;
	oidc_linked: boolean;
}

export interface User {
	id: number;
	firstname: string;
	lastname: string;
	email: string;
	role: UserRole;
	created_at: string;
	avatar_url: string | null;
	/** Admin list only: the account has a usable local password. */
	has_local_password?: boolean;
	/** Admin list only: the account owns a single sign-on link. */
	has_oidc_linked?: boolean;
}

export interface UserCreateResponse {
	user: User;
}

export interface UserAdminUpdate {
	firstname?: string;
	lastname?: string;
	email?: string;
	role?: UserRole;
	password?: string;
}

export interface UserSettings {
	user_id: number;
	language: string;
	timezone: string;
	timezone_configured: boolean;
	theme: string;
	custom_theme: string | null;
	goal_pages_per_day_enabled: boolean;
	goal_pages_per_day: number;
	goal_pages_per_month_enabled: boolean;
	goal_pages_per_month: number;
	goal_books_per_month_enabled: boolean;
	goal_books_per_month: number;
	goal_books_per_year_enabled: boolean;
	goal_books_per_year: number;
	gamification_enabled: boolean;
	auto_set_date_started: boolean;
	auto_set_date_finished: boolean;
	date_input_auto_advance: boolean;
	statistics_range: StatisticsRange;
	statistics_custom_from: string | null;
	statistics_custom_to: string | null;
}

export type GoalType = 'pages_per_day' | 'pages_per_month' | 'books_per_month' | 'books_per_year';

export interface GoalProgress {
	type: GoalType;
	target: number;
	current: number;
	reached: boolean;
}

export interface GamificationResponse {
	enabled: boolean;
	current_streak: number;
	longest_streak: number;
	longest_streak_start: string | null;
	longest_streak_end: string | null;
	goals: GoalProgress[];
}

export interface ApiKeyMeta {
	id: number;
	key_prefix: string;
	description: string | null;
	created_at: string;
	last_used_at: string | null;
}

export interface EmbedTokenMeta {
	id: number;
	name: string;
	token_prefix: string;
	scopes: string;
	allowed_origins: string | null;
	expires_at: string | null;
	last_used_at: string | null;
	created_at: string;
}

export interface EmbedTokenCreateResponse {
	token: string;
	embed_token: EmbedTokenMeta;
}

export interface DataResetResponse {
	message: string;
	deleted: {
		books: number;
		tags: number;
		authors: number;
		progress_entries: number;
	};
}

export interface OidcConfig {
	enabled: boolean;
	provider_id: string | null;
	provider_name: string | null;
	auto_redirect: boolean;
}

export interface AppConfig {
	embed_enabled: boolean;
	dashboard_quote_enabled: boolean;
	thalia_cover_search_enabled: boolean;
	password_login_enabled: boolean;
	trusted_proxy_auth_enabled: boolean;
	avatar_max_upload_mb: number;
	avatar_max_dimension: number;
}

export interface OidcLinkStatus {
	linked: boolean;
	provider_name: string | null;
	oidc_email: string | null;
	oidc_name: string | null;
	/** False when unlinking would leave the account with no way to sign in. */
	can_unlink?: boolean;
	/** Why the unlink is blocked: 'password_login_disabled' or 'no_local_password'. */
	unlink_blocked_reason?: string | null;
}

export interface DailyPages {
	date: string;
	pages: number;
}

export interface DailyPagesResponse {
	data: DailyPages[];
	total_days: number;
	days_with_activity: number;
	total_pages: number;
}

export interface ReadingProgressEntry {
	id: number;
	book_id: number;
	page: number;
	session_id?: number | null;
	created_at: string;
	updated_at: string;
}

export interface BookProgress {
	book_id: number;
	current_page: number;
}

export interface ReadingSession {
	id: number;
	book_id: number;
	status: ReadingStatus;
	date_started: string | null;
	date_finished: string | null;
	is_current: boolean;
	read_number: number | null;
	is_reread: boolean;
	progress_count: number;
	last_page: number | null;
	max_page: number | null;
	created_at: string;
	updated_at: string;
}

export interface ReadingSessionInput {
	status: ReadingStatus;
	date_started?: string | null;
	date_finished?: string | null;
}

/** A stored markdown review of a book (at most one per book). */
export interface BookReview {
	id: number;
	book_id: number;
	title: string | null;
	body: string;
	quote: string | null;
	contains_spoiler: boolean;
	created_at: string;
	updated_at: string;
}

/** Request body that creates or replaces a book review. */
export interface BookReviewWrite {
	title?: string | null;
	body: string;
	quote?: string | null;
	contains_spoiler?: boolean;
}

export interface SessionMutationResponse {
	session: ReadingSession;
	book: Book;
}

export interface TimelineSessionEntry {
	session_id: number;
	book_id: number;
	title: string;
	author: string | null;
	authors: string[];
	cover_url: string | null;
	rating: number | null;
	page_count: number | null;
	date_finished: string | null;
	read_number: number | null;
	is_reread: boolean;
}

export interface TimelineSessionListResponse {
	entries: TimelineSessionEntry[];
	total: number;
}

/** Search sources the backend can report progress for. */
export type ImportSource =
	| 'open_library'
	| 'bnf'
	| 'inventaire'
	| 'library_of_congress'
	| 'dnb'
	| 'hardcover'
	| 'google_books';

export type ImportSourceErrorReason =
	| 'backend_error'
	| 'rate_limited'
	| 'unreachable'
	| 'unexpected_response';

export type ImportSourceStage =
	| { stage: ImportSource; status: 'searching' }
	| { stage: ImportSource; status: 'done'; count: number }
	| { stage: ImportSource; status: 'skipped'; reason: string }
	| { stage: ImportSource; status: 'error'; reason: ImportSourceErrorReason };

export type SearchStage =
	| ImportSourceStage
	| { stage: 'complete'; results: BookImportCandidate[] }
	| { stage: 'error'; message: string };

export type DataExportDataset = 'books' | 'progress' | 'tags' | 'covers' | 'sessions';
export type DataExportFormat = 'csv' | 'json';

export interface DataImportParseResponse {
	file_id: string;
	format: 'csv' | 'json' | 'xlsx';
	source_fields: string[];
	sample_rows: Record<string, unknown>[];
	row_count: number;
	sheet?: string | null;
}

export interface DataImportMappingListItem {
	id: number;
	name: string;
	created_at: string;
	updated_at: string;
	is_predefined: boolean;
}

export interface DataImportMappingRead {
	id: number;
	name: string;
	source_fields: string[];
	mapping: Record<string, ImportFieldConfig>;
	created_at: string;
	updated_at: string;
	is_predefined: boolean;
}

export interface ImportFieldConfig {
	source: string;
	transform: string | null;
}

export interface DataImportPreviewRow {
	row_number: number;
	source: Record<string, unknown>;
	transformed: Record<string, unknown>;
	errors: string[];
	warnings?: string[];
}

export interface DataImportPreviewResponse {
	preview_rows: DataImportPreviewRow[];
	row_count: number;
	errors: string[];
}

export interface DataImportValidateResponse {
	valid: boolean;
	row_count: number;
	warnings: string[];
	errors: string[];
}

export type HygieneAttribute =
	| 'author'
	| 'isbn'
	| 'publisher'
	| 'published_year'
	| 'blurb'
	| 'language'
	| 'subtitle'
	| 'page_count'
	| 'cover_url'
	| 'medium';

// Bulk-settable metadata fields (plan 93 D14, D22). This is deliberately a
// second, narrower union next to HygieneAttribute and not a member of it: the
// data hygiene page enumerates HygieneAttribute as "is this missing" filters,
// which a series is not. Keep it aligned with BulkMetadataField in
// backend/app/schemas.py.
export type BulkMetadataField = 'series';

export interface BulkMetadataUpdateRequest {
	book_ids: number[];
	field: BulkMetadataField;
	// `null` clears the field on the server. The bulk UI never sends it, so the
	// type keeps it out of reach: a bulk clear is irreversible across a whole
	// selection (plan 93 8.2).
	value: string;
}

export interface BulkMetadataUpdateResponse {
	updated: number;
	skipped: number;
	skipped_ids: number[];
}

export interface HygieneMissingBook {
	id: number;
	title: string;
	author: string | null;
	authors: string[];
	isbn: string | null;
	publisher: string | null;
	published_year: number | null;
	blurb: string | null;
	language: string | null;
	subtitle: string | null;
	page_count: number;
	cover_url: string | null;
	missing_attributes: HygieneAttribute[];
}

export interface HygieneMissingResponse {
	books: HygieneMissingBook[];
	total: number;
	total_missing_per_attribute: Record<string, number>;
}

export interface HygieneBatchUpdateRequest {
	book_ids: number[];
	field: HygieneAttribute;
	value: string | number | null;
}

export interface HygieneBatchUpdateResponse {
	updated: number;
	skipped: number;
	skipped_ids: number[];
}

export interface TagListEntry {
	name: string;
	count: number;
}

export interface TagListResponse {
	tags: TagListEntry[];
	total: number;
}

export interface TagBatchRequest {
	book_ids: number[];
	add?: string[];
	remove?: string[];
}

export interface TagBatchResponse {
	matched_books: number;
	books_changed: number;
	links_added: number;
	links_removed: number;
	unchanged_books: number;
	created_tags: string[];
	deleted_tags: string[];
}

export interface BookIdListResponse {
	ids: number[];
	total: number;
}

export type PublicProfileAudience = 'public' | 'authenticated';

export type PublicProfileSectionKey =
	| 'username'
	| 'user_info'
	| 'avatar'
	| 'currently_reading'
	| 'last_read'
	| 'reading_timeline'
	| 'full_library'
	| 'reviews'
	| 'statistics';

export type PublicProfileStatisticsKey =
	| 'total_books'
	| 'total_authors'
	| 'avg_books_per_month'
	| 'busiest_month'
	| 'avg_page_count'
	| 'most_popular_language'
	| 'language_distribution'
	| 'status_distribution'
	| 'acquisition_status_distribution'
	| 'medium_distribution'
	| 'page_buckets'
	| 'pages_read_per_month'
	| 'books_finished_per_month'
	| 'books_finished_per_year'
	| 'top_authors'
	| 'books_with_rating'
	| 'books_without_rating'
	| 'average_rating'
	| 'top_rated_books'
	| 'worst_rated_books'
	| 'total_reads';

export interface PublicProfileVisibilityConfig {
	sections: PublicProfileSectionKey[];
	statistics: PublicProfileStatisticsKey[];
}

export interface PublicProfileLink {
	id: number;
	name: string;
	token_prefix: string;
	audience: PublicProfileAudience;
	language: string | null;
	visibility_config: PublicProfileVisibilityConfig;
	expires_at: string | null;
	created_at: string;
}

export interface PublicProfileLinkCreateResponse {
	token: string;
	link: PublicProfileLink;
}

export interface ShareLinkRevealResponse {
	token: string;
}

export interface PublicProfileUserInfo {
	firstname: string;
	lastname: string;
	avatar_url: string | null;
}

export interface PublicProfileBook {
	id: number;
	title: string;
	subtitle: string | null;
	authors: string[];
	cover_url: string | null;
	reading_status: ReadingStatus;
	page_count: number | null;
	language: string | null;
	rating: number | null;
	date_started: string | null;
	date_finished: string | null;
}

export interface PublicProfileReview {
	book_id: number;
	book_title: string;
	book_authors: string[];
	cover_url: string | null;
	rating: number | null;
	title: string | null;
	body: string;
	quote: string | null;
	contains_spoiler: boolean;
	updated_at: string;
}

export interface PublicProfileResponse {
	owner: PublicProfileUserInfo;
	audience: PublicProfileAudience;
	language: string | null;
	expires_at: string | null;
	visibility_config: PublicProfileVisibilityConfig;
	books: PublicProfileBook[];
	reviews: PublicProfileReview[];
	statistics: Record<string, unknown> | null;
}

/**
 * Why a row's cover was skipped, as reported by the backend
 * (`CoverRefusal` in `app/services/cover_storage.py`). The set is small and
 * stable, and each reason only says what the user has to fix: it never carries
 * a redirect target or an address the server learned while fetching.
 */
export type CoverWarningReason =
	| 'unsupported_scheme'
	| 'unencodable_url'
	| 'unsafe_address'
	| 'redirect_refused'
	| 'fetch_failed'
	| 'not_an_image';

/** One skipped cover: the row it came from and the cover value that row held. */
export interface CoverWarning {
	row: number;
	reason: CoverWarningReason;
	/** The cover cell as submitted, never a URL derived from a response. */
	url: string;
}

export type DataImportEvent =
	| { event: 'start'; total_rows: number }
	| { event: 'progress'; processed: number; total: number; percent: number }
	| {
			event: 'complete';
			imported: number;
			failed: number;
			failures: Array<{ row: number; error: string; data: Record<string, unknown> }>;
			/** Covers skipped across the whole run, including those left off the list. */
			covers_skipped?: number;
			/** The skipped covers this event lists, capped by the backend. */
			cover_warnings?: CoverWarning[];
			/** How many skipped covers the capped list leaves out. */
			cover_warnings_omitted?: number;
	  }
	| { event: 'error'; message: string };
