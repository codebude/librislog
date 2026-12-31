"""CSV/JSON/XLSX data import pipeline: parsing, validation, mapping, and execution."""

import csv
from decimal import Decimal, InvalidOperation
import hashlib
import json
import logging
import re
import secrets
import zipfile
from datetime import date, datetime, time, timezone
from io import BytesIO
from pathlib import Path
from typing import Any, Callable, Optional
from xml.etree.ElementTree import ParseError

import httpx
from defusedxml.common import DefusedXmlException
from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, col, select

from app.config import settings
from app.models import AcquisitionStatus, Book, Medium, ReadingProgress, ReadingSession, ReadingStatus, SERIES_MAX_LENGTH, User, normalize_medium_key, normalize_rating
from app.schemas import ImportFieldConfig
from app.services.reading_sessions import create_initial_session

logger = logging.getLogger(__name__)
from app.time_utils import utcnow
from app.services.authors import parse_authors, sync_book_authors
from app.services.cover_import import SafeRedirectClient, classify_cover_url
from app.services.cover_storage import CoverRefusal, attempt_cover_download
from app.services.tags import sync_book_tags
from app.services.isbn_utils import normalize_isbn

BOOK_IMPORT_FIELDS: list[str] = [
    "title",
    "subtitle",
    "series",
    "volume_number",
    "authors",
    "isbn",
    "publisher",
    "published_year",
    "page_count",
    "language",
    "tags",
    "notes",
    "blurb",
    "rating",
    "reading_status",
    "acquisition_status",
    "medium",
    "date_added",
    "date_started",
    "date_finished",
    "cover_url",
]

_ALIASES: dict[str, str] = {
    "title": "title",
    "book title": "title",
    "name": "title",
    "subtitle": "subtitle",
    "book subtitle": "subtitle",
    "series": "series",
    "volume": "volume_number",
    "volume number": "volume_number",
    "tome": "volume_number",
    "author": "authors",
    "authors": "authors",
    "author name": "authors",
    "isbn": "isbn",
    "isbn13": "isbn",
    "isbn10": "isbn",
    "publisher": "publisher",
    "year": "published_year",
    "published": "published_year",
    "published year": "published_year",
    "pages": "page_count",
    "page count": "page_count",
    "language": "language",
    "lang": "language",
    "tags": "tags",
    "genres": "tags",
    "notes": "notes",
    "blurb": "blurb",
    "description": "blurb",
    "summary": "blurb",
    "synopsis": "blurb",
    "rating": "rating",
    "my rating": "rating",
    "status": "reading_status",
    "reading status": "reading_status",
    "acquisition status": "acquisition_status",
    "acquisition": "acquisition_status",
    "availability": "acquisition_status",
    "ownership": "acquisition_status",
    "medium": "medium",
    "book medium": "medium",
    "format": "medium",
    "media type": "medium",
    "date added": "date_added",
    "added": "date_added",
    "date started": "date_started",
    "started": "date_started",
    "date finished": "date_finished",
    "finished": "date_finished",
    "date read": "date_finished",
    "cover": "cover_url",
    "cover url": "cover_url",
}


def _display_value(value: object) -> str:
    """Format a value for display in error messages."""
    if value is None:
        return "null"
    text = str(value)
    if text == "":
        return '""'
    return text


def _format_value_error(field: str, expected: str, value: object, hint: str | None = None) -> str:
    """Format a validation error message."""
    message = f"Invalid value for '{field}'. Expected: {expected}. Given: {_display_value(value)}."
    if hint:
        return f"{message} Hint: {hint}."
    return message


#: Upper bound on the cover warnings the completion event carries. An import
#: file can name a refused cover on every row, and the completion payload is
#: built in one piece and parsed by the browser in one go, so the list is capped
#: and the number of entries left out is reported separately. The cap is pinned
#: by ``test_cover_warning_collector_default_cap_is_fifty``; the frontend renders
#: whatever arrives and adds the omitted count to its own total.
MAX_COVER_WARNINGS: int = 50


class CoverWarningCollector:
    """Bounded collection of cover refusals for one import run.

    A refused cover is not a failed row: the book is imported and only its
    cover is missing, so refusals are counted and reported apart from
    ``failed``. The entries are deliberately narrow.

    Security note: ``url`` is the value read out of the user's own file, echoed
    back to the browser that submitted it. Nothing learned during the attempt is
    ever added: no redirect target, no resolved address, no response header. A
    public host that redirects into a private network is reported as
    :attr:`CoverRefusal.REDIRECT_REFUSED` and the hop it pointed at stays in the
    server log, where the request originated, and never travels back.
    """

    #: Longest cover URL that reaches the wire, ellipsis included. Cell values are
    #: unbounded, the payload is not, so the bound is on the reported string rather
    #: than on the retained prefix.
    _MAX_URL_CHARS: int = 300

    #: Marks a truncated value, and is counted against :attr:`_MAX_URL_CHARS`.
    _TRUNCATION_MARK: str = "..."

    def __init__(self, limit: int = MAX_COVER_WARNINGS) -> None:
        self._limit = limit
        self._entries: list[dict[str, object]] = []
        self._omitted = 0

    def add(self, row: int, url: str, reason: CoverRefusal) -> None:
        """Record that row *row* lost its cover to *reason*.

        Args:
            row: One-based row number, as shown everywhere else in the import.
            url: The cover value the user submitted for that row, reported through
                :meth:`_reported_url`.
            reason: Category of the refusal, never a description of the response.
        """
        if len(self._entries) >= self._limit:
            self._omitted += 1
            return
        self._entries.append({"row": row, "reason": reason.value, "url": self._reported_url(url)})

    @classmethod
    def _reported_url(cls, url: str) -> str:
        """Return *url* as reported, cut to at most :attr:`_MAX_URL_CHARS` characters.

        The cut keeps the leading :attr:`_MAX_URL_CHARS` minus the length of
        :attr:`_TRUNCATION_MARK` characters and marks it with the ellipsis, so the
        reported string itself never exceeds the bound and a reader can tell a
        shortened value from a complete one.
        """
        if len(url) <= cls._MAX_URL_CHARS:
            return url
        keep = cls._MAX_URL_CHARS - len(cls._TRUNCATION_MARK)
        return f"{url[:keep]}{cls._TRUNCATION_MARK}"

    @property
    def entries(self) -> list[dict[str, object]]:
        """The warnings to report, at most ``limit`` of them."""
        return self._entries

    @property
    def omitted(self) -> int:
        """How many refusals the capped list leaves out."""
        return self._omitted

    @property
    def count(self) -> int:
        """Total number of refused covers, capped list not withstanding."""
        return len(self._entries) + self._omitted

    def as_event_fields(self) -> dict[str, object]:
        """Render the collection as fields of the ``complete`` event."""
        return {
            "covers_skipped": self.count,
            "cover_warnings": self._entries,
            "cover_warnings_omitted": self._omitted,
        }


