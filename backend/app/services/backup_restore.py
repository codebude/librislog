"""Full backup and restore service — VACUUM INTO, ZIP creation, safety rollback."""

import json
import logging
import os
import shutil
import sqlite3
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from zipfile import ZIP_DEFLATED, ZipFile

from app._build_info import __version__
from app.auth import CREDENTIALS_VERSION_LOCK
from app.config import settings
from app.database import engine

logger = logging.getLogger(__name__)


TOTAL_MAX_EXTRACT_SIZE: int = 1024 * 1024 * 1024  # 1 GB
MAX_EXTRACT_FILE_COUNT: int = 100_000
MAX_SINGLE_FILE_SIZE: int = 500 * 1024 * 1024

_lock_fd: int | None = None
_LOCK_FILE: str = "backup_restore.lock"


def _remove_wal_files(db_path: str) -> None:
    """Remove stale WAL and SHM files left by a WAL-mode database.

    Must be called after replacing the database file on disk and before
    opening any new connection, otherwise SQLite will try to replay the old
    WAL into the new database — causing B‑tree corruption.
    """
    for suffix in ("-wal", "-shm"):
        path = f"{db_path}{suffix}"
        if os.path.isfile(path):
            os.remove(path)


#: Loggers that ``backend/alembic.ini`` reconfigures, besides the root logger.
_ALEMBIC_INI_LOGGERS: tuple[str, ...] = ("alembic", "sqlalchemy.engine")

#: A logger name plus its handlers, level, disabled flag and propagate flag.
_LoggerState = dict[str, Any]


def _snapshot_logging() -> dict[str, _LoggerState]:
    """Capture the logging state an in-process alembic run is about to overwrite.

    Scoped to what ``logging.config.fileConfig`` actually touches for this
    project: the root logger (key ``""``), whose existing handlers it clears,
    closes and replaces with the ini console handler, the whole ``app`` subtree,
    which is the application's own console logging, and the two loggers named in
    the ini. Handlers, level, ``disabled`` and ``propagate`` are recorded per
    logger, which is the complete picture of what the restore puts back.
    """
    state: dict[str, _LoggerState] = {}
    names = ["", "app", *_ALEMBIC_INI_LOGGERS]
    names += [name for name in logging.Logger.manager.loggerDict if name.startswith("app.")]
    for name in names:
        # logging.getLogger only creates a name that does not exist yet, and a
        # freshly created logger snapshots to "no handlers, NOTSET, enabled,
        # propagating", which the restore puts back as a no-op.
        logger = logging.getLogger(name)
        state[name] = {
            "handlers": list(logger.handlers),
            "level": logger.level,
            "disabled": logger.disabled,
            "propagate": logger.propagate,
        }
    return state


def _restore_logging(state: dict[str, _LoggerState]) -> None:
    """Put every snapshotted logger back the way it was found.

    Handlers alembic installed in the meantime are closed rather than left
    attached, so a repeated restore does not accumulate console handlers.
    """
    for name, saved in state.items():
        logger = logging.getLogger(name)
        for handler in list(logger.handlers):
            if handler not in saved["handlers"]:
                handler.close()
        logger.handlers = list(saved["handlers"])
        logger.setLevel(saved["level"])
        logger.disabled = saved["disabled"]
        logger.propagate = saved["propagate"]


@contextmanager
def _keeping_app_logging() -> Iterator[None]:
    """Let alembic configure logging for itself, then hand the server's setup back.

    Both alembic calls below run inside the long-lived server process, because a
    backup restore upgrades or stamps the schema in place. ``alembic/env.py``
    passes ``alembic.ini`` to ``logging.config.fileConfig``, which unconditionally
    clears and closes the root logger's handlers, attaches the ini console handler
    and sets root to WARNING. The application's own handler sits on the ``app``
    logger with ``propagate`` left at its default True, so from that moment every
    application record is written twice: once in the app format and once in the
    migration tool's format. Before the ``disable_existing_loggers=False`` argument
    in ``alembic/env.py`` the same rewrite silenced the app loggers completely.

    Snapshot first, let alembic have its own logging while it runs, and restore in
    a ``finally`` so a failing migration cannot leave the server with the migration
    tool's root handlers either.
    """
    state = _snapshot_logging()
    try:
        yield
    finally:
        _restore_logging(state)


