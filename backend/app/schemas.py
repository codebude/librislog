"""Pydantic / SQLModel request and response schemas for the API."""

from typing import Optional, Any
from datetime import date, datetime
from enum import Enum
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, field_validator, model_validator
import pydantic
from sqlmodel import Field, SQLModel
from sqlmodel._compat import SQLModelConfig

from app.models import AcquisitionStatus, AvatarSource, Medium, ReadingStatus, PublicProfileAudience, SERIES_MAX_LENGTH, UserRole, normalize_rating


class ReadingProgressCreate(SQLModel):
    """Request body to create a reading progress entry."""
    page: int = Field(ge=0)
    session_id: Optional[int] = None


class ReadingProgressRead(SQLModel):
    """Response schema for a reading progress entry."""
    id: int
    book_id: int
    page: int
    session_id: Optional[int] = None
    created_at: datetime
    updated_at: datetime


class ReadingSessionCreate(SQLModel):
    """Request body to create a reading session (manual past read or re-read)."""
    status: ReadingStatus
    date_started: Optional[datetime] = None
    date_finished: Optional[datetime] = None


class ReadingSessionUpdate(SQLModel):
    """Request body to update a reading session's dates or status."""
    status: Optional[ReadingStatus] = None
    date_started: Optional[datetime] = None
    date_finished: Optional[datetime] = None


class ReadingSessionRead(SQLModel):
    """Response schema for a reading session, including the chronological ordinal."""
    id: int
    book_id: int
    status: ReadingStatus
    date_started: Optional[datetime] = None
    date_finished: Optional[datetime] = None
    is_current: bool = False
    read_number: Optional[int] = None
    is_reread: bool = False
    progress_count: int = 0
    last_page: Optional[int] = None
    max_page: Optional[int] = None
    created_at: datetime
    updated_at: datetime


class ReadAgainRequest(SQLModel):
    """Request body to start a re-read of a book."""
    date_started: Optional[datetime] = None


class ReadingProgressUpdate(SQLModel):
    """Request body to update a reading progress entry's date."""
    created_at: datetime


class ReadingProgressLatest(SQLModel):
    """Latest reading progress for a single book."""
    book_id: int
    current_page: int


REVIEW_TITLE_MAX_LENGTH = 200
REVIEW_BODY_MAX_LENGTH = 50_000
REVIEW_QUOTE_MAX_LENGTH = 2_000


