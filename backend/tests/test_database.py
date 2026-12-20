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
