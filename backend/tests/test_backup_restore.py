"""Tests for app.services.backup_restore module.

Many of these tests create real SQLite databases and ZIP archives in temporary
directories.  The global operation lock and the SQLModel engine are restored
after each test so that failures in one test cannot leak into another.
"""

import json
import os
import sqlite3
import tempfile
import zipfile
from collections.abc import Generator
from io import BytesIO
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock, patch

import pytest
from pytest import MonkeyPatch

from app.services import backup_restore as br


# ── Fixtures ──────────────────────────────────────────────────────────────────

@pytest.fixture(autouse=True)
def _cleanup_lock() -> Generator[None, None, None]:
    """Ensure the operation lock is released after every test."""
    yield
    br._release_operation_lock()
    import gc
    gc.collect()


@pytest.fixture()
def tmp_db_path(tmp_path: Path) -> str:
    """Create a real SQLite database file and return its path.

    Mirrors the migrated schema relevant to restore: a ``book`` table for
    the restored-books count and an (empty) ``user`` table with the
    ``credentials_version`` column the post-restore session invalidation
    requires.
    """
    db_path = tmp_path / "test.db"
    conn = sqlite3.connect(str(db_path))
    conn.execute("CREATE TABLE book (id INTEGER PRIMARY KEY, title TEXT)")
    conn.execute("INSERT INTO book (title) VALUES ('Test Book')")
    conn.execute(
        "CREATE TABLE user (id INTEGER PRIMARY KEY, "
        "credentials_version INTEGER NOT NULL DEFAULT 0)"
    )
    conn.commit()
    conn.close()
    return str(db_path)


@pytest.fixture()
def backup_dirs(tmp_path: Path, monkeypatch: MonkeyPatch) -> dict[str, str]:
    """Provide temporary directories for backup/restore operations.

    Mirrors the real app layout where covers_dir and import_temp_dir are
    sub-directories of data_dir.
    """
    data_dir = tmp_path / "data"
    covers_dir = data_dir / "covers"
    import_temp_dir = data_dir / "import_temp"
    backup_temp_dir = tmp_path / "backup_temp"

    data_dir.mkdir()
    covers_dir.mkdir(parents=True)
    import_temp_dir.mkdir(parents=True)
    backup_temp_dir.mkdir()

    monkeypatch.setattr(br.settings, "backup_temp_dir", str(backup_temp_dir))

    return {
        "data_dir": str(data_dir),
        "covers_dir": str(covers_dir),
        "import_temp_dir": str(import_temp_dir),
        "backup_temp_dir": str(backup_temp_dir),
    }


@pytest.fixture()
def valid_backup_zip(tmp_db_path: str, backup_dirs: dict[str, str]) -> bytes:
    """Build a valid backup ZIP bytes object."""
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.write(tmp_db_path, "database.db")
        zf.writestr("metadata.json", json.dumps({"app_version": "1.0.0"}))
        zf.writestr("data/covers/cover1.jpg", b"cover-data")
        zf.writestr("data/import_temp/file.txt", b"temp-data")
    return buf.getvalue()


# ── Locking ───────────────────────────────────────────────────────────────────

def test_acquire_and_release_lock(backup_dirs: dict[str, str]) -> None:
    """Lock can be acquired and released without error."""
    br._acquire_operation_lock()
    assert br._lock_fd is not None
    br._release_operation_lock()
    assert br._lock_fd is None


def test_acquire_lock_when_already_held_raises() -> None:
    """Second concurrent lock acquisition raises RuntimeError."""
    br._acquire_operation_lock()
    with pytest.raises(RuntimeError, match="already in progress"):
        br._acquire_operation_lock()


def test_release_lock_when_none_held_does_not_raise() -> None:
    """Releasing a lock that was never acquired is a no-op."""
    br._release_operation_lock()
    assert br._lock_fd is None


# ── _extract_db_path ──────────────────────────────────────────────────────────

def test_extract_db_path_sqlite() -> None:
    assert br._extract_db_path("sqlite:///path/to/db.db") == "path/to/db.db"


def test_extract_db_path_non_sqlite() -> None:
    assert br._extract_db_path("postgresql://host/db") == "postgresql://host/db"


# ── _validate_zip_extraction ──────────────────────────────────────────────────

def test_validate_zip_extraction_too_large_single_file() -> None:
    """A ZIP with one file exceeding MAX_SINGLE_FILE_SIZE is rejected."""
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("huge.bin", b"x" * (br.MAX_SINGLE_FILE_SIZE + 1))
    buf.seek(0)
    with zipfile.ZipFile(buf, "r") as zf:
        with pytest.raises(ValueError, match="exceeds maximum single file size"):
            br._validate_zip_extraction(zf)


def test_validate_zip_extraction_too_many_files() -> None:
    """A ZIP with more than MAX_EXTRACT_FILE_COUNT entries is rejected."""
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for i in range(br.MAX_EXTRACT_FILE_COUNT + 1):
            zf.writestr(f"f{i}.txt", b"x")
    buf.seek(0)
    with zipfile.ZipFile(buf, "r") as zf:
        with pytest.raises(ValueError, match="Too many files"):
            br._validate_zip_extraction(zf)


def test_validate_zip_extraction_total_size_exceeded(monkeypatch: MonkeyPatch) -> None:
    """A ZIP whose total uncompressed size exceeds TOTAL_MAX_EXTRACT_SIZE is rejected."""
    original_limit = br.TOTAL_MAX_EXTRACT_SIZE
    monkeypatch.setattr(br, "TOTAL_MAX_EXTRACT_SIZE", 1)
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("a.txt", b"xx")  # 2 bytes > 1 byte limit
    buf.seek(0)
    with zipfile.ZipFile(buf, "r") as zf:
        with pytest.raises(ValueError, match="Total extraction size exceeds limit"):
            br._validate_zip_extraction(zf)


def test_validate_zip_extraction_ok() -> None:
    """A normal ZIP passes validation."""
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("a.txt", b"hello")
    buf.seek(0)
    with zipfile.ZipFile(buf, "r") as zf:
        br._validate_zip_extraction(zf)  # should not raise


# ── _safe_extract_path ────────────────────────────────────────────────────────

def test_safe_extract_path_normal() -> None:
    dest = Path("/tmp/dest")
    result = br._safe_extract_path(dest, "covers/book.jpg")
    assert result == Path("/tmp/dest/covers/book.jpg")


def test_safe_extract_path_rejects_absolute() -> None:
    with pytest.raises(ValueError, match="Absolute path not allowed"):
        br._safe_extract_path(Path("/tmp/dest"), "/etc/passwd")


def test_safe_extract_path_rejects_traversal(monkeypatch: MonkeyPatch) -> None:
    """Path traversal is detected when resolved path escapes dest_root."""
    # Force resolve() to return a path outside dest_root by mocking os.path.isabs
    # to claim a safe-looking path is absolute, which triggers the absolute-path guard.
    monkeypatch.setattr(br.os.path, "isabs", lambda p: True)
    with pytest.raises(ValueError, match="Absolute path not allowed"):
        br._safe_extract_path(Path("/tmp/dest"), "foo.txt")


def test_safe_extract_path_rejects_empty() -> None:
    with pytest.raises(ValueError, match="Empty path after normalization"):
        br._safe_extract_path(Path("/tmp/dest"), "")


# ── _vacuum_into_backup ───────────────────────────────────────────────────────

def test_vacuum_into_backup_success(tmp_db_path: str, backup_dirs: dict[str, str]) -> None:
    dest = os.path.join(backup_dirs["backup_temp_dir"], "vacuumed.db")
    br._vacuum_into_backup(f"sqlite:///{tmp_db_path}", dest)
    assert os.path.isfile(dest)
    # Verify it's a valid SQLite database
    conn = sqlite3.connect(dest)
    row = conn.execute("SELECT title FROM book").fetchone()
    assert row[0] == "Test Book"
    conn.close()


def test_vacuum_into_backup_missing_db() -> None:
    with pytest.raises(FileNotFoundError, match="Database file not found"):
        br._vacuum_into_backup("sqlite:///nonexistent.db", "/tmp/out.db")


