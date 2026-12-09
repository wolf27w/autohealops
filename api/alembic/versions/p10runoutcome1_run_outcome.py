# -*- coding: utf-8 -*-
"""诊断 Run 增加业务结果 outcome（统一治愈/恢复/人工/失败口径）

Revision ID: p10runoutcome1
Revises: p9es1a2b3c4d
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p10runoutcome1'
down_revision: Union[str, None] = 'p9es1a2b3c4d'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('diagnosis_runs', sa.Column('outcome', sa.String(length=24), nullable=False, server_default='in_progress'))
    op.add_column('diagnosis_runs', sa.Column('outcome_reason', sa.Text(), nullable=True))
    op.create_index('ix_diagnosis_runs_outcome', 'diagnosis_runs', ['outcome'])


def downgrade() -> None:
    op.drop_index('ix_diagnosis_runs_outcome', table_name='diagnosis_runs')
    op.drop_column('diagnosis_runs', 'outcome_reason')
    op.drop_column('diagnosis_runs', 'outcome')
