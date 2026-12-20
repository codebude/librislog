"""add book_review table

Revision ID: b6d8e0f2a4c1
Revises: f4a7a402ccaf
Create Date: 2026-12-20 12:00:00.000000

Adds the per-book markdown review table. One review per book, enforced by a
unique constraint on ``(book_id, user_id)``. The upgrade is idempotent: an
existing table or index is left as it is, so installs that already created
them (for example by a table rebuild) upgrade cleanly. The downgrade drops the
table and its existing indexes only while the table is present; review text is
not preserved across a downgrade by design.

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'b6d8e0f2a4c1'
down_revision: Union[str, Sequence[str], None] = 'f4a7a402ccaf'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema (idempotent)."""
    conn = op.get_bind()
    inspector = sa.inspect(conn)

    if not inspector.has_table('book_review'):
        op.create_table(
            'book_review',
            sa.Column('id', sa.Integer(), nullable=False),
            sa.Column('book_id', sa.Integer(), nullable=False),
            sa.Column('user_id', sa.Integer(), nullable=False),
            sa.Column('title', sa.VARCHAR(length=200), nullable=True),
            sa.Column('body', sa.VARCHAR(length=50000), nullable=False),
            sa.Column('quote', sa.VARCHAR(length=2000), nullable=True),
            sa.Column('contains_spoiler', sa.Boolean(), nullable=False),
            sa.Column('created_at', sa.DateTime(), nullable=False),
            sa.Column('updated_at', sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(['book_id'], ['book.id'], ),
            sa.ForeignKeyConstraint(['user_id'], ['user.id'], ),
            sa.PrimaryKeyConstraint('id'),
            sa.UniqueConstraint('book_id', 'user_id', name='uq_book_review_book_id_user_id'),
        )

    existing_indexes = {idx['name'] for idx in sa.inspect(conn).get_indexes('book_review')}
    if op.f('ix_book_review_book_id') not in existing_indexes:
        op.create_index(op.f('ix_book_review_book_id'), 'book_review', ['book_id'], unique=False)
    if op.f('ix_book_review_user_id') not in existing_indexes:
        op.create_index(op.f('ix_book_review_user_id'), 'book_review', ['user_id'], unique=False)


def downgrade() -> None:
    """Downgrade schema (idempotent)."""
    conn = op.get_bind()
    inspector = sa.inspect(conn)
    if not inspector.has_table('book_review'):
        return

    existing_indexes = {idx['name'] for idx in inspector.get_indexes('book_review')}
    if op.f('ix_book_review_user_id') in existing_indexes:
        op.drop_index(op.f('ix_book_review_user_id'), table_name='book_review')
    if op.f('ix_book_review_book_id') in existing_indexes:
        op.drop_index(op.f('ix_book_review_book_id'), table_name='book_review')
    op.drop_table('book_review')