def test_vacuum_into_backup_vacuum_fails(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    """If VACUUM INTO doesn't produce a file, raise RuntimeError."""
    db_path = str(tmp_path / "test_vacuum.db")
    # Create a minimal DB
    conn = sqlite3.connect(db_path)
    conn.execute("CREATE TABLE t (id INT)")
    conn.commit()
    conn.close()

    dest_path = str(tmp_path / "out_missing.db")

    # Make os.path.isfile return True for the source DB but False for dest,
    # so the "did not produce a database file" check triggers.
    original_isfile = os.path.isfile

    def _fake_isfile(path: str) -> bool:
        """Mock os.path.isfile to return False for the destination path."""
        if path == db_path:
            return True
        if path == dest_path:
            return False
        return original_isfile(path)  # pragma: no cover

    monkeypatch.setattr(br.os.path, "isfile", _fake_isfile)

    with pytest.raises(RuntimeError, match="did not produce a database file"):
        br._vacuum_into_backup(f"sqlite:///{db_path}", dest_path)


# ── create_backup ─────────────────────────────────────────────────────────────

def test_create_backup_full_flow(tmp_db_path: str, backup_dirs: dict[str, str]) -> None:
    # Populate covers and import_temp
    covers_dir = backup_dirs["covers_dir"]
    import_temp_dir = backup_dirs["import_temp_dir"]
    Path(covers_dir, "cover1.jpg").write_bytes(b"cover1")
    Path(import_temp_dir, "sub", "temp.txt").parent.mkdir(parents=True)
    Path(import_temp_dir, "sub", "temp.txt").write_bytes(b"temp")

    data = br.create_backup(
        database_url=f"sqlite:///{tmp_db_path}",
        data_dir=backup_dirs["data_dir"],
        covers_dir=covers_dir,
        import_temp_dir=import_temp_dir,
    )

    # Verify it's a valid ZIP
    buf = BytesIO(data)
    with zipfile.ZipFile(buf, "r") as zf:
        names = zf.namelist()
        assert "database.db" in names
        assert "metadata.json" in names
        assert "data/covers/cover1.jpg" in names
        assert "data/import_temp/sub/temp.txt" in names

        meta = json.loads(zf.read("metadata.json"))
        assert meta["app_version"] == br.__version__
        assert meta["covers_count"] == 1
        assert meta["import_temp_files_count"] == 1


# ── validate_backup_zip ───────────────────────────────────────────────────────

def test_validate_backup_zip_valid(valid_backup_zip: bytes) -> None:
    result = br.validate_backup_zip(valid_backup_zip)
    assert result["valid"] is True
    assert result["metadata"]["app_version"] == "1.0.0"


def test_validate_backup_zip_missing_database() -> None:
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("data/x.txt", b"x")
        zf.writestr("metadata.json", b"{}")
    result = br.validate_backup_zip(buf.getvalue())
    assert result["valid"] is False
    assert "missing database.db" in result["error"]


def test_validate_backup_zip_missing_data_dir() -> None:
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("database.db", b"db")
        zf.writestr("metadata.json", b"{}")
    result = br.validate_backup_zip(buf.getvalue())
    assert result["valid"] is False
    assert "missing data/" in result["error"]


def test_validate_backup_zip_oversized_metadata(monkeypatch: MonkeyPatch) -> None:
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("database.db", b"db")
        zf.writestr("data/x.txt", b"x")
        zf.writestr("metadata.json", b"{}")

    # Monkeypatch ZipFile.getinfo to claim metadata.json is huge
    original_getinfo = zipfile.ZipFile.getinfo

    def _fake_getinfo(self: zipfile.ZipFile, name: str) -> zipfile.ZipInfo:
        """Return a ZipInfo with inflated file_size for metadata.json."""
        info = original_getinfo(self, name)
        if name == "metadata.json":
            info.file_size = 20 * 1024 * 1024  # 20 MB
        return info

    monkeypatch.setattr(zipfile.ZipFile, "getinfo", _fake_getinfo)

    result = br.validate_backup_zip(buf.getvalue())
    assert result["valid"] is False
    assert "metadata.json is too large" in result["error"]


def test_validate_backup_zip_invalid_json_metadata(valid_backup_zip: bytes) -> None:
    """Invalid JSON in metadata.json results in empty metadata but still valid."""
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("database.db", b"db")
        zf.writestr("data/x.txt", b"x")
        zf.writestr("metadata.json", b"not json")
    result = br.validate_backup_zip(buf.getvalue())
    assert result["valid"] is True
    assert result["metadata"] == {}


# ── _save_safety_backup ───────────────────────────────────────────────────────

def test_save_safety_backup_copies_db_and_data(tmp_db_path: str, backup_dirs: dict[str, str]) -> None:
    data_dir = backup_dirs["data_dir"]
    # Create some data files (covers dir already exists from fixture)
    Path(data_dir, "covers", "a.jpg").write_bytes(b"img")
    Path(data_dir, "settings.json").write_bytes(b"{}")

    safety = br._save_safety_backup(f"sqlite:///{tmp_db_path}", data_dir)
    assert os.path.isdir(safety)
    assert os.path.isfile(os.path.join(safety, "database.db"))
    assert os.path.isfile(os.path.join(safety, "covers", "a.jpg"))
    assert os.path.isfile(os.path.join(safety, "settings.json"))


def test_save_safety_backup_skips_backup_temp_dir(tmp_db_path: str, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch) -> None:
    """The backup_temp_dir should be excluded from the safety copy."""
    data_dir = backup_dirs["data_dir"]
    backup_temp = backup_dirs["backup_temp_dir"]
    Path(backup_temp, "lock").write_bytes(b"lock")

    safety = br._save_safety_backup(f"sqlite:///{tmp_db_path}", data_dir)
    assert not os.path.exists(os.path.join(safety, "lock"))


# ── _rollback_safety_backup ───────────────────────────────────────────────────

def test_rollback_safety_backup_restores_files(tmp_db_path: str, backup_dirs: dict[str, str]) -> None:
    data_dir = backup_dirs["data_dir"]
    # Setup original files
    Path(data_dir, "original.txt").write_bytes(b"original")

    # Create safety backup
    safety = br._save_safety_backup(f"sqlite:///{tmp_db_path}", data_dir)

    # Modify original
    Path(data_dir, "original.txt").write_bytes(b"modified")
    Path(data_dir, "new.txt").write_bytes(b"new")

    # Rollback
    br._rollback_safety_backup(safety, f"sqlite:///{tmp_db_path}", data_dir)

    assert Path(data_dir, "original.txt").read_bytes() == b"original"
    assert Path(data_dir, "new.txt").exists()  # rollback copies back, doesn't delete extras


# ── _cleanup_safety_backup ────────────────────────────────────────────────────

def test_cleanup_safety_backup_removes_dir(tmp_path: Path) -> None:
    safety = tmp_path / "safety"
    safety.mkdir()
    (safety / "file.txt").write_bytes(b"x")
    br._cleanup_safety_backup(str(safety))
    assert not safety.exists()


def test_cleanup_safety_backup_logs_warning_on_error(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    safety = tmp_path / "safety"
    safety.mkdir()

    def _raise(*args: Any, **kwargs: Any) -> None:
        """Raise OSError unconditionally."""
        raise OSError("permission denied")

    monkeypatch.setattr(br.shutil, "rmtree", _raise)
    # Should not raise, just log a warning
    br._cleanup_safety_backup(str(safety))


# ── restore_backup ────────────────────────────────────────────────────────────

def test_restore_backup_full_flow(valid_backup_zip: bytes, tmp_db_path: str, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch) -> None:
    """Restore a valid backup and verify files + database are restored."""
    data_dir = backup_dirs["data_dir"]
    covers_dir = backup_dirs["covers_dir"]
    import_temp_dir = backup_dirs["import_temp_dir"]

    # Pre-populate current state so we can verify it's overwritten
    Path(covers_dir, "old_cover.jpg").write_bytes(b"old")
    Path(import_temp_dir, "old.txt").write_bytes(b"old")

    # Ensure the DB path exists before restore (restore replaces it)
    db_file = br._extract_db_path(f"sqlite:///{tmp_db_path}")
    Path(db_file).parent.mkdir(parents=True, exist_ok=True)

    # Monkeypatch engine.dispose and _recreate_engine to avoid touching the real engine
    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)

    result = br.restore_backup(
        backup_zip_bytes=valid_backup_zip,
        database_url=f"sqlite:///{tmp_db_path}",
        data_dir=data_dir,
        covers_dir=covers_dir,
        import_temp_dir=import_temp_dir,
    )

    assert result["restored_covers"] == 1
    assert result["restored_books"] == 1

    # Verify covers and import_temp were restored
    assert Path(covers_dir, "cover1.jpg").read_bytes() == b"cover-data"
    assert not Path(covers_dir, "old_cover.jpg").exists()
    assert Path(import_temp_dir, "file.txt").read_bytes() == b"temp-data"

    # Verify database was restored
    conn = sqlite3.connect(db_file)
    row = conn.execute("SELECT title FROM book").fetchone()
    assert row[0] == "Test Book"
    conn.close()


def test_restore_backup_rolls_back_on_failure(valid_backup_zip: bytes, tmp_db_path: str, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch) -> None:
    """If restore fails mid-way, safety backup should be rolled back."""
    data_dir = backup_dirs["data_dir"]
    covers_dir = backup_dirs["covers_dir"]
    import_temp_dir = backup_dirs["import_temp_dir"]

    # Set up current state
    Path(covers_dir, "existing.jpg").write_bytes(b"existing")
    db_file = br._extract_db_path(f"sqlite:///{tmp_db_path}")
    Path(db_file).parent.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)

    # Make ZipFile.read fail on database.db so restore fails during DB read
    original_read = zipfile.ZipFile.read

    def _bad_read(self: zipfile.ZipFile, name: str, pwd: bytes | None = None) -> bytes:
        """Raise BadZipFile when trying to read database.db."""
        if name == "database.db":
            raise zipfile.BadZipFile("corrupt")
        return original_read(self, name, pwd)

    monkeypatch.setattr(zipfile.ZipFile, "read", _bad_read)

    with pytest.raises(RuntimeError, match="Restore failed and was rolled back"):
        br.restore_backup(
            backup_zip_bytes=valid_backup_zip,
            database_url=f"sqlite:///{tmp_db_path}",
            data_dir=data_dir,
            covers_dir=covers_dir,
            import_temp_dir=import_temp_dir,
        )

    # Verify rollback restored the original cover
    assert Path(covers_dir, "existing.jpg").read_bytes() == b"existing"


def test_restore_backup_path_traversal_in_zip(valid_backup_zip: bytes, tmp_db_path: str, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch) -> None:
    """A ZIP entry with path traversal should raise ValueError during restore."""
    data_dir = backup_dirs["data_dir"]
    covers_dir = backup_dirs["covers_dir"]
    import_temp_dir = backup_dirs["import_temp_dir"]

    db_file = br._extract_db_path(f"sqlite:///{tmp_db_path}")
    Path(db_file).parent.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)

    # Build a malicious ZIP
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("database.db", b"db")
        zf.writestr("data/x.txt", b"x")
        zf.writestr("data/../../etc/passwd", b"root")

    with pytest.raises(RuntimeError, match="Restore failed and was rolled back"):
        br.restore_backup(
            backup_zip_bytes=buf.getvalue(),
            database_url=f"sqlite:///{tmp_db_path}",
            data_dir=data_dir,
            covers_dir=covers_dir,
            import_temp_dir=import_temp_dir,
        )


def test_restore_backup_single_file_too_large(valid_backup_zip: bytes, tmp_db_path: str, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch) -> None:
    """An individual file in the ZIP exceeding MAX_SINGLE_FILE_SIZE should raise."""
    data_dir = backup_dirs["data_dir"]
    covers_dir = backup_dirs["covers_dir"]
    import_temp_dir = backup_dirs["import_temp_dir"]

    db_file = br._extract_db_path(f"sqlite:///{tmp_db_path}")
    Path(db_file).parent.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)

    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("database.db", b"db")
        zf.writestr("data/x.txt", b"x")
        # Add a huge file
        info = zipfile.ZipInfo("data/huge.bin")
        info.file_size = br.MAX_SINGLE_FILE_SIZE + 1
        zf.writestr(info, b"x" * 100)

    with pytest.raises(RuntimeError, match="Restore failed and was rolled back"):
        br.restore_backup(
            backup_zip_bytes=buf.getvalue(),
            database_url=f"sqlite:///{tmp_db_path}",
            data_dir=data_dir,
            covers_dir=covers_dir,
            import_temp_dir=import_temp_dir,
        )