def compute_schema_fingerprint(source_fields: list[str]) -> str:
    """Compute a SHA-256 fingerprint for a set of source fields."""
    payload = json.dumps(sorted(source_fields), separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _user_temp_dir(user_id: int) -> Path:
    """Return the temp directory for a specific user."""
    return Path(settings.import_temp_dir) / str(user_id)


def _temp_file_path(user_id: int, file_id: str) -> Path:
    """Return the path to a parsed upload file."""
    return _user_temp_dir(user_id) / f"{file_id}.json"


def delete_parsed_upload(file_id: str, user_id: int) -> None:
    """Delete a previously-uploaded and parsed import file."""
    _temp_file_path(user_id, file_id).unlink(missing_ok=True)


def _to_flat_row(row: dict) -> dict[str, object]:
    """Flatten a row dict, rejecting nested dict values.

    List values (e.g. a JSON ``authors`` array) are kept as-is so the adaptive
    author handling can turn each entry into a separate author.
    """
    flat: dict[str, object] = {}
    for key, value in row.items():
        if isinstance(value, dict):
            raise ValueError("error.importNestedValuesNotSupported")
        flat[str(key)] = value
    return flat


def _xlsx_cell_to_str(value: object) -> str:
    """Normalize an XLSX cell value to a string, matching CSV semantics.

    Dates and times are rendered as ISO-8601 strings, integral floats lose
    their trailing ``.0`` (so ``_parse_int`` accepts them), and empty cells
    become an empty string.
    """
    if value is None:
        return ""
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, bool):
        return str(value)
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def _parse_xlsx(content: bytes) -> tuple[list[str], list[dict], str]:
    """Convert the active worksheet of an XLSX/XLSM workbook into flat rows.

    The first non-empty row is treated as the header. Subsequent rows are
    converted to string values (cell values only, formulas use their cached
    result) and fully empty rows are skipped.

    Returns:
        A tuple of (source_fields, rows, sheet_name).

    Raises:
        ValueError: If the header is missing or the file cannot be parsed.
    """
    try:
        workbook = load_workbook(BytesIO(content), read_only=True, data_only=True)
    except (
        InvalidFileException,
        zipfile.BadZipFile,
        ParseError,
        DefusedXmlException,
        KeyError,
        OSError,
    ) as exc:
        raise ValueError("error.importInvalidXlsxFile") from exc

    try:
        worksheet = workbook.active
        if worksheet is None:
            raise ValueError("error.importInvalidXlsxFile")
        sheet_name = worksheet.title or ""

        source_fields: list[str] = []
        rows: list[dict] = []
        header_found = False
        for raw_row in worksheet.iter_rows(values_only=True):
            values = list(raw_row)
            if not header_found:
                if all(cell is None or str(cell) == "" for cell in values):
                    continue
                header_found = True
                last = max(
                    (idx for idx, cell in enumerate(values) if cell is not None and str(cell) != ""),
                    default=-1,
                )
                source_fields = [str(cell) if cell is not None else "" for cell in values[: last + 1]]
                continue

            if all(cell is None or str(cell) == "" for cell in values):
                continue
            if len(rows) >= settings.max_import_row_count:
                raise ValueError("error.importTooManyRows")
            rows.append(
                {
                    field: _xlsx_cell_to_str(values[idx] if idx < len(values) else None)
                    for idx, field in enumerate(source_fields)
                }
            )

        if not header_found:
            raise ValueError("error.importMissingHeader")
    finally:
        workbook.close()

    return source_fields, rows, sheet_name


def parse_upload(content: bytes, filename: str, user_id: int, delimiter: str = ",") -> dict:
    """Parse an uploaded CSV, JSON, or XLSX file and persist the result to disk.

    Args:
        content: Raw file bytes.
        filename: Original filename (used to detect format).
        user_id: Owner of the upload.
        delimiter: Single-character field separator used for CSV files
            (ignored for JSON and XLSX).

    Returns:
        A dict with file_id, format, source_fields, sample_rows, row_count,
        and (for XLSX) sheet.

    Raises:
        ValueError: On validation failures.
    """
    if not content:
        raise ValueError("error.importEmptyFile")
    if len(content) > settings.max_import_file_size_mb * 1024 * 1024:
        raise ValueError("error.importFileTooLarge")

    lower = filename.lower()
    sheet: str | None = None
    if lower.endswith(".csv"):
        if len(delimiter) != 1:
            raise ValueError("error.importInvalidDelimiter")
        parsed_format = "csv"
        text = content.decode("utf-8-sig")
        reader = csv.DictReader(text.splitlines(), delimiter=delimiter)
        if not reader.fieldnames:
            raise ValueError("error.importMissingHeader")
        rows = [_to_flat_row(row) for row in reader]
        source_fields = [str(field) for field in reader.fieldnames]
    elif lower.endswith(".json"):
        parsed_format = "json"
        payload = json.loads(content.decode("utf-8"))
        if not isinstance(payload, list):
            raise ValueError("error.importJsonMustBeArray")
        rows = []
        source_set: set[str] = set()
        for item in payload:
            if not isinstance(item, dict):
                raise ValueError("error.importJsonRowsMustBeObjects")
            flat = _to_flat_row(item)
            rows.append(flat)
            source_set.update(flat.keys())
        source_fields = sorted(source_set)
    elif lower.endswith((".xlsx", ".xlsm")):
        parsed_format = "xlsx"
        source_fields, rows, sheet = _parse_xlsx(content)
    else:
        raise ValueError("error.importUnsupportedFileType")

    if len(rows) > settings.max_import_row_count:
        raise ValueError("error.importTooManyRows")

    user_dir = _user_temp_dir(user_id)
    user_dir.mkdir(parents=True, exist_ok=True)

    file_id = ""
    for _ in range(5):
        file_id = secrets.token_urlsafe(18)
        payload = {
            "file_id": file_id,
            "format": parsed_format,
            "source_fields": source_fields,
            "rows": rows,
            "sheet": sheet,
            "created_at": utcnow().isoformat(),
        }
        path = _temp_file_path(user_id, file_id)
        try:
            with path.open("x", encoding="utf-8") as handle:
                json.dump(payload, handle)
            break
        except FileExistsError:
            continue
    else:
        raise ValueError("error.importTempFileCreateFailed")

    return {
        "file_id": file_id,
        "format": parsed_format,
        "source_fields": source_fields,
        "sample_rows": rows[:5],
        "row_count": len(rows),
        "sheet": sheet,
    }


