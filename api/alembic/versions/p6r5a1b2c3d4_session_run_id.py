# -*- coding: utf-8 -*-
"""R5：diagnosis_sessions 增加 run_id（报告内追问）

Revision ID: p6r5a1b2c3d4
Revises: p5r2a1b2c3d4
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p6r5a1b2c3d4'
down_revision: Union[str, None] = 'p5r2a1b2c3d4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('diagnosis_sessions', sa.Column('run_id', sa.Integer(), nullable=True))
    op.create_index('ix_diagnosis_sessions_run_id', 'diagnosis_sessions', ['run_id'])


def downgrade() -> None:
    op.drop_index('ix_diagnosis_sessions_run_id', table_name='diagnosis_sessions')
    op.drop_column('diagnosis_sessions', 'run_id')