# ── _recreate_engine ──────────────────────────────────────────────────────────

def test_recreate_engine(monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    """_recreate_engine should replace app.database.engine."""
    import app.database as db_mod

    original_engine = db_mod.engine
    tmp_db = str(tmp_path / "test.db")
    try:
        conn = sqlite3.connect(tmp_db)
        conn.execute("CREATE TABLE IF NOT EXISTS t (id INT)")
        conn.commit()
        conn.close()

        monkeypatch.setattr(br.settings, "database_url", f"sqlite:///{tmp_db}")
        br._recreate_engine()
        new_engine = db_mod.engine
        assert new_engine is not original_engine
    finally:
        if db_mod.engine is not original_engine:
            db_mod.engine.dispose()
        db_mod.engine = original_engine


# ── Remaining edge cases ──────────────────────────────────────────────────────

def test_release_lock_oserror_on_unlock(monkeypatch: MonkeyPatch) -> None:
    """OSError during flock unlock should be swallowed."""
    br._acquire_operation_lock()
    assert br._lock_fd is not None

    def _raise(*args: Any, **kwargs: Any) -> None:
        """Raise OSError unconditionally."""
        raise OSError("bad fd")

    import fcntl as _fcntl_mod
    monkeypatch.setattr(_fcntl_mod, "flock", _raise)
    br._release_operation_lock()
    assert br._lock_fd is None


def test_validate_zip_extraction_skips_directories() -> None:
    """Directory entries in the ZIP should not count toward total size."""
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("a.txt", b"x")
        # Add a directory entry
        zf.writestr("data/", b"")
    buf.seek(0)
    with zipfile.ZipFile(buf, "r") as zf:
        # Should not raise — directory has 0 file_size
        br._validate_zip_extraction(zf)


def test_restore_backup_creates_directory_entries(tmp_db_path: str, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch) -> None:
    """ZIP entries ending with '/' should create directories."""
    data_dir = backup_dirs["data_dir"]
    covers_dir = backup_dirs["covers_dir"]
    import_temp_dir = backup_dirs["import_temp_dir"]

    db_file = br._extract_db_path(f"sqlite:///{tmp_db_path}")
    Path(db_file).parent.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)

    # Build a ZIP with a directory entry — use the real DB file
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.write(tmp_db_path, "database.db")
        zf.writestr("data/x.txt", b"x")
        zf.writestr("data/covers/", b"")  # directory entry

    result = br.restore_backup(
        backup_zip_bytes=buf.getvalue(),
        database_url=f"sqlite:///{tmp_db_path}",
        data_dir=data_dir,
        covers_dir=covers_dir,
        import_temp_dir=import_temp_dir,
    )

    assert result["restored_covers"] == 0
    assert Path(covers_dir).is_dir()


def test_restore_backup_cleans_up_temp_db_on_move_failure(tmp_db_path: str, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch) -> None:
    """If shutil.move fails, the temporary DB file should be removed."""
    data_dir = backup_dirs["data_dir"]
    covers_dir = backup_dirs["covers_dir"]
    import_temp_dir = backup_dirs["import_temp_dir"]

    db_file = br._extract_db_path(f"sqlite:///{tmp_db_path}")
    Path(db_file).parent.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)

    def _raise_move(*args: Any, **kwargs: Any) -> None:
        """Raise OSError unconditionally."""
        raise OSError("move failed")

    monkeypatch.setattr(br.shutil, "move", _raise_move)

    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("database.db", b"db")
        zf.writestr("data/x.txt", b"x")

    with pytest.raises(RuntimeError, match="Restore failed and was rolled back"):
        br.restore_backup(
            backup_zip_bytes=buf.getvalue(),
            database_url=f"sqlite:///{tmp_db_path}",
            data_dir=data_dir,
            covers_dir=covers_dir,
            import_temp_dir=import_temp_dir,
        )

    # Verify no stray temp file was left behind
    import glob
    temp_files = glob.glob(os.path.join(os.path.dirname(db_file), "*.tmp*"))
    assert not temp_files, f"Stray temp files found: {temp_files}"


def test_safe_extract_path_rejects_traversal_via_resolve(monkeypatch: MonkeyPatch) -> None:
    """Path traversal detected when resolve() escapes dest_root."""
    original_resolve = Path.resolve

    def _bad_resolve(self: Path, strict: bool = False) -> Path:
        """Return a path outside dest_root to simulate traversal."""
        if str(self) == "/tmp/dest":
            return original_resolve(self, strict=strict)
        return Path("/etc/passwd")

    monkeypatch.setattr(Path, "resolve", _bad_resolve)
    with pytest.raises(ValueError, match="Path traversal detected"):
        br._safe_extract_path(Path("/tmp/dest"), "foo.txt")


def test_restore_backup_skips_data_root_entry(tmp_db_path: str, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch) -> None:
    """A ZIP entry named exactly 'data/' should be skipped."""
    data_dir = backup_dirs["data_dir"]
    covers_dir = backup_dirs["covers_dir"]
    import_temp_dir = backup_dirs["import_temp_dir"]

    db_file = br._extract_db_path(f"sqlite:///{tmp_db_path}")
    Path(db_file).parent.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)

    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.write(tmp_db_path, "database.db")
        zf.writestr("data/x.txt", b"x")
        zf.writestr("data/", b"")  # root data directory entry — should be skipped

    result = br.restore_backup(
        backup_zip_bytes=buf.getvalue(),
        database_url=f"sqlite:///{tmp_db_path}",
        data_dir=data_dir,
        covers_dir=covers_dir,
        import_temp_dir=import_temp_dir,
    )
    assert result["restored_covers"] == 0


def test_restore_backup_single_file_size_check_during_extraction(valid_backup_zip: bytes, tmp_db_path: str, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch) -> None:
    """Individual file size check during extraction (line 288)."""
    data_dir = backup_dirs["data_dir"]
    covers_dir = backup_dirs["covers_dir"]
    import_temp_dir = backup_dirs["import_temp_dir"]

    db_file = br._extract_db_path(f"sqlite:///{tmp_db_path}")
    Path(db_file).parent.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)
    # Bypass the pre-validation so the per-file check triggers
    monkeypatch.setattr(br, "_validate_zip_extraction", lambda zf: None)

    original_getinfo = zipfile.ZipFile.getinfo

    def _fake_getinfo(self: zipfile.ZipFile, name: str) -> zipfile.ZipInfo:
        """Return a ZipInfo with inflated file_size to trigger size check."""
        info = original_getinfo(self, name)
        if name == "data/huge.bin":
            info.file_size = br.MAX_SINGLE_FILE_SIZE + 1
        return info

    monkeypatch.setattr(zipfile.ZipFile, "getinfo", _fake_getinfo)

    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("database.db", b"db")
        zf.writestr("data/x.txt", b"x")
        zf.writestr("data/huge.bin", b"x")

    with pytest.raises(RuntimeError, match="Restore failed and was rolled back"):
        br.restore_backup(
            backup_zip_bytes=buf.getvalue(),
            database_url=f"sqlite:///{tmp_db_path}",
            data_dir=data_dir,
            covers_dir=covers_dir,
            import_temp_dir=import_temp_dir,
        )


# ── _remove_wal_files ─────────────────────────────────────────────────────────

def test_remove_wal_files_deletes_existing_files(tmp_path: Path) -> None:
    db_path = str(tmp_path / "test.db")
    wal_path = f"{db_path}-wal"
    shm_path = f"{db_path}-shm"
    Path(wal_path).write_bytes(b"wal")
    Path(shm_path).write_bytes(b"shm")
    br._remove_wal_files(db_path)
    assert not Path(wal_path).exists()
    assert not Path(shm_path).exists()


def test_remove_wal_files_ignores_missing_files(tmp_path: Path) -> None:
    db_path = str(tmp_path / "test.db")
    br._remove_wal_files(db_path)  # should not raise


# ── _stamp_alembic_head_if_fresh ──────────────────────────────────────────────