def load_parsed_upload(file_id: str, user_id: int) -> dict:
    """Load a previously-parsed upload from disk."""
    path = _temp_file_path(user_id, file_id)
    if not path.exists():
        raise FileNotFoundError("error.importFileNotFound")
    return json.loads(path.read_text(encoding="utf-8"))


def suggest_mapping(source_fields: list[str]) -> dict[str, "ImportFieldConfig"]:
    """Suggest a column mapping based on known field name aliases.

    Args:
        source_fields: List of field names from the import file.

    Returns:
        Dict mapping each recognised DB target field to its source field config.
    """
    from app.schemas import ImportFieldConfig

    suggested: dict[str, ImportFieldConfig] = {}
    for field in source_fields:
        key = " ".join(field.strip().lower().replace("_", " ").split())
        if key in _ALIASES:
            suggested[_ALIASES[key]] = ImportFieldConfig(source=field)
            continue
        compact = key.replace(" ", "")
        for alias, target in _ALIASES.items():
            if alias.replace(" ", "") == compact:
                suggested[target] = ImportFieldConfig(source=field)
                break
    return suggested


_YEAR_PATTERN: re.Pattern = re.compile(r"\b(\d{4})\b")


def _parse_int(value: object, field: str) -> int | None:
    """Parse an integer value, raising a descriptive error on failure."""
    if value is None or value == "":
        return None
    raw = str(value).strip()
    if not raw:
        return None
    if "." in raw:
        raise ValueError(
            _format_value_error(
                field=field,
                expected="an integer number",
                value=value,
                hint="Whole numbers only, no decimals",
            )
        )
    try:
        return int(raw)
    except (TypeError, ValueError):
        raise ValueError(
            _format_value_error(
                field=field,
                expected="an integer number",
                value=value,
                hint="Use digits only, for example 1998 or 320",
            )
        )


def _parse_volume_number(value: object) -> int | None:
    """Parse an optional series volume number from an import row.

    The digits come from ``_parse_int``, so a decimal or a cell that is not a
    number fails the row with the message a page count already gives. What is
    added here is the owner's ruling on D8: a volume number is zero or higher.
    The API refuses a negative one outright, and an import is the other way a
    book comes into being, so refusing it here is what keeps that promise true of
    every stored row rather than only of the rows typed into a form.

    There is deliberately no size cap here, unlike the metadata-source readers in
    ``book_import.py``, which refuse a digit run of more than nine characters. A
    CSV or JSON cell is a number the person writing the file chose for this
    column, the same kind of field a page count is, while a source's series
    position is free text where a stray date or identifier drifts in. The two
    readers therefore disagree about an obviously-not-a-volume number on purpose:
    the file says what it says, and the bound that still applies to both is the
    column's own type.
    """
    parsed = _parse_int(value, "volume_number")
    if parsed is not None and parsed < 0:
        raise ValueError(
            _format_value_error(
                field="volume_number",
                expected="a whole number of zero or higher",
                value=value,
                hint="A volume number cannot be negative",
            )
        )
    return parsed


def _parse_series(value: object) -> str | None:
    """Parse an optional series name from an import row, trimmed and bounded.

    Trimmed here because an import writes the model directly, past the schema
    validator that strips a name typed into the drawer or the API. Without it an
    exported name that picked up a stray space would come back as a second,
    slightly different series.

    Refused with ``ValueError``, which fails the row the way an unreadable year
    does: a value that is not text at all, which today means a JSON array (the
    ``authors`` and ``tags`` targets take arrays, a series cannot hold one), an
    object, or a set; and a name longer than the column. The import path writes the
    model without a request schema in front of it, so this is where the bound every
    other write path enforces has to live; without it a longer name passes the
    simulation and the preview and only fails against the database, in the middle of
    the write.

    A scalar that is not text is not refused here, because it never arrives as one:
    ``_mapped_row`` renders every non-container value with ``str`` on the way in, so
    a JSON row whose series cell holds the number ``42`` stores the name ``"42"``.
    That coercion is a decision rather than an oversight. A CSV cell is a string
    whatever the exporter meant by it, and a number standing in a series column is
    nearer a name than a container, so rewriting it to nothing would lose the only
    thing the row says about where the book sits.
    """
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(
            _format_value_error(
                field="series",
                expected="a series name",
                value=value,
                hint="A series holds one name, not a list, object, or set",
            )
        )
    text = value.strip()
    if not text:
        return None
    if len(text) > SERIES_MAX_LENGTH:
        # The length is reported instead of the name: echoing a 300 character
        # value into a row error would bury the message that explains it.
        raise ValueError(
            _format_value_error(
                field="series",
                expected=f"a series name of at most {SERIES_MAX_LENGTH} characters",
                value=f"{len(text)} characters",
            )
        )
    return text


def _parse_rating(value: object) -> Decimal | None:
    """Parse a rating value (integer or decimal), raising on failure.

    Returns the exact Decimal (range handling stays with the call sites,
    which warn/ignore out-of-range values); the execute path normalizes
    in-range values to one decimal place before storing.
    """
    if value is None or value == "":
        return None
    raw = str(value).strip()
    if not raw:
        return None
    try:
        dec = Decimal(raw)
    except InvalidOperation as exc:
        raise ValueError(
            _format_value_error(
                field="rating",
                expected="a number between 1 and 5",
                value=value,
                hint="Whole or decimal numbers like 4 or 4.5",
            )
        ) from exc
    if not dec.is_finite():
        raise ValueError(
            _format_value_error(
                field="rating",
                expected="a number between 1 and 5",
                value=value,
                hint="Whole or decimal numbers like 4 or 4.5",
            )
        )
    # Return the exact Decimal: callers range-check it precisely before
    # normalize_rating converts to float, so values just outside the range
    # (5.00000000000000000001) or just below a rounding boundary
    # (4.24999999999999999999) are not smeared by an early float cast.
    return dec


def _parse_acquisition_status(value: object) -> AcquisitionStatus:
    """Parse a required acquisition-status value from an import row."""
    if value is None or not str(value).strip():
        raise ValueError("Missing required field 'acquisition_status'")
    normalized = str(value).strip().lower().replace("-", "_").replace(" ", "_")
    try:
        return AcquisitionStatus(normalized)
    except ValueError as exc:
        choices = ", ".join(status.value for status in AcquisitionStatus)
        raise ValueError(_format_value_error("acquisition_status", f"one of: {choices}", value)) from exc


