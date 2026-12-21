"""Tests for complete account deletion and the startup orphan sweep.

A deleted account must not leave a single row behind: SQLite hands a freed
``user.id`` to the next account, which would expose the previous owner's books,
keys, reviews and links. These tests cover the admin endpoint, the per-table
coverage of the deletion service, the AUTOINCREMENT id guard, and
``cleanup_orphaned_user_data`` for databases that already hold leftovers.
"""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, func, select

from app.auth import generate_api_key, get_password_hash, get_api_key_prefix, hash_api_key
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
    ReadingStatus,
    Tag,
    User,
    UserImage,
    UserRole,
    UserSettings,
)
from app.services.user_deletion import USER_OWNED_TABLES, cleanup_orphaned_user_data

# Tables reachable only through a book, which have no user_id column of their own.
JUNCTION_TABLES: tuple[type, ...] = (BookTag, BookAuthor)


@pytest.fixture(autouse=True)
def enable_module_logger(monkeypatch: pytest.MonkeyPatch) -> None:
    """Re-enable this module's logger for the duration of each test.

    Unrelated backup and restore tests run alembic, whose ``fileConfig`` call
    disables every ``app.*`` logger process-wide. Without this the log
    assertions below depend on which tests ran first.
    """
    from app.services import user_deletion as user_deletion_module

    monkeypatch.setattr(user_deletion_module.logger, "disabled", False)


def _make_user(session: Session, *, email: str, role: UserRole = UserRole.user) -> User:
    user = User(
        firstname="Owner",
        lastname="Example",
        email=email,
        role=role,
        hashed_password=get_password_hash("secret123"),
    )
    session.add(user)
    session.commit()
    session.refresh(user)
    assert user.id is not None
    return user


def _seed_all_user_tables(
    session: Session,
    user_id: int,
    *,
    suffix: str,
    with_cover: str | None = None,
) -> Book:
    """Create one row in every user-owned table for *user_id*. Return the book."""
    settings_row = UserSettings(user_id=user_id, language="en")
    session.add(settings_row)

    book = Book(user_id=user_id, title=f"Book {suffix}", page_count=100, cover_url=with_cover)
    session.add(book)
    session.commit()
    session.refresh(book)
    assert book.id is not None

    tag = Tag(user_id=user_id, name=f"tag-{suffix}")
    author = Author(user_id=user_id, name=f"Author {suffix}")
    session.add(tag)
    session.add(author)
    session.commit()
    session.refresh(tag)
    session.refresh(author)

    session.add(BookTag(book_id=book.id, tag_id=tag.id))
    session.add(BookAuthor(book_id=book.id, author_id=author.id))
    session.add(
        ReadingSession(user_id=user_id, book_id=book.id, status=ReadingStatus.read, is_current=True)
    )
    session.add(ReadingProgress(user_id=user_id, book_id=book.id, page=42))
    session.add(BookReview(user_id=user_id, book_id=book.id, body=f"Review {suffix}"))
    session.add(
        UserImage(user_id=user_id, kind="avatar", variant=f"a-{suffix}", filename=f"avatar-{suffix}.webp")
    )
    key_plain = generate_api_key()
    session.add(
        ApiKey(
            user_id=user_id,
            key_prefix=get_api_key_prefix(key_plain),
            key_hash=hash_api_key(f"{key_plain}-{suffix}"),
            key_encrypted="encrypted",
            description="seeded key",
        )
    )
    session.add(
        OidcLink(user_id=user_id, provider_id="google", oidc_sub=f"sub-{suffix}")
    )
    session.add(
        EmbedToken(
            user_id=user_id,
            name=f"embed-{suffix}",
            token_prefix="emb_prefix",
            token_hash=f"embed-hash-{suffix}",
        )
    )
    session.add(
        PublicProfileLink(
            user_id=user_id,
            name=f"share-{suffix}",
            token_prefix="shr_prefix",
            token_hash=f"share-hash-{suffix}",
        )
    )
    session.add(
        ImportMapping(
            user_id=user_id,
            name=f"mapping-{suffix}",
            schema_fingerprint="fp123456",
            source_fields_json="[]",
            mapping_json="{}",
        )
    )
    session.commit()
    return book


