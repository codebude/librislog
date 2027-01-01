"""Data repairs that must also run when no alembic migration does.

A data repair normally lives in an alembic revision, so that every installation
reaches it exactly once. That stops working for a database alembic is never asked
to migrate: a restored backup whose file has tables but no ``alembic_version`` row
is stamped straight at head by
:func:`app.services.backup_restore._stamp_alembic_head_if_fresh`, and the
``upgrade`` that follows then has nothing to apply. So the repair that gets
skipped is the one that heals damage older than the repair, which is exactly the
backup a data repair exists for (the poisoned ``book.medium`` values of issue
#156).

This module keeps one implementation per repair, and each path that needs one
calls it: an alembic revision calls the repair it is about, while the
stamped-restore path calls everything in ``IDEMPOTENT_DATA_REPAIRS``. One
implementation per repair is what keeps those two from drifting; the registry
itself drives the restore path only, see the note above it. Every repair here is
idempotent: it fixes the rows it can fix, never fixes a row twice, and leaves
``alembic_version`` alone.
"""

import logging
from collections.abc import Callable
from typing import Union

from sqlalchemy import Connection, Engine, inspect, text

from app.models import Medium

logger = logging.getLogger(__name__)

#: What a repair accepts: the connection a migration is running on, or an engine
#: pointing at the database to repair.
RepairBind = Union[Connection, Engine]


def repair_invalid_medium_values(bind: RepairBind) -> int:
    """Null the ``book.medium`` values the application cannot read back.

    The column is a plain ``VARCHAR`` in the schema, so the database never rejected
    anything, and issue #156's data hygiene batch endpoint wrote any text there.
    Every later read of the ``Book`` model then failed with a ``LookupError``.
    Legitimate rows store the enum name, so this clears only values outside the
    ``Medium`` enum names, which are values no user could ever have seen in the
    interface.

    Returns the number of rows corrected. It is ``0`` on a database with nothing to
    repair, including one that has no ``book`` table at all, and the repair never
    touches ``alembic_version``. It raises ``RuntimeError`` when ``book`` exists
    without a ``medium`` column; see
    :func:`_null_unreadable_medium_values` for why that shape is refused instead of
    skipped.
    """
    if isinstance(bind, Engine):
        # An engine has no execution of its own, and the write needs a transaction
        # of its own to commit into.
        with bind.begin() as conn:
            return _null_unreadable_medium_values(conn)
    # A connection is either alembic's, whose transaction belongs to the migration,
    # or a caller's, which decides when its work commits.
    return _null_unreadable_medium_values(bind)


def _null_unreadable_medium_values(conn: Connection) -> int:
    """Run the ``book.medium`` cleanup on an open connection and report the count.

    Two shapes of database are not this repair's to fix, and they are handled
    differently on purpose.

    No ``book`` table at all has nothing to repair, so it reports ``0``. A stamped
    database with no library is a restore anyone can legitimately make, an empty
    backup or one of a fresh install, and turning that into a failed restore would
    be a new way to lose data.

    A ``book`` table with no ``medium`` column is a different thing: the backup's
    schema predates revision ``7a8b9c0d1e2f``, which added the column. Skipping it
    quietly would be the worse answer. The stamp has already told alembic that the
    database is current, so the ``ALTER`` that adds the column never runs, and the
    restore would report success and hand back a library where every read of the
    ``Book`` model fails on the missing column. Adding the column here is not on
    the table either: this is a repair, and a repair does not change a schema.
    Refusing is also the kinder outcome for the operator, because the exception
    takes ``restore_backup`` through its rollback: the previous library stays
    intact and the message says which backup is too old. The revision path cannot
    hit this, since ``7a8b9c0d1e2f`` is an ancestor of every revision that calls
    this repair.
    """
    inspector = inspect(conn)
    if not inspector.has_table("book"):
        logger.debug("Data repair book.medium enum names skipped: no book table")
        return 0

    if "medium" not in {column["name"] for column in inspector.get_columns("book")}:
        raise RuntimeError(
            "Data repair book.medium enum names refused: the book table of this "
            "database has no medium column, so its schema predates revision "
            "7a8b9c0d1e2f_add_medium_to_books. Restore a backup taken by a release "
            "newer than that column, or restore this one with the release that "
            "matches it."
        )

    quoted_names = ", ".join(f"'{member.name}'" for member in Medium)
    result = conn.execute(
        text(
            "UPDATE book SET medium = NULL "
            "WHERE medium IS NOT NULL "
            f"AND medium NOT IN ({quoted_names})"
        )
    )
    corrected = int(result.rowcount or 0)
    logger.info("Data repair book.medium enum names corrected %s row(s)", corrected)
    return corrected


#: Every repair that is safe to run again at any time, with the name an operator
#: sees in the log.
#:
#: This registry drives the stamped-restore path only. It is what
#: :func:`run_idempotent_data_repairs` iterates, and the application calls that
#: function from exactly one place,
#: ``backup_restore._stamp_alembic_head_if_fresh``, the branch a restored backup
#: with tables but no ``alembic_version`` row goes through; outside that, only the
#: tests call it. No alembic revision reads this tuple: revision
#: ``c4d5e6f7a8b9`` imports :func:`repair_invalid_medium_values` and calls it itself.
#:
#: Which means adding a repair here does not reach a normally migrating
#: installation. A new idempotent data repair still needs its own alembic
#: revision for that, and this entry as well if the stamped restore has to heal it
#: too. Sharing one function per repair with the revision is what keeps the two
#: outcomes identical; it does not make this list a migration.
IDEMPOTENT_DATA_REPAIRS: tuple[tuple[str, Callable[[RepairBind], int]], ...] = (
    ("book.medium enum names", repair_invalid_medium_values),
)


def run_idempotent_data_repairs(bind: RepairBind) -> dict[str, int]:
    """Run every idempotent repair and report the corrected rows per repair.

    The bind is a connection or engine already pointed at the database to repair.
    The mapping is ordered like the registry above, so a log line or a test can
    name what changed.
    """
    return {name: repair(bind) for name, repair in IDEMPOTENT_DATA_REPAIRS}