def _run_alembic_migrations() -> None:
    """Run all pending alembic migrations to bring the database schema up to date.

    This is necessary when restoring a backup from an older release whose schema
    may be behind the current codebase.
    """
    from alembic.config import Config
    from alembic.command import upgrade

    alembic_cfg = Config(os.path.join(os.path.dirname(__file__), "..", "..", "alembic.ini"))
    with _keeping_app_logging():
        upgrade(alembic_cfg, "head")


def _stamp_alembic_head_if_fresh(database_url: str | None = None) -> None:
    """Stamp alembic_version at the current head when the version table is absent
    or empty.

    After ``SQLModel.metadata.create_all()`` creates tables directly (bypassing
    alembic), alembic would otherwise try to re-run the initial migration and fail
    with *table already exists*.

    When ``alembic_version`` already has a row (e.g. an old backup was restored),
    stamping is skipped so that ``alembic upgrade head`` can apply pending
    migrations on top of whatever revision the backup was at.

    ``database_url`` is the database the caller is working on. The version check
    and the data repairs below both bind it, so the database that is judged fresh
    and the database that is healed are the one the caller named rather than
    whatever the settings singleton happens to say. Left as ``None`` the
    configured ``settings.database_url`` is used, which is what the callers that
    have no URL of their own mean. Note the one part of this function that cannot
    follow the argument: the in-process ``command.stamp`` resolves its URL through
    ``alembic/env.py`` and therefore through ``settings.database_url``, which is
    env.py's design and stays as it is.
    """
    from alembic.config import Config
    from alembic import command
    from alembic.script import ScriptDirectory

    import sqlite3

    target_url = database_url or settings.database_url
    db_path = _extract_db_path(target_url)
    conn = sqlite3.connect(db_path)
    try:
        cursor = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='alembic_version'"
        )
        table_exists = cursor.fetchone() is not None
        if table_exists:
            row_count = conn.execute("SELECT COUNT(*) FROM alembic_version").fetchone()[0]
            if row_count > 0:
                return
    finally:
        conn.close()

    alembic_cfg = Config(os.path.join(os.path.dirname(__file__), "..", "..", "alembic.ini"))
    script = ScriptDirectory.from_config(alembic_cfg)
    head = script.get_current_head()
    if not head:
        return
    with _keeping_app_logging():
        command.stamp(alembic_cfg, head)

    # Stamping is where a legacy backup stops being migratable: with
    # alembic_version at head, the ``_run_alembic_migrations`` call that follows
    # has nothing left to apply, so a repair that lives only in a revision is
    # skipped on exactly the database that needs it. The idempotent repairs
    # therefore run here as well, from the same implementation the revisions
    # call, so a stamped database is healed without a migration. The engine is
    # built from ``target_url`` rather than the singleton so that this cannot
    # heal a database other than the one that was just stamped.
    from sqlalchemy import create_engine as _create_engine

    from app.services.data_repairs import run_idempotent_data_repairs

    bind = _create_engine(target_url)
    try:
        corrected = run_idempotent_data_repairs(bind)
    finally:
        bind.dispose()
    logger.info(
        "Corrected %s row(s) with idempotent data repairs after stamping at %s",
        sum(corrected.values()),
        head,
    )


