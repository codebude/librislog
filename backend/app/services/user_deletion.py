"""User data and account deletion utilities."""

import logging
from dataclasses import dataclass, field
from typing import Any

from fastapi import HTTPException, status
from sqlmodel import Session, col, func, select

from app.models import (
    ApiKey,
    Author,
    Book,
    BookAuthor,
    BookReview,
    BookTag,
    EmbedToken,
    ImportMapping,
    OidcLink,
    PublicProfileLink,
    ReadingProgress,
    ReadingSession,
    Tag,
    User,
    UserImage,
    UserRole,
    UserSettings,
)
from app.services.avatar import delete_all_user_avatar_images
from app.services.avatar_storage import delete_avatar_file
from app.services.cover_storage import delete_cover_file, local_cover_filename

logger = logging.getLogger(__name__)

# Every table that holds rows owned by a single user. Account deletion and the
# startup orphan sweep both iterate this list, so a new user-owned table only
# has to be added here to be covered by both paths.
USER_OWNED_TABLES: tuple[type, ...] = (
    BookReview,
    ReadingProgress,
    ReadingSession,
    Book,
    Tag,
    Author,
    UserSettings,
    UserImage,
    ApiKey,
    OidcLink,
    EmbedToken,
    PublicProfileLink,
    ImportMapping,
)


@dataclass
class ReadingDataDeletionCounts:
    """Counts of items deleted during a reading-data or account deletion."""
    books: int
    tags: int
    authors: int
    progress_entries: int
    sessions: int = 0
    reviews: int = 0
    avatar_filenames: list[str] = field(default_factory=list)


def assert_not_last_admin(session: Session, target_user: User) -> None:
    """Raise HTTP 403 if *target_user* is the last remaining admin."""
    if target_user.role != UserRole.admin:
        return
    admin_count = session.exec(
        select(func.count()).select_from(User).where(User.role == UserRole.admin)
    ).one()
    if admin_count <= 1:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Cannot delete the last administrator account.",
        )


def delete_user_reading_data(session: Session, user_id: int, covers_dir: str) -> ReadingDataDeletionCounts:
    """Delete all reading data (books, tags, progress) for a user.

    Cover files that are not shared with other users are also deleted.
    """
    user_books = session.exec(select(Book).where(Book.user_id == user_id)).all()
    book_ids = [book.id for book in user_books if book.id is not None]

    progress_count = session.exec(
        select(func.count()).select_from(ReadingProgress).where(ReadingProgress.user_id == user_id)
    ).one()
    sessions_count = session.exec(
        select(func.count()).select_from(ReadingSession).where(ReadingSession.user_id == user_id)
    ).one()
    reviews_count = session.exec(
        select(func.count()).select_from(BookReview).where(BookReview.user_id == user_id)
    ).one()
    tags_count = session.exec(
        select(func.count()).select_from(Tag).where(Tag.user_id == user_id)
    ).one()
    authors_count = session.exec(
        select(func.count()).select_from(Author).where(Author.user_id == user_id)
    ).one()

    if book_ids:
        for cover_url in {book.cover_url for book in user_books if book.cover_url}:
            filename = local_cover_filename(cover_url)
            if not filename:
                continue
            shared = session.exec(
                select(Book.id).where(Book.cover_url == cover_url, Book.user_id != user_id)
            ).first()
            if not shared:
                delete_cover_file(filename, covers_dir)

        for link in session.exec(select(BookTag).where(col(BookTag.book_id).in_(book_ids))).all():
            session.delete(link)

        for link in session.exec(select(BookAuthor).where(col(BookAuthor.book_id).in_(book_ids))).all():
            session.delete(link)

    # Reviews are keyed by both book and user: clear them by user, then by book
    # id, so a row that lost its owner link cannot survive. The second select
    # autoflushes the first round of deletes, so no row is deleted twice.
    for review in session.exec(select(BookReview).where(BookReview.user_id == user_id)).all():
        session.delete(review)
    if book_ids:
        for review in session.exec(
            select(BookReview).where(col(BookReview.book_id).in_(book_ids))
        ).all():
            session.delete(review)

    for entry in session.exec(select(ReadingProgress).where(ReadingProgress.user_id == user_id)).all():
        session.delete(entry)

    for reading_session in session.exec(select(ReadingSession).where(ReadingSession.user_id == user_id)).all():
        session.delete(reading_session)

    for tag in session.exec(select(Tag).where(Tag.user_id == user_id)).all():
        session.delete(tag)

    for author in session.exec(select(Author).where(Author.user_id == user_id)).all():
        session.delete(author)

    for book in user_books:
        session.delete(book)

    return ReadingDataDeletionCounts(
        books=len(user_books),
        tags=tags_count,
        authors=authors_count,
        progress_entries=progress_count,
        sessions=sessions_count,
        reviews=reviews_count,
    )