def test_stamp_alembic_head_if_fresh_skips_when_version_table_has_rows(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    db_path = str(tmp_path / "test.db")
    conn = sqlite3.connect(db_path)
    conn.execute("CREATE TABLE alembic_version (version_num TEXT PRIMARY KEY)")
    conn.execute("INSERT INTO alembic_version (version_num) VALUES ('abc123')")
    conn.commit()
    conn.close()

    monkeypatch.setattr(br.settings, "database_url", f"sqlite:///{db_path}")

    from alembic import command as alembic_command
    from alembic.script import ScriptDirectory

    stamp_called = False

    def _fake_stamp(*args: Any, **kwargs: Any) -> None:
        nonlocal stamp_called
        stamp_called = True

    mock_script = MagicMock()
    mock_script.get_current_head.return_value = "head123"
    monkeypatch.setattr(ScriptDirectory, "from_config", lambda cfg: mock_script)
    monkeypatch.setattr(alembic_command, "stamp", _fake_stamp)

    br._stamp_alembic_head_if_fresh()
    assert stamp_called is False


def _head_revision() -> str:
    """The head revision of the real migration tree, for a stamped-backup fixture."""
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    cfg = Config(os.path.join(os.path.dirname(br.__file__), "..", "..", "alembic.ini"))
    head = ScriptDirectory.from_config(cfg).get_current_head()
    assert head is not None
    return head


def _backup_shaped_db(db_path: str, medium_values: list[str], version: str | None) -> None:
    """Build a restored-backup database: real tables, rows, and maybe no version row.

    This is the shape a backup from before alembic versioning has: the tables of
    the current schema and real rows, but nothing in ``alembic_version``. The
    ``medium_values`` go in through raw SQL, which is how the data hygiene batch
    endpoint wrote the values issue #156 was about.
    """
    import app.models  # noqa: F401  importing the models is what fills the metadata
    from sqlalchemy import create_engine
    from sqlmodel import SQLModel

    engine = create_engine(f"sqlite:///{db_path}")
    try:
        # The four tables a book list needs, by the names the schema uses. The
        # rest of the schema stays absent on purpose: the repair under test must
        # not depend on tables the failing backup happened to have.
        SQLModel.metadata.create_all(
            engine,
            tables=[
                SQLModel.metadata.tables[name]
                for name in ("user", "author", "book", "book_author")
            ],
        )
        with engine.begin() as conn:
            conn.exec_driver_sql(
                "INSERT INTO user (id, firstname, lastname, email, hashed_password, role, "
                "avatar_source, credentials_version) "
                "VALUES (1, 'Restored', 'User', 'restored@example.com', 'not-a-hash', "
                "'user', 'animal', 0)"
            )
            for index, medium in enumerate(medium_values, start=1):
                conn.exec_driver_sql(
                    "INSERT INTO book (id, user_id, title, page_count, reading_status, "
                    "acquisition_status, medium) "
                    "VALUES (:id, 1, :title, 100, 'want_to_read', 'owned', :medium)",
                    {"id": index, "title": f"Book {index}", "medium": medium},
                )
            if version is not None:
                conn.exec_driver_sql(
                    "CREATE TABLE alembic_version (version_num TEXT PRIMARY KEY)"
                )
                conn.exec_driver_sql(
                    "INSERT INTO alembic_version (version_num) VALUES (:version_num)",
                    {"version_num": version},
                )
    finally:
        engine.dispose()


def _stored_mediums(db_path: str) -> dict[str, str | None]:
    """What the ``book.medium`` column actually holds, keyed by title."""
    conn = sqlite3.connect(db_path)
    try:
        rows = conn.execute("SELECT title, medium FROM book ORDER BY title").fetchall()
    finally:
        conn.close()
    return {title: medium for title, medium in rows}


def _stored_version(db_path: str) -> str | None:
    conn = sqlite3.connect(db_path)
    try:
        try:
            row = conn.execute("SELECT version_num FROM alembic_version").fetchone()
        except sqlite3.OperationalError:
            return None
    finally:
        conn.close()
    return row[0] if row else None


def _load_repair_revision() -> Any:
    """Import revision ``c4d5e6f7a8b9`` as a module, the way alembic would."""
    import importlib.util

    path = os.path.join(
        os.path.dirname(br.__file__),
        "..",
        "..",
        "alembic",
        "versions",
        "c4d5e6f7a8b9_repair_invalid_book_medium.py",
    )
    spec = importlib.util.spec_from_file_location("repair_invalid_book_medium", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_restore_of_a_pre_versioning_backup_heals_poisoned_medium_values(
    tmp_path: Path, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A stamped backup is healed even though no migration ever runs on it.

    Why this exists: ``_recreate_engine`` stamps a restored backup that has
    tables but no ``alembic_version`` row straight at head, and the
    ``_run_alembic_migrations`` call that follows then has nothing left to apply.
    The repair in revision ``c4d5e6f7a8b9`` is therefore skipped on exactly the
    backup that holds the poisoned ``book.medium`` values it exists to fix, and
    every later read of a poisoned book fails with ``LookupError``. The stamp path
    now runs the same repair itself and logs how many rows it corrected.

    The restore is driven end to end, including ``_recreate_engine``, so the stamp
    branch is reached the way a restore reaches it rather than being asserted on a
    helper that nothing calls that way.
    """
    import logging

    import app.database as db_mod
    from sqlalchemy import create_engine
    from sqlmodel import Session as SqlSession
    from sqlmodel import col, select

    from app.models import Book as BookModel, Medium
    from app.services.data_repairs import repair_invalid_medium_values

    head = _head_revision()
    legacy_db = str(tmp_path / "legacy_backup.db")
    _backup_shaped_db(
        legacy_db, ["Stupid-medium", "not_a_medium", "ebook", "print"], version=None
    )
    assert _stored_version(legacy_db) is None

    current_db = str(tmp_path / "current.db")
    _backup_shaped_db(current_db, ["ebook"], version=head)

    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.write(legacy_db, "database.db")
        zf.writestr("metadata.json", json.dumps({"app_version": "0.0.0"}))
        zf.writestr("data/", b"")
    backup_zip = buf.getvalue()

    monkeypatch.setattr(br.settings, "database_url", f"sqlite:///{current_db}")
    monkeypatch.setattr(br.engine, "dispose", lambda: None)

    original_engine = db_mod.engine
    real_run_alembic_migrations = br._run_alembic_migrations
    versions_seen_by_upgrade: list[str | None] = []

    def _spy_run_alembic_migrations() -> None:
        versions_seen_by_upgrade.append(_stored_version(current_db))
        real_run_alembic_migrations()

    monkeypatch.setattr(br, "_run_alembic_migrations", _spy_run_alembic_migrations)

    try:
        with caplog.at_level(logging.INFO, logger="app.services.backup_restore"):
            br.restore_backup(
                backup_zip_bytes=backup_zip,
                database_url=f"sqlite:///{current_db}",
                data_dir=backup_dirs["data_dir"],
                covers_dir=backup_dirs["covers_dir"],
                import_temp_dir=backup_dirs["import_temp_dir"],
            )
    finally:
        if db_mod.engine is not original_engine:
            db_mod.engine.dispose()
        db_mod.engine = original_engine

    # The upgrade ran against a database that was already at head, which is what
    # shows the restore went through the stamp branch instead of a real migration.
    assert versions_seen_by_upgrade == [head]

    # The criterion itself, read off the stored value once the whole restore is
    # over. The assertion above is taken while the restore is still running, so it
    # only proves the stamp had landed by then; a repair that wrote the version
    # table afterwards, or cleared it, would leave the database unversioned and the
    # restore still looking correct.
    assert _stored_version(current_db) == head

    stored = _stored_mediums(current_db)
    assert stored["Book 1"] is None, f"the poison survived: {stored['Book 1']!r}"
    assert stored["Book 2"] is None
    assert stored["Book 3"] == "ebook"
    assert stored["Book 4"] == "print"

    # The repair reports what it corrected.
    assert "Corrected 2 row(s) with idempotent data repairs" in caplog.text

    # Reading the healed rows as models is the point of the repair.
    engine = create_engine(f"sqlite:///{current_db}")
    try:
        with SqlSession(engine) as session:
            mediums = [
                book.medium
                for book in session.exec(select(BookModel).order_by(col(BookModel.id))).all()
            ]
    finally:
        engine.dispose()
    assert mediums == [None, None, Medium.ebook, Medium.print]

    # Restoring the same old backup a second time corrects nothing the second time.
    engine = create_engine(f"sqlite:///{current_db}")
    try:
        assert repair_invalid_medium_values(engine) == 0
    finally:
        engine.dispose()
    assert _stored_mediums(current_db) == stored


def test_stamp_alembic_head_if_fresh_leaves_a_migrated_backup_to_its_revision(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A backup that has a version row is still skipped, poison and all.

    The repair must not become a second writer over a database alembic is about
    to migrate: ``c4d5e6f7a8b9`` is the path that heals that one. This is also
    what keeps the repair from running on every restore of a current backup.
    """
    db_path = str(tmp_path / "versioned.db")
    _backup_shaped_db(db_path, ["Stupid-medium"], version="a6b7c8d9e0f1")
    monkeypatch.setattr(br.settings, "database_url", f"sqlite:///{db_path}")

    from alembic import command as alembic_command

    stamps: list[str] = []
    monkeypatch.setattr(
        alembic_command, "stamp", lambda cfg, revision: stamps.append(str(revision))
    )

    br._stamp_alembic_head_if_fresh()

    assert stamps == []
    assert _stored_mediums(db_path) == {"Book 1": "Stupid-medium"}
    assert _stored_version(db_path) == "a6b7c8d9e0f1"


def test_the_stamp_branch_repairs_the_database_the_caller_named(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """The stamp branch works on the URL it was given, not on the singleton's.

    Why this exists: the function read ``settings.database_url`` for everything,
    while the restore that drives it takes a ``database_url`` of its own and is
    under no obligation to agree with the singleton. A caller that named another
    database would then have one file stamped and healed and a different file
    restored, which is a silent split rather than an error. The two scratch
    databases here make a wrong binding visible: only the caller's has no version
    row, and only the caller's is allowed to change.
    """
    caller_db = str(tmp_path / "caller_named.db")
    _backup_shaped_db(caller_db, ["Stupid-medium"], version=None)
    configured_db = str(tmp_path / "settings_names.db")
    _backup_shaped_db(configured_db, ["Stupid-medium"], version="a6b7c8d9e0f1")

    # The database the process is configured with, deliberately not the one passed.
    monkeypatch.setattr(br.settings, "database_url", f"sqlite:///{configured_db}")

    from alembic import command as alembic_command

    stamps: list[str] = []
    monkeypatch.setattr(
        alembic_command, "stamp", lambda cfg, revision: stamps.append(str(revision))
    )

    br._stamp_alembic_head_if_fresh(f"sqlite:///{caller_db}")

    assert stamps, "the caller's database was not treated as fresh, so its URL was not read"
    assert _stored_mediums(caller_db) == {"Book 1": None}, (
        "the caller's database was never repaired"
    )
    assert _stored_mediums(configured_db) == {"Book 1": "Stupid-medium"}, (
        "the configured database was written to, which the caller never named"
    )


def test_restore_passes_its_database_url_to_the_engine_recreation(
    valid_backup_zip: bytes,
    tmp_db_path: str,
    backup_dirs: dict[str, str],
    monkeypatch: MonkeyPatch,
) -> None:
    """``restore_backup`` hands its own URL down instead of letting it be looked up.

    The other half of the same binding: ``_recreate_engine`` gets the caller's URL,
    and the configured one, which here is the suite's own throwaway database, is
    provably not what arrives.
    """
    monkeypatch.setattr(br.engine, "dispose", lambda: None)

    seen: list[str | None] = []
    monkeypatch.setattr(br, "_recreate_engine", lambda url=None: seen.append(url))

    br.restore_backup(
        backup_zip_bytes=valid_backup_zip,
        database_url=f"sqlite:///{tmp_db_path}",
        data_dir=backup_dirs["data_dir"],
        covers_dir=backup_dirs["covers_dir"],
        import_temp_dir=backup_dirs["import_temp_dir"],
    )

    assert seen == [f"sqlite:///{tmp_db_path}"]
    assert seen[0] != br.settings.database_url


def test_the_revision_and_the_restore_path_call_one_repair(tmp_path: Path) -> None:
    """The alembic revision and the restore path must heal a column identically.

    One canonical repair is the point: the revision imports the shared function
    rather than holding its own SQL. Both halves of that are pinned here, that the
    revision has no second implementation, and that running the two paths over the
    same stored spellings leaves the same column, valid display forms included.
    """
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import create_engine

    from app.services import data_repairs

    valid = ["print", "ebook", "audiobook", "comic_graphic_novel", "magazine_newspaper"]
    unreadable = ["Stupid-medium", "", "print ", "PRINT", "42", "comic / graphic novel"]

    revision = _load_repair_revision()
    assert revision.repair_invalid_medium_values is data_repairs.repair_invalid_medium_values

    revision_db = str(tmp_path / "via_revision.db")
    stamp_db = str(tmp_path / "via_stamp.db")
    _backup_shaped_db(revision_db, valid + unreadable, version=None)
    _backup_shaped_db(stamp_db, valid + unreadable, version=None)

    engine = create_engine(f"sqlite:///{revision_db}")
    try:
        with engine.connect() as conn:
            with Operations.context(MigrationContext.configure(conn)):
                revision.upgrade()
            # Alembic commits the migration's transaction; without this the
            # connection would roll the repair back on close.
            conn.commit()
    finally:
        engine.dispose()

    engine = create_engine(f"sqlite:///{stamp_db}")
    try:
        first = data_repairs.run_idempotent_data_repairs(engine)
        second = data_repairs.run_idempotent_data_repairs(engine)
    finally:
        engine.dispose()

    assert first == {"book.medium enum names": len(unreadable)}
    assert second == {"book.medium enum names": 0}

    via_revision = _stored_mediums(revision_db)
    via_stamp = _stored_mediums(stamp_db)
    assert via_revision == via_stamp, f"revision left {via_revision}, stamp left {via_stamp}"
    for index, name in enumerate(valid, start=1):
        assert via_stamp[f"Book {index}"] == name
    for offset in range(len(unreadable)):
        assert via_stamp[f"Book {len(valid) + offset + 1}"] is None


# ── The repair's two shapes of nothing-to-do ───────────────────────────────────

def _pre_medium_backup_db(db_path: str) -> None:
    """Build a backup whose ``book`` table predates revision ``7a8b9c0d1e2f``.

    That revision is what added ``book.medium``, so a backup taken by a release
    before it has the tables of its own day and real rows, and no ``medium`` to
    repair. Like every pre-versioning backup it has no ``alembic_version`` row.
    """
    conn = sqlite3.connect(db_path)
    try:
        conn.execute(
            "CREATE TABLE user (id INTEGER PRIMARY KEY, firstname TEXT, lastname TEXT, "
            "email TEXT, hashed_password TEXT, role VARCHAR(32), avatar_source VARCHAR(32), "
            "credentials_version INTEGER NOT NULL DEFAULT 0)"
        )
        conn.execute(
            "CREATE TABLE book (id INTEGER PRIMARY KEY, user_id INTEGER, title TEXT, "
            "page_count INTEGER, reading_status VARCHAR(32), acquisition_status VARCHAR(32))"
        )
        conn.execute(
            "INSERT INTO user (id, firstname, lastname, email, hashed_password, role, "
            "avatar_source, credentials_version) "
            "VALUES (1, 'Old', 'User', 'old@example.com', 'not-a-hash', 'user', 'animal', 0)"
        )
        conn.execute(
            "INSERT INTO book (id, user_id, title, page_count, reading_status, "
            "acquisition_status) VALUES (1, 1, 'Old Book', 100, 'want_to_read', 'owned')"
        )
        conn.commit()
    finally:
        conn.close()


def test_the_repair_reports_nothing_to_fix_on_a_database_with_no_book_table(
    tmp_path: Path,
) -> None:
    """No ``book`` table at all is a no-op for the repair, not a failure.

    Why this exists: that is the branch ``inspect(conn).has_table("book")`` is
    there for, and no test had ever taken it. A restored backup of an empty or
    freshly installed library has no ``book`` table, and a repair that turned that
    into ``no such table: book`` would fail a restore that has nothing wrong with
    it. The guard is also what lets the registry run every repair over a partial
    schema without each one needing its own idea of a harmless database.
    """
    from sqlalchemy import create_engine

    from app.services import data_repairs

    db_path = str(tmp_path / "no_book_table.db")
    conn = sqlite3.connect(db_path)
    try:
        conn.execute("CREATE TABLE user (id INTEGER PRIMARY KEY)")
        conn.commit()
    finally:
        conn.close()

    engine = create_engine(f"sqlite:///{db_path}")
    try:
        assert data_repairs.run_idempotent_data_repairs(engine) == {
            "book.medium enum names": 0
        }
    finally:
        engine.dispose()


def test_the_repair_refuses_a_book_table_that_predates_the_medium_column(
    tmp_path: Path,
) -> None:
    """A ``book`` table with no ``medium`` column is refused by name, not by a SQL error.

    Why this exists: ``book.medium`` only exists from revision ``7a8b9c0d1e2f``, so
    the pre-versioning backup of an older release has a table this repair cannot
    read, and the ``UPDATE`` used to answer with a bare ``no such column: medium``
    from inside a restore. Refusing rather than reporting ``0`` is the deliberate
    choice. The stamp branch has already marked this database current, so the
    ``ALTER`` that would add the column never runs: repairing quietly here would
    mean a restore that reports success and leaves a library where every read of
    the ``Book`` model fails, and adding the column would make this a schema
    migration, which a repair is not. Raising instead takes ``restore_backup``
    through its rollback, which keeps the operator's library and tells them which
    backup is too old.
    """
    from sqlalchemy import create_engine

    from app.services import data_repairs

    db_path = str(tmp_path / "predates_medium.db")
    _pre_medium_backup_db(db_path)

    engine = create_engine(f"sqlite:///{db_path}")
    try:
        with pytest.raises(RuntimeError) as excinfo:
            data_repairs.run_idempotent_data_repairs(engine)
    finally:
        engine.dispose()

    message = str(excinfo.value)
    assert "no medium column" in message, message
    assert "7a8b9c0d1e2f" in message, message

    # The refusal is a refusal and not a partial run: the schema and the rows are
    # exactly as the backup had them, and no version row appeared.
    conn = sqlite3.connect(db_path)
    try:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(book)")}
        tables = {
            row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        books = conn.execute("SELECT title FROM book").fetchall()
    finally:
        conn.close()
    assert "medium" not in columns
    assert "alembic_version" not in tables
    assert books == [("Old Book",)]


def test_restoring_a_backup_older_than_the_medium_column_is_refused_and_rolled_back(
    tmp_path: Path, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch
) -> None:
    """The refusal above costs an operator nothing but the attempt.

    The end to end half of the decision: a restore of a backup whose ``book`` table
    predates ``medium`` fails, and the rollback leaves the library that was already
    installed exactly as it was, still at head. This is what makes refusing kinder
    than healing silently, which would have reported a working library that every
    later read of ``Book`` fails on.
    """
    import app.database as db_mod

    head = _head_revision()
    current_db = str(tmp_path / "current.db")
    _backup_shaped_db(current_db, ["ebook"], version=head)
    before = _stored_mediums(current_db)

    legacy_db = str(tmp_path / "predates_medium_backup.db")
    _pre_medium_backup_db(legacy_db)

    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.write(legacy_db, "database.db")
        zf.writestr("metadata.json", json.dumps({"app_version": "0.0.0"}))
        zf.writestr("data/", b"")

    monkeypatch.setattr(br.settings, "database_url", f"sqlite:///{current_db}")
    monkeypatch.setattr(br.engine, "dispose", lambda: None)

    original_engine = db_mod.engine
    try:
        with pytest.raises(RuntimeError) as excinfo:
            br.restore_backup(
                backup_zip_bytes=buf.getvalue(),
                database_url=f"sqlite:///{current_db}",
                data_dir=backup_dirs["data_dir"],
                covers_dir=backup_dirs["covers_dir"],
                import_temp_dir=backup_dirs["import_temp_dir"],
            )
    finally:
        if db_mod.engine is not original_engine:
            db_mod.engine.dispose()
        db_mod.engine = original_engine

    message = str(excinfo.value)
    assert "Restore failed and was rolled back" in message, message
    assert "no medium column" in message, message

    # The library that was there before the attempt is the one still there.
    assert _stored_mediums(current_db) == before
    assert _stored_version(current_db) == head


# ── Restore invalidates pre-restore browser sessions ───────────────────────────
#
# Regression coverage for the session-identity defect: a browser session
# issued before a restore snapshots (user_id, credentials_version). If the
# restored database contains a different account with the same id and
# version, the old session must not silently authenticate as that account.
# Restoring therefore bumps every restored user's credentials_version,
# which invalidates all pre-restore sessions persistently.

def _make_user_db(
    path: Path, users: list[tuple[int, str, str] | tuple[int, str, str, int]]
) -> None:
    """Create a real app database file with the given (id, email, password[, version]) users."""
    from sqlmodel import Session as SqlSession
    from sqlmodel import SQLModel, create_engine

    from app.auth import get_password_hash
    from app.models import User, UserRole

    engine = create_engine(f"sqlite:///{path}", connect_args={"check_same_thread": False})
    SQLModel.metadata.create_all(engine)
    with SqlSession(engine) as session:
        for entry in users:
            user_id, email, password = entry[0], entry[1], entry[2]
            version = entry[3] if len(entry) > 3 else 0
            session.add(
                User(
                    id=user_id,
                    firstname="Test",
                    lastname="User",
                    email=email,
                    role=UserRole.admin,
                    hashed_password=get_password_hash(password),
                    credentials_version=version,
                )
            )
        session.commit()
    engine.dispose()


def _backup_zip_bytes(db_path: Path) -> bytes:
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.write(str(db_path), "database.db")
        zf.writestr("metadata.json", json.dumps({"app_version": "1.0.0"}))
    return buf.getvalue()


def _session_request(user_id: int, credentials_version: int, csrf: str = "csrf-token"):
    from starlette.requests import Request

    scope = {
        "type": "http",
        "method": "GET",
        "path": "/",
        "headers": [],
        "session": {
            "user_id": user_id,
            "credentials_version": credentials_version,
            "csrf_token": csrf,
        },
    }
    return Request(scope)


def test_restore_invalidates_pre_restore_sessions(
    tmp_path: Path, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch
) -> None:
    """A pre-restore session cannot become a different restored account.

    Covers: same-id/same-version identity switch, invalidation of more than
    one session (second user and a second browser for the same user),
    persistence in the restored DB file across a fresh engine, and that the
    restored account can still log in explicitly with its own credentials.
    """
    from fastapi import HTTPException
    from sqlmodel import Session as SqlSession
    from sqlmodel import create_engine

    from app.auth import require_user, verify_password
    from app.models import User

    current_db = tmp_path / "current.db"
    restored_src = tmp_path / "restored-source.db"
    _make_user_db(current_db, [(1, "current@example.com", "current-pass")])
    _make_user_db(
        restored_src,
        [
            (1, "restored@example.com", "restored-pass"),
            (2, "second@example.com", "second-pass"),
        ],
    )
    backup_zip = _backup_zip_bytes(restored_src)

    def _engine_for(path: Path):
        return create_engine(
            f"sqlite:///{path}", connect_args={"check_same_thread": False}
        )

    # Sanity: before the restore, a session for user 1 authenticates as the
    # current account.
    engine = _engine_for(current_db)
    with SqlSession(engine) as session:
        user = require_user(
            request=_session_request(1, 0),
            x_api_key=None,
            x_csrf_token=None,
            session=session,
        )
        assert user.email == "current@example.com"
    engine.dispose()

    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)
    result = br.restore_backup(
        backup_zip_bytes=backup_zip,
        database_url=f"sqlite:///{current_db}",
        data_dir=backup_dirs["data_dir"],
        covers_dir=backup_dirs["covers_dir"],
        import_temp_dir=backup_dirs["import_temp_dir"],
    )
    assert result["restored_books"] == 0

    # Fresh engine against the restored file: invalidation is persisted in
    # the database itself, not an in-memory flag.
    engine = _engine_for(current_db)
    try:
        with SqlSession(engine) as session:
            restored = session.get(User, 1)
            assert restored is not None
            assert restored.email == "restored@example.com"
            assert restored.credentials_version == 1

            # The pre-restore session (same id, old version) must not silently
            # authenticate as the different restored account.
            stale_request = _session_request(1, 0)
            with pytest.raises(HTTPException) as exc_info:
                require_user(
                    request=stale_request,
                    x_api_key=None,
                    x_csrf_token=None,
                    session=session,
                )
            assert exc_info.value.status_code == 401
            assert stale_request.session == {}

            # A second browser session for the same pre-restore account is
            # invalidated too, not only the restoring browser.
            with pytest.raises(HTTPException):
                require_user(
                    request=_session_request(1, 0, csrf="other-browser"),
                    x_api_key=None,
                    x_csrf_token=None,
                    session=session,
                )

            # Sessions for other restored users are invalidated as well.
            with pytest.raises(HTTPException):
                require_user(
                    request=_session_request(2, 0),
                    x_api_key=None,
                    x_csrf_token=None,
                    session=session,
                )

            # The restored account can still explicit-login: its restored
            # password verifies and a fresh session carrying the current
            # credentials_version authenticates as the restored user. (The
            # login endpoint stamps exactly this version into the session.)
            assert verify_password("restored-pass", restored.hashed_password)
            logged_in = require_user(
                request=_session_request(1, restored.credentials_version),
                x_api_key=None,
                x_csrf_token=None,
                session=session,
            )
            assert logged_in.email == "restored@example.com"
    finally:
        engine.dispose()

    # Persistence at the file level, independent of any engine lifecycle.
    conn = sqlite3.connect(str(current_db))
    try:
        versions = conn.execute(
            "SELECT credentials_version FROM user ORDER BY id"
        ).fetchall()
    finally:
        conn.close()
    assert versions == [(1,), (1,)]


def test_failed_restore_does_not_invalidate_sessions(
    tmp_path: Path, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch
) -> None:
    """A restore that fails and rolls back leaves sessions valid."""
    from sqlmodel import Session as SqlSession
    from sqlmodel import create_engine

    from app.auth import require_user

    current_db = tmp_path / "current.db"
    restored_src = tmp_path / "restored-source.db"
    _make_user_db(current_db, [(1, "current@example.com", "current-pass")])
    _make_user_db(restored_src, [(1, "restored@example.com", "restored-pass")])
    backup_zip = _backup_zip_bytes(restored_src)

    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)

    original_read = zipfile.ZipFile.read

    def _bad_read(self: zipfile.ZipFile, name: str, pwd: bytes | None = None) -> bytes:
        if name == "database.db":
            raise zipfile.BadZipFile("corrupt")
        return original_read(self, name, pwd)

    monkeypatch.setattr(zipfile.ZipFile, "read", _bad_read)

    with pytest.raises(RuntimeError, match="Restore failed and was rolled back"):
        br.restore_backup(
            backup_zip_bytes=backup_zip,
            database_url=f"sqlite:///{current_db}",
            data_dir=backup_dirs["data_dir"],
            covers_dir=backup_dirs["covers_dir"],
            import_temp_dir=backup_dirs["import_temp_dir"],
        )

    # The rolled-back database still carries the original account/version,
    # and the pre-restore session still authenticates as that account.
    engine = create_engine(
        f"sqlite:///{current_db}", connect_args={"check_same_thread": False}
    )
    try:
        with SqlSession(engine) as session:
            user = require_user(
                request=_session_request(1, 0),
                x_api_key=None,
                x_csrf_token=None,
                session=session,
            )
            assert user.email == "current@example.com"
            assert user.credentials_version == 0
    finally:
        engine.dispose()


def _run_restore(
    backup_zip: bytes,
    current_db: Path,
    backup_dirs: dict[str, str],
    monkeypatch: MonkeyPatch,
) -> dict[str, Any]:
    """Run a restore with engine recreation stubbed out (file-level restore)."""
    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)
    return br.restore_backup(
        backup_zip_bytes=backup_zip,
        database_url=f"sqlite:///{current_db}",
        data_dir=backup_dirs["data_dir"],
        covers_dir=backup_dirs["covers_dir"],
        import_temp_dir=backup_dirs["import_temp_dir"],
    )


def _fresh_user(db_path: Path, user_id: int):
    from sqlmodel import Session as SqlSession
    from sqlmodel import create_engine

    from app.models import User

    engine = create_engine(
        f"sqlite:///{db_path}", connect_args={"check_same_thread": False}
    )
    try:
        with SqlSession(engine) as session:
            user = session.get(User, user_id)
            assert user is not None
            session.expunge(user)
            return user
    finally:
        engine.dispose()


def _assert_session_rejected(db_path: Path, user_id: int, version: int) -> None:
    from fastapi import HTTPException
    from sqlmodel import Session as SqlSession
    from sqlmodel import create_engine

    from app.auth import require_user

    engine = create_engine(
        f"sqlite:///{db_path}", connect_args={"check_same_thread": False}
    )
    try:
        with SqlSession(engine) as session:
            with pytest.raises(HTTPException) as exc_info:
                require_user(
                    request=_session_request(user_id, version),
                    x_api_key=None,
                    x_csrf_token=None,
                    session=session,
                )
            assert exc_info.value.status_code == 401
    finally:
        engine.dispose()


def _assert_session_accepted(db_path: Path, user_id: int, version: int, email: str) -> None:
    from sqlmodel import Session as SqlSession
    from sqlmodel import create_engine

    from app.auth import require_user

    engine = create_engine(
        f"sqlite:///{db_path}", connect_args={"check_same_thread": False}
    )
    try:
        with SqlSession(engine) as session:
            user = require_user(
                request=_session_request(user_id, version),
                x_api_key=None,
                x_csrf_token=None,
                session=session,
            )
            assert user.email == email
    finally:
        engine.dispose()


def test_restore_high_water_prevents_version_collision(
    tmp_path: Path, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch
) -> None:
    """Pre-restore version 1 colliding with restored version 0 bumped to 1.

    With a naive restored+1 bump the stale cookie (version 1) would
    authenticate as the restored user. The high-water target must be
    strictly greater than both maximums, so the stale session is rejected
    while an explicit login at the new version works.
    """
    current_db = tmp_path / "current.db"
    restored_src = tmp_path / "restored-source.db"
    # Current account advanced to version 1 (e.g. a password reset) while the
    # backup still carries version 0 for the same numeric user id.
    _make_user_db(current_db, [(1, "current@example.com", "current-pass", 1)])
    _make_user_db(restored_src, [(1, "restored@example.com", "restored-pass", 0)])
    backup_zip = _backup_zip_bytes(restored_src)

    _run_restore(backup_zip, current_db, backup_dirs, monkeypatch)

    restored = _fresh_user(current_db, 1)
    assert restored.email == "restored@example.com"
    # Behavioral high-water properties, not an exact-value coincidence.
    assert restored.credentials_version > 1  # above the stale cookie version
    assert restored.credentials_version > 0  # above the restored maximum

    _assert_session_rejected(current_db, 1, 1)
    _assert_session_accepted(current_db, 1, restored.credentials_version, "restored@example.com")


def test_repeated_restore_of_same_backup_stays_monotonic(
    tmp_path: Path, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch
) -> None:
    """Restoring the same backup twice must invalidate intervening sessions."""
    current_db = tmp_path / "current.db"
    restored_src = tmp_path / "restored-source.db"
    _make_user_db(current_db, [(1, "current@example.com", "current-pass")])
    _make_user_db(restored_src, [(1, "restored@example.com", "restored-pass")])
    backup_zip = _backup_zip_bytes(restored_src)

    _run_restore(backup_zip, current_db, backup_dirs, monkeypatch)
    first_version = _fresh_user(current_db, 1).credentials_version
    _assert_session_accepted(current_db, 1, first_version, "restored@example.com")

    # Second restore of the identical backup: floors at the first restore's
    # high-water, so the intervening session (first_version) is rejected and
    # the version strictly increases.
    _run_restore(backup_zip, current_db, backup_dirs, monkeypatch)
    second_version = _fresh_user(current_db, 1).credentials_version
    assert second_version > first_version
    _assert_session_rejected(current_db, 1, first_version)
    _assert_session_accepted(current_db, 1, second_version, "restored@example.com")


@pytest.mark.parametrize("schema_kind", ["no_user_table", "no_credentials_column"])
def test_restore_missing_credentials_schema_fails_and_rolls_back(
    tmp_path: Path,
    backup_dirs: dict[str, str],
    monkeypatch: MonkeyPatch,
    schema_kind: str,
) -> None:
    """Post-migration schema missing user/version must fail closed + roll back.

    The real restore path migrates before invalidation, so a restored DB
    still lacking the user table or the credentials_version column means
    session invalidation cannot be guaranteed: the restore must fail and
    the safety backup must be restored, leaving sessions valid.
    """
    current_db = tmp_path / "current.db"
    _make_user_db(current_db, [(1, "current@example.com", "current-pass")])

    # Build the schema-broken restored source by hand (book table presence
    # keeps the integrity check passing, so failure lands at invalidation).
    broken_src = tmp_path / "broken-source.db"
    conn = sqlite3.connect(str(broken_src))
    conn.execute("CREATE TABLE book (id INTEGER PRIMARY KEY, title TEXT)")
    if schema_kind == "no_credentials_column":
        conn.execute(
            "CREATE TABLE user (id INTEGER PRIMARY KEY, email TEXT)"
        )
        conn.execute(
            "INSERT INTO user (id, email) VALUES (1, 'restored@example.com')"
        )
    conn.commit()
    conn.close()
    backup_zip = _backup_zip_bytes(broken_src)

    # Represent the post-migration engine swap faithfully enough that the
    # failure is raised by the schema guard itself, not by a stub.
    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)
    with pytest.raises(RuntimeError, match="Restore failed and was rolled back"):
        br.restore_backup(
            backup_zip_bytes=backup_zip,
            database_url=f"sqlite:///{current_db}",
            data_dir=backup_dirs["data_dir"],
            covers_dir=backup_dirs["covers_dir"],
            import_temp_dir=backup_dirs["import_temp_dir"],
        )

    # Rolled back: original account and version intact, session still valid.
    remaining = _fresh_user(current_db, 1)
    assert remaining.email == "current@example.com"
    assert remaining.credentials_version == 0
    _assert_session_accepted(current_db, 1, 0, "current@example.com")


def test_late_invalidation_failure_rolls_back_and_disposes_engine(
    tmp_path: Path, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch
) -> None:
    """Failure after engine recreation: safety DB restored, engine cleaned up.

    Simulates invalidation raising after `_recreate_engine` installed the
    restored engine. Rollback must dispose that current engine before
    copying the safety DB back, restore the original account/version, and
    leave the pre-restore session valid.
    """
    import app.database as db_mod
    from sqlmodel import create_engine as _create_engine

    current_db = tmp_path / "current.db"
    restored_src = tmp_path / "restored-source.db"
    _make_user_db(current_db, [(1, "current@example.com", "current-pass")])
    _make_user_db(restored_src, [(1, "restored@example.com", "restored-pass")])
    backup_zip = _backup_zip_bytes(restored_src)

    original_engine = db_mod.engine
    installed_engines: list[Any] = []
    dispose_calls: dict[int, int] = {}

    def _fake_recreate_engine(*_args: Any) -> None:
        """Install a fresh tracked engine, like the real _recreate_engine."""
        new_engine = _create_engine(
            f"sqlite:///{current_db}", connect_args={"check_same_thread": False}
        )
        real_dispose = new_engine.dispose

        def _tracking_dispose(*args: Any, **kwargs: Any) -> None:
            dispose_calls[id(new_engine)] = dispose_calls.get(id(new_engine), 0) + 1
            return real_dispose(*args, **kwargs)

        new_engine.dispose = _tracking_dispose  # type: ignore[method-assign]
        installed_engines.append(new_engine)
        db_mod.engine = new_engine

    def _boom(database_url: str, high_water_floor: int) -> int:
        raise RuntimeError("invalidation boom")

    monkeypatch.setattr(br, "_recreate_engine", _fake_recreate_engine)
    monkeypatch.setattr(br, "_invalidate_restored_user_sessions", _boom)

    # Record the restored engine's dispose count at the moment rollback
    # starts copying files back: disposal must already have happened by
    # then, not merely happen at some point during the rollback.
    rollback_events: list[tuple[str, int]] = []
    real_rollback = br._rollback_safety_backup

    def _tracking_rollback(safety_dir: str, database_url: str, data_dir: str) -> None:
        first_engine = installed_engines[0] if installed_engines else None
        rollback_events.append(
            ("rollback_start", dispose_calls.get(id(first_engine), 0))
        )
        return real_rollback(safety_dir, database_url, data_dir)

    monkeypatch.setattr(br, "_rollback_safety_backup", _tracking_rollback)
    try:
        with pytest.raises(RuntimeError, match="Restore failed and was rolled back"):
            br.restore_backup(
                backup_zip_bytes=backup_zip,
                database_url=f"sqlite:///{current_db}",
                data_dir=backup_dirs["data_dir"],
                covers_dir=backup_dirs["covers_dir"],
                import_temp_dir=backup_dirs["import_temp_dir"],
            )

        # The engine installed for the restored DB was disposed BEFORE the
        # rollback started copying the safety file back (ordering), and at
        # some point during the whole failed restore.
        assert len(installed_engines) >= 1
        assert dispose_calls.get(id(installed_engines[0]), 0) >= 1
        assert rollback_events, "rollback was not invoked"
        assert rollback_events[0][1] >= 1, (
            "current engine must be disposed before _rollback_safety_backup copies files"
        )

        # Safety database restored: original account/version, session valid.
        remaining = _fresh_user(current_db, 1)
        assert remaining.email == "current@example.com"
        assert remaining.credentials_version == 0
        _assert_session_accepted(current_db, 1, 0, "current@example.com")
    finally:
        for eng in installed_engines:
            try:
                eng.dispose()
            except Exception:
                pass
        db_mod.engine = original_engine


def _open_wal_connection(db_path: Path) -> sqlite3.Connection:
    """Open a live WAL-mode connection and forbid auto-checkpointing.

    Production enables WAL (see app/database.py), so committed state can
    exist only in the -wal file. Keeping this connection open with
    autocheckpoint off reproduces that production condition faithfully.
    """
    conn = sqlite3.connect(str(db_path), timeout=30)
    mode = conn.execute("PRAGMA journal_mode=WAL").fetchone()[0]
    assert mode == "wal"
    conn.execute("PRAGMA wal_autocheckpoint = 0")
    return conn


def test_restore_wal_collision_uses_live_high_water(
    tmp_path: Path, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch
) -> None:
    """WAL-committed pre-restore version must floor the restored target.

    Live DB is at credentials_version 1, committed only in WAL (no
    checkpoint, connection held open). The backup restores version 0.
    The final restored version must be strictly greater than the live
    pre-restore version 1, and the stale v1 session must be rejected.
    Reading the floor from a main-file-only copy would see version 0 and
    target 1, colliding with the stale cookie.
    """
    current_db = tmp_path / "current.db"
    restored_src = tmp_path / "restored-source.db"
    _make_user_db(current_db, [(1, "current@example.com", "current-pass", 0)])
    _make_user_db(restored_src, [(1, "restored@example.com", "restored-pass", 0)])
    backup_zip = _backup_zip_bytes(restored_src)

    live = _open_wal_connection(current_db)
    try:
        live.execute('UPDATE "user" SET credentials_version = 1 WHERE id = 1')
        live.commit()
        # Deliberately no checkpoint and no close: version 1 exists only
        # in the WAL until this connection closes.

        _run_restore(backup_zip, current_db, backup_dirs, monkeypatch)

        restored = _fresh_user(current_db, 1)
        assert restored.email == "restored@example.com"
        assert restored.credentials_version > 1
        assert restored.credentials_version > 0
        _assert_session_rejected(current_db, 1, 1)
        _assert_session_accepted(
            current_db, 1, restored.credentials_version, "restored@example.com"
        )
    finally:
        live.close()


def test_failed_restore_preserves_wal_committed_state(
    tmp_path: Path, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch
) -> None:
    """Rolled-back restore must preserve WAL-committed version/session.

    The safety snapshot is taken while version 1 exists only in WAL. When
    the restore then fails and rolls back, the snapshot copied back must
    carry version 1 (online backup), so the pre-restore session at
    version 1 remains valid. A main-file-only copy snapshot would roll
    back to version 0 and silently invalidate that session.
    """
    current_db = tmp_path / "current.db"
    restored_src = tmp_path / "restored-source.db"
    _make_user_db(current_db, [(1, "current@example.com", "current-pass", 0)])
    _make_user_db(restored_src, [(1, "restored@example.com", "restored-pass", 0)])
    backup_zip = _backup_zip_bytes(restored_src)

    live = _open_wal_connection(current_db)
    try:
        live.execute('UPDATE "user" SET credentials_version = 1 WHERE id = 1')
        live.commit()

        monkeypatch.setattr(br.engine, "dispose", lambda: None)
        monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)
        original_read = zipfile.ZipFile.read

        def _bad_read(self: zipfile.ZipFile, name: str, pwd: bytes | None = None) -> bytes:
            if name == "database.db":
                raise zipfile.BadZipFile("corrupt")
            return original_read(self, name, pwd)

        monkeypatch.setattr(zipfile.ZipFile, "read", _bad_read)

        # Capture what the safety snapshot actually contains at rollback
        # time, before the live connection is closed (closing it would
        # checkpoint its WAL and mask a stale main-file-only snapshot).
        snapshot_versions: list[int] = []
        real_rollback = br._rollback_safety_backup

        def _capturing_rollback(safety_dir: str, database_url: str, data_dir: str) -> None:
            snap = sqlite3.connect(os.path.join(safety_dir, "database.db"))
            try:
                snapshot_versions.append(
                    snap.execute(
                        'SELECT credentials_version FROM "user" WHERE id = 1'
                    ).fetchone()[0]
                )
            finally:
                snap.close()
            return real_rollback(safety_dir, database_url, data_dir)

        monkeypatch.setattr(br, "_rollback_safety_backup", _capturing_rollback)
        with pytest.raises(RuntimeError, match="Restore failed and was rolled back"):
            br.restore_backup(
                backup_zip_bytes=backup_zip,
                database_url=f"sqlite:///{current_db}",
                data_dir=backup_dirs["data_dir"],
                covers_dir=backup_dirs["covers_dir"],
                import_temp_dir=backup_dirs["import_temp_dir"],
            )

    finally:
        # Close only after the rolled-back restore has finished: closing
        # earlier would checkpoint the WAL into the main file and hide the
        # very state this test is about.
        live.close()

    # The safety snapshot taken before the failed restore captured the
    # WAL-only committed version 1.
    assert snapshot_versions == [1]

    remaining = _fresh_user(current_db, 1)
    assert remaining.email == "current@example.com"
    assert remaining.credentials_version == 1
    _assert_session_accepted(current_db, 1, 1, "current@example.com")