def _parse_medium(value: object) -> Medium | None:
    """Parse an optional book medium from an import row."""
    if value is None or not str(value).strip():
        return None
    normalized = normalize_medium_key(str(value))
    for medium in Medium:
        enum_value = normalize_medium_key(medium.value)
        if normalized in {medium.name, enum_value}:
            return medium
    choices = ", ".join(medium.value for medium in Medium)
    raise ValueError(_format_value_error("medium", f"one of: {choices}", value))


def _parse_year(value: object, field: str) -> int | None:
    """Parse a year value, accepting 4-digit integers and date strings."""
    if value is None or value == "":
        return None
    raw = str(value).strip()
    if not raw:
        return None
    try:
        return int(raw)
    except (TypeError, ValueError):
        pass
    m = _YEAR_PATTERN.search(raw)
    if m:
        return int(m.group(1))
    raise ValueError(
        _format_value_error(
            field=field,
            expected="a year (e.g., 1998) or date string",
            value=value,
            hint="Use a 4-digit year like 1998, or a date that includes the year",
        )
    )


def _parse_datetime(value: object, field: str) -> datetime | None:
    """Parse an ISO-8601 datetime value."""
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        dt = value
    else:
        raw = str(value).strip()
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(raw)
        except ValueError as exc:
            raise ValueError(
                _format_value_error(
                    field=field,
                    expected="an ISO date or datetime (YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS)",
                    value=value,
                    hint="Examples: 2026-05-19 or 2026-05-19T12:30:00Z",
                )
            ) from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _normalize_language(language: str | None) -> str | None:
    """Normalize a language code to uppercase ISO 639-1."""
    if language is None:
        return None
    normalized = language.strip().upper()
    if not normalized:
        return None
    if len(normalized) != 2 or not normalized.isalpha():
        raise ValueError(
            _format_value_error(
                field="language",
                expected="a 2-letter ISO code",
                value=language,
                hint="Use uppercase letters like EN, DE, FR",
            )
        )
    return normalized


def _parse_reading_status(value: object) -> ReadingStatus:
    """Parse a reading status value, defaulting to want_to_read."""
    if value is None or str(value).strip() == "":
        return ReadingStatus.want_to_read

    raw = str(value).strip()
    allowed = [status.value for status in ReadingStatus]
    if raw not in allowed:
        raise ValueError(
            _format_value_error(
                field="reading_status",
                expected=f"one of: {', '.join(allowed)}",
                value=value,
                hint="Use exact values from the app export format",
            )
        )

    return ReadingStatus(raw)


def _build_transform_cache(
    mapping: dict[str, "ImportFieldConfig"],
) -> dict[str, Callable[..., Any]]:
    """Compile all transform expressions into a cache of callables."""
    from app.services.transform_engine import compile_transform

    cache: dict[str, Callable[..., Any]] = {}
    for target, config in mapping.items():
        if config.transform:
            cache[target] = compile_transform(config.transform)
    return cache


def canonicalize_mapping(
    mapping: dict[str, ImportFieldConfig],
) -> dict[str, ImportFieldConfig]:
    """Normalize a mapping dict, renaming the legacy ``author`` target to ``authors``.

    Both spellings refer to the same per-book author relation; saved mappings
    created before the rename may still use ``author`` as the target key. If
    both keys are present, the first occurrence in iteration order wins.
    """
    result: dict[str, ImportFieldConfig] = {}
    for target, config in mapping.items():
        canonical = "authors" if target == "author" else target
        if canonical in result:
            continue
        result[canonical] = config
    return result


def _mapped_row(
    row: dict,
    mapping: dict[str, "ImportFieldConfig"],
    transform_cache: dict[str, Callable[..., Any]],
    context: dict[str, Any],
    errors: list[str] | None = None,
) -> dict:
    """Apply a field mapping and optional transforms to a single row."""
    mapped: dict[str, object] = {}
    for target, config in mapping.items():
        source = config.source
        if not source:
            continue
        value = row.get(source, "")
        if target == "authors" and isinstance(value, list):
            # Adaptive authors handling: an array contributes one author per
            # entry. Transforms are skipped for array values (they operate on
            # scalars); apply them in the source file or use the string form.
            mapped[target] = value
            continue
        if target == "tags" and isinstance(value, list):
            # Adaptive tags handling: an array contributes one tag per entry.
            # Like authors, transforms are skipped for array values.
            mapped[target] = value
            continue
        if target == "series" and isinstance(value, (list, tuple, set, dict)):
            # Kept as it arrived so _parse_series can refuse it. Reaching the
            # blanket str() below would turn a JSON array into the series name
            # "['Dune', 'The Navigator']", which is a shelving mistake written to
            # the database. The array targets above (authors, tags) are the only
            # ones a list is meaningful for.
            mapped[target] = value
            continue
        value_str = "" if value is None else str(value)
        if target in transform_cache:
            from app.services.transform_engine import TransformExecutionError, execute_transform

            try:
                transform_result = execute_transform(
                    transform_cache[target], value_str, row, context
                )
            except TransformExecutionError as exc:
                if errors is not None:
                    errors.append(f"\x1f{target}\x1f{exc}")
                continue
            if target in ("authors", "tags") and isinstance(transform_result, list):
                # A transform may return a list (e.g. value.split(';')) for the
                # adaptive authors/tags targets; keep it so each entry is used.
                mapped[target] = transform_result
                continue
            value_str = str(transform_result)
        mapped[target] = value_str
    return mapped


def _validate_mapping(
    mapping: dict[str, ImportFieldConfig], source_fields: set[str], require_acquisition_status: bool = False
) -> tuple[list[str], list[str]]:
    """Validate an import mapping, returning (warnings, errors)."""
    warnings: list[str] = []
    errors: list[str] = []
    mapped_targets = [target for target in mapping.keys() if target]

    for field in (["title", "acquisition_status"] if require_acquisition_status else ["title"]):
        if field not in mapped_targets:
            errors.append(f"Mapping missing required field: {field}")

    invalid_targets = sorted({target for target in mapped_targets if target not in BOOK_IMPORT_FIELDS})
    for target in invalid_targets:
        errors.append(f"Invalid mapping target: {target}")

    for target, config in mapping.items():
        source = config.source
        if not source:
            continue
        if source not in source_fields:
            warnings.append(f"Mapped source field missing in file: {source}")
        if config.transform:
            try:
                from app.services.transform_engine import compile_transform

                compile_transform(config.transform)
            except ValueError as exc:
                errors.append(f"\x1f{target}\x1f{exc}")

    return warnings, errors


