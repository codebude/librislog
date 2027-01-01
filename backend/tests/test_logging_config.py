"""Tests for app.logging_config, and for keeping global logging usable."""

import logging
from collections.abc import Generator
from pathlib import Path

import pytest

from app.logging_config import configure_logging


@pytest.fixture(autouse=True)
def cleanup_handlers() -> Generator[None, None, None]:
    """Remove all 'app' logger handlers after each test."""
    yield
    logger = logging.getLogger("app")
    logger.handlers.clear()


@pytest.fixture(name="logging_state_restored")
def logging_state_restored_fixture() -> Generator[None, None, None]:
    """Hand the root logger and app.* enablement back exactly as they were.

    Alembic passes alembic.ini to ``logging.config.fileConfig``, which rewrites
    the root logger's handlers, so a test that drives alembic must not leave the
    result behind for the rest of the session.
    """
    root = logging.getLogger()
    saved_root_handlers = list(root.handlers)
    saved_root_level = root.level
    app_loggers = {
        name: logger
        for name, logger in logging.Logger.manager.loggerDict.items()
        if name.startswith("app") and isinstance(logger, logging.Logger)
    }
    saved = {name: (list(logger.handlers), logger.disabled) for name, logger in app_loggers.items()}
    yield
    for handler in list(root.handlers):
        if handler not in saved_root_handlers:
            handler.close()
    root.handlers = saved_root_handlers
    root.setLevel(saved_root_level)
    for name, (handlers, disabled) in saved.items():
        logger = logging.getLogger(name)
        logger.handlers = handlers
        logger.disabled = disabled


def test_configure_logging_twice_updates_level() -> None:
    """Second call updates the existing handler's level instead of adding a duplicate."""
    configure_logging("DEBUG")
    logger = logging.getLogger("app")
    assert len(logger.handlers) == 1
    assert logger.handlers[0].level == logging.DEBUG

    configure_logging("WARNING")
    assert len(logger.handlers) == 1
    assert logger.handlers[0].level == logging.WARNING


def test_alembic_stamp_keeps_app_logging_enabled(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, logging_state_restored: None
) -> None:
    """Driving alembic the way a restore does must not silence the app loggers.

    Why this exists: ``app.services.backup_restore`` runs alembic stamp and
    upgrade inside the running server after a database restore, and
    ``alembic/env.py`` passes ``alembic.ini`` to ``logging.config.fileConfig``.
    That helper's ``disable_existing_loggers`` default sets ``disabled = True``
    on every logger that already exists, which in a server is every ``app.*``
    logger: application logging then quietly stops until a restart, and in a
    pytest session log assertions come to depend on file execution order. The
    default is switched off in ``alembic/env.py``; this is the tripwire.

    ``logging.disable()`` and ``Logger.disabled`` are different switches, and
    pytest's caplog only compensates for the first, so the probe attaches its
    own handler rather than going through caplog.
    """
    from app.services import backup_restore

    scratch_db = tmp_path / "stamp-target.db"
    monkeypatch.setattr(backup_restore.settings, "database_url", f"sqlite:///{scratch_db}")

    emitted: list[str] = []

    class _Collector(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            emitted.append(record.getMessage())

    logger = logging.getLogger("app.services.backup_restore")
    collector = _Collector(level=logging.DEBUG)
    logger.addHandler(collector)
    try:
        backup_restore._stamp_alembic_head_if_fresh()
        logger.warning("logging survives alembic")
    finally:
        logger.removeHandler(collector)

    assert emitted == ["logging survives alembic"], "app logging stopped emitting after an alembic call"
    assert logger.disabled is False
    assert logging.getLogger("app").disabled is False


def test_restore_leaves_app_logging_emitting_exactly_once(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    logging_state_restored: None,
) -> None:
    """After an in-process restore every app record must be written once, not twice.

    Why this exists: ``configure_logging`` puts the application's console handler on
    the ``app`` logger and leaves ``propagate`` at its default True, and alembic's
    ``fileConfig`` call hands the root logger its own console handler. Both halves
    are wanted by something: the app handler carries the application's log format,
    and alembic needs its own logging while it migrates. So ``backup_restore``
    snapshots the logging state alembic overwrites and restores it in a ``finally``
    around each alembic call, which is what this reproduces: application logging
    configured, then the real stamp, then one record.

    Without that restore step the record leaves the process twice, once from the app
    handler and once from alembic's root handler in the ini format. With the older
    disabling default it left it zero times. Exactly one is the target.
    """
    from app.services import backup_restore

    configure_logging("INFO")
    scratch_db = tmp_path / "stamp-target.db"
    monkeypatch.setattr(backup_restore.settings, "database_url", f"sqlite:///{scratch_db}")

    backup_restore._stamp_alembic_head_if_fresh()
    capsys.readouterr()  # drop the migration tool's own output

    logging.getLogger("app.services.backup_restore").warning("exactly once sentinel")
    written = capsys.readouterr().err

    assert written.count("exactly once sentinel") == 1, (
        f"expected one copy of the record, got {written.count('exactly once sentinel')}:\n{written}"
    )
    # The surviving copy is the application's own handler, so it must carry the app
    # format. The ini format ("WARNING [name] message") is what a leftover alembic
    # root handler would add.
    assert "app.services.backup_restore: exactly once sentinel" in written
    assert "[app.services.backup_restore] exactly once sentinel" not in written


def test_app_logging_reaches_a_late_running_test(caplog: pytest.LogCaptureFixture) -> None:
    """A test file collected after the alembic-driving suites still sees app logs.

    Companion to the test above: ``tests/test_backup_restore.py`` drives the same
    alembic path a restore does and collects before this file, so this is the
    cheap end-of-session check that the disabling default has not crept back. If
    it returns, the failure shows up here instead of as an order-dependent log
    assertion somewhere later in the suite.
    """
    assert logging.getLogger("app").disabled is False

    logger = logging.getLogger("app.services.backup_restore")
    assert logger.disabled is False
    with caplog.at_level(logging.WARNING, logger="app.services.backup_restore"):
        logger.warning("late sentinel message")

    assert any("late sentinel message" in record.getMessage() for record in caplog.records)