class BookReviewWrite(SQLModel):
    """Request body to create or replace the review of a book.

    The body is stored verbatim as markdown (only a whitespace-only body is
    rejected), so the author's formatting survives a round trip. The optional
    title and quote are stripped, and an all-whitespace value becomes ``None``
    instead of an empty string.
    """

    title: Optional[str] = Field(default=None, max_length=REVIEW_TITLE_MAX_LENGTH)
    body: str = Field(max_length=REVIEW_BODY_MAX_LENGTH)
    quote: Optional[str] = Field(default=None, max_length=REVIEW_QUOTE_MAX_LENGTH)
    contains_spoiler: bool = False

    @field_validator("title", "quote")
    @classmethod
    def strip_optional_text(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        stripped = value.strip()
        return stripped or None

    @field_validator("body")
    @classmethod
    def require_non_empty_body(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("A review needs a non-empty body.")
        return value


class BookReviewRead(SQLModel):
    """Response schema for a single book review."""

    id: int
    book_id: int
    title: Optional[str] = None
    body: str
    quote: Optional[str] = None
    contains_spoiler: bool
    created_at: datetime
    updated_at: datetime


class BookCreate(SQLModel):
    """Request body to create a new book."""

    @model_validator(mode="before")
    @classmethod
    def require_author(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        author = data.get("author")
        authors = data.get("authors")
        has_author = bool(
            (isinstance(author, str) and author.strip())
            or (isinstance(authors, list) and any(isinstance(a, str) and a.strip() for a in authors))
        )
        if not has_author:
            raise ValueError(
                "A book must have at least one author: provide either 'author' or 'authors'."
            )
        return data

    title: str
    subtitle: Optional[str] = None
    series: Optional[str] = Field(default=None, max_length=SERIES_MAX_LENGTH)
    volume_number: Optional[int] = Field(default=None, ge=0)
    author: Optional[str] = pydantic.Field(default=None, deprecated=True)
    authors: Optional[list[str]] = None
    isbn: Optional[str] = None
    cover_url: Optional[str] = None
    publisher: Optional[str] = None
    published_year: Optional[int] = None
    page_count: int
    language: Optional[str] = None
    tags: Optional[str] = None
    notes: Optional[str] = None
    blurb: Optional[str] = None
    rating: Optional[float] = Field(default=None, ge=1.0, le=5.0)
    reading_status: ReadingStatus = ReadingStatus.want_to_read
    acquisition_status: AcquisitionStatus = AcquisitionStatus.owned
    medium: Optional[Medium] = None
    date_started: Optional[datetime] = None
    date_finished: Optional[datetime] = None


    @field_validator("series", mode="before")
    @classmethod
    def normalize_series(cls, value: object) -> object:
        if not isinstance(value, str):
            return value
        return value.strip() or None

    @field_validator("rating", mode="before")
    @classmethod
    def reject_bool_rating(cls, value: object) -> object:
        # Reject booleans before Pydantic coerces True -> 1.0 / False -> 0.0.
        if isinstance(value, bool):
            raise ValueError("rating must be a number between 1 and 5")
        return value

    @field_validator("rating")
    @classmethod
    def validate_rating(cls, value: object) -> Optional[float]:
        if value is None:
            return None
        return normalize_rating(value)

    @field_validator("volume_number", mode="before")
    @classmethod
    def reject_bool_volume_number(cls, value: object) -> object:
        # Reject booleans before Pydantic coerces True -> 1 and False -> 0, the
        # same rule the rating above follows and the one an import file hits: a
        # volume number is a place in a series, and no file that means volume 1
        # writes true. data_import.py and the Hardcover reader refuse a boolean
        # outright, so the API must not be the one path that quietly accepts one.
        if isinstance(value, bool):
            raise ValueError("volume_number must be a whole number of zero or higher")
        return value


class BookUpdate(SQLModel):
    """Request body to partially update a book."""
    title: Optional[str] = None
    subtitle: Optional[str] = None
    series: Optional[str] = Field(default=None, max_length=SERIES_MAX_LENGTH)
    volume_number: Optional[int] = Field(default=None, ge=0)
    author: Optional[str] = pydantic.Field(default=None, deprecated=True)
    authors: Optional[list[str]] = None
    isbn: Optional[str] = None
    cover_url: Optional[str] = None
    publisher: Optional[str] = None
    published_year: Optional[int] = None
    page_count: Optional[int] = None
    language: Optional[str] = None
    tags: Optional[str] = None
    notes: Optional[str] = None
    blurb: Optional[str] = None
    rating: Optional[float] = Field(default=None, ge=1.0, le=5.0)
    reading_status: Optional[ReadingStatus] = None
    acquisition_status: Optional[AcquisitionStatus] = None
    medium: Optional[Medium] = None
    date_started: Optional[datetime] = None
    date_finished: Optional[datetime] = None


    @field_validator("series", mode="before")
    @classmethod
    def normalize_series(cls, value: object) -> object:
        if not isinstance(value, str):
            return value
        return value.strip() or None

    @field_validator("rating", mode="before")
    @classmethod
    def reject_bool_rating(cls, value: object) -> object:
        # Reject booleans before Pydantic coerces True -> 1.0 / False -> 0.0.
        if isinstance(value, bool):
            raise ValueError("rating must be a number between 1 and 5")
        return value

    @field_validator("rating")
    @classmethod
    def validate_rating(cls, value: object) -> Optional[float]:
        if value is None:
            return None
        return normalize_rating(value)

    @field_validator("volume_number", mode="before")
    @classmethod
    def reject_bool_volume_number(cls, value: object) -> object:
        # See BookCreate: a boolean is not a volume number, and an update body is
        # the other place a client can send one.
        if isinstance(value, bool):
            raise ValueError("volume_number must be a whole number of zero or higher")
        return value


class BookImportCandidate(SQLModel):
    """A book result from an external API, not yet persisted locally."""
    title: str
    subtitle: Optional[str] = None
    series: Optional[str] = Field(default=None, max_length=SERIES_MAX_LENGTH)
    volume_number: Optional[int] = Field(default=None, ge=0)
    author: Optional[str] = pydantic.Field(default=None, deprecated=True)
    authors: Optional[list[str]] = None
    isbn: Optional[str] = None
    cover_url: Optional[str] = None
    publisher: Optional[str] = None
    published_year: Optional[int] = None
    page_count: Optional[int] = None
    language: Optional[str] = None
    tags: Optional[str] = None
    blurb: Optional[str] = None
    source: str  # "open_library" | "google_books" | "hardcover" | "bnf" | "inventaire" | "library_of_congress" | "dnb"

    @field_validator("series", mode="before")
    @classmethod
    def normalize_series(cls, value: object) -> object:
        # The same rule BookCreate and BookUpdate apply, and it has to run before
        # max_length: a name is stored trimmed everywhere else, so a source or a
        # client that padded one with spaces must not be refused for a padding
        # that would have been removed on the way in, nor stored with it.
        if not isinstance(value, str):
            return value
        return value.strip() or None

    @field_validator("volume_number", mode="before")
    @classmethod
    def reject_bool_volume_number(cls, value: object) -> object:
        # See BookCreate. This is the path that made a boolean reachable at all:
        # POST /api/import takes a candidate as JSON, and without this a body
        # saying "volume_number": true was stored as volume 1.
        if isinstance(value, bool):
            raise ValueError("volume_number must be a whole number of zero or higher")
        return value


class CoverCandidate(SQLModel):
    """A single cover image candidate discovered by the auto-search."""
    source: str
    url: str
    available: bool
    width: Optional[int] = None
    height: Optional[int] = None
    filesize: Optional[int] = None
    content_type: Optional[str] = None


class CoverCandidateList(SQLModel):
    """List of cover candidates returned by the search endpoint."""
    candidates: list[CoverCandidate]
    query_isbn: str


class CoverCandidateImportRequest(SQLModel):
    """Request body to import a cover candidate by URL."""
    url: str


class BookImportRequest(SQLModel):
    """Persists a BookImportCandidate into the local DB."""
    candidate: BookImportCandidate
    reading_status: ReadingStatus = ReadingStatus.want_to_read
    acquisition_status: AcquisitionStatus = AcquisitionStatus.owned
    medium: Optional[Medium] = None


class BookRead(SQLModel):
    """Response schema for a single book."""
    id: int
    title: str
    subtitle: Optional[str]
    series: Optional[str]
    volume_number: Optional[int]
    author: Optional[str] = pydantic.Field(deprecated=True)
    authors: list[str] = []
    isbn: Optional[str]
    cover_url: Optional[str]
    publisher: Optional[str]
    published_year: Optional[int]
    page_count: Optional[int]
    language: Optional[str] = None
    tags: Optional[str] = None
    notes: Optional[str]
    blurb: Optional[str]
    rating: Optional[float]
    reading_status: ReadingStatus
    acquisition_status: AcquisitionStatus
    medium: Optional[Medium] = None
    date_added: datetime
    date_started: Optional[datetime]
    date_finished: Optional[datetime]
    read_count: int = 0
    session_count: int = 0


class SessionMutationResponse(SQLModel):
    """Response after a session mutation, returning the session and its book."""
    session: ReadingSessionRead
    book: BookRead


class TimelineSessionEntry(SQLModel):
    """A single completed reading session enriched with book metadata for the timeline."""
    session_id: int
    book_id: int
    title: str
    author: Optional[str] = None
    authors: list[str] = []
    cover_url: Optional[str] = None
    rating: Optional[float] = None
    page_count: Optional[int] = None
    date_finished: Optional[datetime] = None
    read_number: Optional[int] = None
    is_reread: bool = False


class TimelineSessionListResponse(BaseModel):
    """Paginated completed-reading-session list with a total count."""
    entries: list[TimelineSessionEntry]
    total: int


class BookListResponse(BaseModel):
    """Paginated book list with total count."""
    books: list[BookRead]
    total: int


class BookIdListResponse(BaseModel):
    """List of book IDs matching a filter, with total count."""
    ids: list[int]
    total: int


class TagCloudEntry(SQLModel):
    """A single tag with its usage count."""
    tag: str
    count: int


class TagListEntry(SQLModel):
    """A single tag with its usage count for the tag management views."""
    name: str
    count: int


class TagListResponse(BaseModel):
    """Paginated list of tags with usage counts."""
    tags: list[TagListEntry]
    total: int


class TagBatchRequest(SQLModel):
    """Batch add/remove tags on a set of books."""
    model_config = SQLModelConfig(extra="forbid")

    book_ids: list[int]
    add: list[str] = []
    remove: list[str] = []


class TagBatchResponse(SQLModel):
    """Result of a batch tag update."""
    matched_books: int
    books_changed: int
    links_added: int
    links_removed: int
    unchanged_books: int
    created_tags: list[str] = []
    deleted_tags: list[str] = []


class SuggestionList(SQLModel):
    """List of autocomplete suggestions."""
    suggestions: list[str]


class LibraryStats(SQLModel):
    """Aggregated library statistics."""
    total_books: int
    books_read: int
    books_reading: int
    books_want_to_read: int
    books_did_not_finish: int


class DashboardQuote(SQLModel):
    """A motivational quote shown on the dashboard."""
    quote: str
    author: Optional[str] = None


class LanguageDistribution(SQLModel):
    """Language distribution entry."""
    language: Optional[str]
    count: int


class StatusDistribution(SQLModel):
    """Count of books per reading status."""
    want_to_read: int
    currently_reading: int
    read: int
    did_not_finish: int


class AcquisitionStatusDistribution(SQLModel):
    """Count of books per acquisition status."""
    owned: int
    borrowed: int
    digital_access: int
    to_acquire: int
    not_owned_anymore: int


class MediumDistribution(SQLModel):
    """Count of books per medium, including unset values."""
    medium: Optional[Medium]
    count: int


class PageBuckets(SQLModel):
    """Page count buckets for the statistics dashboard."""
    pages_to_read: int
    pages_read: int
    pages_wasted: int


class MonthlyPages(SQLModel):
    """Pages read in a given month."""
    month: str
    pages: int


class MonthlyBooks(SQLModel):
    """Books finished in a given month."""
    month: str
    count: int


class YearlyBooks(SQLModel):
    """Books finished in a given year."""
    year: int
    count: int


class StatisticsRange(str, Enum):
    """Shared statistics time-range selector options."""
    alltime = "alltime"
    this_year = "this_year"
    last_year = "last_year"
    three_years = "3years"
    custom = "custom"


class TopAuthor(SQLModel):
    """An author with the most books in the library."""
    author: str
    book_count: int
    covers: list["TopAuthorCover"]


class TopAuthorCover(SQLModel):
    """Cover reference for a book by a top author."""
    book_id: int
    title: str
    reading_status: ReadingStatus
    cover_url: str | None


class TopRatedBook(SQLModel):
    """A book appearing in top/worst rated lists."""
    book_id: int
    title: str
    author: Optional[str] = pydantic.Field(deprecated=True)
    authors: list[str] = []
    rating: float
    reading_status: ReadingStatus
    cover_url: Optional[str]


class StatisticsResponse(SQLModel):
    """Full statistics dashboard response."""
    total_books: int
    total_authors: int
    avg_books_per_month: Optional[float]
    busiest_month: Optional[str]
    busiest_month_count: Optional[int]
    avg_page_count: Optional[float]
    most_popular_language: Optional[str]
    most_popular_language_count: Optional[int]
    language_distribution: list[LanguageDistribution]
    status_distribution: StatusDistribution
    acquisition_status_distribution: AcquisitionStatusDistribution
    medium_distribution: list[MediumDistribution]
    page_buckets: PageBuckets
    pages_read_per_month: list[MonthlyPages]
    books_finished_per_month: list[MonthlyBooks]
    books_finished_per_year: list[YearlyBooks]
    top_authors: list[TopAuthor]
    books_with_rating: int
    books_without_rating: int
    average_rating: Optional[float]
    top_rated_books: list[TopRatedBook]
    worst_rated_books: list[TopRatedBook]
    total_reads: int = 0
    reread_books: int = 0


class GoalType(str, Enum):
    """Reading goal types tracked on the dashboard."""
    pages_per_day = "pages_per_day"
    pages_per_month = "pages_per_month"
    books_per_month = "books_per_month"
    books_per_year = "books_per_year"


class GoalProgress(SQLModel):
    """Progress toward a single reading goal (enabled goals only)."""
    type: GoalType
    target: int
    current: int
    reached: bool


class GamificationResponse(SQLModel):
    """Dashboard gamification data — reading streaks and goal progress."""
    enabled: bool
    current_streak: int
    longest_streak: int
    longest_streak_start: Optional[str] = None
    longest_streak_end: Optional[str] = None
    goals: list[GoalProgress]


class UserLogin(SQLModel):
    """Login request body."""
    email: str
    password: str


class ForgotPasswordRequest(SQLModel):
    """Request body to request a password reset email."""
    email: str
    locale: str = "en"


class ResetPasswordRequest(SQLModel):
    """Request body to reset a password using a token."""
    token: str
    password: str


class SetupRequest(SQLModel):
    """Initial admin setup request body."""
    firstname: str
    lastname: str
    email: str
    password: str


class UserCreate(SQLModel):
    """Admin-only user creation request."""
    firstname: str
    lastname: str
    email: str
    password: str
    role: UserRole = UserRole.user


class UserRead(SQLModel):
    """User read response."""
    id: int
    firstname: str
    lastname: str
    email: str
    role: UserRole
    created_at: datetime
    avatar_url: Optional[str] = None


class AdminUserRead(UserRead):
    """User read response for the admin user table.

    Adds how the account can sign in, which an administrator needs to see
    before deleting or editing anyone: ``has_local_password`` is false for an
    account provisioned on first single sign-on login (its stored hash is
    empty), ``has_oidc_linked`` is true while an OIDC link row exists.
    """
    has_local_password: bool = True
    has_oidc_linked: bool = False


class UserUpdate(SQLModel):
    """Admin-only user update request."""
    firstname: Optional[str] = None
    lastname: Optional[str] = None
    email: Optional[str] = None
    password: Optional[str] = None


class ProfileUpdate(SQLModel):
    """Profile update request (non-admin)."""
    model_config = SQLModelConfig(extra="forbid")

    firstname: Optional[str] = None
    lastname: Optional[str] = None
    password: Optional[str] = None


class UserAdminUpdate(SQLModel):
    """Admin-only user update request with role support."""
    firstname: Optional[str] = None
    lastname: Optional[str] = None
    email: Optional[str] = None
    role: Optional[UserRole] = None
    password: Optional[str] = None


class AvatarSourceUpdate(SQLModel):
    """Request body for changing the selected avatar source."""

    model_config = SQLModelConfig(extra="forbid")

    source: AvatarSource


class AvatarOptionsRead(SQLModel):
    """Current avatar state for the profile avatar card."""

    source: AvatarSource
    avatar_url: Optional[str] = None
    has_uploaded_avatar: bool = False
    has_oidc_avatar: bool = False
    oidc_linked: bool = False


class UserSettingsRead(SQLModel):
    """User settings read response."""
    user_id: int
    language: str
    timezone: str
    timezone_configured: bool
    theme: str
    custom_theme: Optional[str] = None
    goal_pages_per_day_enabled: bool
    goal_pages_per_day: int
    goal_pages_per_month_enabled: bool
    goal_pages_per_month: int
    goal_books_per_month_enabled: bool
    goal_books_per_month: int
    goal_books_per_year_enabled: bool
    goal_books_per_year: int
    gamification_enabled: bool
    auto_set_date_started: bool
    auto_set_date_finished: bool
    date_input_auto_advance: bool
    statistics_range: StatisticsRange
    statistics_custom_from: Optional[date] = None
    statistics_custom_to: Optional[date] = None


class UserSettingsUpdate(SQLModel):
    """User settings update request."""
    language: Optional[str] = None
    timezone: Optional[str] = None
    timezone_configured: Optional[bool] = None
    theme: Optional[str] = None
    custom_theme: Optional[str] = None
    goal_pages_per_day_enabled: Optional[bool] = None
    goal_pages_per_day: Optional[int] = Field(default=None, ge=1)
    goal_pages_per_month_enabled: Optional[bool] = None
    goal_pages_per_month: Optional[int] = Field(default=None, ge=1)
    goal_books_per_month_enabled: Optional[bool] = None
    goal_books_per_month: Optional[int] = Field(default=None, ge=1)
    goal_books_per_year_enabled: Optional[bool] = None
    goal_books_per_year: Optional[int] = Field(default=None, ge=1)
    gamification_enabled: Optional[bool] = None
    auto_set_date_started: Optional[bool] = None
    auto_set_date_finished: Optional[bool] = None
    date_input_auto_advance: Optional[bool] = None
    statistics_range: Optional[StatisticsRange] = None
    statistics_custom_from: Optional[date] = None
    statistics_custom_to: Optional[date] = None

    @field_validator("auto_set_date_started", "auto_set_date_finished")
    @classmethod
    def validate_date_automation_setting(cls, value: Optional[bool]) -> Optional[bool]:
        if value is None:
            raise ValueError("Reading date automation settings cannot be null")
        return value

    @field_validator("date_input_auto_advance")
    @classmethod
    def validate_date_input_auto_advance(cls, value: Optional[bool]) -> Optional[bool]:
        if value is None:
            raise ValueError("date_input_auto_advance cannot be null")
        return value

    @field_validator("timezone")
    @classmethod
    def validate_timezone(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            raise ValueError("timezone cannot be null")
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("timezone must be a valid IANA zone name")
        return value

    @field_validator("timezone_configured")
    @classmethod
    def validate_timezone_configured(cls, value: Optional[bool]) -> Optional[bool]:
        if value is None:
            raise ValueError("timezone_configured cannot be null")
        return value

    @field_validator('theme')
    @classmethod
    def validate_theme(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and v not in ('light', 'dark', 'custom'):
            raise ValueError('theme must be one of: light, dark, custom')
        return v

    @field_validator('custom_theme')
    @classmethod
    def validate_custom_theme(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and v.strip() == '':
            return None
        return v


class ConfirmationPhrase(SQLModel):
    """A confirmation phrase required for destructive actions."""
    confirmation: str


class DataResetDeleted(SQLModel):
    """Counts of deleted items after a data reset."""
    books: int
    tags: int
    authors: int
    progress_entries: int
    sessions: int = 0


class DataResetResponse(SQLModel):
    """Response after a data reset."""
    message: str
    deleted: DataResetDeleted


class ApiKeyCreate(SQLModel):
    """API key creation request."""
    description: Optional[str] = None


class ApiKeyRead(SQLModel):
    """API key read response (without the raw key value)."""
    id: int
    key_prefix: str
    description: Optional[str]
    created_at: datetime
    last_used_at: Optional[datetime]


class ApiKeyCreateResponse(SQLModel):
    """API key creation response containing the raw key (shown once)."""
    key: str
    api_key: ApiKeyRead


class StatusTransitionRequest(SQLModel):
    """Request body for changing a book's reading status."""
    new_status: ReadingStatus
    force_date_started: Optional[datetime] = None
    force_date_finished: Optional[datetime] = None
    skip_auto_date_started: bool = False
    clear_date_started: bool = False
    clear_date_finished: bool = False


class DateConflict(SQLModel):
    """Describes a date conflict in a status transition."""
    field: str
    existing_date: datetime
    suggested_date: datetime


class StatusTransitionResponse(SQLModel):
    """Response after a status transition, possibly with a date conflict."""
    book: BookRead
    date_conflict: Optional[DateConflict] = None


class OidcConfigRead(SQLModel):
    """OIDC provider configuration."""
    enabled: bool
    provider_id: Optional[str] = None
    provider_name: Optional[str] = None
    auto_redirect: bool = False


class AppConfigRead(SQLModel):
    """Application-level feature flags."""
    embed_enabled: bool
    dashboard_quote_enabled: bool
    thalia_cover_search_enabled: bool
    password_login_enabled: bool
    trusted_proxy_auth_enabled: bool
    avatar_max_upload_mb: int = 10
    avatar_max_dimension: int = 512


class OidcLinkRead(SQLModel):
    """OIDC link status."""
    linked: bool
    provider_name: Optional[str] = None
    oidc_email: Optional[str] = None
    oidc_name: Optional[str] = None
    can_unlink: bool = True
    unlink_blocked_reason: Optional[str] = None


class OidcLoginResponse(SQLModel):
    """OIDC login response."""
    user: UserRead


class HygieneAttribute(str, Enum):
    """Book attributes that can be checked for missing values."""
    author = "author"
    isbn = "isbn"
    publisher = "publisher"
    published_year = "published_year"
    blurb = "blurb"
    language = "language"
    subtitle = "subtitle"
    page_count = "page_count"
    cover_url = "cover_url"
    medium = "medium"


class BulkMetadataField(str, Enum):
    """Book metadata fields that can be set in bulk."""
    series = "series"


class HygieneMissingBook(SQLModel):
    """A single book in the data-hygiene listing with its missing fields annotated."""
    id: int
    title: str
    author: str | None = pydantic.Field(deprecated=True)
    authors: list[str] = []
    isbn: str | None
    publisher: str | None
    published_year: int | None
    blurb: str | None
    language: str | None
    subtitle: str | None
    page_count: int
    cover_url: str | None
    missing_attributes: list[HygieneAttribute]


class HygieneMissingResponse(SQLModel):
    """Paginated list of books with missing attributes."""
    books: list[HygieneMissingBook]
    total: int
    total_missing_per_attribute: dict[str, int]


class HygieneBatchUpdateRequest(SQLModel):
    """Batch-update a single field on multiple books."""
    book_ids: list[int]
    field: HygieneAttribute
    value: str | int | None


class HygieneBatchUpdateResponse(SQLModel):
    """Result of a batch update operation."""
    updated: int
    skipped: int
    skipped_ids: list[int]


class BulkMetadataUpdateRequest(SQLModel):
    """Set one bulk-editable metadata field on multiple books."""
    book_ids: list[int]
    field: BulkMetadataField
    value: str | int | None


class BulkMetadataUpdateResponse(SQLModel):
    """Result of a bulk metadata update, including unchanged books."""
    updated: int
    skipped: int
    skipped_ids: list[int]


class DailyPages(SQLModel):
    """Pages read on a single day."""
    date: str
    pages: int


class DailyPagesResponse(SQLModel):
    """Daily pages breakdown response."""
    data: list[DailyPages]
    total_days: int
    days_with_activity: int
    total_pages: int


class DataExportRequest(SQLModel):
    """Data export request body."""
    datasets: list[Literal["books", "progress", "tags", "covers", "sessions"]]
    format: Literal["csv", "json"]


class DataImportParseResponse(SQLModel):
    """Response after parsing an uploaded import file."""
    file_id: str
    format: Literal["csv", "json", "xlsx"]
    source_fields: list[str]
    sample_rows: list[dict]
    row_count: int
    sheet: Optional[str] = None


class ImportFieldConfig(SQLModel):
    """Per-target field mapping configuration."""
    source: Optional[str] = None
    transform: Optional[str] = None


class DataImportMappingSave(SQLModel):
    """Request body to save an import column mapping."""
    name: str
    source_fields: list[str]
    mapping: dict[str, ImportFieldConfig]


class DataImportMappingRead(SQLModel):
    """Saved import mapping read response."""
    id: int
    name: str
    source_fields: list[str]
    mapping: dict[str, ImportFieldConfig]
    created_at: datetime
    updated_at: datetime
    is_predefined: bool = False


class DataImportMappingListItem(SQLModel):
    """Summary of a saved import mapping for list views."""
    id: int
    name: str
    created_at: datetime
    updated_at: datetime
    is_predefined: bool = False


class DataImportRunRequest(SQLModel):
    """Request body to execute an import."""
    file_id: str
    mapping: dict[str, ImportFieldConfig]
    import_mode: Literal["rollback_all", "continue_on_error"] = "rollback_all"
    create_progress_for_read: bool = False


class DataImportSuggestRequest(SQLModel):
    """Request body to get a suggested mapping."""
    file_id: str


class DataImportSuggestResponse(SQLModel):
    """Suggested column mapping response."""
    suggested_mapping: dict[str, ImportFieldConfig]
    db_fields: list[str]


class DataImportValidateRequest(SQLModel):
    """Request body to validate an import."""
    file_id: str
    mapping: dict[str, ImportFieldConfig]
    create_progress_for_read: bool = False


class DataImportValidateResponse(SQLModel):
    """Import validation response."""
    valid: bool
    row_count: int
    warnings: list[str]
    errors: list[str]


class DataImportPreviewRow(SQLModel):
    """A single row in the import preview."""
    row_number: int
    source: dict[str, Any]
    transformed: dict[str, Any]
    errors: list[str]
    warnings: list[str] = Field(default_factory=list)


class DataImportPreviewRequest(SQLModel):
    """Request body to preview an import with transforms."""
    file_id: str
    mapping: dict[str, ImportFieldConfig]


class DataImportPreviewResponse(SQLModel):
    """Import preview response."""
    preview_rows: list[DataImportPreviewRow]
    row_count: int
    errors: list[str] = []


class EmbedTokenCreate(SQLModel):
    """Embed token creation request."""
    name: str = Field(max_length=255)
    allowed_origins: Optional[str] = None
    expires_at: Optional[datetime] = None


class EmbedTokenUpdate(SQLModel):
    """Embed token update request."""
    name: Optional[str] = None
    allowed_origins: Optional[str] = None
    expires_at: Optional[datetime] = None


class EmbedTokenRead(SQLModel):
    """Embed token read response (without the raw token value)."""
    id: int
    name: str
    token_prefix: str
    scopes: str
    allowed_origins: Optional[str]
    expires_at: Optional[datetime]
    last_used_at: Optional[datetime]
    created_at: datetime


class EmbedTokenCreateResponse(SQLModel):
    """Embed token creation response containing the raw token (shown once)."""
    token: str
    embed_token: EmbedTokenRead


class PublicProfileSectionKey(str, Enum):
    """Stable keys for the selectable sections of a public profile.

    Adding a new section is a small, contained change: add a member here, a
    registry entry on the frontend, an i18n label/tooltip, and a render
    component on the public page. Saved configs tolerate unknown keys.
    """

    username = "username"
    user_info = "user_info"
    avatar = "avatar"
    currently_reading = "currently_reading"
    last_read = "last_read"
    reading_timeline = "reading_timeline"
    full_library = "full_library"
    reviews = "reviews"
    statistics = "statistics"


class PublicProfileStatisticsKey(str, Enum):
    """Selectable statistics exposed on a public profile."""

    total_books = "total_books"
    total_authors = "total_authors"
    avg_books_per_month = "avg_books_per_month"
    busiest_month = "busiest_month"
    avg_page_count = "avg_page_count"
    most_popular_language = "most_popular_language"
    language_distribution = "language_distribution"
    status_distribution = "status_distribution"
    acquisition_status_distribution = "acquisition_status_distribution"
    medium_distribution = "medium_distribution"
    page_buckets = "page_buckets"
    pages_read_per_month = "pages_read_per_month"
    books_finished_per_month = "books_finished_per_month"
    books_finished_per_year = "books_finished_per_year"
    top_authors = "top_authors"
    books_with_rating = "books_with_rating"
    books_without_rating = "books_without_rating"
    average_rating = "average_rating"
    top_rated_books = "top_rated_books"
    worst_rated_books = "worst_rated_books"
    total_reads = "total_reads"


class PublicProfileVisibilityConfig(SQLModel):
    """Whitelisted sections and, for statistics, the selected sub-keys."""

    sections: list[PublicProfileSectionKey] = Field(default_factory=list)
    statistics: list[PublicProfileStatisticsKey] = Field(default_factory=list)


class PublicProfileLinkCreate(SQLModel):
    """Request body to create a new public profile share link."""

    name: str = Field(min_length=1, max_length=255)
    audience: Optional[PublicProfileAudience] = None
    language: Optional[str] = Field(default=None, max_length=10)
    visibility_config: PublicProfileVisibilityConfig = Field(default_factory=PublicProfileVisibilityConfig)
    expires_at: Optional[datetime] = None


class PublicProfileLinkUpdate(SQLModel):
    """Request body to partially update a public profile share link."""

    name: Optional[str] = Field(default=None, min_length=1, max_length=255)
    audience: Optional[PublicProfileAudience] = None
    language: Optional[str] = Field(default=None, max_length=10)
    visibility_config: Optional[PublicProfileVisibilityConfig] = None
    expires_at: Optional[datetime] = None


class PublicProfileLinkRead(SQLModel):
    """Share-link read response (without the raw token value)."""

    id: int
    name: str
    token_prefix: str
    audience: PublicProfileAudience
    language: Optional[str] = None
    visibility_config: PublicProfileVisibilityConfig
    expires_at: Optional[datetime] = None
    created_at: datetime


class PublicProfileLinkCreateResponse(SQLModel):
    """Share-link creation response containing the raw token (shown once)."""

    token: str
    link: PublicProfileLinkRead


class ShareLinkRevealResponse(SQLModel):
    """Response for the reveal endpoint, returning the raw token."""

    token: str


class PublicProfileUserInfo(SQLModel):
    """Public-safe owner identity shown on a public profile.

    Both names are ``None`` when the owner has enabled no section that
    displays them (neither ``username`` nor ``user_info``), so the owner's
    identity cannot leak through the page title or share metadata.
    """

    firstname: str | None = None
    lastname: str | None = None
    avatar_url: Optional[str] = None


class PublicProfileBook(SQLModel):
    """Public-safe book data whitelisted for public profiles."""

    id: int
    title: str
    subtitle: Optional[str] = None
    authors: list[str] = Field(default_factory=list)
    cover_url: Optional[str] = None
    reading_status: ReadingStatus
    page_count: int
    language: Optional[str] = None
    rating: Optional[float] = None
    date_started: Optional[datetime] = None
    date_finished: Optional[datetime] = None


class PublicProfileReview(SQLModel):
    """Public-safe review whitelisted for public profiles.

    Built field by field from the review row plus the safe subset of its book,
    so a private ``notes`` or ``blurb`` value can never ride along.
    """

    book_id: int
    book_title: str
    book_authors: list[str] = Field(default_factory=list)
    cover_url: Optional[str] = None
    rating: Optional[float] = None
    title: Optional[str] = None
    body: str
    quote: Optional[str] = None
    contains_spoiler: bool = False
    updated_at: datetime


class PublicProfileResponse(SQLModel):
    """Data returned by the public profile endpoint.

    ``statistics`` is a dict keyed by the selected ``PublicProfileStatisticsKey``
    values so only the configured statistics are ever serialized.
    """

    owner: PublicProfileUserInfo
    audience: PublicProfileAudience
    language: Optional[str] = None
    expires_at: Optional[datetime] = None
    visibility_config: PublicProfileVisibilityConfig
    books: list[PublicProfileBook] = Field(default_factory=list)
    reviews: list[PublicProfileReview] = Field(default_factory=list)
    statistics: Optional[dict[str, Any]] = None


class DataImportExecuteResult(SQLModel):
    """Import execution result summary."""
    imported: int
    failed: int
    failures: list[dict]