def validate_import(
    file_id: str,
    user: User,
    mapping: dict[str, ImportFieldConfig],
    session: Session,
    create_progress_for_read: bool = False,
    require_acquisition_status: bool = False,
) -> dict:
    """Validate a parsed import file against the DB schema and existing data.

    Args:
        file_id: Upload file ID.
        user: Target user.
        mapping: Column mapping dict.
        session: Active DB session.
        create_progress_for_read: Whether to flag missing page counts for read books.

    Returns:
        A dict with keys: valid, row_count, warnings, errors.
    """
    assert user.id is not None
    parsed = load_parsed_upload(file_id, user.id)
    rows = parsed.get("rows", [])
    source_fields = set(parsed.get("source_fields", []))
    mapping = canonicalize_mapping(mapping)

    warnings, errors = _validate_mapping(mapping, source_fields, require_acquisition_status)

    if errors:
        return {"valid": False, "row_count": len(rows), "warnings": warnings, "errors": errors}

    transform_cache = _build_transform_cache(mapping)

    cover_safety_cache: dict[str, bool] = {}

    for idx, row in enumerate(rows, start=1):
        row_data = _mapped_row(row, mapping, transform_cache, {"row": idx, "total": len(rows)}, errors)
        title_value = row_data.get("title")
        title = str(title_value).strip() if title_value is not None else ""
        if not title:
            errors.append(f"Row {idx}: missing required field 'title'")
            continue

        cover_raw = row_data.get("cover_url")
        if cover_raw:
            cover_val = str(cover_raw).strip()
            # Warn here, before anything is fetched, so a file whose covers point
            # at an internal host can be fixed instead of importing with covers
            # quietly missing. Same classification the import itself uses, so the
            # two can never disagree about which rows lose a cover.
            refusal = classify_cover_url(cover_val, cover_safety_cache)
            if refusal is CoverRefusal.UNSUPPORTED_SCHEME:
                warnings.append(
                    f"Row {idx}: cover_url must be an HTTP(S) URL to an image; non-URL values will be ignored"
                )
            elif refusal is CoverRefusal.UNSAFE_ADDRESS:
                warnings.append(
                    f"Row {idx}: cover_url points at a private, internal, or unresolvable address; "
                    "this server will not request it and the cover will be skipped"
                )
            elif refusal is CoverRefusal.UNENCODABLE_URL:
                warnings.append(
                    f"Row {idx}: cover_url contains characters that cannot be handled; "
                    "the cover will be skipped"
                )

        try:
            rating = _parse_rating(row_data.get("rating"))
            if rating is not None and (rating < 1 or rating > 5):
                warnings.append(f"Row {idx}: rating out of range, will be ignored")
            _parse_year(row_data.get("published_year"), "published_year")
            _parse_int(row_data.get("page_count"), "page_count")
            _parse_volume_number(row_data.get("volume_number"))
            _parse_series(row_data.get("series"))
            reading_status = _parse_reading_status(row_data.get("reading_status"))
            if require_acquisition_status:
                _parse_acquisition_status(row_data.get("acquisition_status"))
            _parse_medium(row_data.get("medium"))
            _normalize_language(
                None if row_data.get("language") is None else str(row_data.get("language"))
            )
            isbn_raw = row_data.get("isbn")
            if isbn_raw:
                normalize_isbn(str(isbn_raw))
        except ValueError as exc:
            errors.append(f"Row {idx}: {exc}")
            continue

        date_added: datetime | None = None
        try:
            date_added = _parse_datetime(row_data.get("date_added"), "date_added")
        except ValueError as exc:
            errors.append(f"Row {idx}: {exc}")

        date_started: datetime | None = None
        try:
            date_started = _parse_datetime(row_data.get("date_started"), "date_started")
        except ValueError as exc:
            errors.append(f"Row {idx}: {exc}")

        date_finished: datetime | None = None
        try:
            date_finished = _parse_datetime(row_data.get("date_finished"), "date_finished")
        except ValueError as exc:
            errors.append(f"Row {idx}: {exc}")

        if date_started and date_finished and date_started > date_finished:
            errors.append(f"Row {idx}: date_started is after date_finished")
            continue

        if reading_status == ReadingStatus.read and not date_finished:
            warnings.append(
                f"Row {idx}: marked as 'read' but has no finished date; "
                "without a finish date the book will not count toward monthly statistics"
            )

        if date_added and date_finished and date_added > date_finished:
            warnings.append(
                f"Row {idx}: date_added is after date_finished; the book will appear "
                "as added after it was finished"
            )

        if create_progress_for_read and reading_status == ReadingStatus.read and not row_data.get("page_count"):
            warnings.append(f"Row {idx}: marked as 'read' but has no page count; will not create a progress entry")

    # Batch-check ISBNs to avoid N+1 queries
    isbns_in_file: set[str] = set()
    for idx, row in enumerate(rows, start=1):
        row_data = _mapped_row(row, mapping, transform_cache, {"row": idx, "total": len(rows)})
        isbn = row_data.get("isbn")
        if isbn:
            isbns_in_file.add(str(isbn))

    existing_isbns: set[str] = set()
    if isbns_in_file:
        results = session.exec(
            select(Book.isbn).where(Book.user_id == user.id, col(Book.isbn).in_(isbns_in_file))
        ).all()
        existing_isbns = set(results)

    for idx, row in enumerate(rows, start=1):
        row_data = _mapped_row(row, mapping, transform_cache, {"row": idx, "total": len(rows)})
        isbn = row_data.get("isbn")
        if isbn and str(isbn) in existing_isbns:
            warnings.append(f"Row {idx}: ISBN already exists and may fail to import")

    return {
        "valid": len(errors) == 0,
        "row_count": len(rows),
        "warnings": warnings,
        "errors": errors,
    }