def test_restore_blocks_concurrent_password_reset_until_complete(
    tmp_path: Path, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch
) -> None:
    """H2 race: a password reset during restore cannot escape the floor.

    The restore is paused deterministically after the credential lock is
    held (inside the high-water read wrapper). A real `reset_password`
    call from another thread must block on the shared lock until the
    restore finishes, then proceed only against the restored DB's valid
    semantics (here: its pre-restore token no longer matches, so it is
    rejected). Without the shared lock the reset would commit version 1
    during the window and the restored target (also 1) would collide.
    """
    import threading

    from fastapi import HTTPException
    from sqlmodel import Session as SqlSession
    from sqlmodel import create_engine

    from app.auth import CREDENTIALS_VERSION_LOCK, generate_password_reset_token, verify_password
    from app.routers.auth import reset_password
    from app.schemas import ResetPasswordRequest

    current_db = tmp_path / "current.db"
    restored_src = tmp_path / "restored-source.db"
    _make_user_db(current_db, [(1, "same@example.com", "current-pass", 0)])
    _make_user_db(restored_src, [(1, "same@example.com", "restored-pass", 0)])
    backup_zip = _backup_zip_bytes(restored_src)
    token = generate_password_reset_token("same@example.com", 0)

    lock_held = threading.Event()
    release_restore = threading.Event()
    real_read = br._read_credentials_version_high_water

    def _pausing_read(db_path: str) -> int:
        value = real_read(db_path)
        lock_held.set()
        release_restore.wait(timeout=30)
        return value

    monkeypatch.setattr(br, "_read_credentials_version_high_water", _pausing_read)
    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)

    restore_outcome: dict[str, Any] = {}

    def _do_restore() -> None:
        try:
            restore_outcome["value"] = br.restore_backup(
                backup_zip_bytes=backup_zip,
                database_url=f"sqlite:///{current_db}",
                data_dir=backup_dirs["data_dir"],
                covers_dir=backup_dirs["covers_dir"],
                import_temp_dir=backup_dirs["import_temp_dir"],
            )
        except BaseException as exc:  # noqa: BLE001 - captured for assertion below
            restore_outcome["error"] = exc

    restore_thread = threading.Thread(target=_do_restore, daemon=True)
    restore_thread.start()
    assert lock_held.wait(timeout=10), "restore never reached the paused high-water read"
    assert CREDENTIALS_VERSION_LOCK.locked()

    # The worker's engine is created now but opens no connection until the
    # reset's locked lookup runs, mirroring a request arriving mid-restore.
    worker_engine = create_engine(
        f"sqlite:///{current_db}", connect_args={"check_same_thread": False}
    )
    reset_attempted = threading.Event()
    reset_done = threading.Event()
    reset_outcome: dict[str, Any] = {}

    def _do_reset() -> None:
        reset_attempted.set()
        try:
            with SqlSession(worker_engine) as session:
                reset_password(
                    body=ResetPasswordRequest(token=token, password="Reset-pass1"),
                    session=session,
                )
            reset_outcome["result"] = "ok"
        except BaseException as exc:  # noqa: BLE001 - captured for assertion below
            reset_outcome["error"] = exc
        finally:
            reset_done.set()
            worker_engine.dispose()

    reset_thread = threading.Thread(target=_do_reset, daemon=True)
    reset_thread.start()
    try:
        assert reset_attempted.wait(timeout=10), "reset thread never attempted the reset"
        # Blocked on the shared credential lock: it cannot commit during
        # the restore window.
        assert not reset_done.wait(timeout=1.0), (
            "password reset completed while restore held the credential lock"
        )
        assert CREDENTIALS_VERSION_LOCK.locked()
    finally:
        release_restore.set()

    restore_thread.join(timeout=30)
    reset_thread.join(timeout=30)
    assert not restore_thread.is_alive(), "restore thread hung (possible deadlock)"
    assert not reset_thread.is_alive(), "reset thread hung (possible deadlock)"
    assert "error" not in restore_outcome, restore_outcome.get("error")

    # After the restore, the blocked reset proceeds against the restored
    # DB: its token was issued at version 0 but the restored account now
    # sits at the high-water target, so the reset is rejected and the
    # restored password/version are unchanged by it.
    assert isinstance(reset_outcome.get("error"), HTTPException)
    assert reset_outcome["error"].status_code == 400

    restored = _fresh_user(current_db, 1)
    assert restored.credentials_version > 0
    assert verify_password("restored-pass", restored.hashed_password)
    _assert_session_rejected(current_db, 1, 0)
    _assert_session_accepted(
        current_db, 1, restored.credentials_version, "same@example.com"
    )