def delete_user_account_data(session: Session, user: User, covers_dir: str) -> ReadingDataDeletionCounts:
    """Delete a user and every row that belongs to them.

    Covers reading data, avatar images, and every remaining user-owned table
    listed in ``USER_OWNED_TABLES``. Rows are deleted, never merely revoked or
    unlinked: a row that keeps pointing at a deleted ``user.id`` becomes a data
    breach as soon as SQLite reuses that id for a new account.
    """
    assert user.id is not None
    deletion_counts = delete_user_reading_data(session, user.id, covers_dir)
    deletion_counts.avatar_filenames = delete_all_user_avatar_images(session, user.id)

    for model in USER_OWNED_TABLES:
        for row in session.exec(select(model).where(model.user_id == user.id)).all():
            session.delete(row)

    session.delete(user)
    session.flush()
    return deletion_counts


def _delete_orphans(
    session: Session,
    model: type,
    column: Any,
    parent_model: type,
    counts: dict[str, int],
) -> int:
    """Delete rows of *model* whose *column* points at a missing parent row."""
    live_ids = select(parent_model.id)
    rows = session.exec(
        select(model).where(col(column).is_not(None), col(column).not_in(live_ids))
    ).all()
    for row in rows:
        session.delete(row)
    if rows:
        counts[model.__tablename__] = counts.get(model.__tablename__, 0) + len(rows)
    return len(rows)


def cleanup_orphaned_user_data(
    session: Session,
    covers_dir: str,
    avatars_dir: str,
) -> dict[str, int]:
    """Delete leftover rows whose owning user (or book) no longer exists.

    Older releases deleted an account without removing every row it owned, so a
    database can still hold books, API keys, OIDC links or reviews keyed to a
    ``user.id`` that is gone. SQLite reuses ids from freed primary keys, which
    hands that data to whichever account is created next with the same id. This
    sweep removes those rows once at startup.

    Only rows whose owner id is set and missing from the parent table are
    touched; rows owned by an existing user are never modified. Cover and avatar
    files are removed afterwards, and only when no surviving row refers to them.

    Returns a mapping of table name to the number of rows deleted.
    """
    counts: dict[str, int] = {}
    live_user_ids = select(User.id)

    # Collect image files of orphaned rows before the rows themselves go away.
    orphan_cover_urls = {
        book.cover_url
        for book in session.exec(
            select(Book).where(col(Book.cover_url).is_not(None), col(Book.user_id).not_in(live_user_ids))
        ).all()
        if book.cover_url
    }
    orphan_avatar_filenames = [
        image.filename
        for image in session.exec(
            select(UserImage).where(UserImage.filename.is_not(None), col(UserImage.user_id).not_in(live_user_ids))
        ).all()
        if image.filename
    ]

    def sweep_once() -> int:
        """Delete one round of orphaned rows, return how many went away."""
        deleted = 0
        # Junction and review rows first: their book may survive while the
        # owning user is gone, and removing a book must not leave them behind.
        deleted += _delete_orphans(session, BookTag, BookTag.book_id, Book, counts)
        deleted += _delete_orphans(session, BookAuthor, BookAuthor.book_id, Book, counts)
        deleted += _delete_orphans(session, BookReview, BookReview.book_id, Book, counts)
        for model in USER_OWNED_TABLES:
            deleted += _delete_orphans(session, model, model.user_id, User, counts)
        return deleted

    # Deleting an orphaned book can orphan the rows that point at it, so the
    # sweep repeats until a round deletes nothing. The cap only guards against
    # a cycle, the dependency chain is at most two rounds deep.
    for _ in range(5):
        if not sweep_once():
            break

    if not counts:
        logger.debug("No orphaned user-owned rows found")
        return counts

    session.commit()

    # Delete files only after the rows are gone, and only while no other row
    # still references them, so a cover shared with a live account survives.
    for cover_url in orphan_cover_urls:
        filename = local_cover_filename(cover_url)
        if not filename:
            continue
        still_used = session.exec(
            select(Book.id).where(Book.cover_url == cover_url)
        ).first()
        if not still_used:
            delete_cover_file(filename, covers_dir)

    for filename in orphan_avatar_filenames:
        still_used = session.exec(
            select(UserImage.id).where(UserImage.filename == filename)
        ).first()
        if not still_used:
            delete_avatar_file(filename, avatars_dir)

    logger.warning(
        "Cleaned up orphaned user-owned rows from an incomplete account "
        "deletion: %s",
        ", ".join(f"{name}={count}" for name, count in sorted(counts.items())),
    )
    return counts
