"""repair invalid book medium values

Revision ID: c4d5e6f7a8b9
Revises: a6b7c8d9e0f1
Create Date: 2026-12-29 00:00:00.000000

Data repair for issue #156: the data-hygiene batch endpoint used to write
unvalidated strings into ``book.medium``, which made every later read of the
Book model fail with a ``LookupError``. Legitimate rows always store the enum
name, so this nulls only values outside the ``Medium`` enum names, values the
application could never have displayed. The downgrade is a no-op: a data
cleanup cannot be reversed.

"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'c4d5e6f7a8b9'
down_revision: Union[str, Sequence[str], None] = 'a6b7c8d9e0f1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# The Medium enum member names, exactly as the ORM and the bulk update path
# store them (see app/models.py).
VALID_MEDIUM_NAMES = (
    "print",
    "ebook",
    "audiobook",
    "comic_graphic_novel",
    "magazine_newspaper",
)


def upgrade() -> None:
    """Null medium values that are not valid enum names."""
    quoted = ", ".join(f"'{name}'" for name in VALID_MEDIUM_NAMES)
    op.execute(
        "UPDATE book SET medium = NULL "
        "WHERE medium IS NOT NULL AND medium NOT IN "
        f"({quoted})"
    )


def downgrade() -> None:
    """No-op: nulled values cannot be restored."""