def _count_rows(session: Session, model: type, user_id: int) -> int:
    return session.exec(
        select(func.count()).select_from(model).where(model.user_id == user_id)
    ).one()


def test_account_deletion_covers_every_user_owned_table() -> None:
    """The service list must include every model with a user_id column.

    A new table with a user_id foreign key that is not in USER_OWNED_TABLES
    silently survives deletion, which is how this bug happened in the first
    place.
    """
    from sqlmodel import SQLModel

    owned = {model.__tablename__ for model in USER_OWNED_TABLES}
    with_user_id = {
        table.name
        for table in SQLModel.metadata.sorted_tables
        if "user_id" in table.c and table.name != "user"
    }
    assert with_user_id - owned == set()


def test_delete_user_account_data_removes_every_owned_row(
    session: Session, tmp_path: Path
) -> None:
    """Deleting an account leaves zero rows in every user-owned table."""
    from app.services.user_deletion import delete_user_account_data

    victim = _make_user(session, email="victim@example.com")
    other = _make_user(session, email="other@example.com")
    _seed_all_user_tables(session, victim.id, suffix="victim")
    _seed_all_user_tables(session, other.id, suffix="other")

    counts = delete_user_account_data(session, victim, str(tmp_path))
    session.commit()

    for model in USER_OWNED_TABLES:
        assert _count_rows(session, model, victim.id) == 0, model.__tablename__
        assert _count_rows(session, model, other.id) > 0, model.__tablename__
    assert session.get(User, victim.id) is None
    assert counts.books == 1
    assert counts.avatar_filenames == ["avatar-victim.webp"]


def test_admin_delete_endpoint_removes_every_owned_row(
    client: TestClient, session: Session, tmp_path: Path
) -> None:
    """DELETE /api/users/{id} deletes all rows, not only settings and keys."""
    victim = _make_user(session, email="admin-delete-me@example.com")
    other = _make_user(session, email="admin-delete-keep@example.com")
    _seed_all_user_tables(session, victim.id, suffix="admin-victim")
    _seed_all_user_tables(session, other.id, suffix="admin-other")

    response = client.delete(f"/api/users/{victim.id}")
    assert response.status_code == 204

    for model in USER_OWNED_TABLES:
        assert _count_rows(session, model, victim.id) == 0, model.__tablename__
        assert _count_rows(session, model, other.id) > 0, model.__tablename__
    for model in JUNCTION_TABLES:
        assert session.exec(
            select(func.count()).select_from(model).join(Book).where(Book.user_id == victim.id)
        ).one() == 0
    assert session.get(User, victim.id) is None


def test_new_user_never_inherits_a_deleted_id(session: Session) -> None:
    """The user table is AUTOINCREMENT, so ids are never handed out twice."""
    users = [
        _make_user(session, email=f"reuse-{index}@example.com") for index in range(3)
    ]
    ids = [user.id for user in users]
    assert ids == [1, 2, 3]

    victim = users[2]
    _seed_all_user_tables(session, victim.id, suffix="reuse")
    session.delete(victim)
    session.commit()

    replacement = _make_user(session, email="replacement@example.com")
    assert replacement.id == 4

    # The newcomer owns nothing that used to belong to the deleted account.
    for model in USER_OWNED_TABLES:
        assert _count_rows(session, model, replacement.id) == 0, model.__tablename__


