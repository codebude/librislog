"""Unit tests for app.services.data_import module."""

import io
import json
import os
import zipfile
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from openpyxl import Workbook
from pytest import MonkeyPatch
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.config import settings
from app.models import AcquisitionStatus, Book, ReadingStatus, SERIES_MAX_LENGTH, User, UserRole
from app.schemas import ImportFieldConfig
from app.services import cover_import
from app.services import data_import as di
from app.services.cover_import import MAX_REDIRECT_HOPS
from app.services.cover_storage import CoverDownload, CoverRefusal
from app.services.authors import authors_list_for_book, sync_book_authors
from app.services.data_export import _serialize_datetime, build_export_zip
from app.services.tags import sync_book_tags, tags_list_for_book


# ── _display_value / _format_value_error ──────────────────────────────────────

def test_display_value_none() -> None:
    assert di._display_value(None) == "null"


def test_display_value_empty_string() -> None:
    assert di._display_value("") == '""'


def test_format_value_error_without_hint() -> None:
    msg = di._format_value_error("field", "expected", "value")
    assert "Hint" not in msg


# ── compute_schema_fingerprint ────────────────────────────────────────────────

def test_compute_schema_fingerprint() -> None:
    fp1 = di.compute_schema_fingerprint(["a", "b"])
    fp2 = di.compute_schema_fingerprint(["b", "a"])
    assert fp1 == fp2
    assert len(fp1) == 64


# ── _to_flat_row ──────────────────────────────────────────────────────────────

def test_to_flat_row_nested_dict_raises() -> None:
    with pytest.raises(ValueError, match="error.importNestedValuesNotSupported"):
        di._to_flat_row({"key": {"nested": 1}})


def test_to_flat_row_list_is_preserved() -> None:
    """List values are kept as-is so JSON author arrays survive flattening."""
    flat = di._to_flat_row({"author": ["Asimov, Isaac", "Robert Heinlein"]})
    assert flat["author"] == ["Asimov, Isaac", "Robert Heinlein"]


def test_canonicalize_mapping_renames_author_target() -> None:
    """Legacy 'author' targets map to the canonical 'authors' field."""
    from app.schemas import ImportFieldConfig

    canonical = di.canonicalize_mapping(
        {"title": ImportFieldConfig(source="Title"), "author": ImportFieldConfig(source="Author")}
    )
    assert set(canonical) == {"title", "authors"}
    assert canonical["authors"].source == "Author"


# ── parse_upload ──────────────────────────────────────────────────────────────

def test_parse_upload_empty_file() -> None:
    with pytest.raises(ValueError, match="error.importEmptyFile"):
        di.parse_upload(b"", "test.csv", 1)


def test_parse_upload_file_too_large(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "max_import_file_size_mb", 0)
    with pytest.raises(ValueError, match="error.importFileTooLarge"):
        di.parse_upload(b"x", "test.csv", 1)


def test_parse_upload_csv_missing_header() -> None:
    with pytest.raises(ValueError, match="error.importMissingHeader"):
        di.parse_upload(b"\n", "test.csv", 1)