def _recreate_engine(database_url: str | None = None) -> None:
    """Replace the global SQLAlchemy engine with a fresh one.

    Called after restoring the database on disk so the app picks up the new data.
    Also runs pending alembic migrations for backward compatibility with backups
    created by older releases.

    Tables are created directly (via ``SQLModel.metadata.create_all``) only for
    *fresh* databases (no ``alembic_version`` row). For an older backup, the
    tables already exist in the restored file and creating them again would
    collide with the pending migrations (which ``CREATE``/``ALTER`` the same
    objects), so we rely on alembic alone in that case.

    ``database_url`` is the database the caller is restoring: the freshness check,
    the replacement engine and the stamp branch all bind it, so the engine the app
    goes on using is an engine on the file the restore wrote. ``None`` means the
    configured ``settings.database_url``, which is what the one caller in
    ``app/routers/admin.py`` passes explicitly anyway. The in-process alembic call
    at the end keeps resolving the settings singleton through ``alembic/env.py``.
    """
    import sqlite3

    from app.database import create_engine as _create_engine
    from sqlmodel import SQLModel
    import app.database as db_mod

    target_url = database_url or settings.database_url
    db_path = _extract_db_path(target_url)
    conn = sqlite3.connect(db_path)
    try:
        cursor = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='alembic_version'"
        )
        table_exists = cursor.fetchone() is not None
        fresh = True
        if table_exists:
            row_count = conn.execute("SELECT COUNT(*) FROM alembic_version").fetchone()[0]
            if row_count > 0:
                fresh = False
    finally:
        conn.close()

    new_engine = _create_engine(
        target_url,
        connect_args={"check_same_thread": False},
    )
    try:
        if fresh:
            SQLModel.metadata.create_all(new_engine)
            _stamp_alembic_head_if_fresh(target_url)
        _run_alembic_migrations()
    except Exception:
        # Nothing below installs this engine when the stamp, a data repair or a
        # migration raises, and the rollback in ``restore_backup`` only disposes the
        # engine ``app.database`` still points at. This one is being thrown away
        # here, so it is disposed here.
        new_engine.dispose()
        raise
    previous_engine = db_mod.engine
    db_mod.engine = new_engine
    if previous_engine is not new_engine:
        # Dispose the replaced engine's pool so its connections to the old
        # database file do not leak. The module global already points at the
        # new engine, so a dispose failure here must not fail the restore.
        try:
            previous_engine.dispose()
        except Exception:
            logger.warning("Failed to dispose replaced engine", exc_info=True)


def _acquire_operation_lock() -> None:
    """Acquire an exclusive file lock to prevent concurrent backup/restore."""
    global _lock_fd
    lock_path = os.path.join(settings.backup_temp_dir, _LOCK_FILE)
    Path(settings.backup_temp_dir).mkdir(parents=True, exist_ok=True)
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    import fcntl
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as exc:
        os.close(fd)
        raise RuntimeError("Another backup or restore operation is already in progress") from exc
    _lock_fd = fd


def _release_operation_lock() -> None:
    """Release the exclusive file lock."""
    global _lock_fd
    if _lock_fd is not None:
        import fcntl
        try:
            fcntl.flock(_lock_fd, fcntl.LOCK_UN)
        except OSError:
            pass
        os.close(_lock_fd)
        _lock_fd = None


def _extract_db_path(database_url: str) -> str:
    """Extract the filesystem path from a ``sqlite:///`` URL."""
    if database_url.startswith("sqlite:///"):
        return database_url[len("sqlite:///"):]
    return database_url


def _validate_zip_extraction(zf: ZipFile) -> None:
    """Validate a ZIP archive against size and count limits.

    Raises:
        ValueError: If any limit is exceeded.
    """
    total_size = 0
    for info in zf.infolist():
        if info.is_dir():
            continue
        total_size += info.file_size
        if info.file_size > MAX_SINGLE_FILE_SIZE:
            raise ValueError(f"File {info.filename} exceeds maximum single file size of {MAX_SINGLE_FILE_SIZE} bytes")
    if total_size > TOTAL_MAX_EXTRACT_SIZE:
        raise ValueError(f"Total extraction size exceeds limit of {TOTAL_MAX_EXTRACT_SIZE} bytes")
    if len(zf.infolist()) > MAX_EXTRACT_FILE_COUNT:
        raise ValueError("Too many files in ZIP archive")


def _safe_extract_path(dest_root: Path, arcname: str) -> Path:
    """Resolve *arcname* relative to *dest_root*, rejecting path traversal.

    Raises:
        ValueError: On absolute paths, empty paths, or traversal attempts.
    """
    if os.path.isabs(arcname):
        raise ValueError(f"Absolute path not allowed: {arcname}")
    parts = arcname.replace("\\", "/").split("/")
    cleaned = [p for p in parts if p and p not in (".", "..")]
    if not cleaned:
        raise ValueError(f"Empty path after normalization: {arcname}")
    resolved = (dest_root / "/".join(cleaned)).resolve()
    if not str(resolved).startswith(str(dest_root.resolve())):
        raise ValueError(f"Path traversal detected: {arcname}")
    return resolved


