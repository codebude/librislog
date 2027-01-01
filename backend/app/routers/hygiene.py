"""Data hygiene endpoints — find books with missing attributes and batch-update them."""

import logging
from collections.abc import Awaitable, Callable
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import and_, or_
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, col, func, select, update as sqlmodel_update

from app.auth import require_user
from app.config import settings
from app.database import get_session
from app.models import Book, BookAuthor, Medium, SERIES_MAX_LENGTH, User
from app.routers._integrity import raise_integrity_conflict
from app.schemas import (
    BulkMetadataField,
    BulkMetadataUpdateRequest,
    BulkMetadataUpdateResponse,
    HygieneAttribute,
    HygieneBatchUpdateRequest,
    HygieneBatchUpdateResponse,
    HygieneMissingBook,
    HygieneMissingResponse,
)
from app.services.authors import cleanup_orphan_authors, join_authors, load_authors_batch, sync_book_authors
from app.services.cover_import import import_cover_from_url, is_external_cover_url
from app.services.tags import load_tags_batch

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/hygiene", tags=["hygiene"])

_MAX_BATCH_SIZE = 500

# SQLite stores integers as signed 64-bit. A larger page_count would turn the
# bulk write into an OverflowError and a broad database-error 500, so the
# page_count branch refuses out-of-range integers with its ordinary 422.
_SQLITE_MAX_INT = 2**63 - 1


# The two integer attributes where a value of 0 counts as "not filled in";
# every other non-author attribute is text-valued (medium is enum-valued).
_INTEGER_ATTRIBUTES = (HygieneAttribute.page_count, HygieneAttribute.published_year)

#: The one whitespace character set both readings of "missing" strip. An
#: explicit set, not each language's default notion of whitespace: Python's
#: ``str.strip()`` and SQLite's two-argument ``TRIM`` must agree character
#: for character or a whitespace-only value badges missing on one side only.
_WHITESPACE_CHARS = " \t\n\r"


def _value_is_missing(attr: HygieneAttribute, value: object) -> bool:
    """The one definition of "missing": None, or 0 for the integer
    attributes, or empty once stripped for the text attributes.

    ``_missing_condition`` mirrors this predicate in SQL; change one and
    change the other. They used to be two different definitions, which let
    a book with ``published_year = 0`` or an empty string in a text
    attribute badge as missing while the attribute's own filter could not
    list it, so the count, the list and the badge disagreed.
    """
    if value is None:
        return True
    if attr in _INTEGER_ATTRIBUTES:
        return value == 0
    return str(value).strip(_WHITESPACE_CHARS) == ""


def _missing_condition(attr: HygieneAttribute):
    """Return the SQL filter condition matching ``_value_is_missing``.

    The Python reading of missing is authoritative; this is its mirror and
    the agreement test in tests/test_hygiene.py pins that they match,
    including the whitespace character set.
    """
    if attr == HygieneAttribute.author:
        return ~col(Book.id).in_(
            select(BookAuthor.book_id).where(BookAuthor.book_id == col(Book.id))
        )
    col_expr = getattr(Book, attr.value)
    if attr in _INTEGER_ATTRIBUTES:
        return or_(col_expr == 0, col_expr.is_(None))
    return or_(col_expr.is_(None), func.trim(col_expr, _WHITESPACE_CHARS) == "")


def _compute_missing_attributes(book: Book, author_names: list[str]) -> list[HygieneAttribute]:
    """Return the list of hygiene attributes that are missing for a given book."""
    missing: list[HygieneAttribute] = []
    for attr in HygieneAttribute:
        if attr == HygieneAttribute.author:
            if not author_names:
                missing.append(attr)
            continue
        if _value_is_missing(attr, getattr(book, attr.value)):
            missing.append(attr)
    return missing


