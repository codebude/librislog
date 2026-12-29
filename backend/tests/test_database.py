"""Tests for app.database module."""

from collections.abc import Generator
from pathlib import Path
from unittest.mock import MagicMock

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config as AlembicConfig
from sqlmodel import Session

from app.config import settings
from app.database import create_db_and_tables, get_session, _dispose_engine, _set_sqlite_pragmas


def test_create_db_and_tables() -> None:
    """Calling create_db_and_tables should not raise."""
    create_db_and_tables()


def test_get_session_yields_session() -> None:
    """get_session generator should yield a Session instance."""
    gen: Generator[Session, None, None] = get_session()
    session = next(gen)
    assert isinstance(session, Session)
    try:
        next(gen)
    except StopIteration:
        pass


def test_dispose_engine() -> None:
    """_dispose_engine should run without error."""
    _dispose_engine()


def test_set_sqlite_pragmas_skips_non_sqlite_connection() -> None:
    """The pragma callback should return early for non-sqlite connections."""
    result = _set_sqlite_pragmas(MagicMock(), None)
    assert result is None


# ── Alembic migration idempotency (book_review revision b6d8e0f2a4c1) ─────────

BACKEND_DIR = Path(__file__).resolve().parents[1]
BOOK_REVIEW_REV = "b6d8e0f2a4c1"
BOOK_REVIEW_PARENT_REV = "f4a7a402ccaf"


def _scratch_alembic_config(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[AlembicConfig, Path]:
    """Point Alembic at a scratch SQLite file in tmp_path, never the dev DB.

    The Config is built without an .env-style ini file so env.py skips
    fileConfig and its side effects on the process-wide logging setup stay
    out of the test session.
    """
    db_path = tmp_path / "migrations_scratch.db"
    monkeypatch.setattr(settings, "database_url", f"sqlite:///{db_path}")
    cfg = AlembicConfig()
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path}")
    return cfg, db_path


def _alembic_version(db_path: Path) -> str | None:
    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        with engine.connect() as conn:
            return conn.execute(sa.text("SELECT version_num FROM alembic_version")).scalar()
    finally:
        engine.dispose()