def _vacuum_into_backup(database_url: str, dest_path: str) -> None:
    """Run ``VACUUM INTO`` on the database to create a compact backup copy.

    NOTE: sqlite3.connect() context manager manages transactions, NOT
    the connection itself. Always use explicit conn.close() in a finally block.
    """
    db_path = _extract_db_path(database_url)
    if not os.path.isfile(db_path):
        raise FileNotFoundError(f"Database file not found: {db_path}")
    conn = sqlite3.connect(db_path)
    try:
        conn.execute("VACUUM INTO ?", (dest_path,))
    finally:
        conn.close()
    if not os.path.isfile(dest_path):
        raise RuntimeError("VACUUM INTO did not produce a database file")


def create_backup(
    database_url: str,
    data_dir: str,
    covers_dir: str,
    import_temp_dir: str,
    avatars_dir: str | None = None,
) -> bytes:
    """Create a full backup ZIP containing the database, covers, avatars, and temp files.

    Args:
        database_url: SQLAlchemy database URL.
        data_dir: Root data directory.
        covers_dir: Cover storage directory.
        import_temp_dir: Import temporary files directory.
        avatars_dir: Profile picture storage directory, when configured.

    Returns:
        ZIP archive as bytes.
    """
    _acquire_operation_lock()
    try:
        covers_path = Path(covers_dir)
        import_temp_path = Path(import_temp_dir)
        avatars_path = Path(avatars_dir) if avatars_dir else None

        cover_count = 0
        if covers_path.is_dir():
            cover_count = sum(1 for _ in covers_path.iterdir() if _.is_file())

        avatar_count = 0
        if avatars_path is not None and avatars_path.is_dir():
            avatar_count = sum(1 for _ in avatars_path.iterdir() if _.is_file())

        temp_count = 0
        if import_temp_path.is_dir():
            temp_count = sum(1 for _ in import_temp_path.rglob("*") if _.is_file())

        db_size = os.path.getsize(_extract_db_path(database_url))

        metadata = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "app_version": __version__,
            "database_size_bytes": db_size,
            "covers_count": cover_count,
            "avatars_count": avatar_count,
            "import_temp_files_count": temp_count,
        }

        backup_db_path = os.path.join(settings.backup_temp_dir, f"backup_{os.urandom(8).hex()}.db")
        Path(settings.backup_temp_dir).mkdir(parents=True, exist_ok=True)
        try:
            _vacuum_into_backup(database_url, backup_db_path)

            buf = tempfile.SpooledTemporaryFile(max_size=50 * 1024 * 1024)
            with ZipFile(buf, "w", ZIP_DEFLATED) as zf:
                zf.write(backup_db_path, "database.db")
                zf.writestr("metadata.json", json.dumps(metadata, indent=2))

                if covers_path.is_dir():
                    for entry in sorted(covers_path.iterdir()):
                        if entry.is_file():
                            zf.write(str(entry), f"data/covers/{entry.name}")

                if avatars_path is not None and avatars_path.is_dir():
                    for entry in sorted(avatars_path.iterdir()):
                        if entry.is_file():
                            zf.write(str(entry), f"data/avatars/{entry.name}")

                if import_temp_path.is_dir():
                    for entry in sorted(import_temp_path.rglob("*")):
                        if entry.is_file():
                            rel = entry.relative_to(import_temp_path)
                            zf.write(str(entry), f"data/import_temp/{rel}")

            buf.seek(0)
            data = buf.read()
            buf.close()
            return data
        finally:
            if os.path.isfile(backup_db_path):
                os.remove(backup_db_path)
    finally:
        _release_operation_lock()


def validate_backup_zip(zip_bytes: bytes) -> dict[str, Any]:
    """Validate a backup ZIP archive without extracting it.

    Args:
        zip_bytes: Raw ZIP file bytes.

    Returns:
        A dict with ``"valid"`` bool and optional ``"error"`` or ``"metadata"``.
    """
    metadata: dict[str, Any] = {}
    has_database = False
    has_data = False

    with tempfile.SpooledTemporaryFile(max_size=len(zip_bytes)) as buf:
        buf.write(zip_bytes)
        buf.seek(0)
        with ZipFile(buf, "r") as zf:
            _validate_zip_extraction(zf)
            names = zf.namelist()
            if "database.db" in names:
                has_database = True
            if any(n.startswith("data/") for n in names):
                has_data = True
            if "metadata.json" in names:
                info = zf.getinfo("metadata.json")
                if info.file_size > 10 * 1024 * 1024:
                    return {"valid": False, "error": "metadata.json is too large"}
                try:
                    metadata = json.loads(zf.read("metadata.json"))
                except (json.JSONDecodeError, KeyError):
                    metadata = {}

    if not has_database:
        return {"valid": False, "error": "Backup is missing database.db"}
    if not has_data:
        return {"valid": False, "error": "Backup is missing data/ directory"}

    return {"valid": True, "metadata": metadata}


