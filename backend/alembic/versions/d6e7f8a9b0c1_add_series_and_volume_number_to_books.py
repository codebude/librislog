"""add series and volume number to books

Revision ID: d6e7f8a9b0c1
Revises: c4d5e6f7a8b9
Create Date: 2026-12-30 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import sqlmodel


revision: str = "d6e7f8a9b0c1"
down_revision: Union[str, Sequence[str], None] = "c4d5e6f7a8b9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("book") as batch_op:
        batch_op.add_column(sa.Column("series", sqlmodel.sql.sqltypes.AutoString(length=255), nullable=True))
        batch_op.add_column(sa.Column("volume_number", sa.Integer(), nullable=True))
        batch_op.create_index("ix_book_series", ["user_id", "series"], unique=False)


def downgrade() -> None:
    with op.batch_alter_table("book") as batch_op:
        batch_op.drop_index("ix_book_series")
        batch_op.drop_column("volume_number")
        batch_op.drop_column("series")