def test_restore_high_water_comes_from_live_db_not_safety_snapshot(
    tmp_path: Path, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch
) -> None:
    """L1: floor must come from the live DB, not the safety snapshot.

    The safety snapshot is deliberately replaced with a stale main-file
    copy (the old copy2 behavior, version 0) while the live WAL database
    sits at version 1. With the live read the target exceeds 1 and the
    stale v1 session is rejected; reading the floor from the safety copy
    would target 1 and let that session authenticate as the restored user.
    (Snapshot WAL-consistency itself is covered by
    test_failed_restore_preserves_wal_committed_state.)
    """
    current_db = tmp_path / "current.db"
    restored_src = tmp_path / "restored-source.db"
    _make_user_db(current_db, [(1, "current@example.com", "current-pass", 0)])
    _make_user_db(restored_src, [(1, "restored@example.com", "restored-pass", 0)])
    backup_zip = _backup_zip_bytes(restored_src)

    real_save = br._save_safety_backup

    def _stale_snapshot_save(database_url: str, data_dir: str) -> str:
        import shutil

        safety = real_save(database_url, data_dir)
        shutil.copy2(
            br._extract_db_path(database_url),
            os.path.join(safety, "database.db"),
        )
        return safety

    monkeypatch.setattr(br, "_save_safety_backup", _stale_snapshot_save)

    live = _open_wal_connection(current_db)
    try:
        live.execute('UPDATE "user" SET credentials_version = 1 WHERE id = 1')
        live.commit()

        _run_restore(backup_zip, current_db, backup_dirs, monkeypatch)

        restored = _fresh_user(current_db, 1)
        assert restored.email == "restored@example.com"
        assert restored.credentials_version > 1
        _assert_session_rejected(current_db, 1, 1)
        _assert_session_accepted(
            current_db, 1, restored.credentials_version, "restored@example.com"
        )
    finally:
        live.close()


