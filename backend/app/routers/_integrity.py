"""Shared IntegrityError-to-HTTP conversion for the book routers.

One implementation used by routers/books.py, routers/import_.py and
routers/hygiene.py. The 409 detail string is load-bearing byte for byte:
frontend/src/lib/errors.ts maps it verbatim to ``error.isbnAlreadyExists``.
"""

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError


def raise_integrity_conflict(exc: IntegrityError) -> None:
    """Convert ISBN unique-constraint violations to HTTP 409.

    Any other integrity violation is re-raised untouched for the caller's
    ordinary error handling.
    """
    message = str(exc.orig).lower() if exc.orig else str(exc).lower()
    if ("book.isbn" in message or "uq_book_user_id_isbn" in message) and "unique" in message:
        raise HTTPException(status_code=409, detail="This ISBN is already used by another book.") from exc
    raise