def _save_safety_backup(database_url: str, data_dir: str) -> str:
    """Copy the current data directory to a temporary safety backup before restoring.

    The database snapshot is taken with SQLite's online backup API rather
    than a plain file copy: production runs in WAL mode, and committed
    transactions that have not checkpointed yet live only in the ``-wal``
    file, so copying just the main file would snapshot a stale database
    and a rollback would silently lose committed state (including
    credentials versions that live sessions depend on). The backup API
    produces a consistent snapshot including committed WAL contents while
    other connections remain open.
    """
    safety_dir = tempfile.mkdtemp(prefix="librislog_safety_", dir=data_dir)
    db_path = _extract_db_path(database_url)
    live_db_files: set[Path] = set()
    if os.path.isfile(db_path):
        db_resolved = Path(db_path).resolve()
        live_db_files = {
            db_resolved,
            Path(f"{db_resolved}-wal"),
            Path(f"{db_resolved}-shm"),
        }
        source = sqlite3.connect(db_path, timeout=30)
        try:
            source.execute("PRAGMA busy_timeout = 30000")
            dest = sqlite3.connect(os.path.join(safety_dir, "database.db"))
            try:
                source.backup(dest)
            finally:
                dest.close()
        finally:
            source.close()
    data_path = Path(data_dir).resolve()
    backup_temp_resolved = Path(settings.backup_temp_dir).resolve()
    safety_resolved = Path(safety_dir).resolve()
    if data_path.is_dir():
        for item in data_path.iterdir():
            item_resolved = item.resolve()
            if item_resolved == safety_resolved or item_resolved == backup_temp_resolved:
                continue
            # The live database (and its WAL/SHM siblings) is already
            # captured consistently above; copying the raw files here would
            # overwrite that snapshot with a stale main-file copy and could
            # resurrect a stale WAL during rollback.
            if item_resolved in live_db_files:
                continue
            dest = os.path.join(safety_dir, item.name)
            if item.is_dir():
                shutil.copytree(str(item), dest)
            else:
                shutil.copy2(str(item), dest)
    return safety_dir


def _rollback_safety_backup(safety_dir: str, database_url: str, data_dir: str) -> None:
    """Restore files from the safety backup directory."""
    db_path = _extract_db_path(database_url)
    safety_db = os.path.join(safety_dir, "database.db")
    if os.path.isfile(safety_db):
        shutil.copy2(safety_db, db_path)
        _remove_wal_files(db_path)
    for item_name in os.listdir(safety_dir):
        if item_name == "database.db":
            continue
        src = os.path.join(safety_dir, item_name)
        dest = os.path.join(data_dir, item_name)
        if os.path.isdir(src):
            if os.path.exists(dest):
                shutil.rmtree(dest)
            shutil.copytree(src, dest)
        else:
            shutil.copy2(src, dest)


def _cleanup_safety_backup(safety_dir: str) -> None:
    """Remove the safety backup directory."""
    try:
        shutil.rmtree(safety_dir)
    except OSError as exc:
        logger.warning("Failed to clean up safety backup %s: %s", safety_dir, exc)


def _dispose_current_engine() -> None:
    """Dispose the currently installed ``app.database`` engine's pool.

    Always resolves the engine through the ``app.database`` module (which
    ``_recreate_engine`` replaces) rather than an import-time alias, so the
    engine that can actually hold connections to the database file being
    replaced or rolled back is the one that gets disposed.
    """
    import app.database as db_mod

    try:
        db_mod.engine.dispose()
    except Exception:
        logger.warning("Failed to dispose current engine", exc_info=True)