def test_parse_upload_csv_custom_delimiter(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    csv = "Title;Author\nDune;Frank Herbert\n"
    result = di.parse_upload(csv.encode(), "test.csv", 1, delimiter=";")
    assert result["format"] == "csv"
    assert result["source_fields"] == ["Title", "Author"]
    assert result["sample_rows"][0] == {"Title": "Dune", "Author": "Frank Herbert"}


def test_parse_upload_csv_invalid_delimiter(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    with pytest.raises(ValueError, match="error.importInvalidDelimiter"):
        di.parse_upload(b"Title\nDune\n", "test.csv", 1, delimiter=";;")


def test_parse_upload_json_not_array() -> None:
    payload = json.dumps({"key": "value"}).encode()
    with pytest.raises(ValueError, match="error.importJsonMustBeArray"):
        di.parse_upload(payload, "test.json", 1)


def test_parse_upload_json_rows_not_objects() -> None:
    payload = json.dumps(["not_an_object"]).encode()
    with pytest.raises(ValueError, match="error.importJsonRowsMustBeObjects"):
        di.parse_upload(payload, "test.json", 1)


def test_parse_upload_json_flat_row_keys(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    payload = json.dumps([{"a": 1, "b": 2}]).encode()
    result = di.parse_upload(payload, "test.json", 1)
    assert result["format"] == "json"
    assert sorted(result["source_fields"]) == ["a", "b"]


def test_parse_upload_too_many_rows(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "max_import_row_count", 1)
    csv = "Title\nBook1\nBook2\n"
    with pytest.raises(ValueError, match="error.importTooManyRows"):
        di.parse_upload(csv.encode(), "test.csv", 1)


def test_parse_upload_unsupported_file_type() -> None:
    with pytest.raises(ValueError, match="error.importUnsupportedFileType"):
        di.parse_upload(b"x", "test.txt", 1)


# ── parse_upload: XLSX ────────────────────────────────────────────────────────

def _make_xlsx_bytes(rows: list[list[Any]], sheet_title: str = "Books") -> bytes:
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = sheet_title
    for row in rows:
        worksheet.append(row)
    buffer = BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def test_xlsx_cell_to_str_normalization() -> None:
    assert di._xlsx_cell_to_str(None) == ""
    assert di._xlsx_cell_to_str("text") == "text"
    assert di._xlsx_cell_to_str(4) == "4"
    assert di._xlsx_cell_to_str(4.0) == "4"
    assert di._xlsx_cell_to_str(3.5) == "3.5"
    assert di._xlsx_cell_to_str(True) == "True"
    assert di._xlsx_cell_to_str(datetime(2024, 1, 15, 10, 30)) == "2024-01-15T10:30:00"
    from datetime import date, time

    assert di._xlsx_cell_to_str(date(2024, 1, 15)) == "2024-01-15"
    assert di._xlsx_cell_to_str(time(10, 30)) == "10:30:00"


def test_parse_upload_xlsx_basic(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    content = _make_xlsx_bytes(
        [["Title", "Author", "Pages"], ["Dune", "Frank Herbert", 412]]
    )
    result = di.parse_upload(content, "books.xlsx", 1)
    assert result["format"] == "xlsx"
    assert result["sheet"] == "Books"
    assert result["source_fields"] == ["Title", "Author", "Pages"]
    assert result["row_count"] == 1
    assert result["sample_rows"][0] == {
        "Title": "Dune",
        "Author": "Frank Herbert",
        "Pages": "412",
    }


def test_parse_upload_xlsm_extension_uses_xlsx_parser(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    content = _make_xlsx_bytes([["Title"], ["Dune"]])
    result = di.parse_upload(content, "books.xlsm", 1)
    assert result["format"] == "xlsx"
    assert result["source_fields"] == ["Title"]


def test_parse_upload_xlsx_date_cell_is_iso_string(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    content = _make_xlsx_bytes([["Title", "Started"], ["Dune", datetime(2024, 1, 15, 9, 30)]])
    result = di.parse_upload(content, "books.xlsx", 1)
    assert result["sample_rows"][0]["Started"] == "2024-01-15T09:30:00"


def test_parse_upload_xlsx_skips_empty_rows(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    content = _make_xlsx_bytes([["Title"], ["Dune"], [None], [""], ["Messiah"]])
    result = di.parse_upload(content, "books.xlsx", 1)
    assert result["row_count"] == 2
    assert [row["Title"] for row in result["sample_rows"]] == ["Dune", "Messiah"]


def test_parse_upload_xlsx_trims_trailing_empty_header_columns(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    content = _make_xlsx_bytes([["Title", None, None], ["Dune", None, None]])
    result = di.parse_upload(content, "books.xlsx", 1)
    assert result["source_fields"] == ["Title"]
    assert result["sample_rows"][0] == {"Title": "Dune"}


def test_parse_upload_xlsx_empty_sheet_raises(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    content = _make_xlsx_bytes([])
    with pytest.raises(ValueError, match="error.importMissingHeader"):
        di.parse_upload(content, "books.xlsx", 1)


def test_parse_upload_xlsx_corrupt_file_raises(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    with pytest.raises(ValueError, match="error.importInvalidXlsxFile"):
        di.parse_upload(b"not-a-real-xlsx", "books.xlsx", 1)


def test_parse_upload_xlsx_too_many_rows(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "max_import_row_count", 1)
    content = _make_xlsx_bytes([["Title"], ["Book1"], ["Book2"]])
    with pytest.raises(ValueError, match="error.importTooManyRows"):
        di.parse_upload(content, "books.xlsx", 1)


def test_parse_upload_xlsx_uses_active_sheet(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    workbook = Workbook()
    workbook.active.title = "First"
    second = workbook.create_sheet("Second")
    second.append(["Title"])
    second.append(["FromSecond"])
    workbook.active = workbook.sheetnames.index("Second")
    buffer = BytesIO()
    workbook.save(buffer)

    result = di.parse_upload(buffer.getvalue(), "books.xlsx", 1)
    assert result["sheet"] == "Second"
    assert result["sample_rows"][0]["Title"] == "FromSecond"


def test_parse_upload_temp_file_create_failed(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    # Force FileExistsError on every attempt
    call_count = 0

    def _always_exists(*args: Any, **kwargs: Any) -> Any:
        nonlocal call_count
        call_count += 1
        raise FileExistsError("exists")

    monkeypatch.setattr(Path, "open", _always_exists)
    with pytest.raises(ValueError, match="error.importTempFileCreateFailed"):
        di.parse_upload(b"Title\nBook\n", "test.csv", 1)
    assert call_count == 5


# ── load_parsed_upload / delete_parsed_upload ─────────────────────────────────

def test_load_parsed_upload_missing_file() -> None:
    with pytest.raises(FileNotFoundError, match="error.importFileNotFound"):
        di.load_parsed_upload("nonexistent", 1)


def test_delete_parsed_upload_missing_ok(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    # Should not raise
    di.delete_parsed_upload("missing", 1)


# ── suggest_mapping ───────────────────────────────────────────────────────────

def test_suggest_mapping_direct_alias() -> None:
    # "book title" should directly match via _ALIASES
    result = di.suggest_mapping(["book title"])
    assert result["title"].source == "book title"


def test_suggest_mapping_compact_match() -> None:
    # "booktitle" should match "book title" -> "title"
    result = di.suggest_mapping(["booktitle"])
    assert result["title"].source == "booktitle"


def test_suggest_mapping_no_match() -> None:
    result = di.suggest_mapping(["unknown_field"])
    assert "unknown_field" not in {cfg.source for cfg in result.values()}


def test_suggest_mapping_series_and_volume_aliases() -> None:
    """The two series columns are recognised under the names exporters use."""
    for source, target in (
        ("series", "series"),
        ("volume", "volume_number"),
        ("volume number", "volume_number"),
        ("volume_number", "volume_number"),
        ("tome", "volume_number"),
    ):
        result = di.suggest_mapping([source])
        assert result[target].source == source, source


# ── _parse_int ────────────────────────────────────────────────────────────────

def test_parse_int_whitespace_only() -> None:
    assert di._parse_int("   ", "field") is None


def test_parse_int_decimal_raises() -> None:
    with pytest.raises(ValueError, match="Whole numbers only"):
        di._parse_int("3.14", "field")


def test_parse_int_invalid_raises() -> None:
    with pytest.raises(ValueError, match="Use digits only"):
        di._parse_int("abc", "field")


# ── _parse_volume_number ──────────────────────────────────────────────────────

def test_parse_volume_number_accepts_a_plain_number() -> None:
    assert di._parse_volume_number("3") == 3


def test_parse_volume_number_strips_surrounding_spaces() -> None:
    assert di._parse_volume_number(" 3 ") == 3


def test_parse_volume_number_zero_is_a_volume() -> None:
    """D8: ``0`` is a value a book may keep, not an empty cell."""
    assert di._parse_volume_number("0") == 0


@pytest.mark.parametrize("value", [None, "", "   "])
def test_parse_volume_number_empty_is_unset(value: str | None) -> None:
    assert di._parse_volume_number(value) is None


def test_parse_volume_number_refuses_a_negative() -> None:
    """The owner ruled a volume number cannot be negative; an import is no exception."""
    with pytest.raises(ValueError, match="volume_number"):
        di._parse_volume_number("-2")


def test_parse_volume_number_refuses_a_decimal() -> None:
    with pytest.raises(ValueError, match="Whole numbers only"):
        di._parse_volume_number("2.5")


def test_parse_volume_number_refuses_text() -> None:
    with pytest.raises(ValueError, match="Use digits only"):
        di._parse_volume_number("tome II")


# ── _parse_year ───────────────────────────────────────────────────────────────

def test_parse_year_from_date_string() -> None:
    assert di._parse_year("2024-05-20", "field") == 2024


def test_parse_year_whitespace_only() -> None:
    assert di._parse_year("   ", "field") is None


def test_parse_year_no_year_found() -> None:
    with pytest.raises(ValueError, match="a year"):
        di._parse_year("no year here", "field")


# ── _parse_datetime ───────────────────────────────────────────────────────────

def test_parse_datetime_datetime_object() -> None:
    dt = datetime(2024, 1, 15, 10, 30, tzinfo=timezone.utc)
    result = di._parse_datetime(dt, "field")
    assert result == dt


def test_parse_datetime_z_suffix() -> None:
    result = di._parse_datetime("2024-01-15T10:30:00Z", "field")
    assert result == datetime(2024, 1, 15, 10, 30, tzinfo=timezone.utc)


def test_parse_datetime_invalid_iso() -> None:
    with pytest.raises(ValueError, match="ISO date or datetime"):
        di._parse_datetime("not-a-date", "field")


# ── _normalize_language ───────────────────────────────────────────────────────

def test_normalize_language_empty_after_strip() -> None:
    assert di._normalize_language("   ") is None


def test_normalize_language_not_two_chars() -> None:
    with pytest.raises(ValueError, match="2-letter ISO code"):
        di._normalize_language("ENG")


def test_normalize_language_not_alpha() -> None:
    with pytest.raises(ValueError, match="2-letter ISO code"):
        di._normalize_language("E1")


def test_normalize_language_valid() -> None:
    assert di._normalize_language("en") == "EN"


# ── _parse_reading_status ─────────────────────────────────────────────────────

def test_parse_reading_status_invalid() -> None:
    with pytest.raises(ValueError, match="reading_status"):
        di._parse_reading_status("invalid_status")


# ── _mapped_row ───────────────────────────────────────────────────────────────

def test_mapped_row_skips_empty_source() -> None:
    result = di._mapped_row(
        {"A": "1"},
        {"title": ImportFieldConfig(source=""), "author": ImportFieldConfig(source="B")},
        {},
        {},
    )
    assert result == {"author": ""}  # row.get("B") returns None -> ""


def test_mapped_row_array_authors_skips_transform() -> None:
    """A list source mapped to `authors` bypasses the transform (scalar-only)."""
    result = di._mapped_row(
        {"A": ["Neil Gaiman", "Terry Pratchett"]},
        {"authors": ImportFieldConfig(source="A", transform="value.upper()")},
        {},
        {},
    )
    assert result == {"authors": ["Neil Gaiman", "Terry Pratchett"]}


def test_mapped_row_transform_returning_list_kept_for_authors() -> None:
    """A transform that returns a list (e.g. value.split(';')) stays a list for
    the adaptive `authors` target, so the preview renders a JSON array."""
    transform_cache = di._build_transform_cache(
        {"authors": ImportFieldConfig(source="A", transform="value.split(';')")}
    )
    result = di._mapped_row(
        {"A": "Doe, Jane; Mike; mansarde"},
        {"authors": ImportFieldConfig(source="A", transform="value.split(';')")},
        transform_cache,
        {},
    )
    assert result == {"authors": ["Doe, Jane", " Mike", " mansarde"]}


def test_mapped_row_transform_returning_list_kept_for_tags() -> None:
    """Same list pass-through applies to the adaptive `tags` target."""
    transform_cache = di._build_transform_cache(
        {"tags": ImportFieldConfig(source="A", transform="value.split(',')")}
    )
    result = di._mapped_row(
        {"A": "fantasy,humor"},
        {"tags": ImportFieldConfig(source="A", transform="value.split(',')")},
        transform_cache,
        {},
    )
    assert result == {"tags": ["fantasy", "humor"]}


def test_mapped_row_transform_returning_list_stringified_for_scalar_target() -> None:
    """A list result on a non-adaptive target (e.g. title) is stringified."""
    transform_cache = di._build_transform_cache(
        {"title": ImportFieldConfig(source="A", transform="value.split(' ')")}
    )
    result = di._mapped_row(
        {"A": "Dune Messiah"},
        {"title": ImportFieldConfig(source="A", transform="value.split(' ')")},
        transform_cache,
        {},
    )
    assert result == {"title": "['Dune', 'Messiah']"}


# ── _validate_mapping ─────────────────────────────────────────────

def test_validate_mapping_empty_mapping() -> None:
    warnings, errors = di._validate_mapping({}, {"A"})
    assert any("title" in e for e in errors)


def test_validate_mapping_invalid_targets() -> None:
    mapping = {"title": ImportFieldConfig(source="A"), "invalid_field": ImportFieldConfig(source="B")}
    warnings, errors = di._validate_mapping(mapping, {"A", "B"})
    assert any("Invalid mapping target" in e for e in errors)


def test_validate_mapping_source_missing() -> None:
    mapping = {"title": ImportFieldConfig(source="A"), "author": ImportFieldConfig(source="C")}
    warnings, errors = di._validate_mapping(mapping, {"A"})
    assert any("Mapped source field missing in file: C" in w for w in warnings)


def test_validate_mapping_transform_invalid() -> None:
    mapping = {"title": ImportFieldConfig(source="A", transform="bad syntax {{")}
    warnings, errors = di._validate_mapping(mapping, {"A"})
    assert any(e.startswith("\x1ftitle\x1f") for e in errors)


def test_validate_mapping_transform_valid() -> None:
    mapping = {
        "title": ImportFieldConfig(source="A", transform="value.upper()"),
        "acquisition_status": ImportFieldConfig(source="B"),
    }
    warnings, errors = di._validate_mapping(mapping, {"A", "B"})
    assert len(errors) == 0


def test_validate_mapping_requires_acquisition_status() -> None:
    _warnings, errors = di._validate_mapping(
        {"title": ImportFieldConfig(source="A")}, {"A"}, require_acquisition_status=True
    )
    assert "Mapping missing required field: acquisition_status" in errors


def test_parse_acquisition_status_rejects_invalid_value() -> None:
    with pytest.raises(ValueError, match="acquisition_status"):
        di._parse_acquisition_status("wishlist")


# ── preview_import ────────────────────────────────────────────────────────────

def test_preview_import_json_lists_render_as_arrays(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """JSON `authors`/`tags` arrays stay arrays in the preview, and the
    canonical `authors` target (not legacy `author`) is shown."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [
            {
                "title": "Good Omens",
                "author": "Neil Gaiman; Terry Pratchett",
                "authors": ["Neil Gaiman", "Terry Pratchett"],
                "tags": ["fantasy", "humor"],
                "page_count": 288,
                "reading_status": "want_to_read",
            }
        ],
        "source_fields": ["title", "author", "authors", "tags", "page_count", "reading_status"],
    }
    file_id = "test_preview_lists"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    mapping = di.suggest_mapping(list(payload["source_fields"]))
    result = di.preview_import(file_id, user, mapping)
    assert len(result["preview_rows"]) == 1
    row = result["preview_rows"][0]

    # Source keeps raw file values: author string stays a string, lists stay lists.
    assert row["source"]["author"] == "Neil Gaiman; Terry Pratchett"
    assert row["source"]["authors"] == ["Neil Gaiman", "Terry Pratchett"]
    assert row["source"]["tags"] == ["fantasy", "humor"]

    # Transformed shows only the canonical `authors` target, as an array.
    assert "author" not in row["transformed"]
    assert row["transformed"]["authors"] == ["Neil Gaiman", "Terry Pratchett"]
    assert row["transformed"]["tags"] == ["fantasy", "humor"]


def test_preview_import_basic(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "author": "Author"}],
        "source_fields": ["title", "author"],
    }
    file_id = "test_preview"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.preview_import(
        file_id, user, {"title": ImportFieldConfig(source="title"), "author": ImportFieldConfig(source="author")}
    )
    assert len(result["preview_rows"]) == 1
    assert result["preview_rows"][0]["transformed"]["title"] == "Book"
    assert result["row_count"] == 1


def test_preview_import_with_transform(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "book", "author": "author"}],
        "source_fields": ["title", "author"],
    }
    file_id = "test_preview_transform"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.preview_import(
        file_id,
        user,
        {
            "title": ImportFieldConfig(source="title", transform="value.upper()"),
            "author": ImportFieldConfig(source="author"),
        },
    )
    assert result["preview_rows"][0]["transformed"]["title"] == "BOOK"


def test_preview_import_mapping_errors(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book"}],
        "source_fields": ["title"],
    }
    file_id = "test_preview_errors"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.preview_import(file_id, user, {"invalid_target": ImportFieldConfig(source="title")})
    assert len(result["preview_rows"]) == 0
    assert len(result["errors"]) > 0


# ── validate_import ───────────────────────────────────────────────────────────

def _require(value: int | None) -> int:
    assert value is not None
    return value


def _create_test_user(session: Session) -> User:
    """Create and return a test user for import tests."""
    from app.auth import get_password_hash
    user = User(
        firstname="Test",
        lastname="User",
        email="test_data_import@example.com",
        role=UserRole.user,
        hashed_password=get_password_hash("secret123"),
    )
    session.add(user)
    session.commit()
    session.refresh(user)
    assert user.id is not None
    return user


def test_validate_import_rating_out_of_range(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "rating": "99"}],
        "source_fields": ["title", "rating"],
    }
    file_id = "test_rating"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.validate_import(file_id, user, {"title": ImportFieldConfig(source="title"), "rating": ImportFieldConfig(source="rating")}, session)
    assert any("rating out of range" in w for w in result["warnings"])


def test_validate_import_date_started_after_finished(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "started": "2024-02-01", "finished": "2024-01-01"}],
        "source_fields": ["title", "started", "finished"],
    }
    file_id = "test_dates"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.validate_import(file_id, user, {"title": ImportFieldConfig(source="title"), "date_started": ImportFieldConfig(source="started"), "date_finished": ImportFieldConfig(source="finished")}, session)
    assert any("date_started is after date_finished" in e for e in result["errors"])


def test_validate_import_progress_warning_no_pages(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "status": "read"}],
        "source_fields": ["title", "status"],
    }
    file_id = "test_progress"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.validate_import(
        file_id, user, {"title": ImportFieldConfig(source="title"), "reading_status": ImportFieldConfig(source="status")}, session, create_progress_for_read=True
    )
    assert any("marked as 'read' but has no page count" in w for w in result["warnings"])


def test_validate_import_isbn_already_exists(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    # Create existing book with ISBN
    existing = Book(title="Existing", isbn="1234567890", user_id=user.id)
    session.add(existing)
    session.commit()

    payload = {
        "rows": [{"title": "Book", "isbn": "1234567890"}],
        "source_fields": ["title", "isbn"],
    }
    file_id = "test_isbn"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.validate_import(file_id, user, {"title": ImportFieldConfig(source="title"), "isbn": ImportFieldConfig(source="isbn")}, session)
    assert any("ISBN already exists" in w for w in result["warnings"])


def test_validate_import_no_isbns(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    """Cover the path where isbns_in_file is empty (no DB query)."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book"}],
        "source_fields": ["title"],
    }
    file_id = "test_no_isbn"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.validate_import(file_id, user, {"title": ImportFieldConfig(source="title")}, session)
    assert result["valid"] is True


def test_validate_import_missing_title(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": ""}],
        "source_fields": ["title"],
    }
    file_id = "test_missing_title"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.validate_import(file_id, user, {"title": ImportFieldConfig(source="title")}, session)
    assert any("missing required field 'title'" in e for e in result["errors"])


def test_validate_import_value_error_caught(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "pages": "abc"}],
        "source_fields": ["title", "pages"],
    }
    file_id = "test_value_error"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.validate_import(file_id, user, {"title": ImportFieldConfig(source="title"), "page_count": ImportFieldConfig(source="pages")}, session)
    assert any("Row 1:" in e for e in result["errors"])


def test_validate_import_cover_url_warns_on_non_url(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "cover": "/local/path/image.jpg"}],
        "source_fields": ["title", "cover"],
    }
    file_id = "test_cover_nonurl"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.validate_import(
        file_id, user, {"title": ImportFieldConfig(source="title"), "cover_url": ImportFieldConfig(source="cover")}, session
    )
    assert any("cover_url must be an HTTP(S) URL" in w for w in result["warnings"])


def test_validate_import_cover_url_accepts_valid_url(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    # The validation step now checks the cover address before it is fetched,
    # which resolves the hostname. Keep the test hermetic by pinning DNS to a
    # public address.
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "cover": "https://example.com/cover.jpg"}],
        "source_fields": ["title", "cover"],
    }
    file_id = "test_cover_valid"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.validate_import(
        file_id, user, {"title": ImportFieldConfig(source="title"), "cover_url": ImportFieldConfig(source="cover")}, session
    )
    assert not any("cover_url" in w for w in result["warnings"])


# ── validate_import and preview_import cover address warnings ─────────────────

#: A cover cell pointing at a private host, as a spreadsheet would hold it.
_INTERNAL_COVER: str = "http://192.168.1.20/covers/dune.jpg"


def _write_cover_rows(user: User, file_id: str, rows: list[dict[str, Any]]) -> None:
    """Persist a parsed upload of title plus cover rows for the preview tests."""
    _write_cover_upload(user, file_id, rows)


def test_validate_import_warns_on_unsafe_cover_url(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    """The simulation names the row whose cover sits on an internal host."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    _write_cover_rows(
        user,
        "validate_unsafe_cover",
        [
            {"title": "Fine", "cover": "https://covers.example.com/good.jpg"},
            {"title": "Internal", "cover": _INTERNAL_COVER},
        ],
    )

    result = di.validate_import(
        file_id="validate_unsafe_cover",
        user=user,
        mapping={"title": ImportFieldConfig(source="title"), "cover_url": ImportFieldConfig(source="cover")},
        session=session,
    )

    assert result["valid"] is True
    unsafe_warnings = [w for w in result["warnings"] if "private, internal, or unresolvable" in w]
    assert len(unsafe_warnings) == 1, result["warnings"]
    assert unsafe_warnings[0].startswith("Row 2:")


def test_validate_import_unsafe_cover_warning_names_no_internal_host(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """The pre-import warning quotes no address, internal or otherwise."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    _write_cover_rows(user, "validate_no_leak", [{"title": "Internal", "cover": "http://10.9.8.7/c.jpg"}])

    result = di.validate_import(
        file_id="validate_no_leak",
        user=user,
        mapping={"title": ImportFieldConfig(source="title"), "cover_url": ImportFieldConfig(source="cover")},
        session=session,
    )

    assert any("private, internal, or unresolvable" in w for w in result["warnings"])
    assert "10.9.8.7" not in json.dumps(result)


def test_validate_import_warns_on_unresolvable_cover_host(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A cover host that does not resolve is warned about, not an error."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    import socket as socket_module

    def _fail(*_args: Any, **_kwargs: Any) -> list[Any]:
        raise socket_module.gaierror("name or service not known")

    monkeypatch.setattr(cover_import.socket, "getaddrinfo", _fail)
    user = _create_test_user(session)
    _write_cover_rows(user, "validate_unresolved", [{"title": "Typo", "cover": "https://nope.invalid/c.jpg"}])

    result = di.validate_import(
        file_id="validate_unresolved",
        user=user,
        mapping={"title": ImportFieldConfig(source="title"), "cover_url": ImportFieldConfig(source="cover")},
        session=session,
    )

    assert result["valid"] is True
    assert any("private, internal, or unresolvable" in w for w in result["warnings"])


def test_validate_import_resolves_a_host_once_for_repeated_cover_hosts(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """The cover address check is memoized per host, so large files stay usable."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    lookups: list[str] = []

    def _counting(host: Any, *_args: Any, **_kwargs: Any) -> list[Any]:
        lookups.append(str(host))
        return [(None, None, None, None, ("93.184.216.34", 443))]

    monkeypatch.setattr(cover_import.socket, "getaddrinfo", _counting)
    user = _create_test_user(session)
    _write_cover_rows(
        user,
        "validate_dns_cache",
        [
            {"title": "One", "cover": "https://covers.example.com/one.jpg"},
            {"title": "Two", "cover": "https://covers.example.com/two.jpg"},
            {"title": "Three", "cover": "https://covers.example.com/three.jpg"},
        ],
    )

    di.validate_import(
        file_id="validate_dns_cache",
        user=user,
        mapping={"title": ImportFieldConfig(source="title"), "cover_url": ImportFieldConfig(source="cover")},
        session=session,
    )

    assert lookups == ["covers.example.com"]


def test_preview_import_warns_on_unsafe_cover_row(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    """The per row preview flags the unsafe cover on the row that carries it."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    _write_cover_rows(
        user,
        "preview_unsafe_cover",
        [
            {"title": "Fine", "cover": "https://covers.example.com/good.jpg"},
            {"title": "Internal", "cover": _INTERNAL_COVER},
        ],
    )

    result = di.preview_import(
        file_id="preview_unsafe_cover",
        user=user,
        mapping={"title": ImportFieldConfig(source="title"), "cover_url": ImportFieldConfig(source="cover")},
        limit=5,
    )

    first, second = result["preview_rows"][0], result["preview_rows"][1]
    assert first["warnings"] == []
    assert any("private, internal, or unresolvable" in w for w in second["warnings"])


def test_preview_import_warns_on_non_url_cover_row(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    """The per row preview keeps flagging a cover that is not an HTTP(S) URL."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    _write_cover_rows(user, "preview_non_url", [{"title": "Local", "cover": "file:///home/me/cover.jpg"}])

    result = di.preview_import(
        file_id="preview_non_url",
        user=user,
        mapping={"title": ImportFieldConfig(source="title"), "cover_url": ImportFieldConfig(source="cover")},
        limit=5,
    )

    assert any("must be an HTTP(S) URL" in w for w in result["preview_rows"][0]["warnings"])


# ── execute_import ────────────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_execute_import_mapping_errors(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book"}],
        "source_fields": ["title"],
    }
    file_id = "test_exec_map"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    events = []
    async for event in di.execute_import(
        file_id, user, {"invalid_target": ImportFieldConfig(source="title")}, session, "continue_on_error"
    ):
        events.append(event)
    assert any("Invalid mapping target" in e.get("message", "") for e in events)


@pytest.mark.anyio
async def test_execute_import_tags_list_and_multi_author(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    """A JSON backup with list tags and list authors (as exported) round-trips."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [
            {
                "title": "Good Omens",
                "author": "Neil Gaiman; Terry Pratchett",
                "tags": ["fantasy", "humor"],
                "page_count": "288",
                "reading_status": "want_to_read",
            }
        ],
        "source_fields": ["title", "author", "tags", "page_count", "reading_status"],
    }
    file_id = "test_exec_tags_list"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    mapping = {
        "title": ImportFieldConfig(source="title"),
        "author": ImportFieldConfig(source="author"),
        "tags": ImportFieldConfig(source="tags"),
        "page_count": ImportFieldConfig(source="page_count"),
        "reading_status": ImportFieldConfig(source="reading_status"),
    }
    events = []
    async for event in di.execute_import(file_id, user, mapping, session, "continue_on_error"):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1

    book = session.exec(select(Book).where(Book.user_id == user.id)).one()
    assert authors_list_for_book(session, book.id) == ["Neil Gaiman", "Terry Pratchett"]
    assert tags_list_for_book(session, book.id) == ["fantasy", "humor"]


@pytest.mark.anyio
async def test_execute_import_series_shapes(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """Series text is trimmed, an empty volume cell stays unset, and a series
    can exist without a volume."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [
            {"title": "The Name of the Wind", "series": " The Kingkiller Chronicle ",
             "volume_number": " 1 ", "reading_status": "want_to_read"},
            {"title": "The Wise Man's Fear", "series": "The Kingkiller Chronicle",
             "volume_number": "", "reading_status": "want_to_read"},
            {"title": "A Series Of Its Own", "series": "Solitary",
             "volume_number": "", "reading_status": "want_to_read"},
        ],
        "source_fields": ["title", "series", "volume_number", "reading_status"],
    }
    file_id = "test_exec_series_shapes"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    mapping = {
        "title": ImportFieldConfig(source="title"),
        "series": ImportFieldConfig(source="series"),
        "volume_number": ImportFieldConfig(source="volume_number"),
        "reading_status": ImportFieldConfig(source="reading_status"),
    }
    events = []
    async for event in di.execute_import(file_id, user, mapping, session, "continue_on_error"):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 3
    assert complete["failed"] == 0

    imported = {
        b.title: b for b in session.exec(select(Book).where(Book.user_id == user.id)).all()
    }
    assert imported["The Name of the Wind"].series == "The Kingkiller Chronicle"
    assert imported["The Name of the Wind"].volume_number == 1
    assert imported["The Wise Man's Fear"].series == "The Kingkiller Chronicle"
    assert imported["The Wise Man's Fear"].volume_number is None
    assert imported["A Series Of Its Own"].series == "Solitary"
    assert imported["A Series Of Its Own"].volume_number is None


@pytest.mark.anyio
async def test_execute_import_rejects_a_negative_volume(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A negative volume fails its row the way any other unreadable number does."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Impossible", "series": "Negative", "volume_number": "-2",
                  "reading_status": "want_to_read"}],
        "source_fields": ["title", "series", "volume_number", "reading_status"],
    }
    file_id = "test_exec_negative_volume"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    mapping = {
        "title": ImportFieldConfig(source="title"),
        "series": ImportFieldConfig(source="series"),
        "volume_number": ImportFieldConfig(source="volume_number"),
        "reading_status": ImportFieldConfig(source="reading_status"),
    }
    events = []
    async for event in di.execute_import(file_id, user, mapping, session, "continue_on_error"):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 0
    assert complete["failed"] == 1
    assert any("volume_number" in failure["error"] for failure in complete["failures"]), complete[
        "failures"
    ]
    assert session.exec(select(Book).where(Book.user_id == user.id)).all() == []


#: A series name one character longer than the column that stores it.
_OVER_LONG_SERIES = "x" * (SERIES_MAX_LENGTH + 1)


def _write_series_upload(user: User, tmp_path: Path, file_id: str, rows: list[dict]) -> None:
    """Write an import upload whose rows carry series and volume columns."""
    payload = {
        "rows": rows,
        "source_fields": ["title", "series", "volume_number", "reading_status"],
    }
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))


def _series_mapping() -> dict[str, ImportFieldConfig]:
    return {
        "title": ImportFieldConfig(source="title"),
        "series": ImportFieldConfig(source="series"),
        "volume_number": ImportFieldConfig(source="volume_number"),
        "reading_status": ImportFieldConfig(source="reading_status"),
    }


def test_validate_import_rejects_a_series_longer_than_the_column(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """The simulation refuses an over-long series the way it refuses a bad year.

    The pre-flight pass used to check every other field and skip this one, so the
    row only failed at the write, after the user had confirmed the import.
    """
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    _write_series_upload(
        user,
        tmp_path,
        "test_validate_over_long_series",
        [{"title": "Too Long", "series": _OVER_LONG_SERIES, "reading_status": "want_to_read"}],
    )

    result = di.validate_import("test_validate_over_long_series", user, _series_mapping(), session)
    assert result["valid"] is False
    assert any("series" in error for error in result["errors"]), result["errors"]


def test_preview_import_rejects_a_series_longer_than_the_column(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """The preview says so on the row, rather than showing a value that cannot be stored."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    _write_series_upload(
        user,
        tmp_path,
        "test_preview_over_long_series",
        [{"title": "Too Long", "series": _OVER_LONG_SERIES, "reading_status": "want_to_read"}],
    )

    result = di.preview_import("test_preview_over_long_series", user, _series_mapping())
    assert result["preview_rows"][0]["errors"], result["preview_rows"][0]
    assert any("series" in error for error in result["preview_rows"][0]["errors"])


@pytest.mark.anyio
async def test_execute_import_rejects_a_series_longer_than_the_column(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """The write itself refuses the row, so the database limit is never reached."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    _write_series_upload(
        user,
        tmp_path,
        "test_exec_over_long_series",
        [{"title": "Too Long", "series": _OVER_LONG_SERIES, "reading_status": "want_to_read"}],
    )

    events = []
    async for event in di.execute_import(
        "test_exec_over_long_series", user, _series_mapping(), session, "continue_on_error"
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 0
    assert complete["failed"] == 1
    assert any("series" in failure["error"] for failure in complete["failures"]), complete["failures"]
    assert session.exec(select(Book).where(Book.user_id == user.id)).all() == []


@pytest.mark.parametrize(
    ("label", "series_value"),
    [
        # Two array entries is the shape a person exports when a catalogue lists
        # several series for one book, and the one this refusal exists for.
        ("a list", ["Dune", "The Navigator"]),
        # A JSON object is the other container a file can actually carry. The
        # refusal message names both, so both are proved refused.
        ("an object", {"name": "Dune", "position": 1}),
    ],
    ids=["a list", "an object"],
)
@pytest.mark.anyio
async def test_execute_import_rejects_a_series_that_is_not_text(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch, label: str, series_value: object
) -> None:
    """A JSON row whose series is a container fails its row instead of storing the repr.

    ``authors`` and ``tags`` accept arrays on purpose; a series holds one name, so
    stringifying a container here used to shelve the book in a series named
    ``['Dune', 'The Navigator']``.
    """
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    file_id = f"test_exec_{label.replace(' ', '_')}_series"
    _write_series_upload(
        user,
        tmp_path,
        file_id,
        [{"title": "Omnibus", "series": series_value, "reading_status": "want_to_read"}],  # type: ignore[typeddict-item]
    )

    events = []
    async for event in di.execute_import(file_id, user, _series_mapping(), session, "continue_on_error"):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 0
    assert complete["failed"] == 1
    assert any("series" in failure["error"] for failure in complete["failures"]), complete["failures"]
    # The hint is asserted as well as the refusal, since the hint is the part a
    # person reads: it names every container the refusal covers, so a message that
    # says only "not a list" beside a JSON object fails here.
    assert all(
        "not a list, object, or set" in failure["error"] for failure in complete["failures"]
    ), complete["failures"]
    stored = session.exec(select(Book).where(Book.user_id == user.id)).all()
    assert stored == []


@pytest.mark.anyio
async def test_execute_import_stores_a_number_in_a_series_column_as_text(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A scalar in a series column is rendered to text, and that is the ruling.

    ``_mapped_row`` renders every non-container value with ``str`` before
    ``_parse_series`` sees it, so a JSON row whose series cell holds the number 42
    stores the name ``"42"``. The refusal covers containers, never a scalar: a CSV
    cell is a string whatever the exporter meant, and a number standing in a series
    column is nearer a name than a container, so the alternative was to lose the one
    thing the row says about where the book sits. Pinned because the behaviour is now
    written down in ``_parse_series``, and a written decision that nothing tests is a
    decision that can be undone by accident.
    """
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    _write_series_upload(
        user,
        tmp_path,
        "test_exec_numeric_series",
        [{"title": "Numeric Series", "series": 42, "reading_status": "want_to_read"}],
    )

    events = []
    async for event in di.execute_import(
        "test_exec_numeric_series", user, _series_mapping(), session, "continue_on_error"
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1, complete["failures"]
    assert complete["failed"] == 0
    stored = session.exec(select(Book).where(Book.user_id == user.id)).all()
    assert [book.series for book in stored] == ["42"]


@pytest.mark.anyio
async def test_execute_import_stores_a_volume_number_of_zero(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A file that says volume 0 stores 0, not the absence of a volume.

    The export side has its own test in ``test_data.py``; this is the import half
    of the same round trip. Any ``... or None`` collapse on the way from the cell
    to the column turns a book that starts a series into a book with no place in
    it, and nothing else in the row says so.
    """
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    _write_series_upload(
        user,
        tmp_path,
        "test_exec_volume_zero",
        [{"title": "Stage Fright", "series": "Hannibal Books", "volume_number": "0",
          "reading_status": "want_to_read"}],
    )

    events = []
    async for event in di.execute_import(
        "test_exec_volume_zero", user, _series_mapping(), session, "continue_on_error"
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1, complete.get("failures")

    stored = session.exec(select(Book).where(Book.user_id == user.id)).all()
    assert [book.volume_number for book in stored] == [0]
    assert [book.series for book in stored] == ["Hannibal Books"]


def test_validate_and_preview_accept_a_volume_number_of_zero(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """The pre-flight passes a zero, so it cannot be the step that loses it."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    _write_series_upload(
        user,
        tmp_path,
        "test_validate_volume_zero",
        [{"title": "Stage Fright", "series": "Hannibal Books", "volume_number": "0",
          "reading_status": "want_to_read"}],
    )

    result = di.validate_import("test_validate_volume_zero", user, _series_mapping(), session)
    assert result["valid"] is True, result["errors"]
    preview = di.preview_import("test_validate_volume_zero", user, _series_mapping())
    assert preview["preview_rows"][0]["errors"] == []
    assert di._parse_volume_number("0") == 0


@pytest.mark.anyio
async def test_execute_import_full_library_json_round_trip(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """Export a full library as JSON and re-import it, verifying every field.

    Covers a fully-populated book, a multi-author/tagged book, and a minimal
    book, including ``date_added``.
    """
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    user_id = _require(user.id)

    # ── Source library ──────────────────────────────────────────────────────
    full = Book(
        title="Dune",
        subtitle="A sci-fi classic",
        series="Dune",
        volume_number=1,
        isbn="9780441013593",
        publisher="Ace Books",
        published_year=1965,
        page_count=412,
        language="EN",
        notes="Spice must flow.",
        blurb="A desert planet, a young duke, and a spice that grants prescience.",
        rating=5,
        reading_status=ReadingStatus.read,
        acquisition_status=AcquisitionStatus.not_owned_anymore,
        date_added=datetime(2024, 12, 1, 8, 0, tzinfo=timezone.utc),
        date_started=datetime(2025, 1, 10, 9, 30, tzinfo=timezone.utc),
        date_finished=datetime(2025, 1, 20, 21, 45, tzinfo=timezone.utc),
        user_id=user.id,
    )
    multi = Book(
        title="Good Omens",
        subtitle=None,
        isbn="9780060853983",
        publisher="William Morrow",
        published_year=1990,
        page_count=288,
        language="EN",
        notes=None,
        blurb="An angel, a demon, and an approaching apocalypse.",
        rating=4,
        reading_status=ReadingStatus.want_to_read,
        acquisition_status=AcquisitionStatus.digital_access,
        date_started=None,
        date_finished=None,
        user_id=user.id,
    )
    minimal = Book(
        title="Minimal",
        page_count=100,
        reading_status=ReadingStatus.want_to_read,
        acquisition_status=AcquisitionStatus.owned,
        user_id=user.id,
    )
    session.add_all([full, multi, minimal])
    session.flush()
    full_id = _require(full.id)
    multi_id = _require(multi.id)
    minimal_id = _require(minimal.id)

    sync_book_authors(session, user_id, full_id, ["Frank Herbert"])
    sync_book_tags(session, user_id, full_id, "sci-fi,classic")
    sync_book_authors(session, user_id, multi_id, ["Neil Gaiman", "Terry Pratchett"])
    sync_book_tags(session, user_id, multi_id, ["fantasy", "humor"])
    session.commit()

    # ── Export ───────────────────────────────────────────────────────────────
    zip_bytes, _ = build_export_zip(session, user, ["books"], "json", settings.covers_dir)
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        exported_rows = json.loads(zf.read("books.json"))
    assert len(exported_rows) == 3
    exported_by_title = {row["title"]: row for row in exported_rows}

    # Exported multi-author author string must be the "; "-joined form.
    assert exported_by_title["Good Omens"]["author"] == "Neil Gaiman; Terry Pratchett"
    assert exported_by_title["Good Omens"]["authors"] == ["Neil Gaiman", "Terry Pratchett"]
    assert exported_by_title["Good Omens"]["tags"] == ["fantasy", "humor"]

    # Remove the source library so only the imported copies remain.
    for book in (full, multi, minimal):
        session.delete(book)
    session.commit()

    # ── Re-import the exported rows ──────────────────────────────────────────
    file_id = "roundtrip_full"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"rows": exported_rows, "source_fields": list(exported_rows[0].keys())})
    )

    mapping = {
        field: ImportFieldConfig(source=field)
        for field in (
            "title",
            "subtitle",
            "series",
            "volume_number",
            "author",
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
            "date_added",
            "date_started",
            "date_finished",
            "cover_url",
        )
    }
    events = []
    async for event in di.execute_import(
        file_id, user, mapping, session, "continue_on_error", require_acquisition_status=True
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 3
    assert complete["failed"] == 0

    imported = {
        b.title: b for b in session.exec(select(Book).where(Book.user_id == user.id)).all()
    }
    assert set(imported) == {"Dune", "Good Omens", "Minimal"}

    for title, row in exported_by_title.items():
        book = imported[title]
        assert book.subtitle == row["subtitle"]
        assert book.series == row["series"]
        assert book.volume_number == row["volume_number"]
        assert book.isbn == row["isbn"]
        assert book.publisher == row["publisher"]
        assert book.published_year == row["published_year"]
        assert book.page_count == row["page_count"]
        assert book.language == row["language"]
        assert book.notes == row["notes"]
        assert book.blurb == row["blurb"]
        assert book.rating == row["rating"]
        assert book.reading_status.value == row["reading_status"]
        assert book.acquisition_status.value == row["acquisition_status"]
        assert book.cover_url == row["cover_url"]
        assert _serialize_datetime(book.date_added) == row["date_added"]
        assert _serialize_datetime(book.date_started) == row["date_started"]
        assert _serialize_datetime(book.date_finished) == row["date_finished"]
        assert authors_list_for_book(session, book.id) == row["authors"]
        assert tags_list_for_book(session, book.id) == row["tags"]


@pytest.mark.anyio
async def test_execute_import_preserves_date_added(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A mapped ``date_added`` is used instead of the import timestamp."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [
            {
                "title": "Old Book",
                "date_added": "2020-06-01T10:00:00Z",
                "page_count": "100",
                "reading_status": "want_to_read",
                "acquisition_status": "owned",
            }
        ],
        "source_fields": ["title", "date_added", "page_count", "reading_status", "acquisition_status"],
    }
    file_id = "test_exec_date_added"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    mapping = {
        "title": ImportFieldConfig(source="title"),
        "date_added": ImportFieldConfig(source="date_added"),
        "page_count": ImportFieldConfig(source="page_count"),
        "reading_status": ImportFieldConfig(source="reading_status"),
        "acquisition_status": ImportFieldConfig(source="acquisition_status"),
    }
    events = []
    async for event in di.execute_import(
        file_id, user, mapping, session, "continue_on_error", require_acquisition_status=True
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1

    book = session.exec(select(Book).where(Book.user_id == user.id)).one()
    assert _serialize_datetime(book.date_added) == "2020-06-01T10:00:00Z"


@pytest.mark.anyio
async def test_execute_import_rating_out_of_range_set_to_none(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "rating": "99"}],
        "source_fields": ["title", "rating"],
    }
    file_id = "test_exec_rating"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    events = []
    async for event in di.execute_import(
        file_id, user, {"title": ImportFieldConfig(source="title"), "rating": ImportFieldConfig(source="rating")}, session, "continue_on_error"
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1


@pytest.mark.anyio
async def test_execute_import_date_started_after_finished(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "started": "2024-02-01", "finished": "2024-01-01"}],
        "source_fields": ["title", "started", "finished"],
    }
    file_id = "test_exec_dates"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    events = []
    async for event in di.execute_import(
        file_id, user, {"title": ImportFieldConfig(source="title"), "date_started": ImportFieldConfig(source="started"), "date_finished": ImportFieldConfig(source="finished")}, session, "continue_on_error"
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["failed"] == 1


@pytest.mark.anyio
async def test_execute_import_cover_download(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    # The cover URL is now checked before it is fetched, which resolves the
    # hostname. Keep the test hermetic by pinning DNS to a public address.
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "cover": "https://example.com/cover.jpg"}],
        "source_fields": ["title", "cover"],
    }
    file_id = "test_exec_cover"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    calls: list[tuple[str, str, int]] = []

    async def _fake_download(url: str, covers_dir: str, client: Any, user_id: int) -> CoverDownload:
        calls.append((url, covers_dir, user_id))
        return CoverDownload(filename="cover_123.jpg")

    monkeypatch.setattr(di, "attempt_cover_download", _fake_download)

    events = []
    async for event in di.execute_import(
        file_id, user, {"title": ImportFieldConfig(source="title"), "cover_url": ImportFieldConfig(source="cover")}, session, "continue_on_error"
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1

    # The URL must survive the safety gate and reach the downloader, and the
    # returned filename must land on the book as a local cover URL. A test that
    # only asserted "imported" would also pass when the gate refused the URL.
    assert calls == [("https://example.com/cover.jpg", str(tmp_path / "covers"), user.id)]
    book = session.exec(select(Book).where(Book.user_id == user.id)).one()
    assert book.cover_url == "/api/covers/cover_123.jpg"


# ── execute_import cover URL safety (SSRF) ────────────────────────────────────

#: Redirect status codes a fake server may answer with.
_FAKE_REDIRECT_STATUSES: frozenset[int] = frozenset({301, 302, 303, 307, 308})

#: A public address every hostname resolves to in these tests, so no DNS is used.
_PUBLIC_IP: str = "93.184.216.34"

#: The cover URL used by the row data below.
_COVER_URL: str = "https://covers.example.com/cover.jpg"

#: Body of the fake image response, large enough to pass the cover size check.
_COVER_BODY: bytes = b"X" * 10_000

_COVER_HEADERS: dict[str, str] = {"content-type": "image/jpeg"}


class _FakeRedirectResponse:
    """Minimal httpx response stub for redirect-chain tests."""

    def __init__(self, status_code: int = 200, headers: dict[str, str] | None = None, body: bytes = b"") -> None:
        self.status_code = status_code
        self.headers = headers or {}
        self.content = body
        self.is_success = 200 <= status_code < 300

    def raise_for_status(self) -> None:
        if not self.is_success:
            raise httpx.HTTPStatusError(
                "error",
                request=None,  # ty: ignore[invalid-argument-type]
                response=self,  # ty: ignore[invalid-argument-type]
            )


class _FakeRedirectClient:
    """Fake ``httpx.AsyncClient`` that records requests and serves route tables.

    Mirrors the client used by ``tests/test_cover_import.py``: it honours the
    ``follow_redirects`` flag it is constructed with, so a client built with
    ``follow_redirects=True`` would fetch a restricted redirect target on its
    own. The restricted-target tests below then record that hop in
    ``requested`` and fail, which keeps this module honest if the import loop
    ever hands redirect handling back to httpx.
    """

    def __init__(self, routes: dict[str, _FakeRedirectResponse]) -> None:
        self._routes = routes
        self.requested: list[str] = []
        self.follow_redirects = False

    async def __aenter__(self) -> "_FakeRedirectClient":
        return self

    async def __aexit__(self, *_exc_info: object) -> None:
        return None

    async def get(self, url: str, **_kwargs: Any) -> _FakeRedirectResponse:
        current = url
        while True:
            self.requested.append(current)
            response = self._routes.get(current, _FakeRedirectResponse(404, {}, b""))
            location = response.headers.get("location")
            if not (
                self.follow_redirects
                and location
                and response.status_code in _FAKE_REDIRECT_STATUSES
            ):
                return response
            current = _join_like_production(current, str(location))


def _join_like_production(base: str, location: str) -> str:
    """Resolve *location* against *base* the way ``_resolve_redirect`` does.

    Uses ``httpx.URL.join`` rather than ``urllib.parse.urljoin`` so the fake
    exercises the same relative-redirect resolution as the code under test.
    """
    target = httpx.URL(location)
    if target.is_relative_url:
        target = httpx.URL(base).join(target)
    return str(target)


def _install_fake_client(monkeypatch: MonkeyPatch, client: _FakeRedirectClient) -> dict[str, Any]:
    """Route the cover client of ``execute_import`` to *client*.

    Returns the kwargs ``execute_import`` built the client with, so a test can
    pin the redirect policy it asks httpx for.
    """
    captured: dict[str, Any] = {}

    def _factory(**kwargs: Any) -> _FakeRedirectClient:
        captured.update(kwargs)
        client.follow_redirects = bool(kwargs.get("follow_redirects", False))
        return client

    monkeypatch.setattr(di.httpx, "AsyncClient", _factory)
    return captured


def _resolve_every_host_publicly(monkeypatch: MonkeyPatch) -> None:
    """Make the DNS checks in ``cover_import`` resolve to a public address."""
    monkeypatch.setattr(
        cover_import.socket,
        "getaddrinfo",
        lambda *_args, **_kwargs: [(None, None, None, None, (_PUBLIC_IP, 443))],
    )


def _redirect(location: str) -> _FakeRedirectResponse:
    """A 302 response pointing at *location*."""
    return _FakeRedirectResponse(302, {"location": location}, b"")


def _image() -> _FakeRedirectResponse:
    """A successful image response."""
    return _FakeRedirectResponse(200, _COVER_HEADERS, _COVER_BODY)


def _stored_cover_names(tmp_path: Path) -> list[str]:
    """Every file name under ``tmp_path/covers``, for "nothing stored" checks."""
    covers = tmp_path / "covers"
    if not covers.exists():
        return []
    return sorted(p.name for p in covers.iterdir())


def _write_cover_upload(user: User, file_id: str, rows: list[dict[str, Any]]) -> None:
    """Persist a parsed upload whose rows carry the given ``cover`` column."""
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"rows": rows, "source_fields": ["title", "cover"]})
    )


_COVER_MAPPING: dict[str, ImportFieldConfig] = {
    "title": ImportFieldConfig(source="title"),
    "cover_url": ImportFieldConfig(source="cover"),
}


async def _run_cover_import(
    file_id: str,
    user: User,
    session: Session,
    import_mode: str = "continue_on_error",
) -> list[dict[str, Any]]:
    """Run ``execute_import`` with the cover mapping and collect its events."""
    events: list[dict[str, Any]] = []
    async for event in di.execute_import(
        file_id, user, dict(_COVER_MAPPING), session, import_mode
    ):
        events.append(event)
    return events


def _books_by_title(session: Session, user: User) -> dict[str, Book]:
    """Imported books of *user*, keyed by title."""
    return {
        book.title: book
        for book in session.exec(select(Book).where(Book.user_id == user.id)).all()
    }


@pytest.mark.anyio
@pytest.mark.parametrize(
    "restricted_target",
    [
        "http://127.0.0.1:8000/cover.jpg",
        "http://localhost:8000/cover.jpg",
        "http://[::1]/cover.jpg",
        "http://10.0.0.5/cover.jpg",
        "http://192.168.1.20/cover.jpg",
        "http://169.254.169.254/latest/meta-data/cover.jpg",
        "http://172.16.0.9/cover.jpg",
    ],
)
async def test_execute_import_rejects_cover_redirect_to_restricted_target(
    session: Session,
    tmp_path: Path,
    monkeypatch: MonkeyPatch,
    restricted_target: str,
) -> None:
    """A row cover that redirects to an internal address must not be fetched."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    _write_cover_upload(user, "exec_redirect_ssrf", [{"title": "Book", "cover": _COVER_URL}])
    fake = _FakeRedirectClient({_COVER_URL: _redirect(restricted_target)})
    captured = _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("exec_redirect_ssrf", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1
    assert complete["failed"] == 0
    assert _books_by_title(session, user)["Book"].cover_url is None
    assert captured["follow_redirects"] is False
    assert fake.requested == [_COVER_URL], "the restricted redirect target was requested"
    assert _stored_cover_names(tmp_path) == []


@pytest.mark.anyio
@pytest.mark.parametrize(
    "unsafe_cover",
    [
        "http://127.0.0.1:8000/cover.jpg",
        "http://localhost:8000/cover.jpg",
        "http://[::1]/cover.jpg",
        "http://10.0.0.5/cover.jpg",
        "http://192.168.1.20/cover.jpg",
        "http://169.254.169.254/latest/meta-data/cover.jpg",
        "http://172.16.0.9/cover.jpg",
    ],
)
async def test_execute_import_rejects_private_cover_url_before_any_request(
    session: Session,
    tmp_path: Path,
    monkeypatch: MonkeyPatch,
    unsafe_cover: str,
) -> None:
    """The initial cover URL of a row is validated too, not just its scheme."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    _write_cover_upload(user, "exec_initial_ssrf", [{"title": "Book", "cover": unsafe_cover}])
    fake = _FakeRedirectClient({})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("exec_initial_ssrf", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1
    assert complete["failed"] == 0
    assert _books_by_title(session, user)["Book"].cover_url is None
    assert fake.requested == [], "a restricted cover URL must never be requested"
    assert _stored_cover_names(tmp_path) == []


@pytest.mark.anyio
async def test_execute_import_rejects_non_http_cover_scheme(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A cover value that is not http(s) is skipped without any request."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    _write_cover_upload(user, "exec_scheme", [{"title": "Book", "cover": "ftp://covers.example.com/c.jpg"}])
    fake = _FakeRedirectClient({})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("exec_scheme", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1
    assert _books_by_title(session, user)["Book"].cover_url is None
    assert fake.requested == []
    assert _stored_cover_names(tmp_path) == []


@pytest.mark.anyio
async def test_execute_import_follows_cover_redirect_to_other_safe_host(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A redirect to another public host is followed and the cover is stored."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    final_url = "https://cdn.example.org/cover.jpg"
    _write_cover_upload(user, "exec_redirect_ok", [{"title": "Book", "cover": _COVER_URL}])
    fake = _FakeRedirectClient({_COVER_URL: _redirect(final_url), final_url: _image()})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("exec_redirect_ok", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1
    cover_url = _books_by_title(session, user)["Book"].cover_url
    assert cover_url is not None and cover_url.startswith("/api/covers/")
    assert fake.requested == [_COVER_URL, final_url]
    stored = _stored_cover_names(tmp_path)
    assert len(stored) == 1
    assert (tmp_path / "covers" / stored[0]).read_bytes() == _COVER_BODY
    assert cover_url == f"/api/covers/{stored[0]}"


@pytest.mark.anyio
@pytest.mark.parametrize("import_mode", ["continue_on_error", "rollback_all"])
async def test_execute_import_continues_after_refused_cover(
    session: Session,
    tmp_path: Path,
    monkeypatch: MonkeyPatch,
    import_mode: str,
) -> None:
    """Refused covers must not fail a row or abort the import, in either mode."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    _write_cover_upload(
        user,
        "exec_continue",
        [
            {"title": "Poisoned", "cover": "http://169.254.169.254/latest/meta-data/cover.jpg"},
            {"title": "Malicious Redirect", "cover": "https://evil.example.com/cover.jpg"},
            {"title": "Fine", "cover": "https://covers.example.org/good.jpg"},
        ],
    )
    evil_url = "https://evil.example.com/cover.jpg"
    good_url = "https://covers.example.org/good.jpg"
    fake = _FakeRedirectClient(
        {
            evil_url: _redirect("http://127.0.0.1:8000/admin"),
            good_url: _image(),
        }
    )
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("exec_continue", user, session, import_mode)

    assert [e["event"] for e in events if e["event"] == "error"] == []
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 3
    assert complete["failed"] == 0
    books = _books_by_title(session, user)
    assert books["Poisoned"].cover_url is None
    assert books["Malicious Redirect"].cover_url is None
    assert books["Fine"].cover_url is not None
    assert books["Fine"].cover_url.startswith("/api/covers/")
    assert fake.requested == [evil_url, good_url]


@pytest.mark.anyio
@pytest.mark.parametrize("import_mode", ["continue_on_error", "rollback_all"])
@pytest.mark.parametrize(
    "malformed_port_url",
    ["http://example.com:99999/cover.jpg", "http://example.com:abc/cover.jpg"],
)
async def test_execute_import_rolls_back_nothing_for_malformed_cover_port(
    session: Session,
    tmp_path: Path,
    monkeypatch: MonkeyPatch,
    import_mode: str,
    malformed_port_url: str,
) -> None:
    """A malformed cover port refuses that row's cover, it never fails the row.

    Regression guard for the helper raising ``ValueError`` inside the per-row
    handler, which in ``rollback_all`` mode (the frontend default) aborted the
    whole import over one bad cell.
    """
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    good_url = "https://covers.example.org/good.jpg"
    _write_cover_upload(
        user,
        "exec_bad_port",
        [
            {"title": "Bad Port", "cover": malformed_port_url},
            {"title": "Fine", "cover": good_url},
        ],
    )
    fake = _FakeRedirectClient({good_url: _image()})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("exec_bad_port", user, session, import_mode)

    assert [e["event"] for e in events if e["event"] == "error"] == []
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 2
    assert complete["failed"] == 0
    books = _books_by_title(session, user)
    assert books["Bad Port"].cover_url is None
    assert books["Fine"].cover_url is not None
    assert fake.requested == [good_url], "the malformed cover URL must never be requested"


@pytest.mark.anyio
async def test_execute_import_resolves_relative_cover_redirect(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A relative Location is resolved against the URL that redirected, then fetched."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    final_url = "https://covers.example.com/cdn/cover.jpg"
    _write_cover_upload(user, "exec_relative", [{"title": "Book", "cover": _COVER_URL}])
    fake = _FakeRedirectClient({_COVER_URL: _redirect("/cdn/cover.jpg"), final_url: _image()})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("exec_relative", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1
    assert fake.requested == [_COVER_URL, final_url]
    cover_url = _books_by_title(session, user)["Book"].cover_url
    assert cover_url is not None and cover_url.startswith("/api/covers/")


@pytest.mark.anyio
async def test_execute_import_rejects_second_cover_hop_to_restricted_target(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A safe first hop that then redirects inward is refused, and nothing is stored."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    safe_hop = "https://cdn.example.org/cover.jpg"
    _write_cover_upload(user, "exec_two_hop", [{"title": "Book", "cover": _COVER_URL}])
    fake = _FakeRedirectClient(
        {_COVER_URL: _redirect(safe_hop), safe_hop: _redirect("http://127.0.0.1:8000/cover.jpg")}
    )
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("exec_two_hop", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1
    assert _books_by_title(session, user)["Book"].cover_url is None
    assert fake.requested == [_COVER_URL, safe_hop], "the restricted second hop was requested"
    assert _stored_cover_names(tmp_path) == []


@pytest.mark.anyio
async def test_execute_import_rejects_cover_redirect_chain_beyond_cap(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A chain longer than the hop budget is abandoned without storing anything."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    urls = [f"https://covers.example.com/cover-{index}.jpg" for index in range(MAX_REDIRECT_HOPS + 2)]
    routes = {url: _redirect(urls[i + 1]) for i, url in enumerate(urls[:-1])}
    routes[urls[-1]] = _image()
    _write_cover_upload(user, "exec_chain", [{"title": "Book", "cover": urls[0]}])
    fake = _FakeRedirectClient(routes)
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("exec_chain", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1
    assert _books_by_title(session, user)["Book"].cover_url is None
    assert fake.requested == urls[: MAX_REDIRECT_HOPS + 1]
    assert urls[-1] not in fake.requested
    assert _stored_cover_names(tmp_path) == []


@pytest.mark.anyio
@pytest.mark.parametrize("import_mode", ["continue_on_error", "rollback_all"])
async def test_execute_import_rolls_back_nothing_for_unencodable_cover_url(
    session: Session,
    tmp_path: Path,
    monkeypatch: MonkeyPatch,
    import_mode: str,
) -> None:
    """A cover URL that cannot be encoded refuses that row's cover only.

    Regression guard for the storage digest raising ``UnicodeEncodeError`` on
    the URL, which lands in the per-row ``ValueError`` handler and therefore
    fails the row and aborts a ``rollback_all`` import (the frontend default).
    """
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    # The escape is deliberate: it is the lone surrogate code point a JSON cover
    # cell can carry. The host is public, so only the encoding fails.
    surrogate_url = "https://covers.example.com/\ud800.jpg"
    good_url = "https://covers.example.org/good.jpg"
    _write_cover_upload(
        user,
        "exec_surrogate",
        [
            {"title": "Unencodable", "cover": surrogate_url},
            {"title": "Fine", "cover": good_url},
        ],
    )
    fake = _FakeRedirectClient({good_url: _image()})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("exec_surrogate", user, session, import_mode)

    assert [e["event"] for e in events if e["event"] == "error"] == []
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 2
    assert complete["failed"] == 0
    books = _books_by_title(session, user)
    assert books["Unencodable"].cover_url is None
    assert books["Fine"].cover_url is not None
    assert books["Fine"].cover_url.startswith("/api/covers/")
    assert fake.requested == [good_url], "the unencodable cover URL must never be requested"


# ── execute_import cover warnings (user visible refusals) ─────────────────────

#: A public cover URL that redirects into the private network. The target is the
#: secret the tests below guard: it is learned from a response header and is
#: never allowed to travel back to the browser.
_PRIVATE_REDIRECT_TARGET: str = "http://127.0.0.1:8000/internal-cover.jpg"

#: The public URL a row's cover cell holds in the redirect tests.
_PUBLIC_COVER_URL: str = "https://covers.example.com/public.jpg"


def _warning_pairs(complete: dict[str, Any]) -> list[tuple[int, str]]:
    """(row, reason) of every cover warning in a ``complete`` event."""
    return [(warning["row"], warning["reason"]) for warning in complete["cover_warnings"]]


@pytest.mark.anyio
@pytest.mark.parametrize("import_mode", ["continue_on_error", "rollback_all"])
async def test_execute_import_reports_unsafe_address_cover_warning(
    session: Session,
    tmp_path: Path,
    monkeypatch: MonkeyPatch,
    import_mode: str,
) -> None:
    """A cover pointing at an internal address warns with its row and category."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    internal_url = "http://192.168.1.20/covers/x.jpg"
    _write_cover_upload(
        user,
        "warn_unsafe",
        [
            {"title": "Fine", "cover": "https://covers.example.org/good.jpg"},
            {"title": "Internal", "cover": internal_url},
        ],
    )
    fake = _FakeRedirectClient({"https://covers.example.org/good.jpg": _image()})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_unsafe", user, session, import_mode)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert _warning_pairs(complete) == [(2, "unsafe_address")]
    assert complete["covers_skipped"] == 1
    assert complete["cover_warnings_omitted"] == 0
    # The entry names the value the user submitted, never anything else.
    assert complete["cover_warnings"][0]["url"] == internal_url
    assert complete["imported"] == 2
    assert complete["failed"] == 0
    assert fake.requested == ["https://covers.example.org/good.jpg"]


@pytest.mark.anyio
async def test_execute_import_reports_unsupported_scheme_cover_warning(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A non HTTP(S) cover value is reported as an unsupported scheme."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    _write_cover_upload(user, "warn_scheme", [{"title": "Book", "cover": "ftp://covers.example.com/c.jpg"}])
    fake = _FakeRedirectClient({})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_scheme", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert _warning_pairs(complete) == [(1, "unsupported_scheme")]
    assert complete["covers_skipped"] == 1
    assert complete["failed"] == 0
    assert fake.requested == []


@pytest.mark.anyio
async def test_execute_import_reports_unencodable_url_cover_warning(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A cover value that cannot be encoded is reported as an unencodable URL."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    surrogate_url = "https://covers.example.com/\ud800.jpg"
    _write_cover_upload(user, "warn_unencodable", [{"title": "Book", "cover": surrogate_url}])
    fake = _FakeRedirectClient({})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_unencodable", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert _warning_pairs(complete) == [(1, "unencodable_url")]
    assert complete["failed"] == 0
    assert fake.requested == []


@pytest.mark.anyio
@pytest.mark.parametrize(
    "redirect_target",
    [
        _PRIVATE_REDIRECT_TARGET,
        "http://169.254.169.254/latest/meta-data/cover.jpg",
        "file:///etc/passwd",
    ],
)
async def test_execute_import_reports_redirect_refused_cover_warning(
    session: Session,
    tmp_path: Path,
    monkeypatch: MonkeyPatch,
    redirect_target: str,
) -> None:
    """A refused redirect hop is reported as redirect_refused on its own row."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    _write_cover_upload(user, "warn_redirect", [{"title": "Book", "cover": _PUBLIC_COVER_URL}])
    fake = _FakeRedirectClient({_PUBLIC_COVER_URL: _redirect(redirect_target)})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_redirect", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert _warning_pairs(complete) == [(1, "redirect_refused")]
    assert complete["cover_warnings"][0]["url"] == _PUBLIC_COVER_URL
    assert complete["failed"] == 0
    assert complete["imported"] == 1
    assert fake.requested == [_PUBLIC_COVER_URL]


@pytest.mark.anyio
async def test_execute_import_reports_redirect_budget_as_redirect_refused(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A chain over the hop budget is reported as redirect_refused."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    urls = [f"https://covers.example.com/hop-{index}.jpg" for index in range(MAX_REDIRECT_HOPS + 2)]
    routes = {url: _redirect(urls[i + 1]) for i, url in enumerate(urls[:-1])}
    routes[urls[-1]] = _image()
    _write_cover_upload(user, "warn_chain", [{"title": "Book", "cover": urls[0]}])
    fake = _FakeRedirectClient(routes)
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_chain", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert _warning_pairs(complete) == [(1, "redirect_refused")]
    assert complete["failed"] == 0


@pytest.mark.anyio
async def test_execute_import_reports_fetch_failed_cover_warning(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """An HTTP error on a public cover host is reported as fetch_failed."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    missing_url = "https://covers.example.com/gone.jpg"
    _write_cover_upload(user, "warn_fetch", [{"title": "Book", "cover": missing_url}])
    fake = _FakeRedirectClient({missing_url: _FakeRedirectResponse(404, {}, b"")})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_fetch", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert _warning_pairs(complete) == [(1, "fetch_failed")]
    assert complete["failed"] == 0


@pytest.mark.anyio
@pytest.mark.parametrize(
    "response",
    [
        _FakeRedirectResponse(200, {"content-type": "text/html"}, b"<html>not an image</html>" * 500),
        _FakeRedirectResponse(200, {"content-type": "image/jpeg"}, b"tiny"),
    ],
    ids=["not-an-image-content-type", "too-small-to-be-a-cover"],
)
async def test_execute_import_reports_not_an_image_cover_warning(
    session: Session,
    tmp_path: Path,
    monkeypatch: MonkeyPatch,
    response: _FakeRedirectResponse,
) -> None:
    """A usable-looking URL that does not deliver an image warns as not_an_image."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    bad_url = "https://covers.example.com/not-an-image"
    _write_cover_upload(user, "warn_image", [{"title": "Book", "cover": bad_url}])
    fake = _FakeRedirectClient({bad_url: response})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_image", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert _warning_pairs(complete) == [(1, "not_an_image")]
    assert complete["failed"] == 0
    assert _stored_cover_names(tmp_path) == []


@pytest.mark.anyio
@pytest.mark.parametrize("import_mode", ["continue_on_error", "rollback_all"])
async def test_execute_import_cover_warnings_never_fail_a_row(
    session: Session,
    tmp_path: Path,
    monkeypatch: MonkeyPatch,
    import_mode: str,
) -> None:
    """Every warning category leaves ``failed`` and ``failures`` untouched."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    rows = [
        {"title": "Unsafe", "cover": "http://10.0.0.5/cover.jpg"},
        {"title": "Scheme", "cover": "ftp://covers.example.com/c.jpg"},
        {"title": "Redirect", "cover": _PUBLIC_COVER_URL},
        {"title": "Fetch", "cover": "https://covers.example.com/gone.jpg"},
        {"title": "Image", "cover": "https://covers.example.com/not-an-image"},
    ]
    _write_cover_upload(user, "warn_no_failure", rows)
    fake = _FakeRedirectClient(
        {
            _PUBLIC_COVER_URL: _redirect(_PRIVATE_REDIRECT_TARGET),
            "https://covers.example.com/gone.jpg": _FakeRedirectResponse(500, {}, b""),
            "https://covers.example.com/not-an-image": _FakeRedirectResponse(
                200, {"content-type": "text/html"}, b"nope" * 5000
            ),
        }
    )
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_no_failure", user, session, import_mode)

    assert [e["event"] for e in events if e["event"] == "error"] == []
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 5
    assert complete["failed"] == 0
    assert complete["failures"] == []
    assert complete["covers_skipped"] == 5
    assert _warning_pairs(complete) == [
        (1, "unsafe_address"),
        (2, "unsupported_scheme"),
        (3, "redirect_refused"),
        (4, "fetch_failed"),
        (5, "not_an_image"),
    ]
    # No cover was stored for any of the five refused rows.
    assert _stored_cover_names(tmp_path) == []
    assert all(book.cover_url is None for book in _books_by_title(session, user).values())


@pytest.mark.anyio
async def test_execute_import_caps_cover_warnings_and_counts_omitted(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """The warning list stops at the cap and reports how many were left out."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    monkeypatch.setattr(di, "MAX_COVER_WARNINGS", 3)
    user = _create_test_user(session)
    rows = [{"title": f"Book {index}", "cover": f"http://10.0.0.{index}/cover.jpg"} for index in range(1, 8)]
    _write_cover_upload(user, "warn_cap", rows)
    fake = _FakeRedirectClient({})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_cap", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert [warning["row"] for warning in complete["cover_warnings"]] == [1, 2, 3]
    assert complete["cover_warnings_omitted"] == 4
    assert complete["covers_skipped"] == 7
    assert complete["imported"] == 7
    assert complete["failed"] == 0
    assert fake.requested == []


@pytest.mark.anyio
async def test_execute_import_truncates_long_cover_values_in_warnings(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A single enormous cell cannot inflate the completion payload."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    long_url = "https://covers.example.com/" + "a" * 5_000
    _write_cover_upload(user, "warn_long", [{"title": "Book", "cover": long_url}])
    fake = _FakeRedirectClient({long_url: _FakeRedirectResponse(404, {}, b"")})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_long", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    reported = complete["cover_warnings"][0]["url"]
    # The bound is on the string that reaches the wire, ellipsis included.
    assert len(reported) <= di.CoverWarningCollector._MAX_URL_CHARS == 300
    assert reported.endswith("...")
    assert reported.startswith("https://covers.example.com/aaa")


@pytest.mark.anyio
async def test_execute_import_warnings_never_leak_a_redirect_target(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """Security: an internal hop is never named in the completion event.

    This is the leak the whole warning shape has to avoid. Cover URLs on public
    hosts redirect into a private network and into a name the resolver points at
    loopback, which is exactly what the hop by hop revalidation discovers and
    refuses. The user's own value may be named back to them, the hop is not, and
    neither is any address the server resolved on the way.
    """
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_hosts_publicly_except(monkeypatch, {"internal-metadata.example": "127.0.0.1"})
    user = _create_test_user(session)
    metadata_target = "http://169.254.169.254/secret-internal-cover.jpg"
    private_target = "http://10.1.2.3:8080/secret-internal-cover.jpg"
    resolved_target = "http://internal-metadata.example:9999/secret-internal-cover.jpg"
    second_public = "https://other.example.com/cover.jpg"
    third_public = "https://more.example.net/cover.jpg"
    _write_cover_upload(
        user,
        "warn_no_leak",
        [
            {"title": "Metadata hop", "cover": _PUBLIC_COVER_URL},
            {"title": "Private hop", "cover": second_public},
            {"title": "Resolved hop", "cover": third_public},
        ],
    )
    fake = _FakeRedirectClient(
        {
            _PUBLIC_COVER_URL: _redirect(metadata_target),
            second_public: _redirect(private_target),
            third_public: _redirect(resolved_target),
        }
    )
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_no_leak", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    serialized = json.dumps(complete)
    forbidden = [
        "169.254.169.254",
        "10.1.2.3",
        "internal-metadata.example",
        "127.0.0.1",
        "secret-internal-cover.jpg",
        ":8080",
        ":9999",
    ]
    for leak in forbidden:
        assert leak not in serialized, f"{leak!r} reached the completion payload"

    # And the entries themselves stay narrow: row, category, and the value the
    # user submitted for that row. Nothing else, in any key, at any size.
    for warning in complete["cover_warnings"]:
        assert sorted(warning) == ["reason", "row", "url"]
    assert [warning["url"] for warning in complete["cover_warnings"]] == [
        _PUBLIC_COVER_URL,
        second_public,
        third_public,
    ]
    assert [warning["reason"] for warning in complete["cover_warnings"]] == [
        "redirect_refused",
        "redirect_refused",
        "redirect_refused",
    ]


def _resolve_hosts_publicly_except(monkeypatch: MonkeyPatch, restricted: dict[str, str]) -> None:
    """Resolve *restricted* host names to the given addresses, everything else public.

    ``cover_import.socket`` is the ``socket`` module itself, so patching the
    attribute on it is patching the resolver the safety gate calls.
    """

    def _fake_getaddrinfo(host: Any, *_args: Any, **_kwargs: Any) -> list[Any]:
        address = restricted.get(str(host)) or _PUBLIC_IP
        return [(None, None, None, None, (address, 443))]

    monkeypatch.setattr(cover_import.socket, "getaddrinfo", _fake_getaddrinfo)


@pytest.mark.anyio
async def test_execute_import_resolved_addresses_never_reach_warnings(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """Security: a DNS answer the server learned is not echoed back either.

    The hostname is public, its address is not: the resolver is pinned to hand
    back a loopback address, which the safety gate refuses before any request.
    The resolved address must stay in the server log.
    """
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    monkeypatch.setattr(
        cover_import.socket,
        "getaddrinfo",
        lambda *_args, **_kwargs: [(None, None, None, None, ("127.0.0.1", 443))],
    )
    user = _create_test_user(session)
    _write_cover_upload(user, "warn_no_leak_dns", [{"title": "Book", "cover": _PUBLIC_COVER_URL}])
    fake = _FakeRedirectClient({})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_no_leak_dns", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    serialized = json.dumps(complete)
    assert "127.0.0.1" not in serialized
    assert _PUBLIC_COVER_URL in serialized  # the user's own value is fine to name
    assert _warning_pairs(complete) == [(1, "unsafe_address")]
    assert fake.requested == []


@pytest.mark.anyio
async def test_execute_import_complete_event_shape_with_warnings(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """Pin the completion event shape the frontend and the docs describe."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    _resolve_every_host_publicly(monkeypatch)
    user = _create_test_user(session)
    _write_cover_upload(
        user,
        "warn_shape",
        [{"title": "Fine", "cover": "https://covers.example.org/good.jpg"}, {"title": "Bad", "cover": "bad"}],
    )
    fake = _FakeRedirectClient({"https://covers.example.org/good.jpg": _image()})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_shape", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert sorted(complete) == [
        "cover_warnings",
        "cover_warnings_omitted",
        "covers_skipped",
        "event",
        "failed",
        "failures",
        "imported",
    ]
    assert complete["cover_warnings"] == [{"row": 2, "reason": "unsupported_scheme", "url": "bad"}]
    assert complete["covers_skipped"] == 1
    assert complete["cover_warnings_omitted"] == 0


@pytest.mark.anyio
async def test_execute_import_import_mode_without_cover_rows_is_unchanged(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A file with no cover columns still completes with empty warning fields."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path / "covers"))
    user = _create_test_user(session)
    _write_cover_upload(user, "warn_empty", [{"title": "No Cover", "cover": ""}])
    fake = _FakeRedirectClient({})
    _install_fake_client(monkeypatch, fake)

    events = await _run_cover_import("warn_empty", user, session)

    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["covers_skipped"] == 0
    assert complete["cover_warnings"] == []
    assert complete["cover_warnings_omitted"] == 0
    assert complete["failed"] == 0
    assert complete["imported"] == 1


def test_cover_warning_collector_cap_and_count() -> None:
    """The collector caps its list, counts omissions, and reports the total."""
    collector = di.CoverWarningCollector(limit=2)
    assert collector.entries == []
    assert collector.count == 0
    assert collector.omitted == 0

    collector.add(1, "http://a/1", CoverRefusal.UNSAFE_ADDRESS)
    collector.add(2, "http://a/2", CoverRefusal.FETCH_FAILED)
    collector.add(3, "http://a/3", CoverRefusal.NOT_AN_IMAGE)

    assert [entry["row"] for entry in collector.entries] == [1, 2]
    assert collector.omitted == 1
    assert collector.count == 3
    assert collector.as_event_fields() == {
        "covers_skipped": 3,
        "cover_warnings": [
            {"row": 1, "reason": "unsafe_address", "url": "http://a/1"},
            {"row": 2, "reason": "fetch_failed", "url": "http://a/2"},
        ],
        "cover_warnings_omitted": 1,
    }


def test_cover_warning_collector_default_cap_is_fifty() -> None:
    """The shipped cap is the documented 50 entries."""
    assert di.MAX_COVER_WARNINGS == 50
    collector = di.CoverWarningCollector()
    for row in range(1, 102):
        collector.add(row, f"http://a/{row}", CoverRefusal.FETCH_FAILED)
    assert len(collector.entries) == 50
    assert collector.omitted == 51
    assert collector.count == 101


def test_cover_warning_collector_reports_url_within_the_bound() -> None:
    """The reported string itself is at most 300 characters, ellipsis included."""
    bound = di.CoverWarningCollector._MAX_URL_CHARS
    mark = di.CoverWarningCollector._TRUNCATION_MARK

    at_bound = "h" * bound
    over_bound = "h" * (bound + 1)

    collector = di.CoverWarningCollector()
    collector.add(1, at_bound, CoverRefusal.FETCH_FAILED)
    collector.add(2, over_bound, CoverRefusal.FETCH_FAILED)
    collector.add(3, "h" * 5_000, CoverRefusal.FETCH_FAILED)

    # entries is a JSON-shaped dict[str, object] (it is what the completion event
    # carries), so the reported URL is narrowed to str here before it is measured.
    reported_urls = [str(entry["url"]) for entry in collector.entries]
    kept, cut_by_one, cut_by_much = reported_urls
    assert kept == at_bound, "a value at the bound is reported unchanged"
    assert len(cut_by_one) == bound
    assert cut_by_one == "h" * (bound - len(mark)) + mark
    assert len(cut_by_much) == bound
    for reported in reported_urls:
        assert len(reported) <= bound


@pytest.mark.anyio
async def test_execute_import_progress_date_naive_tz_fix(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    # Provide a naive datetime for date_finished to trigger tz fix at line 511
    payload = {
        "rows": [{"title": "Book", "status": "read", "pages": "100", "finished": "2024-01-15T10:30:00"}],
        "source_fields": ["title", "status", "pages", "finished"],
    }
    file_id = "test_exec_tz"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    events = []
    async for event in di.execute_import(
        file_id,
        user,
        {"title": ImportFieldConfig(source="title"), "reading_status": ImportFieldConfig(source="status"), "page_count": ImportFieldConfig(source="pages"), "date_finished": ImportFieldConfig(source="finished")},
        session, "continue_on_error",
        create_progress_for_read=True,
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1


@pytest.mark.anyio
async def test_execute_import_rollback_all_commit(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book1"}, {"title": "Book2"}],
        "source_fields": ["title"],
    }
    file_id = "test_exec_rollback"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    events = []
    async for event in di.execute_import(
        file_id, user, {"title": ImportFieldConfig(source="title")}, session, "rollback_all"
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 2


@pytest.mark.anyio
async def test_execute_import_missing_title_row(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": ""}],
        "source_fields": ["title"],
    }
    file_id = "test_exec_missing_title"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    events = []
    async for event in di.execute_import(
        file_id, user, {"title": ImportFieldConfig(source="title")}, session, "continue_on_error"
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["failed"] == 1


@pytest.mark.anyio
async def test_execute_import_rollback_all_error(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book1"}, {"title": ""}],
        "source_fields": ["title"],
    }
    file_id = "test_exec_rollback_err"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    events = []
    async for event in di.execute_import(
        file_id, user, {"title": ImportFieldConfig(source="title")}, session, "rollback_all"
    ):
        events.append(event)
    assert any(e["event"] == "error" and "All changes rolled back" in e.get("message", "") for e in events)


@pytest.mark.anyio
async def test_execute_import_progress_naive_date_finished(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    """Pass a naive datetime object directly to trigger line 510-511."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    # Provide a datetime object directly (not a string) so _parse_datetime returns it as-is
    # but it's naive, triggering the tz fix at line 510-511
    payload = {
        "rows": [
            {
                "title": "Book",
                "status": "read",
                "pages": "100",
                # Use a datetime object directly - _parse_datetime will return it as-is at line 269
                "finished": datetime(2024, 1, 15, 10, 30, 0),
            }
        ],
        "source_fields": ["title", "status", "pages", "finished"],
    }
    file_id = "test_exec_naive_dt"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, default=str))

    events = []
    async for event in di.execute_import(
        file_id,
        user,
        {"title": ImportFieldConfig(source="title"), "reading_status": ImportFieldConfig(source="status"), "page_count": ImportFieldConfig(source="pages"), "date_finished": ImportFieldConfig(source="finished")},
        session, "continue_on_error",
        create_progress_for_read=True,
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1


@pytest.mark.anyio
async def test_execute_import_progress_naive_utcnow_fallback(session: Session, tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    """Mock utcnow to return a naive datetime to trigger line 510-511 via the fallback path."""
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "status": "read", "pages": "100", "finished": "2024-01-15"}],
        "source_fields": ["title", "status", "pages", "finished"],
    }
    file_id = "test_exec_naive_utc"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    # Mock utcnow to return a naive datetime
    monkeypatch.setattr(di, "utcnow", lambda: datetime(2024, 1, 15, 10, 30, 0))

    events = []
    async for event in di.execute_import(
        file_id,
        user,
        {"title": ImportFieldConfig(source="title"), "reading_status": ImportFieldConfig(source="status"), "page_count": ImportFieldConfig(source="pages"), "date_finished": ImportFieldConfig(source="finished")},
        session, "continue_on_error",
        create_progress_for_read=True,
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1


# ── cleanup_temp_files ────────────────────────────────────────────────────────

def test_cleanup_temp_files_root_missing(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", "/nonexistent/path/for/cleanup")
    # Should not raise
    di.cleanup_temp_files()


def test_cleanup_temp_files_deletes_old_files(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    # Create an old JSON file by setting its mtime to the past
    path = tmp_path / "old.json"
    path.write_text("{}")
    old_time = datetime(2000, 1, 1, tzinfo=timezone.utc).timestamp()
    os.utime(str(path), (old_time, old_time))

    di.cleanup_temp_files()
    assert not path.exists()


def test_cleanup_temp_files_keeps_recent_files(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    # Create a recent JSON file
    path = tmp_path / "recent.json"
    path.write_text("{}")

    di.cleanup_temp_files()
    assert path.exists()


def test_cleanup_temp_files_oserror_on_stat(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    # Create a JSON file
    (tmp_path / "test.json").write_text("{}")

    def _raise(*args: Any, **kwargs: Any) -> Any:
        raise OSError("stat failed")

    monkeypatch.setattr(Path, "stat", _raise)
    # Should not raise
    di.cleanup_temp_files()


def test_cleanup_temp_files_oserror_on_unlink(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    # Create an old JSON file
    path = tmp_path / "test.json"
    path.write_text("{}")
    old_time = datetime(2000, 1, 1, tzinfo=timezone.utc).timestamp()
    os.utime(str(path), (old_time, old_time))

    original_unlink = Path.unlink

    def _raise_unlink(self: Path, missing_ok: bool = False) -> Any:
        if self == path:
            raise OSError("unlink failed")
        return original_unlink(self, missing_ok=missing_ok)  # pragma: no cover

    monkeypatch.setattr(Path, "unlink", _raise_unlink)
    # Should not raise
    di.cleanup_temp_files()


# ── _parse_acquisition_status ─────────────────────────────────────────────────

def test_parse_acquisition_status_accepts_not_owned_anymore() -> None:
    assert di._parse_acquisition_status("not_owned_anymore") == AcquisitionStatus.not_owned_anymore
    assert di._parse_acquisition_status("Not owned anymore") == AcquisitionStatus.not_owned_anymore
    assert di._parse_acquisition_status("not-owned-anymore") == AcquisitionStatus.not_owned_anymore
    with pytest.raises(ValueError, match="not_owned_anymore") as excinfo:
        di._parse_acquisition_status("sold")
    assert "owned, borrowed, digital_access, to_acquire, not_owned_anymore" in str(excinfo.value)


def test_parse_acquisition_status_missing_value() -> None:
    with pytest.raises(ValueError, match="Missing required field 'acquisition_status'"):
        di._parse_acquisition_status(None)
    with pytest.raises(ValueError, match="Missing required field 'acquisition_status'"):
        di._parse_acquisition_status("   ")


def test_parse_medium_accepts_optional_display_and_key_values() -> None:
    assert di._parse_medium(None) is None
    assert di._parse_medium("") is None
    audiobook = di._parse_medium("Audiobook")
    comic = di._parse_medium("comic_graphic_novel")
    assert audiobook is not None and audiobook.value == "Audiobook"
    assert comic is not None and comic.value == "Comic / Graphic Novel"
    with pytest.raises(ValueError, match="Invalid value for 'medium'"):
        di._parse_medium("unknown")


# ── _mapped_row ───────────────────────────────────────────────────────────────

def test_mapped_row_transform_execution_error() -> None:
    mapping = {"title": ImportFieldConfig(source="title", transform="return int(value)")}
    transform_cache = di._build_transform_cache(mapping)
    errors: list[str] = []
    result = di._mapped_row(
        {"title": "not-a-number"},
        mapping,
        transform_cache,
        {},
        errors,
    )
    assert "title" not in result
    assert any("title" in e for e in errors)


# ── _validate_mapping ─────────────────────────────────────────────────────────

def test_validate_mapping_invalid_target_with_empty_source() -> None:
    mapping = {
        "title": ImportFieldConfig(source="A"),
        "invalid_target": ImportFieldConfig(source=""),
    }
    warnings, errors = di._validate_mapping(mapping, {"A"})
    assert any("Invalid mapping target: invalid_target" in e for e in errors)


# ── validate_import ───────────────────────────────────────────────────────────

def test_validate_import_invalid_mapping_returns_early(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book"}],
        "source_fields": ["title"],
    }
    file_id = "test_validate_early"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.validate_import(
        file_id, user, {"invalid_target": ImportFieldConfig(source="title")}, session
    )
    assert result["valid"] is False
    assert any("Invalid mapping target" in e for e in result["errors"])


def test_validate_import_require_acquisition_status_invalid(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "acq": "wishlist"}],
        "source_fields": ["title", "acq"],
    }
    file_id = "test_validate_acq"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.validate_import(
        file_id,
        user,
        {"title": ImportFieldConfig(source="title"), "acquisition_status": ImportFieldConfig(source="acq")},
        session,
        require_acquisition_status=True,
    )
    assert any("acquisition_status" in e for e in result["errors"])


def test_validate_import_invalid_date_started(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "started": "not-a-date"}],
        "source_fields": ["title", "started"],
    }
    file_id = "test_validate_bad_started"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.validate_import(
        file_id,
        user,
        {"title": ImportFieldConfig(source="title"), "date_started": ImportFieldConfig(source="started")},
        session,
    )
    assert any("date_started" in e for e in result["errors"])


def test_validate_import_invalid_date_finished(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "finished": "not-a-date"}],
        "source_fields": ["title", "finished"],
    }
    file_id = "test_validate_bad_finished"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.validate_import(
        file_id,
        user,
        {"title": ImportFieldConfig(source="title"), "date_finished": ImportFieldConfig(source="finished")},
        session,
    )
    assert any("date_finished" in e for e in result["errors"])


# ── preview_import ────────────────────────────────────────────────────────────

def test_preview_import_missing_title(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": ""}],
        "source_fields": ["title"],
    }
    file_id = "test_preview_missing_title"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.preview_import(
        file_id, user, {"title": ImportFieldConfig(source="title")}
    )
    assert any("Missing required field 'title'" in e for e in result["preview_rows"][0]["errors"])


def test_preview_import_rating_out_of_range(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "rating": "99"}],
        "source_fields": ["title", "rating"],
    }
    file_id = "test_preview_rating"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.preview_import(
        file_id, user, {"title": ImportFieldConfig(source="title"), "rating": ImportFieldConfig(source="rating")}
    )
    assert any("Rating out of range" in w for w in result["preview_rows"][0]["warnings"])
    assert not any("Rating out of range" in e for e in result["preview_rows"][0]["errors"])


def test_preview_import_invalid_page_count(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "pages": "abc"}],
        "source_fields": ["title", "pages"],
    }
    file_id = "test_preview_pages"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.preview_import(
        file_id, user, {"title": ImportFieldConfig(source="title"), "page_count": ImportFieldConfig(source="pages")}
    )
    assert any("page_count" in e for e in result["preview_rows"][0]["errors"])


def test_preview_import_invalid_date_started(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "started": "bad-date"}],
        "source_fields": ["title", "started"],
    }
    file_id = "test_preview_bad_started"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.preview_import(
        file_id, user, {"title": ImportFieldConfig(source="title"), "date_started": ImportFieldConfig(source="started")}
    )
    assert any("date_started" in e for e in result["preview_rows"][0]["errors"])


def test_preview_import_invalid_date_finished(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "finished": "bad-date"}],
        "source_fields": ["title", "finished"],
    }
    file_id = "test_preview_bad_finished"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.preview_import(
        file_id, user, {"title": ImportFieldConfig(source="title"), "date_finished": ImportFieldConfig(source="finished")}
    )
    assert any("date_finished" in e for e in result["preview_rows"][0]["errors"])


def test_preview_import_date_order(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "started": "2024-02-01", "finished": "2024-01-01"}],
        "source_fields": ["title", "started", "finished"],
    }
    file_id = "test_preview_order"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.preview_import(
        file_id,
        user,
        {
            "title": ImportFieldConfig(source="title"),
            "date_started": ImportFieldConfig(source="started"),
            "date_finished": ImportFieldConfig(source="finished"),
        },
    )
    assert any("date_started is after date_finished" in e for e in result["preview_rows"][0]["errors"])


def test_preview_import_read_without_finished_date(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "status": "read"}],
        "source_fields": ["title", "status"],
    }
    file_id = "test_preview_read_nofinish"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.preview_import(
        file_id, user, {"title": ImportFieldConfig(source="title"), "reading_status": ImportFieldConfig(source="status")}
    )
    assert result["preview_rows"][0]["errors"] == []
    assert any("no finished date" in warning for warning in result["preview_rows"][0]["warnings"])


def test_preview_import_require_acquisition_status_invalid(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "acq": "wishlist"}],
        "source_fields": ["title", "acq"],
    }
    file_id = "test_preview_acq"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.preview_import(
        file_id,
        user,
        {"title": ImportFieldConfig(source="title"), "acquisition_status": ImportFieldConfig(source="acq")},
        require_acquisition_status=True,
    )
    assert any("acquisition_status" in e for e in result["preview_rows"][0]["errors"])


def test_preview_import_invalid_isbn(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "isbn": "not-valid"}],
        "source_fields": ["title", "isbn"],
    }
    file_id = "test_preview_isbn"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    result = di.preview_import(
        file_id, user, {"title": ImportFieldConfig(source="title"), "isbn": ImportFieldConfig(source="isbn")}
    )
    assert any("isbn" in e.lower() for e in result["preview_rows"][0]["errors"])


# ── execute_import ────────────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_execute_import_transform_error(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "num": "abc"}],
        "source_fields": ["title", "num"],
    }
    file_id = "test_exec_transform"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    events = []
    async for event in di.execute_import(
        file_id,
        user,
        {"title": ImportFieldConfig(source="title"), "rating": ImportFieldConfig(source="num", transform="return int(value)")},
        session,
        "continue_on_error",
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["failed"] == 1


@pytest.mark.anyio
async def test_execute_import_invalid_date_started(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "started": "bad-date"}],
        "source_fields": ["title", "started"],
    }
    file_id = "test_exec_bad_started"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    events = []
    async for event in di.execute_import(
        file_id,
        user,
        {"title": ImportFieldConfig(source="title"), "date_started": ImportFieldConfig(source="started")},
        session,
        "continue_on_error",
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["failed"] == 1


@pytest.mark.anyio
async def test_execute_import_invalid_date_finished(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "finished": "bad-date"}],
        "source_fields": ["title", "finished"],
    }
    file_id = "test_exec_bad_finished"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    events = []
    async for event in di.execute_import(
        file_id,
        user,
        {"title": ImportFieldConfig(source="title"), "date_finished": ImportFieldConfig(source="finished")},
        session,
        "continue_on_error",
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["failed"] == 1


@pytest.mark.anyio
async def test_execute_import_read_without_finished_date(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "status": "read"}],
        "source_fields": ["title", "status"],
    }
    file_id = "test_exec_read_nofinish"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    events = []
    async for event in di.execute_import(
        file_id,
        user,
        {"title": ImportFieldConfig(source="title"), "reading_status": ImportFieldConfig(source="status")},
        session,
        "continue_on_error",
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["failed"] == 1


@pytest.mark.anyio
async def test_execute_import_naive_log_date_gets_utc_tz(
    session: Session, tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "import_temp_dir", str(tmp_path))
    user = _create_test_user(session)
    payload = {
        "rows": [{"title": "Book", "status": "read", "pages": "100", "finished": "2024-01-15"}],
        "source_fields": ["title", "status", "pages", "finished"],
    }
    file_id = "test_exec_naive_logdate"
    path = di._temp_file_path(user.id, file_id)  # ty: ignore[invalid-argument-type]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload))

    original_parse_datetime = di._parse_datetime

    def _naive_finished_parse(value: object, field: str):
        if field == "date_finished":
            return datetime(2024, 1, 15, 10, 30, 0)  # naive
        return original_parse_datetime(value, field)

    monkeypatch.setattr(di, "_parse_datetime", _naive_finished_parse)

    events = []
    async for event in di.execute_import(
        file_id,
        user,
        {
            "title": ImportFieldConfig(source="title"),
            "reading_status": ImportFieldConfig(source="status"),
            "page_count": ImportFieldConfig(source="pages"),
            "date_finished": ImportFieldConfig(source="finished"),
        },
        session,
        "continue_on_error",
        create_progress_for_read=True,
    ):
        events.append(event)
    complete = [e for e in events if e["event"] == "complete"][0]
    assert complete["imported"] == 1


# ── get_predefined_mapping ────────────────────────────────────────────────────

def test_get_predefined_mapping_known_id() -> None:
    result = di.get_predefined_mapping(-1)
    assert result is not None
    assert result["name"] == "Goodreads Export"


def test_get_predefined_mapping_bookstats_id() -> None:
    result = di.get_predefined_mapping(-2)
    assert result is not None
    assert result["name"] == "Bookstats Export"
    source_fields = cast(list[str], result["source_fields"])
    mapping_raw = cast(dict[str, dict[str, Any]], result["mapping"])
    assert "Titel" in source_fields
    assert mapping_raw["tags"]["source"] == "Genre"


def test_get_predefined_mapping_unknown_id() -> None:
    assert di.get_predefined_mapping(-999) is None


def test_bookstats_predefined_mapping_transforms() -> None:
    """The Bookstats preset maps a representative row through all its transforms."""
    preset = di.get_predefined_mapping(-2)
    assert preset is not None
    mapping_raw = cast(dict[str, dict[str, Any]], preset["mapping"])
    mapping = {target: ImportFieldConfig(**config) for target, config in mapping_raw.items()}
    row = {
        "Titel": "Der Distelfink: Roman",
        "Autor(en)": "Lamm, Laila, Grabinger, Michaela",
        "ISBN": "9783442473601",
        "Erscheinungsjahr": "2015",
        "Genre": "Literatur, Klassiker",
        "Seitenanzahl": "1024",
        "Buchart": "Hörbuch",
        "Erhalten als": "Leihe",
        "Lesestatus": "Abgebrochen",
        "Lesebeginn": "44193",
        "Leseende": "",
        "Bewertung": "0",
        "Kategorie": "Horror",
        "Notizen": "",
        "Erhalten am": "44193",
    }
    transform_cache = di._build_transform_cache(mapping)
    mapped = di._mapped_row(row, mapping, transform_cache, {})

    assert mapped["title"] == "Der Distelfink: Roman"
    assert mapped["authors"] == ["Laila Lamm", "Michaela Grabinger"]
    assert mapped["tags"] == ["Literatur, Klassiker", "Horror"]
    assert mapped["reading_status"] == "did_not_finish"
    assert mapped["acquisition_status"] == "borrowed"
    assert mapped["medium"] == "Audiobook"
    assert mapped["rating"] == ""
    assert mapped["date_started"] == "2020-12-28"
    assert mapped["date_finished"] == ""
    assert mapped["date_added"] == "2020-12-28"


# ── _parse_rating ──────────────────────────────────────────────────────────────

def test_parse_rating_accepts_integers_and_decimals() -> None:
    assert di._parse_rating("4") == 4.0
    assert di._parse_rating("4.5") == 4.5
    assert di._parse_rating(" 3.25 ") == 3.25
    assert di._parse_rating("") is None
    assert di._parse_rating(None) is None


def test_parse_rating_rejects_invalid_values() -> None:
    for bad in ("abc", "NaN", "inf"):
        with pytest.raises(ValueError, match="rating"):
            di._parse_rating(bad)


def test_parse_rating_preserves_decimal_precision() -> None:
    from decimal import Decimal

    from app.models import normalize_rating

    # More than 17 significant digits: a float cast would smear these onto
    # the boundary (1.0 / 5.0 / 4.3); Decimal comparison stays exact so the
    # callers' range checks and normalization decide correctly.
    assert di._parse_rating("0.99999999999999999999") == Decimal("0.99999999999999999999")
    assert di._parse_rating("0.99999999999999999999") < 1
    assert di._parse_rating("5.00000000000000000001") > 5
    assert normalize_rating(di._parse_rating("4.24999999999999999999")) == 4.2
    assert normalize_rating(di._parse_rating("4.5")) == 4.5


# ── Built-in preset rating transforms ──────────────────────────────────────────

def _mapped_rating(preset_id: int, raw: object) -> object:
    """Run a built-in preset's rating transform through the sandbox engine."""
    from typing import cast

    preset = di.get_predefined_mapping(preset_id)
    assert preset is not None
    mapping_raw = cast(dict[str, dict[str, Any]], preset["mapping"])
    mapping = {target: ImportFieldConfig(**config) for target, config in mapping_raw.items()}
    source_field = mapping["rating"].source
    transform_cache = di._build_transform_cache(mapping)
    mapped = di._mapped_row({source_field: raw}, mapping, transform_cache, {})
    return mapped["rating"]


def test_goodreads_rating_transform_zero_is_unrated() -> None:
    # _mapped_row normalizes a None transform result to "" for rating;
    # the parse layer then treats that as unrated.
    for raw in ("", "0", "0.0"):
        mapped = _mapped_rating(-1, raw)
        assert mapped == ""
        assert di._parse_rating(mapped) is None
    assert _mapped_rating(-1, "4") == "4"
    assert _mapped_rating(-1, "4.5") == "4.5"


def test_bookstats_rating_transform_zero_and_decimal_comma() -> None:
    for raw in ("", "0", "0.0", "0,0"):
        mapped = _mapped_rating(-2, raw)
        assert mapped == ""
        assert di._parse_rating(mapped) is None
    assert _mapped_rating(-2, "4") == "4"
    assert _mapped_rating(-2, "4.5") == "4.5"
    assert _mapped_rating(-2, "4,5") == "4.5"


def test_bookstats_rating_transform_invalid_passes_through_to_parse_rating() -> None:
    # Invalid input returns unchanged so _parse_rating rejects it cleanly
    # instead of the transform silently dropping or mangling it.
    assert _mapped_rating(-2, "abc") == "abc"
    assert _mapped_rating(-2, "1,2,3") == "1,2,3"
    with pytest.raises(ValueError, match="rating"):
        di._parse_rating("abc")
    with pytest.raises(ValueError, match="rating"):
        di._parse_rating("1,2,3")