def preview_import(
    file_id: str,
    user: User,
    mapping: dict[str, ImportFieldConfig],
    limit: int = 5,
    require_acquisition_status: bool = False,
) -> dict:
    """Preview how a mapping and transforms will affect the first *limit* rows.

    Returns a dict with keys: preview_rows, row_count, errors.
    """
    assert user.id is not None
    parsed = load_parsed_upload(file_id, user.id)
    rows = parsed.get("rows", [])
    source_fields = set(parsed.get("source_fields", []))
    mapping = canonicalize_mapping(mapping)

    _warnings, mapping_errors = _validate_mapping(mapping, source_fields, require_acquisition_status)
    if mapping_errors:
        return {"preview_rows": [], "row_count": len(rows), "errors": mapping_errors}

    transform_cache = _build_transform_cache(mapping)
    preview_rows: list[dict] = []
    cover_safety_cache: dict[str, bool] = {}

    for idx, row in enumerate(rows[:limit], start=1):
        row_errors: list[str] = []
        row_warnings: list[str] = []
        row_data = _mapped_row(row, mapping, transform_cache, {"row": idx, "total": len(rows)}, row_errors)

        # Validate required fields and data types for preview
        title_value = row_data.get("title")
        title = str(title_value).strip() if title_value is not None else ""
        if not title:
            row_errors.append("Missing required field 'title'")

        cover_raw = row_data.get("cover_url")
        if cover_raw:
            cover_val = str(cover_raw).strip()
            # Same pre-flight check the simulation and the import itself run, so
            # a cover that will be skipped is visible on the row that causes it.
            refusal = classify_cover_url(cover_val, cover_safety_cache)
            if refusal is CoverRefusal.UNSUPPORTED_SCHEME:
                row_warnings.append(
                    "cover_url must be an HTTP(S) URL to an image; non-URL values will be ignored"
                )
            elif refusal is CoverRefusal.UNSAFE_ADDRESS:
                row_warnings.append(
                    "cover_url points at a private, internal, or unresolvable address; "
                    "this server will not request it and the cover will be skipped"
                )
            elif refusal is CoverRefusal.UNENCODABLE_URL:
                row_warnings.append(
                    "cover_url contains characters that cannot be handled; the cover will be skipped"
                )

        reading_status: ReadingStatus | None = None
        try:
            rating = _parse_rating(row_data.get("rating"))
            if rating is not None and (rating < 1 or rating > 5):
                row_warnings.append("Rating out of range, will be ignored")
            _parse_year(row_data.get("published_year"), "published_year")
            _parse_int(row_data.get("page_count"), "page_count")
            _parse_volume_number(row_data.get("volume_number"))
            _parse_series(row_data.get("series"))
            reading_status = _parse_reading_status(row_data.get("reading_status"))
            if require_acquisition_status:
                _parse_acquisition_status(row_data.get("acquisition_status"))
            _parse_medium(row_data.get("medium"))
            _normalize_language(
                None if row_data.get("language") is None else str(row_data.get("language"))
            )
            isbn_raw = row_data.get("isbn")
            if isbn_raw:
                normalize_isbn(str(isbn_raw))
        except ValueError as exc:
            row_errors.append(str(exc))

        date_added: datetime | None = None
        try:
            date_added = _parse_datetime(row_data.get("date_added"), "date_added")
        except ValueError as exc:
            row_errors.append(str(exc))

        date_started: datetime | None = None
        try:
            date_started = _parse_datetime(row_data.get("date_started"), "date_started")
        except ValueError as exc:
            row_errors.append(str(exc))

        date_finished: datetime | None = None
        try:
            date_finished = _parse_datetime(row_data.get("date_finished"), "date_finished")
        except ValueError as exc:
            row_errors.append(str(exc))

        if date_started and date_finished and date_started > date_finished:
            row_errors.append("date_started is after date_finished")

        if date_added and date_finished and date_added > date_finished:
            row_errors.append(
                "date_added is after date_finished; the book will appear "
                "as added after it was finished"
            )

        if reading_status == ReadingStatus.read and not date_finished:
            row_warnings.append(
                "Marked as 'read' but has no finished date; "
                "without a finish date the book will not count toward monthly statistics"
            )

        # Keep list values (e.g. JSON `authors`/`tags` arrays) as lists so the
        # preview renders them as JSON arrays; None is shown as an empty string.
        source_display = {k: v if v is not None else "" for k, v in row.items()}
        transformed_display = {k: v if v is not None else "" for k, v in row_data.items()}

        preview_rows.append({
            "row_number": idx,
            "source": source_display,
            "transformed": transformed_display,
            "errors": row_errors,
            "warnings": row_warnings,
        })

    return {"preview_rows": preview_rows, "row_count": len(rows), "errors": []}