def _read_credentials_version_high_water(db_path: str) -> int:
    """Return the maximum ``credentials_version`` in a database file, or 0.

    Lenient by design: this reads the *pre-restore* live database before
    anything is replaced, and a missing file, table, or column simply
    contributes no floor. The strict schema check lives in
    ``_invalidate_restored_user_sessions`` for the restored database.
    """
    if not os.path.isfile(db_path):
        return 0
    conn = sqlite3.connect(db_path, timeout=30)
    try:
        conn.execute("PRAGMA busy_timeout = 30000")
        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }
        if "user" not in tables:
            return 0
        columns = {row[1] for row in conn.execute('PRAGMA table_info("user")')}
        if "credentials_version" not in columns:
            return 0
        row = conn.execute(
            'SELECT COALESCE(MAX(credentials_version), 0) FROM "user"'
        ).fetchone()
        return int(row[0]) if row and row[0] is not None else 0
    finally:
        conn.close()


def _invalidate_restored_user_sessions(database_url: str, high_water_floor: int) -> int:
    """Invalidate all browser sessions against the restored database.

    Sets every restored user's ``credentials_version`` to a high-water
    value strictly greater than both the restored maximum and
    ``high_water_floor`` (the pre-restore maximum, read from the live
    database before replacement). A plain ``restored + 1`` bump is not enough:
    it can collide with a valid pre-restore cookie version (for example a
    pre-restore session at version 1 meeting a backup restored at version
    0 and bumped to 1). The high-water assignment is monotonic across
    repeated restores of the same backup, because each restore floors at
    the then-current maximum. It is persistent in the DB file, unlike
    clearing a single response cookie. Returns the number of users
    updated.

    Fails closed: a restored database without a ``user`` table or without
    the ``credentials_version`` column raises, so `restore_backup` rolls
    back instead of reporting success with sessions left valid. Real
    restores always run migrations in ``_recreate_engine`` before this
    point, so the schema is present on the success path.
    """
    db_path = _extract_db_path(database_url)
    conn = sqlite3.connect(db_path, timeout=30)
    try:
        conn.execute("PRAGMA busy_timeout = 30000")
        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }
        if "user" not in tables:
            raise RuntimeError(
                "Restored database has no user table; "
                "refusing to complete restore without session invalidation"
            )
        columns = {row[1] for row in conn.execute('PRAGMA table_info("user")')}
        if "credentials_version" not in columns:
            raise RuntimeError(
                "Restored database has no credentials_version column; "
                "refusing to complete restore without session invalidation"
            )
        row = conn.execute(
            'SELECT COALESCE(MAX(credentials_version), 0) FROM "user"'
        ).fetchone()
        restored_max = int(row[0]) if row and row[0] is not None else 0
        target_version = max(high_water_floor, restored_max) + 1
        cursor = conn.execute(
            'UPDATE "user" SET credentials_version = ?', (target_version,)
        )
        conn.commit()
        return cursor.rowcount
    finally:
        conn.close()