def test_cleanup_orphaned_user_data_removes_leftovers_only(
    session: Session, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """Rows owned by a missing user (or book) go away, live rows stay."""
    caplog.set_level("WARNING", logger="app.services.user_deletion")

    active = _make_user(session, email="active@example.com")
    _seed_all_user_tables(session, active.id, suffix="active")

    ghost_id = 9001
    missing_book_owner = _make_user(session, email="gone@example.com")
    orphan_book = _seed_all_user_tables(
        session,
        missing_book_owner.id,
        suffix="ghost",
        with_cover="/api/covers/orphan-cover.jpg",
    )
    (tmp_path / "orphan-cover.jpg").write_bytes(b"cover")
    (tmp_path / "avatar-ghost.webp").write_bytes(b"avatar")

    # Wipe the account but keep every row it owned, the exact state the old
    # admin endpoint used to leave behind.
    session.delete(missing_book_owner)
    session.commit()
    ghost_id = orphan_book.user_id

    # Junction rows for a book that no longer exists either.
    dead_book = Book(user_id=active.id, title="Book without junction parents")
    session.add(dead_book)
    session.commit()
    session.refresh(dead_book)
    live_tag = session.exec(select(Tag).where(Tag.user_id == active.id)).first()
    live_author = session.exec(select(Author).where(Author.user_id == active.id)).first()
    assert live_tag is not None and live_author is not None and live_tag.id is not None
    session.add(BookTag(book_id=dead_book.id, tag_id=live_tag.id))
    session.add(BookAuthor(book_id=dead_book.id, author_id=live_author.id))
    session.add(BookReview(user_id=active.id, book_id=dead_book.id, body="orphan review"))
    session.commit()
    dead_book_id = dead_book.id
    # The book itself disappears, which orphans the rows that point at it.
    session.delete(dead_book)
    session.commit()

    counts = cleanup_orphaned_user_data(session, str(tmp_path), str(tmp_path))

    # The ghost account's rows are gone from every owned table.
    for model in USER_OWNED_TABLES:
        assert _count_rows(session, model, ghost_id) == 0, model.__tablename__
    # The active user keeps everything.
    for model in USER_OWNED_TABLES:
        assert _count_rows(session, model, active.id) > 0, model.__tablename__
    # Junction and review rows pointing at the removed book are gone too.
    assert session.exec(
        select(func.count()).select_from(BookTag).where(BookTag.book_id == dead_book_id)
    ).one() == 0
    assert session.exec(
        select(func.count()).select_from(BookAuthor).where(BookAuthor.book_id == dead_book_id)
    ).one() == 0
    assert session.exec(
        select(func.count()).select_from(BookReview).where(BookReview.book_id == dead_book_id)
    ).one() == 0

    assert counts, "expected the sweep to report deleted rows"
    assert "WARNING" in {rec.levelname for rec in caplog.records}
    # Files of deleted rows go, and a second sweep finds nothing to do.
    assert not (tmp_path / "orphan-cover.jpg").exists()
    assert not (tmp_path / "avatar-ghost.webp").exists()

    second = cleanup_orphaned_user_data(session, str(tmp_path), str(tmp_path))
    assert second == {}


def test_cleanup_orphaned_user_data_keeps_shared_files(
    session: Session, tmp_path: Path
) -> None:
    """A cover or avatar still referenced by a live row is not deleted."""
    active = _make_user(session, email="keeper@example.com")
    _seed_all_user_tables(session, active.id, suffix="keeper", with_cover="/api/covers/shared.jpg")
    active_image = session.exec(
        select(UserImage).where(UserImage.user_id == active.id)
    ).first()
    assert active_image is not None and active_image.filename
    shared_avatar = active_image.filename
    (tmp_path / "shared.jpg").write_bytes(b"cover")
    (tmp_path / shared_avatar).write_bytes(b"avatar")

    ghost = _make_user(session, email="ghost2@example.com")
    ghost_book = _seed_all_user_tables(
        session, ghost.id, suffix="ghost2", with_cover="/api/covers/shared.jpg"
    )
    ghost_image = session.exec(
        select(UserImage).where(UserImage.user_id == ghost.id)
    ).first()
    assert ghost_image is not None
    ghost_image.filename = shared_avatar
    session.add(ghost_image)
    session.commit()
    ghost_id = ghost.id
    assert ghost_book.user_id == ghost_id

    session.delete(ghost)
    session.commit()

    counts = cleanup_orphaned_user_data(session, str(tmp_path), str(tmp_path))
    assert counts
    assert (tmp_path / "shared.jpg").exists()
    assert (tmp_path / shared_avatar).exists()


def test_cleanup_orphaned_user_data_is_quiet_on_a_clean_database(
    session: Session, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """No orphans means no rows touched and no warning logged."""
    caplog.set_level("WARNING", logger="app.services.user_deletion")
    user = _make_user(session, email="clean@example.com")
    _seed_all_user_tables(session, user.id, suffix="clean")

    counts = cleanup_orphaned_user_data(session, str(tmp_path), str(tmp_path))

    assert counts == {}
    assert [rec.levelname for rec in caplog.records] == []
    for model in USER_OWNED_TABLES:
        assert _count_rows(session, model, user.id) > 0, model.__tablename__