# ── New tables survive a backup and restore round trip ────────────────────────

def _add_book_review_table(db_path: str, with_row: bool) -> None:
    """Create a ``book_review`` table in a scratch DB, optionally with one row."""
    conn = sqlite3.connect(db_path)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS book_review ("
        "id INTEGER PRIMARY KEY, book_id INTEGER NOT NULL, user_id INTEGER NOT NULL, "
        "title TEXT, body TEXT NOT NULL, quote TEXT, contains_spoiler BOOLEAN NOT NULL, "
        "created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)"
    )
    if with_row:
        conn.execute(
            "INSERT INTO book_review (book_id, user_id, title, body, quote, "
            "contains_spoiler, created_at, updated_at) VALUES "
            "(1, 1, 'Keeper', 'Review body that must survive', NULL, 0, "
            "'2026-01-01 00:00:00', '2026-01-02 00:00:00')"
        )
    conn.commit()
    conn.close()


def test_create_backup_includes_book_review_table(
    tmp_db_path: str, backup_dirs: dict[str, str]
) -> None:
    """The review table rides along in the database file of a backup."""
    _add_book_review_table(tmp_db_path, with_row=True)

    data = br.create_backup(
        database_url=f"sqlite:///{tmp_db_path}",
        data_dir=backup_dirs["data_dir"],
        covers_dir=backup_dirs["covers_dir"],
        import_temp_dir=backup_dirs["import_temp_dir"],
    )

    extract_dir = Path(tempfile.mkdtemp())
    with zipfile.ZipFile(BytesIO(data), "r") as zf:
        zf.extractall(extract_dir)

    conn = sqlite3.connect(extract_dir / "database.db")
    rows = conn.execute("SELECT title FROM book_review").fetchall()
    conn.close()
    assert rows == [("Keeper",)]