@router.get("/missing", response_model=HygieneMissingResponse)
def list_missing(
    attributes: str = Query(default="", description="Comma-separated list of HygieneAttribute values"),
    match: Literal["any", "all"] = Query(default="all"),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> HygieneMissingResponse:
    """List books with missing attributes for the current user."""
    requested: list[HygieneAttribute] = []
    if attributes.strip():
        for part in attributes.split(","):
            part = part.strip()
            if not part:
                continue
            try:
                requested.append(HygieneAttribute(part))
            except ValueError:
                raise HTTPException(status_code=422, detail=f"Unknown attribute: {part}")
    else:
        requested = list(HygieneAttribute)

    if not requested:
        raise HTTPException(status_code=422, detail="At least one attribute is required")

    # When ALL attributes are selected (no explicit filter), always use OR logic.
    # When specific attributes are requested, respect the match parameter.
    all_attrs_selected = set(requested) == set(HygieneAttribute)
    effective_match = "any" if all_attrs_selected else match

    conditions = [_missing_condition(attr) for attr in requested]

    if effective_match == "all":
        filter_ = conditions[0]
        for c in conditions[1:]:
            filter_ = and_(filter_, c)
    else:
        filter_ = conditions[0]
        for c in conditions[1:]:
            filter_ = or_(filter_, c)

    base = select(Book).where(Book.user_id == current_user.id).where(filter_)

    total = session.exec(
        select(func.count()).select_from(base.subquery())
    ).one()

    books = session.exec(
        base.order_by(Book.title).offset(offset).limit(limit)
    ).all()

    hygiene_books = []
    book_ids = [book.id for book in books if book.id is not None]
    tags_map = load_tags_batch(session, book_ids)
    authors_map = load_authors_batch(session, book_ids)
    for book in books:
        assert book.id is not None
        author_names = authors_map.get(book.id, [])
        missing_attrs = _compute_missing_attributes(book, author_names)
        hygiene_books.append(HygieneMissingBook(
            id=book.id,
            title=book.title,
            author=join_authors(author_names),
            authors=author_names,
            isbn=book.isbn,
            publisher=book.publisher,
            published_year=book.published_year,
            blurb=book.blurb,
            language=book.language,
            subtitle=book.subtitle,
            page_count=book.page_count or 0,
            cover_url=book.cover_url,
            missing_attributes=[a for a in requested if a in missing_attrs],
        ))

    total_missing_per_attribute: dict[str, int] = {}
    for attr in requested:
        cond = _missing_condition(attr)
        cnt = session.exec(
            select(func.count()).select_from(Book).where(
                Book.user_id == current_user.id,
                cond,
            )
        ).one()
        total_missing_per_attribute[attr.value] = cnt

    return HygieneMissingResponse(
        books=hygiene_books,
        total=total,
        total_missing_per_attribute=total_missing_per_attribute,
    )


# One validator per HygieneAttribute member, keyed by the enum, covering the
# field before anything reaches the bulk write. The coverage test in
# tests/test_hygiene.py asserts the table names every member, so adding an
# attribute without a validator fails the suite instead of repeating issue
# #156, and a field with no registered validator is refused with a 422
# naming it. Every detail string below is load-bearing byte for byte: the
# frontend maps them through BACKEND_ERROR_MAP and the page tests and e2e
# specs assert them.

_BatchValidator = Callable[[str | int | None, User], Awaitable[str | int | None]]


async def _accept_value_as_is(value: str | int | None, current_user: User) -> str | int | None:
    """Explicitly accept any value for the free-text fields.

    isbn, subtitle, publisher and blurb store what the client sent, exactly
    as before the table existed. Registering them makes that a decision
    rather than an accident; a future attribute cannot join this group by
    falling through, it has to be listed here.
    """
    return value


async def _validate_author(value: str | int | None, current_user: User) -> str | int | None:
    if value is None:
        return None
    val = str(value).strip()
    if not val:
        raise HTTPException(
            status_code=422,
            detail="author must not be empty",
        )
    return val


async def _validate_published_year(value: str | int | None, current_user: User) -> str | int | None:
    if value is None:
        return None
    try:
        val = int(str(value))
        if val > 2099:
            raise ValueError
    except (ValueError, TypeError):
        raise HTTPException(
            status_code=422,
            detail="published_year must be an integer no greater than 2099",
        )
    return val


async def _validate_page_count(value: str | int | None, current_user: User) -> str | int | None:
    if value is None:
        return None
    try:
        val = int(str(value))
        if val < 1 or val > _SQLITE_MAX_INT:
            raise ValueError
    except (ValueError, TypeError):
        raise HTTPException(
            status_code=422,
            detail="page_count must be a positive integer",
        )
    return val


async def _validate_language(value: str | int | None, current_user: User) -> str | int | None:
    if value is None:
        return None
    val = str(value).strip().upper()
    if len(val) != 2 or not val.isalpha():
        raise HTTPException(
            status_code=422,
            detail="Language must be a 2-letter ISO code (for example: EN, DE, FR)",
        )
    return val


async def _validate_medium(value: str | int | None, current_user: User) -> str | int | None:
    if value is None:
        return None
    raw = str(value).strip()
    if not raw:
        raise HTTPException(
            status_code=422,
            detail="medium must not be empty",
        )
    try:
        medium = Medium(raw)
    except ValueError:
        # The frontend maps this detail verbatim through
        # BACKEND_ERROR_MAP; the member .value fields (never .name or
        # str(member)) and the trailing period are load-bearing.
        choices = ", ".join(member.value for member in Medium)
        raise HTTPException(
            status_code=422,
            detail=f"Medium must be one of: {choices}.",
        )
    # Store the resolved member so the skip comparison below matches
    # the enum value already held by correct rows.
    return medium


async def _validate_cover_url(value: str | int | None, current_user: User) -> str | int | None:
    if value is None:
        return None
    url = str(value).strip()
    if not is_external_cover_url(url):
        raise HTTPException(
            status_code=422,
            detail="cover_url must be an external http:// or https:// URL",
        )
    filename = await import_cover_from_url(
        url,
        settings.covers_dir,
        current_user.id,  # ty: ignore[invalid-argument-type]
        settings.cover_import_timeout_seconds,
    )
    if filename:
        return f"/api/covers/{filename}"
    logger.warning("Cover download failed for %s — setting cover_url to None", url)
    return None


async def _validate_series(value: str | int | None, current_user: User) -> str | int | None:
    """Validate a bulk series set without treating an empty input as a clear."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise HTTPException(status_code=422, detail="series must be a string")
    stripped = value.strip()
    if not stripped:
        raise HTTPException(status_code=422, detail="series must not be empty")
    if len(stripped) > SERIES_MAX_LENGTH:
        raise HTTPException(
            status_code=422,
            detail=f"series must be at most {SERIES_MAX_LENGTH} characters",
        )
    return stripped


_BATCH_VALIDATORS: dict[HygieneAttribute, _BatchValidator] = {
    HygieneAttribute.author: _validate_author,
    HygieneAttribute.isbn: _accept_value_as_is,
    HygieneAttribute.publisher: _accept_value_as_is,
    HygieneAttribute.published_year: _validate_published_year,
    HygieneAttribute.blurb: _accept_value_as_is,
    HygieneAttribute.language: _validate_language,
    HygieneAttribute.subtitle: _accept_value_as_is,
    HygieneAttribute.page_count: _validate_page_count,
    HygieneAttribute.cover_url: _validate_cover_url,
    HygieneAttribute.medium: _validate_medium,
}


_BULK_METADATA_VALIDATORS: dict[BulkMetadataField, _BatchValidator] = {
    BulkMetadataField.series: _validate_series,
}


@router.post("/batch-update", response_model=HygieneBatchUpdateResponse)
async def batch_update(
    req: HygieneBatchUpdateRequest,
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> HygieneBatchUpdateResponse:
    """Set a single attribute value on multiple books."""
    if not req.book_ids:
        raise HTTPException(status_code=422, detail="book_ids must not be empty")

    if len(req.book_ids) > _MAX_BATCH_SIZE:
        raise HTTPException(
            status_code=422,
            detail=f"At most {_MAX_BATCH_SIZE} books can be updated at once",
        )

    validator = _BATCH_VALIDATORS.get(req.field)
    if validator is None:
        # Developer-facing safety net, deliberately unmapped in
        # frontend/src/lib/errors.ts. The data hygiene page's field list is a
        # closed literal over the ten HygieneAttribute members and every one of
        # them has a validator in the table above, so no UI path can produce
        # this detail and a locale key would be dead weight; the coverage test
        # in tests/test_hygiene.py is what catches the mistake this guards. It
        # stops being unmappable as soon as a client can send a field this
        # endpoint does not validate, for example a shared form or an API
        # consumer posting a new attribute before its validator is registered.
        # Then map the detail and add the locale keys.
        raise HTTPException(
            status_code=422,
            detail=f"No validator is registered for field: {req.field.value}",
        )
    req.value = await validator(req.value, current_user)

    books = session.exec(
        select(Book).where(
            col(Book.id).in_(req.book_ids),
            Book.user_id == current_user.id,
        )
    ).all()

    found_ids = {b.id for b in books}
    missing_ids = set(req.book_ids) - found_ids
    if missing_ids:
        raise HTTPException(
            status_code=404,
            detail=f"Books not found or not owned: {sorted(missing_ids)}",
        )

    skipped_ids: list[int] = []
    to_update_ids: list[int] = []
    current_authors_map = (
        load_authors_batch(session, [b.id for b in books if b.id is not None])
        if req.field == HygieneAttribute.author
        else {}
    )
    for book in books:
        if req.field == HygieneAttribute.author:
            # Compare against the current author set so multi-author books are
            # only skipped when they already contain exactly the target author.
            current_val = ", ".join(current_authors_map.get(book.id, [])) or None
        else:
            current_val = getattr(book, req.field.value)
        if current_val == req.value:
            skipped_ids.append(book.id)  # ty: ignore[invalid-argument-type]
        else:
            to_update_ids.append(book.id)  # ty: ignore[invalid-argument-type]

    updated = 0
    if to_update_ids:
        if req.field == HygieneAttribute.author:
            # Authors live in a relation table; a bulk SQL update does not work.
            assert current_user.id is not None
            for book in books:
                if book.id not in set(to_update_ids):
                    continue
                assert book.id is not None
                sync_book_authors(session, current_user.id, book.id, [str(req.value)])
                updated += 1
            cleanup_orphan_authors(session, current_user.id)
            try:
                session.commit()
            except Exception:
                session.rollback()
                logger.exception("Batch author update failed for %d books", len(to_update_ids))
                raise HTTPException(status_code=500, detail="Batch update failed due to a database error")
        else:
            try:
                stmt = (
                    sqlmodel_update(Book)
                    .where(col(Book.id).in_(to_update_ids))
                    .values({req.field.value: req.value})
                )
                updated = len(to_update_ids)
                session.exec(stmt)
                session.commit()
            except IntegrityError as exc:
                # A duplicate ISBN is the expected outcome of a batch ISBN
                # write, so it gets the same 409 conversion as books.py and
                # import_.py. Any other integrity failure keeps the existing
                # log line and database-error 500 unchanged.
                session.rollback()
                conflict: HTTPException | None = None
                try:
                    raise_integrity_conflict(exc)
                except HTTPException as http_exc:
                    conflict = http_exc
                except IntegrityError:
                    # The helper re-raised: not the ISBN conflict.
                    pass
                if conflict is not None:
                    raise conflict from exc
                logger.exception("Batch update failed for %d books", len(to_update_ids))
                raise HTTPException(
                    status_code=500, detail="Batch update failed due to a database error"
                ) from exc
            except Exception:
                session.rollback()
                logger.exception("Batch update failed for %d books", len(to_update_ids))
                raise HTTPException(status_code=500, detail="Batch update failed due to a database error")

    return HygieneBatchUpdateResponse(
        updated=updated,
        skipped=len(skipped_ids),
        skipped_ids=skipped_ids,
    )


@router.post("/bulk-metadata", response_model=BulkMetadataUpdateResponse)
async def bulk_metadata_update(
    req: BulkMetadataUpdateRequest,
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> BulkMetadataUpdateResponse:
    """Set one bulk-editable metadata field on multiple owned books."""
    if not req.book_ids:
        raise HTTPException(status_code=422, detail="book_ids must not be empty")

    if len(req.book_ids) > _MAX_BATCH_SIZE:
        raise HTTPException(
            status_code=422,
            detail=f"At most {_MAX_BATCH_SIZE} books can be updated at once",
        )

    validator = _BULK_METADATA_VALIDATORS.get(req.field)
    if validator is None:
        raise HTTPException(
            status_code=422,
            detail=f"No validator is registered for field: {req.field.value}",
        )
    req.value = await validator(req.value, current_user)

    books = session.exec(
        select(Book).where(
            col(Book.id).in_(req.book_ids),
            Book.user_id == current_user.id,
        )
    ).all()

    found_ids = {b.id for b in books}
    missing_ids = set(req.book_ids) - found_ids
    if missing_ids:
        raise HTTPException(
            status_code=404,
            detail=f"Books not found or not owned: {sorted(missing_ids)}",
        )

    skipped_ids: list[int] = []
    to_update_ids: list[int] = []
    for book in books:
        current_val = getattr(book, req.field.value)
        if current_val == req.value:
            skipped_ids.append(book.id)  # ty: ignore[invalid-argument-type]
        else:
            to_update_ids.append(book.id)  # ty: ignore[invalid-argument-type]

    updated = 0
    if to_update_ids:
        try:
            stmt = (
                sqlmodel_update(Book)
                .where(col(Book.id).in_(to_update_ids))
                .values({req.field.value: req.value})
            )
            updated = len(to_update_ids)
            session.exec(stmt)
            session.commit()
        except Exception:
            session.rollback()
            logger.exception("Bulk metadata update failed for %d books", len(to_update_ids))
            raise HTTPException(
                status_code=500,
                detail="Batch update failed due to a database error",
            )

    return BulkMetadataUpdateResponse(
        updated=updated,
        skipped=len(skipped_ids),
        skipped_ids=skipped_ids,
    )
