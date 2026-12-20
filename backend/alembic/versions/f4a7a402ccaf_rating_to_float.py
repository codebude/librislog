"""rating to float

Revision ID: f4a7a402ccaf
Revises: c8d1e2f3a4b5
Create Date: 2026-12-20 00:30:20.060673

Changes ``book.rating`` from Integer to Float so fractional star ratings
in 0.1 steps (1.0 to 5.0) can be stored. Existing integer values are
preserved (4 becomes 4.0). The downgrade casts back to Integer with
SQLite ROUND (half away from zero for positive values), so 4.5 becomes
5 and 4.4 becomes 4; fractional precision is lost on downgrade by design.

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'f4a7a402ccaf'
down_revision: Union[str, Sequence[str], None] = 'c8d1e2f3a4b5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table('book') as batch_op:
        batch_op.alter_column(
            'rating',
            existing_type=sa.Integer(),
            type_=sa.Float(),
            existing_nullable=True,
            nullable=True,
        )


def downgrade() -> None:
    """Downgrade schema."""
    op.execute(
        "UPDATE book SET rating = CAST(ROUND(rating) AS INTEGER) "
        "WHERE rating IS NOT NULL"
    )
    with op.batch_alter_table('book') as batch_op:
        batch_op.alter_column(
            'rating',
            existing_type=sa.Float(),
            type_=sa.Integer(),
            existing_nullable=True,
            nullable=True,
        )