async def execute_import(
    file_id: str,
    user: User,
    mapping: dict[str, ImportFieldConfig],
    session: Session,
    import_mode: str,
    create_progress_for_read: bool = False,
    require_acquisition_status: bool = False,
):
    """Execute an import, yielding progress and result events.

    Args:
        file_id: Upload file ID.
        user: Target user.
        mapping: Column mapping dict.
        session: Active DB session.
        import_mode: ``"rollback_all"`` or ``"continue_on_error"``.
        create_progress_for_read: Auto-create progress entries for read books.

    Yields:
        Dicts with event type and data.
    """
    assert user.id is not None
    parsed = load_parsed_upload(file_id, user.id)
    rows: list[dict] = parsed.get("rows", [])
    total = len(rows)
    imported = 0
    failed = 0
    failures: list[dict] = []
    cover_warnings = CoverWarningCollector(MAX_COVER_WARNINGS)
    cover_safety_cache: dict[str, bool] = {}

    yield {"event": "start", "total_rows": total}

    rollback_all = import_mode == "rollback_all"

    source_fields = set(parsed.get("source_fields", []))
    mapping = canonicalize_mapping(mapping)
    _warnings, mapping_errors = _validate_mapping(mapping, source_fields, require_acquisition_status)
    if mapping_errors:
        yield {"event": "error", "message": "; ".join(mapping_errors)}
        return

    transform_cache = _build_transform_cache(mapping)

    async with httpx.AsyncClient(timeout=15.0, follow_redirects=False) as client:
        # Row cover URLs come straight from user mapping data, so redirects are
        # re-validated per hop instead of being followed blindly by httpx.
        fetcher = SafeRedirectClient(client)
        for idx, row in enumerate(rows, start=1):
            try:
                row_transform_errors: list[str] = []
                row_data = _mapped_row(row, mapping, transform_cache, {"row": idx, "total": total}, row_transform_errors)
                if row_transform_errors:
                    raise ValueError(f"Transform error: {row_transform_errors[0]}")
                title_value = row_data.get("title")
                title = str(title_value).strip() if title_value is not None else ""
                if not title:
                    raise ValueError("Missing required field 'title'")

                rating = _parse_rating(row_data.get("rating"))
                if rating is not None and (rating < 1 or rating > 5):
                    rating = None
                elif rating is not None:
                    rating = normalize_rating(rating)

                reading_status = _parse_reading_status(row_data.get("reading_status"))
                acquisition_status = (
                    _parse_acquisition_status(row_data.get("acquisition_status"))
                    if require_acquisition_status
                    else AcquisitionStatus.owned
                )
                medium = _parse_medium(row_data.get("medium"))

                language = _normalize_language(
                    None if row_data.get("language") is None else str(row_data.get("language"))
                )
                date_errors: list[str] = []
                date_added: datetime | None = None
                try:
                    date_added = _parse_datetime(row_data.get("date_added"), "date_added")
                except ValueError as exc:
                    date_errors.append(str(exc))

                date_started: datetime | None = None
                try:
                    date_started = _parse_datetime(row_data.get("date_started"), "date_started")
                except ValueError as exc:
                    date_errors.append(str(exc))

                date_finished: datetime | None = None
                try:
                    date_finished = _parse_datetime(row_data.get("date_finished"), "date_finished")
                except ValueError as exc:
                    date_errors.append(str(exc))

                if date_errors:
                    raise ValueError("; ".join(date_errors))

                if date_started and date_finished and date_started > date_finished:
                    raise ValueError("date_started is after date_finished")

                if date_added and date_finished and date_added > date_finished:
                    raise ValueError(
                        "date_added is after date_finished; the book would appear "
                        "as added after it was finished"
                    )

                if reading_status == ReadingStatus.read and not date_finished:
                    raise ValueError("Marked as 'read' but has no finished date")

                cover_url = None
                raw_cover = row_data.get("cover_url")
                if raw_cover:
                    cover_candidate = str(raw_cover).strip()
                    # Cover URLs are untrusted input: require an http(s) scheme
                    # and reject targets that resolve to a loopback, private,
                    # link-local, or otherwise restricted address. A refused or
                    # unfetchable cover only loses that row's cover, it never
                    # fails the row or aborts the import. The refusal is recorded
                    # as a category, and the URL echoed back is the one read out
                    # of this row, never one learned from a response.
                    refusal = classify_cover_url(cover_candidate, cover_safety_cache)
                    if refusal is not None:
                        logger.warning(
                            "Skipping cover URL refused before it was requested (%s): %s",
                            refusal.value,
                            cover_candidate,
                        )
                        cover_warnings.add(idx, cover_candidate, refusal)
                    else:
                        outcome = await attempt_cover_download(
                            cover_candidate, settings.covers_dir, fetcher, user.id
                        )
                        if outcome.stored:
                            cover_url = f"/api/covers/{outcome.filename}"
                        elif outcome.reason is not None:
                            logger.warning(
                                "Skipping cover URL that could not be downloaded (%s): %s",
                                outcome.reason.value,
                                cover_candidate,
                            )
                            cover_warnings.add(idx, cover_candidate, outcome.reason)

                page_count = _parse_int(row_data.get("page_count"), "page_count")
                book = Book(
                    title=title,
                    subtitle=None if row_data.get("subtitle") in (None, "") else str(row_data.get("subtitle")),
                    series=_parse_series(row_data.get("series")),
                    volume_number=_parse_volume_number(row_data.get("volume_number")),
                    isbn=None if row_data.get("isbn") in (None, "") else str(row_data.get("isbn")),
                    cover_url=cover_url,
                    publisher=None if row_data.get("publisher") in (None, "") else str(row_data.get("publisher")),
                    published_year=_parse_year(row_data.get("published_year"), "published_year"),
                    page_count=page_count,  # ty: ignore[invalid-argument-type]
                    language=language,
                    notes=None if row_data.get("notes") in (None, "") else str(row_data.get("notes")),
                    blurb=None if row_data.get("blurb") in (None, "") else str(row_data.get("blurb")),
                    rating=rating,
                    reading_status=reading_status,
                    acquisition_status=acquisition_status,
                    medium=medium,
                    date_added=date_added or utcnow(),
                    date_started=date_started,
                    date_finished=date_finished,
                    user_id=user.id,
                )
                session.add(book)
                session.flush()
                assert book.id is not None

                initial_session = create_initial_session(session, book)

                sync_book_authors(
                    session,
                    user.id,
                    book.id,
                    parse_authors(row_data.get("authors")),
                )

                if create_progress_for_read and reading_status == ReadingStatus.read and page_count is not None and date_finished is not None:
                    log_date = date_finished
                    if log_date.tzinfo is None:
                        log_date = log_date.replace(tzinfo=timezone.utc)
                    progress_entry = ReadingProgress(
                        book_id=book.id,
                        user_id=user.id,
                        page=page_count,
                        created_at=log_date,
                        session_id=initial_session.id if initial_session else None,
                    )
                    session.add(progress_entry)

                sync_book_tags(
                    session,
                    user.id,
                    book.id,
                    None if row_data.get("tags") in (None, "") else row_data.get("tags"),
                )

                if not rollback_all:
                    session.commit()

                imported += 1
            except (ValueError, IntegrityError) as exc:
                failed += 1
                failures.append({"row": idx, "error": str(exc), "data": row})
                if rollback_all:
                    session.rollback()
                    yield {
                        "event": "error",
                        "message": f"Import failed on row {idx}: {exc}. All changes rolled back.",
                    }
                    return
                session.rollback()

            yield {
                "event": "progress",
                "processed": idx,
                "total": total,
                "percent": round((idx / total) * 100, 1) if total else 100.0,
            }

    if rollback_all:
        session.commit()

    yield {
        "event": "complete",
        "imported": imported,
        "failed": failed,
        "failures": failures,
        **cover_warnings.as_event_fields(),
    }


_BOOKSTATS_SOURCE_FIELDS: list[str] = [
    "Titel", "Autor(en)", "ISBN", "ASIN", "Erscheinungsjahr", "Genre",
    "Seitenanzahl", "Dauer (Stunden)", "Dauer (Minuten)", "Buchart", "Preis",
    "Erhalten als", "Lesestatus", "Lesebeginn", "Leseende", "Bewertung",
    "Kategorie", "Notizen", "Erhalten am",
]

_BOOKSTATS_AUTHORS_TRANSFORM = """\
raw = str(value).strip()
result = []
if not raw:
    return result
chunks = re.split(r';| & | and ', raw)
for chunk in chunks:
    chunk = chunk.strip()
    if not chunk:
        continue
    parts = []
    for p in chunk.split(','):
        p = p.strip()
        if p:
            parts.append(p)
    if len(parts) <= 1:
        result.append(chunk)
    elif len(parts) == 2:
        if parts[0].count(' ') == 0:
            result.append(parts[1] + ' ' + parts[0])
        else:
            result.append(parts[0])
            result.append(parts[1])
    elif len(parts) % 2 == 0:
        for i in range(0, len(parts), 2):
            result.append(parts[i + 1] + ' ' + parts[i])
    else:
        result.append(chunk)
return result"""

_BOOKSTATS_TAGS_TRANSFORM = """\
result = []
genre = str(value).strip()
if genre:
    result.append(genre)
kategorie = str(row.get('Kategorie', '')).strip()
if kategorie and kategorie.lower() != genre.lower():
    result.append(kategorie)
return result"""

_BOOKSTATS_READING_STATUS_TRANSFORM = """\
mapping = {'gelesen': 'read', 'am lesen': 'currently_reading', 'ungelesen': 'want_to_read', 'abgebrochen': 'did_not_finish'}
return mapping.get(str(value).strip().lower(), 'want_to_read')"""

