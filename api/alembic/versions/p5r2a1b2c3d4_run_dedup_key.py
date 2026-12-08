# -*- coding: utf-8 -*-
"""R2：diagnosis_runs 增加 dedup_key（告警 → Run 去重）

Revision ID: p5r2a1b2c3d4
Revises: p4a5b6c7d8e9
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p5r2a1b2c3d4'
down_revision: Union[str, None] = 'p4a5b6c7d8e9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'diagnosis_runs',
        sa.Column('dedup_key', sa.String(length=255), nullable=True),
    )
    op.create_index('ix_diagnosis_runs_dedup_key', 'diagnosis_runs', ['dedup_key'])


def downgrade() -> None:
    op.drop_index('ix_diagnosis_runs_dedup_key', table_name='diagnosis_runs')
    op.drop_column('diagnosis_runs', 'dedup_key')