def restore_backup(
    backup_zip_bytes: bytes,
    database_url: str,
    data_dir: str,
    covers_dir: str,
    import_temp_dir: str,
    avatars_dir: str | None = None,
) -> dict[str, Any]:
    """Restore a backup ZIP archive, with rollback on failure.

    Args:
        backup_zip_bytes: Raw backup ZIP file bytes.
        database_url: SQLAlchemy database URL.
        data_dir: Root data directory.
        covers_dir: Cover storage directory.
        import_temp_dir: Import temporary files directory.
        avatars_dir: Profile picture storage directory, when configured.

    Returns:
        A dict with restored book, cover, and avatar counts.
    """
    _acquire_operation_lock()
    # Lock ordering: backup operation lock first, then the shared
    # credentials-version lock (see app.auth.CREDENTIALS_VERSION_LOCK).
    # The credential lock is held from before the safety snapshot and
    # high-water read until replacement + invalidation (or rollback)
    # complete, so a concurrent password reset cannot commit a version
    # that escapes the restore floor and collides with the target.
    CREDENTIALS_VERSION_LOCK.acquire()
    try:
        safety_dir = _save_safety_backup(database_url, data_dir)
        logger.info("Safety backup saved to %s", safety_dir)

        try:
            # Floor for post-restore session invalidation, read from the
            # LIVE database before replacement so committed WAL contents
            # are visible (a copy of the main file alone can be stale).
            # Any failure here still goes through rollback below.
            pre_restore_high_water = _read_credentials_version_high_water(
                _extract_db_path(database_url)
            )
            with tempfile.SpooledTemporaryFile(max_size=len(backup_zip_bytes)) as buf:
                buf.write(backup_zip_bytes)
                buf.seek(0)
                with ZipFile(buf, "r") as zf:
                    _validate_zip_extraction(zf)

                    data_path = Path(data_dir).resolve()
                    covers_path = Path(covers_dir)
                    import_temp_path = Path(import_temp_dir)
                    avatars_path = Path(avatars_dir) if avatars_dir else None

                    directories = [covers_path, import_temp_path]
                    if avatars_path is not None:
                        directories.append(avatars_path)
                    for d in directories:
                        if d.is_dir():
                            shutil.rmtree(str(d))
                        d.mkdir(parents=True, exist_ok=True)

                    for entry_name in zf.namelist():
                        if entry_name in ("database.db", "metadata.json") or not entry_name.startswith("data/"):
                            continue
                        rel_part = entry_name[len("data/"):]
                        if not rel_part:
                            continue
                        dest = _safe_extract_path(data_path, rel_part)
                        dest.parent.mkdir(parents=True, exist_ok=True)
                        if entry_name.endswith("/"):
                            dest.mkdir(parents=True, exist_ok=True)
                        else:
                            info = zf.getinfo(entry_name)
                            if info.file_size > MAX_SINGLE_FILE_SIZE:
                                raise ValueError(f"File {entry_name} exceeds maximum size")
                            dest.write_bytes(zf.read(entry_name))

                    restored_covers = 0
                    if covers_path.is_dir():
                        restored_covers = sum(1 for _ in covers_path.iterdir() if _.is_file())

                    restored_avatars = 0
                    if avatars_path is not None and avatars_path.is_dir():
                        restored_avatars = sum(1 for _ in avatars_path.iterdir() if _.is_file())

                    backup_db = zf.read("database.db")

            _dispose_current_engine()
            db_path = _extract_db_path(database_url)
            tmp_path = ""
            try:
                with tempfile.NamedTemporaryFile(delete=False, dir=os.path.dirname(db_path)) as tmp:
                    tmp.write(backup_db)
                    tmp_path = tmp.name
                shutil.move(tmp_path, db_path)
            except Exception:
                if tmp_path and os.path.isfile(tmp_path):
                    os.remove(tmp_path)
                raise

            _remove_wal_files(db_path)

            tmp_db_path = _extract_db_path(database_url)
            # NOTE: sqlite3.connect() context manager manages transactions, NOT
            # the connection itself. See note in _vacuum_into_backup above.
            conn = sqlite3.connect(tmp_db_path)
            try:
                conn.execute("PRAGMA integrity_check")
                row = conn.execute("SELECT COUNT(*) FROM book").fetchone()
                restored_books = row[0] if row else 0
            finally:
                conn.close()

            _recreate_engine(database_url)

            # The restored database is live now. Invalidate every pre-restore
            # browser session (including the restoring admin's) by raising all
            # credentials versions to a high-water value above both the
            # pre-restore and restored maximums, so nobody can silently
            # continue, or be silently re-authenticated, as a restored account
            # that happens to share their user id and version. This runs only
            # on the success path: if it fails, the rollback below restores
            # the safety copy and existing sessions stay valid.
            invalidated_users = _invalidate_restored_user_sessions(
                database_url, pre_restore_high_water
            )
            logger.info(
                "Invalidated existing sessions for %s restored user(s)",
                invalidated_users,
            )

            _cleanup_safety_backup(safety_dir)
            logger.info("Safety backup cleaned up")

            return {
                "restored_books": restored_books,
                "restored_covers": restored_covers,
                "restored_avatars": restored_avatars,
            }
        except Exception as exc:
            logger.exception("Restore failed, rolling back safety backup")
            # A failure can happen after _recreate_engine installed the
            # restored engine, whose pooled connections still point at the
            # restored file. Dispose the current engine before copying the
            # safety database back over it.
            _dispose_current_engine()
            _rollback_safety_backup(safety_dir, database_url, data_dir)
            _recreate_engine(database_url)
            _cleanup_safety_backup(safety_dir)
            raise RuntimeError(f"Restore failed and was rolled back: {exc}") from exc
    finally:
        CREDENTIALS_VERSION_LOCK.release()
        _release_operation_lock()