def test_book_review_revision_upgrade_fresh_database(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A fresh database reaches the revision with the table and both indexes."""
    cfg, db_path = _scratch_alembic_config(tmp_path, monkeypatch)

    command.upgrade(cfg, BOOK_REVIEW_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        inspector = sa.inspect(engine)
        assert "book_review" in inspector.get_table_names()
        indexes = {idx["name"] for idx in inspector.get_indexes("book_review")}
        assert {"ix_book_review_book_id", "ix_book_review_user_id"} <= indexes
    finally:
        engine.dispose()
    assert _alembic_version(db_path) == BOOK_REVIEW_REV


def test_book_review_revision_upgrade_with_precreated_table(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An externally created book_review table survives the upgrade.

    The table (without its indexes) and a seeded review row are created
    before Alembic ever sees the revision; the upgrade must keep the row,
    create the missing indexes, and land on the revision stamp.
    """
    cfg, db_path = _scratch_alembic_config(tmp_path, monkeypatch)
    command.upgrade(cfg, BOOK_REVIEW_PARENT_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        with engine.begin() as conn:
            conn.execute(
                sa.text(
                    """
                    CREATE TABLE book_review (
                        id INTEGER NOT NULL,
                        book_id INTEGER NOT NULL,
                        user_id INTEGER NOT NULL,
                        title VARCHAR(200),
                        body VARCHAR(50000) NOT NULL,
                        quote VARCHAR(2000),
                        contains_spoiler BOOLEAN NOT NULL DEFAULT 0,
                        created_at DATETIME NOT NULL,
                        updated_at DATETIME NOT NULL,
                        PRIMARY KEY (id),
                        CONSTRAINT uq_book_review_book_id_user_id UNIQUE (book_id, user_id)
                    )
                    """
                )
            )
            # SQLite foreign keys are off by default here, so no parent rows.
            conn.execute(
                sa.text(
                    "INSERT INTO book_review (id, book_id, user_id, body, contains_spoiler,"
                    " created_at, updated_at)"
                    " VALUES (1, 1, 1, 'keep me', 0, '2026-01-01 00:00:00', '2026-01-01 00:00:00')"
                )
            )
    finally:
        engine.dispose()

    command.upgrade(cfg, BOOK_REVIEW_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        inspector = sa.inspect(engine)
        indexes = {idx["name"] for idx in inspector.get_indexes("book_review")}
        assert {"ix_book_review_book_id", "ix_book_review_user_id"} <= indexes
        with engine.connect() as conn:
            body = conn.execute(
                sa.text("SELECT body FROM book_review WHERE id = 1")
            ).scalar()
    finally:
        engine.dispose()
    assert body == "keep me"
    assert _alembic_version(db_path) == BOOK_REVIEW_REV


def test_book_review_revision_downgrade_drops_table_and_indexes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg, db_path = _scratch_alembic_config(tmp_path, monkeypatch)
    command.upgrade(cfg, BOOK_REVIEW_REV)

    command.downgrade(cfg, BOOK_REVIEW_PARENT_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        assert "book_review" not in sa.inspect(engine).get_table_names()
    finally:
        engine.dispose()
    assert _alembic_version(db_path) == BOOK_REVIEW_PARENT_REV


def test_book_review_revision_downgrade_safe_when_table_already_gone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Downgrade must not fail when the table was dropped externally."""
    cfg, db_path = _scratch_alembic_config(tmp_path, monkeypatch)
    command.upgrade(cfg, BOOK_REVIEW_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        with engine.begin() as conn:
            conn.execute(sa.text("DROP TABLE book_review"))
    finally:
        engine.dispose()

    command.downgrade(cfg, BOOK_REVIEW_PARENT_REV)

    assert _alembic_version(db_path) == BOOK_REVIEW_PARENT_REV


# ── Alembic migration idempotency (user AUTOINCREMENT revision d5f6a7b8c9e0) ──

USER_AUTOINC_REV = "d5f6a7b8c9e0"
USER_AUTOINC_PARENT_REV = "b6d8e0f2a4c1"


def _user_table_ddl(engine: sa.engine.Engine) -> str:
    with engine.connect() as conn:
        return conn.execute(
            sa.text("SELECT sql FROM sqlite_master WHERE type='table' AND name='user'")
        ).scalar() or ""


def _index_names(engine: sa.engine.Engine, table: str) -> set[str]:
    return {idx["name"] for idx in sa.inspect(engine).get_indexes(table)}


def _insert_user(engine: sa.engine.Engine, *, user_id: int | None, email: str) -> int:
    """Insert a user row, filling every column the current schema declares."""
    template = {
        "firstname": "Owner",
        "lastname": "Example",
        "email": email,
        "role": "user",
        "hashed_password": "hashed",
        "created_at": "2026-01-01 00:00:00",
        "updated_at": "2026-01-01 00:00:00",
        "credentials_version": 0,
        "avatar_source": "animal",
    }
    columns = [col["name"] for col in sa.inspect(engine).get_columns("user")]
    unknown = [name for name in columns if name != "id" and name not in template]
    assert not unknown, f"unexpected user columns: {unknown}"

    names = [name for name in columns if name != "id" or user_id is not None]
    values = {name: template[name] for name in names if name != "id"}
    if user_id is not None:
        values["id"] = user_id
    placeholders = ", ".join(f":{name}" for name in names)
    with engine.begin() as conn:
        conn.execute(
            sa.text(f"INSERT INTO user ({', '.join(names)}) VALUES ({placeholders})"),
            values,
        )
    if user_id is not None:
        return user_id
    with engine.connect() as conn:
        return int(conn.execute(sa.text("SELECT MAX(id) FROM user")).scalar())


def test_user_autoincrement_revision_upgrade_fresh_database(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A fresh database ends up with an AUTOINCREMENT user primary key."""
    cfg, db_path = _scratch_alembic_config(tmp_path, monkeypatch)

    command.upgrade(cfg, USER_AUTOINC_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        assert "AUTOINCREMENT" in _user_table_ddl(engine).upper()
        assert {"ix_user_email", "ix_user_role"} <= _index_names(engine, "user")
    finally:
        engine.dispose()
    assert _alembic_version(db_path) == USER_AUTOINC_REV


def test_user_autoincrement_revision_rebuild_preserves_rows_and_indexes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The rebuild converts an existing table without losing rows, ids or indexes."""
    cfg, db_path = _scratch_alembic_config(tmp_path, monkeypatch)
    command.upgrade(cfg, USER_AUTOINC_PARENT_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        assert "AUTOINCREMENT" not in _user_table_ddl(engine).upper()
        for index in range(3):
            _insert_user(engine, user_id=index + 1, email=f"user{index}@example.com")
        indexes_before = _index_names(engine, "user")
    finally:
        engine.dispose()

    command.upgrade(cfg, USER_AUTOINC_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        ddl = _user_table_ddl(engine).upper()
        assert "AUTOINCREMENT" in ddl
        assert "UNIQUE (\"EMAIL\")" in ddl or "UNIQUE (EMAIL)" in ddl
        assert indexes_before <= _index_names(engine, "user")
        with engine.connect() as conn:
            ids = conn.execute(sa.text("SELECT id FROM user ORDER BY id")).scalars().all()
            emails = conn.execute(
                sa.text("SELECT email FROM user ORDER BY id")
            ).scalars().all()
            seq = conn.execute(
                sa.text("SELECT seq FROM sqlite_sequence WHERE name='user'")
            ).scalar()
    finally:
        engine.dispose()

    assert list(ids) == [1, 2, 3]
    assert emails == ["user0@example.com", "user1@example.com", "user2@example.com"]
    assert seq is not None and seq >= max(ids)


def test_user_autoincrement_revision_never_reuses_a_deleted_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """After the rebuild, the next user gets MAX(id) + 1, never a freed id."""
    cfg, db_path = _scratch_alembic_config(tmp_path, monkeypatch)
    command.upgrade(cfg, USER_AUTOINC_PARENT_REV)
    command.upgrade(cfg, USER_AUTOINC_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        for index in range(3):
            _insert_user(engine, user_id=index + 1, email=f"reuse{index}@example.com")
        with engine.begin() as conn:
            conn.execute(sa.text("DELETE FROM user WHERE id = 3"))
        assigned = _insert_user(engine, user_id=None, email="newcomer@example.com")
    finally:
        engine.dispose()

    assert assigned == 4


def test_user_autoincrement_email_stays_unique_after_rebuild(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The inline UNIQUE on email survives the table rebuild."""
    cfg, db_path = _scratch_alembic_config(tmp_path, monkeypatch)
    command.upgrade(cfg, USER_AUTOINC_PARENT_REV)
    command.upgrade(cfg, USER_AUTOINC_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        _insert_user(engine, user_id=1, email="dup@example.com")
        with pytest.raises(sa.exc.IntegrityError):
            _insert_user(engine, user_id=2, email="dup@example.com")
    finally:
        engine.dispose()


def test_user_autoincrement_revision_upgrade_is_idempotent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Re-running the revision on a rebuilt schema is a no-op, not an error."""
    cfg, db_path = _scratch_alembic_config(tmp_path, monkeypatch)
    command.upgrade(cfg, USER_AUTOINC_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        _insert_user(engine, user_id=1, email="stable@example.com")
    finally:
        engine.dispose()

    # Pretend the revision never ran: the rebuild must detect AUTOINCREMENT and
    # leave the existing table (and its row) exactly as it is.
    command.stamp(cfg, USER_AUTOINC_PARENT_REV)
    command.upgrade(cfg, USER_AUTOINC_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        assert "AUTOINCREMENT" in _user_table_ddl(engine).upper()
        with engine.connect() as conn:
            email = conn.execute(
                sa.text("SELECT email FROM user WHERE id = 1")
            ).scalar()
    finally:
        engine.dispose()
    assert email == "stable@example.com"
    assert _alembic_version(db_path) == USER_AUTOINC_REV


def test_user_autoincrement_revision_downgrade_is_clean_and_idempotent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Downgrade rebuilds without AUTOINCREMENT and keeps rows; a re-run is safe."""
    cfg, db_path = _scratch_alembic_config(tmp_path, monkeypatch)
    command.upgrade(cfg, USER_AUTOINC_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        for index in range(2):
            _insert_user(engine, user_id=index + 1, email=f"down{index}@example.com")
    finally:
        engine.dispose()

    command.downgrade(cfg, USER_AUTOINC_PARENT_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        assert "AUTOINCREMENT" not in _user_table_ddl(engine).upper()
        with engine.connect() as conn:
            ids = conn.execute(sa.text("SELECT id FROM user ORDER BY id")).scalars().all()
            sequence_rows = conn.execute(
                sa.text("SELECT count(*) FROM sqlite_sequence WHERE name='user'")
            ).scalar()
    finally:
        engine.dispose()
    assert list(ids) == [1, 2]
    assert sequence_rows == 0
    assert _alembic_version(db_path) == USER_AUTOINC_PARENT_REV

    # Stamp it back and downgrade again: the guard must skip the rebuild.
    command.stamp(cfg, USER_AUTOINC_REV)
    command.downgrade(cfg, USER_AUTOINC_PARENT_REV)
    assert _alembic_version(db_path) == USER_AUTOINC_PARENT_REV


DATE_INPUT_AUTO_ADVANCE_REV = "a6b7c8d9e0f1"


def test_date_input_auto_advance_revision_defaults_existing_rows_to_false(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg, db_path = _scratch_alembic_config(tmp_path, monkeypatch)
    command.upgrade(cfg, USER_AUTOINC_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        with engine.begin() as conn:
            conn.execute(
                sa.text("INSERT INTO usersettings (user_id, language) VALUES (1, 'en')")
            )
    finally:
        engine.dispose()

    command.upgrade(cfg, DATE_INPUT_AUTO_ADVANCE_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        columns = {column["name"] for column in sa.inspect(engine).get_columns("usersettings")}
        assert "date_input_auto_advance" in columns
        with engine.connect() as conn:
            value = conn.execute(
                sa.text("SELECT date_input_auto_advance FROM usersettings WHERE user_id = 1")
            ).scalar()
        assert value == 0
    finally:
        engine.dispose()
    assert _alembic_version(db_path) == DATE_INPUT_AUTO_ADVANCE_REV

    command.downgrade(cfg, USER_AUTOINC_REV)

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        columns = {column["name"] for column in sa.inspect(engine).get_columns("usersettings")}
        assert "date_input_auto_advance" not in columns
    finally:
        engine.dispose()
    assert _alembic_version(db_path) == USER_AUTOINC_REV


REPAIR_MEDIUM_REV = "c4d5e6f7a8b9"
REPAIR_MEDIUM_PARENT_REV = "a6b7c8d9e0f1"


def _insert_book_with_medium(db_path: Path, title: str, medium: str | None) -> None:
    """Insert one book directly into the scratch database at the parent revision."""
    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        with engine.begin() as conn:
            conn.execute(
                sa.text(
                    """
                    INSERT INTO book (title, page_count, reading_status, date_added,
                                      acquisition_status, user_id, medium)
                    VALUES (:title, 100, 'want_to_read', '2026-01-01 00:00:00',
                            'owned', 1, :medium)
                    """
                ),
                {"title": title, "medium": medium},
            )
    finally:
        engine.dispose()


def _poison_medium(db_path: Path, title: str, medium: str) -> None:
    """Write a raw medium into the column with a bare UPDATE, bypassing the ORM.

    This is how a poisoned row gets back after a downgrade: the endpoint that
    created it wrote the column without validation, so the test writes it the
    same way.
    """
    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        with engine.begin() as conn:
            conn.execute(
                sa.text("UPDATE book SET medium = :medium WHERE title = :title"),
                {"medium": medium, "title": title},
            )
    finally:
        engine.dispose()


def _medium_values_by_title(db_path: Path) -> dict[str, str | None]:
    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        with engine.connect() as conn:
            rows = conn.execute(
                sa.text("SELECT title, medium FROM book ORDER BY title")
            ).all()
        return {title: medium for title, medium in rows}
    finally:
        engine.dispose()


def test_repair_medium_revision_nulls_poisoned_values_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The medium repair revision nulls enum-invalid values and keeps valid rows.

    The data-hygiene batch endpoint used to write unvalidated strings into
    ``book.medium`` (issue #156). One book per enum name is seeded so a typo in
    the migration's whitelist cannot null a legitimate value unseen, and the
    invalid set covers the shapes the poisoned endpoint left behind: a made-up
    string, the display form, and an empty string. None of those is readable by
    the ORM enum (loading such a row raises ``LookupError``), so nulling them
    loses nothing a user could ever have displayed. The downgrade is a clean
    no-op because a data cleanup cannot be reversed, and the repair runs again
    on the next upgrade, so a row poisoned once more after that downgrade is
    nulled a second time instead of surviving behind an "already repaired"
    shortcut.
    """
    cfg, db_path = _scratch_alembic_config(tmp_path, monkeypatch)
    command.upgrade(cfg, REPAIR_MEDIUM_PARENT_REV)

    seeded = {
        # One book per legitimate enum name, exactly as the ORM stores them.
        "Name Print": "print",
        "Name Ebook": "ebook",
        "Name Audiobook": "audiobook",
        "Name Comic": "comic_graphic_novel",
        "Name Magazine": "magazine_newspaper",
        # Values the application could never have displayed: all nulled.
        "Invalid Word": "Stupid-medium",
        "Invalid Display": "Print",
        "Invalid Empty": "",
        "No Medium": None,
    }
    for title, medium in seeded.items():
        _insert_book_with_medium(db_path, title, medium)

    command.upgrade(cfg, REPAIR_MEDIUM_REV)

    expected = {
        "Name Print": "print",
        "Name Ebook": "ebook",
        "Name Audiobook": "audiobook",
        "Name Comic": "comic_graphic_novel",
        "Name Magazine": "magazine_newspaper",
        "Invalid Word": None,
        "Invalid Display": None,
        "Invalid Empty": None,
        "No Medium": None,
    }
    assert _medium_values_by_title(db_path) == expected
    assert _alembic_version(db_path) == REPAIR_MEDIUM_REV

    command.downgrade(cfg, REPAIR_MEDIUM_PARENT_REV)

    # Downgrade is a no-op: the data stays as the upgrade left it.
    assert _medium_values_by_title(db_path) == expected
    assert _alembic_version(db_path) == REPAIR_MEDIUM_PARENT_REV

    # Re-heal cycle: the endpoint stayed unvalidated on the parent revision in
    # the real world (an older app version), so a downgrade followed by a new
    # poison is a state an installation can actually reach. Poison one row
    # again with a raw UPDATE and confirm the repair is not a one-shot.
    _poison_medium(db_path, "Invalid Word", "Stupid-medium")
    assert _medium_values_by_title(db_path)["Invalid Word"] == "Stupid-medium"

    command.upgrade(cfg, REPAIR_MEDIUM_REV)

    # The re-poisoned row is NULL again and the five legitimate enum names are
    # still exactly what the first repair left them: the second repair cannot
    # have skipped the update or widened its predicate.
    assert _medium_values_by_title(db_path) == expected
    assert _alembic_version(db_path) == REPAIR_MEDIUM_REV
