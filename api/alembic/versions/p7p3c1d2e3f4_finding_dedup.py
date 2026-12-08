# -*- coding: utf-8 -*-
"""P3：findings 增加 dedup_key（证据总线去重）

Revision ID: p7p3c1d2e3f4
Revises: p6r5a1b2c3d4
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p7p3c1d2e3f4'
down_revision: Union[str, None] = 'p6r5a1b2c3d4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('findings', sa.Column('dedup_key', sa.String(length=64), nullable=True))
    op.create_index('ix_findings_dedup_key', 'findings', ['dedup_key'])


def downgrade() -> None:
    op.drop_index('ix_findings_dedup_key', table_name='findings')
    op.drop_column('findings', 'dedup_key')