def test_restore_backup_restores_reviews(
    tmp_db_path: str, backup_dirs: dict[str, str], monkeypatch: MonkeyPatch
) -> None:
    """Reviews created before a backup are back in place after a restore."""
    _add_book_review_table(tmp_db_path, with_row=True)

    backup_bytes = br.create_backup(
        database_url=f"sqlite:///{tmp_db_path}",
        data_dir=backup_dirs["data_dir"],
        covers_dir=backup_dirs["covers_dir"],
        import_temp_dir=backup_dirs["import_temp_dir"],
    )

    # Wipe the review rows to simulate the live database losing them.
    conn = sqlite3.connect(tmp_db_path)
    conn.execute("DELETE FROM book_review")
    conn.commit()
    conn.close()

    db_file = br._extract_db_path(f"sqlite:///{tmp_db_path}")
    monkeypatch.setattr(br.engine, "dispose", lambda: None)
    monkeypatch.setattr(br, "_recreate_engine", lambda *_args: None)

    br.restore_backup(
        backup_zip_bytes=backup_bytes,
        database_url=f"sqlite:///{tmp_db_path}",
        data_dir=backup_dirs["data_dir"],
        covers_dir=backup_dirs["covers_dir"],
        import_temp_dir=backup_dirs["import_temp_dir"],
    )

    conn = sqlite3.connect(db_file)
    rows = conn.execute("SELECT title, body FROM book_review").fetchall()
    conn.close()
    assert rows == [("Keeper", "Review body that must survive")]
