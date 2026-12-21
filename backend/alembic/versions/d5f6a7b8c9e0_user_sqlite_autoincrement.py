"""user primary key to sqlite AUTOINCREMENT

Revision ID: d5f6a7b8c9e0
Revises: b6d8e0f2a4c1
Create Date: 2026-12-20 22:10:00.000000

Without AUTOINCREMENT, SQLite assigns a new ``user.id`` as ``MAX(id) + 1``, so
deleting the newest account lets the next registered user inherit that id. Any
row an incomplete deletion left behind for the old id then belongs to the new
account. AUTOINCREMENT never reuses a primary key value.

The table is rebuilt in place, which is how this project changes a SQLite table
constraint (see f7e9d1c3b5a2). Column types, nullability and defaults are taken
from the live schema, every row is copied with its original id, and ``sqlite_sequence``
is seeded from ``MAX(id)``. Both directions are idempotent: a schema that already
has the requested shape is left untouched.

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'd5f6a7b8c9e0'
down_revision: Union[str, Sequence[str], None] = 'b6d8e0f2a4c1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


TABLE = "user"


def _has_autoincrement(conn) -> bool:
    """True when the user table is already declared with AUTOINCREMENT."""
    ddl = conn.execute(
        sa.text("SELECT sql FROM sqlite_master WHERE type='table' AND name=:name"),
        {"name": TABLE},
    ).scalar()
    if not ddl:
        return False
    return "autoincrement" in ddl.lower()


def _rebuild_user_table(conn, *, autoincrement: bool) -> None:
    """Recreate the user table with or without the AUTOINCREMENT primary key."""
    inspector = sa.inspect(conn)
    columns = inspector.get_columns(TABLE)
    if not columns:
        return

    col_names = [c["name"] for c in columns]
    pk_name = next((c["name"] for c in columns if c.get("primary_key")), "id")

    col_defs = []
    for column in columns:
        if column["name"] == pk_name:
            # The primary key clause is emitted separately below, where the
            # AUTOINCREMENT keyword is added.
            continue
        pieces = [f'"{column["name"]}"', str(column["type"])]
        if column.get("nullable") is False:
            pieces.append("NOT NULL")
        if column.get("default") is not None:
            pieces.append(f"DEFAULT {column['default']}")
        col_defs.append("  " + " ".join(pieces))

    extras = []
    if autoincrement:
        extras.append(f'"{pk_name}" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT')
    else:
        extras.append(f'"{pk_name}" INTEGER NOT NULL PRIMARY KEY')
    # models.py declares email unique on the user table. An inline UNIQUE shows
    # up as an implicit sqlite index, not as a reflected unique index, so it has
    # to be re-declared here or it would silently disappear from the schema.
    if any(c["name"] == "email" for c in columns):
        extras.append('UNIQUE ("email")')
    for fk in inspector.get_foreign_keys(TABLE):
        child = fk["constrained_columns"][0]
        parent = fk["referred_table"]
        parent_col = fk["referred_columns"][0]
        extras.append(f'FOREIGN KEY("{child}") REFERENCES "{parent}"("{parent_col}")')

    quoted_cols = ", ".join(f'"{name}"' for name in col_names)
    extra_sql = ",\n  ".join(extras)
    conn.execute(
        sa.text(
            f'CREATE TABLE "{TABLE}__new" (\n'
            + ",\n".join(col_defs)
            + f",\n  {extra_sql}\n)"
        )
    )

    # Copy every row with its exact id, so foreign keys in other tables stay valid.
    conn.execute(
        sa.text(
            f'INSERT INTO "{TABLE}__new" ({quoted_cols}) '
            f'SELECT {quoted_cols} FROM "{TABLE}"'
        )
    )

    # Keep the index statements before the table they belong to disappears.
    # Replaying them verbatim preserves names, column order and uniqueness.
    index_statements = [
        row[1]
        for row in conn.execute(
            sa.text(
                "SELECT name, sql FROM sqlite_master "
                "WHERE type='index' AND tbl_name=:name AND sql IS NOT NULL"
            ),
            {"name": TABLE},
        ).all()
    ]

    conn.execute(sa.text(f'DROP TABLE "{TABLE}"'))
    conn.execute(sa.text(f'ALTER TABLE "{TABLE}__new" RENAME TO "{TABLE}"'))

    for statement in index_statements:
        # SQLite index names are database-wide, so they can only be recreated
        # after the old table (and with it the old indexes) is gone. The
        # statement refers to the table by its real name, which is correct
        # again after the rename.
        conn.execute(sa.text(statement))

    if autoincrement:
        # Seed the counter from the highest id in use. Without this, a fresh
        # sqlite_sequence row would start at zero and hand out existing ids.
        max_id = conn.execute(sa.text(f'SELECT COALESCE(MAX("{pk_name}"), 0) FROM "{TABLE}"')).scalar()
        existing = conn.execute(
            sa.text("SELECT seq FROM sqlite_sequence WHERE name=:name"),
            {"name": TABLE},
        ).scalar()
        if existing is None:
            conn.execute(
                sa.text("INSERT INTO sqlite_sequence (name, seq) VALUES (:name, :seq)"),
                {"name": TABLE, "seq": max_id},
            )
        elif max_id and int(existing) < int(max_id):
            conn.execute(
                sa.text("UPDATE sqlite_sequence SET seq=:seq WHERE name=:name"),
                {"name": TABLE, "seq": max_id},
            )
    else:
        # A plain INTEGER PRIMARY KEY table has no counter; drop the leftover.
        conn.execute(sa.text("DELETE FROM sqlite_sequence WHERE name=:name"), {"name": TABLE})


def upgrade() -> None:
    """Upgrade schema (idempotent)."""
    conn = op.get_bind()
    if _has_autoincrement(conn):
        return
    _rebuild_user_table(conn, autoincrement=True)


def downgrade() -> None:
    """Downgrade schema (idempotent)."""
    conn = op.get_bind()
    if not _has_autoincrement(conn):
        return
    _rebuild_user_table(conn, autoincrement=False)