_BOOKSTATS_ACQUISITION_TRANSFORM = """\
mapping = {'kauf': 'owned', 'geschenk': 'owned', 'leihe': 'borrowed'}
return mapping.get(str(value).strip().lower(), 'owned')"""

_BOOKSTATS_MEDIUM_TRANSFORM = """\
mapping = {'taschenbuch': 'Print', 'hardcover': 'Print', 'e-book': 'eBook', 'ebook': 'eBook', 'hörbuch': 'Audiobook', 'hoerbuch': 'Audiobook'}
return mapping.get(str(value).strip().lower())"""

_BOOKSTATS_RATING_TRANSFORM = """\
raw = str(value).strip()
if not raw:
    return None
if raw.count(',') == 1 and '.' not in raw:
    raw = raw.replace(',', '.')
if re.fullmatch(r'0+(\.0*)?', raw):
    return None
return raw"""

_BOOKSTATS_DATE_TRANSFORM = """\
raw = str(value).strip()
if not raw:
    return None
if raw.replace('.', '', 1).isdigit():
    return (datetime.datetime(1899, 12, 30) + datetime.timedelta(days=int(float(raw)))).strftime('%Y-%m-%d')
return raw"""


PREDEFINED_MAPPINGS: list[dict[str, Any]] = [
    {
        "id": -1,
        "name": "Goodreads Export",
        "source_fields": [
            "Book Id", "Title", "Author", "ISBN", "ISBN13",
            "Publisher", "Number of Pages", "Year Published",
            "Original Publication Year", "Date Read", "Date Added",
            "Exclusive Shelf", "My Review", "Bookshelves",
            "My Rating", "Average Rating", "Read Count",
        ],
        "mapping": {
            "title": {"source": "Title", "transform": None},
            "subtitle": {"source": "", "transform": None},
            "authors": {"source": "Author", "transform": None},
            "isbn": {"source": "ISBN13", "transform": "value.replace('=', '').replace('\"', '').strip() if value else None"},
            "publisher": {"source": "Publisher", "transform": None},
            "published_year": {
                "source": "Original Publication Year",
                "transform": "str(int(value)) if value and str(value).strip() else None",
            },
            "page_count": {
                "source": "Number of Pages",
                "transform": "str(int(value)) if value and str(value).strip() else None",
            },
            "language": {"source": "", "transform": None},
            "tags": {"source": "Bookshelves", "transform": None},
            "notes": {
                "source": "My Review", 
                "transform": "re.sub(r'<br\\s*/?>', '\\n', value, flags=re.IGNORECASE) if value else None",
            },
            "blurb": {"source": "", "transform": None},
            "rating": {
                "source": "My Rating",
                "transform": (
                    "raw = str(value).strip() if value is not None else ''\n"
                    "if not raw or re.fullmatch(r'0+(\.0*)?', raw):\n"
                    "    return None\n"
                    "return raw"
                ),
            },
            "reading_status": {
                "source": "Exclusive Shelf",
                "transform": (
                    "shelf_map = {'to-read': 'want_to_read', "
                    "'currently-reading': 'currently_reading', 'read': 'read', 'did-not-finish': 'did_not_finish'}\n"
                    "status = shelf_map.get(value.strip().lower(), 'want_to_read')\n"
                    "return status"
                ),
            },
            "date_started": {"source": "Date Added", "transform": "value.replace('/', '-') if value else None"},
            "date_finished": {
                "source": "Date Read",
                "transform": (
                    "df = None if not value or (row.get('Date Added') "
                    "and value < row['Date Added']) "
                    "else value.replace('/', '-')\n"
                    "# Uncomment the following lines, to add date_finished to \"Date Added + 1 day\" "
                    "in case Good Reads set status == \"read\" but did not provide a finish date\n"
                    "#if not df and row.get(\"Date Added\") and row.get(\"Exclusive Shelf\") == \"read\":\n"
                    "#\t# Fallback to date_added + 1\n"
                    "#\tfrom datetime import datetime, timedelta\n"
                    "#\treturn (datetime.strptime(row[\"Date Added\"], "
                    "\"%Y/%m/%d\") + timedelta(days=1)).strftime(\"%Y-%m-%d\")\n"
                    "return df"
                ),
            },
            "cover_url": {"source": "", "transform": None},
        },
    },
    {
        "id": -2,
        "name": "Bookstats Export",
        "source_fields": list(_BOOKSTATS_SOURCE_FIELDS),
        "mapping": {
            "title": {"source": "Titel", "transform": None},
            "authors": {"source": "Autor(en)", "transform": _BOOKSTATS_AUTHORS_TRANSFORM},
            "isbn": {"source": "ISBN", "transform": None},
            "published_year": {"source": "Erscheinungsjahr", "transform": None},
            "page_count": {"source": "Seitenanzahl", "transform": None},
            "tags": {"source": "Genre", "transform": _BOOKSTATS_TAGS_TRANSFORM},
            "reading_status": {"source": "Lesestatus", "transform": _BOOKSTATS_READING_STATUS_TRANSFORM},
            "acquisition_status": {"source": "Erhalten als", "transform": _BOOKSTATS_ACQUISITION_TRANSFORM},
            "medium": {"source": "Buchart", "transform": _BOOKSTATS_MEDIUM_TRANSFORM},
            "rating": {"source": "Bewertung", "transform": _BOOKSTATS_RATING_TRANSFORM},
            "date_started": {"source": "Lesebeginn", "transform": _BOOKSTATS_DATE_TRANSFORM},
            "date_finished": {"source": "Leseende", "transform": _BOOKSTATS_DATE_TRANSFORM},
            "date_added": {"source": "Erhalten am", "transform": _BOOKSTATS_DATE_TRANSFORM},
            "notes": {"source": "Notizen", "transform": None},
        },
    },
]


def get_predefined_mapping(mapping_id: int) -> dict[str, object] | None:
    """Return a predefined mapping by its negative ID, or None if not found."""
    for pm in PREDEFINED_MAPPINGS:
        if pm["id"] == mapping_id:
            return pm
    return None


def cleanup_temp_files(max_age_hours: int = 48) -> None:
    """Delete temporary import files older than *max_age_hours*.

    Args:
        max_age_hours: Maximum age in hours before a file is deleted.
    """
    root = Path(settings.import_temp_dir)
    if not root.exists():
        return
    cutoff = utcnow().timestamp() - (max_age_hours * 3600)
    for path in root.rglob("*.json"):
        try:
            if path.stat().st_mtime < cutoff:
                path.unlink(missing_ok=True)
        except OSError:
            continue
