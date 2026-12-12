# -*- coding: utf-8 -*-
"""诊断用量流水 + 工单待认领归属

Revision ID: p12quota001
Revises: p11coderepo001
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p12quota001'
down_revision: Union[str, None] = 'p11coderepo001'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if 'ai_usage_logs' not in tables:
        op.create_table(
            'ai_usage_logs',
            sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
            sa.Column('user_id', sa.Integer(), nullable=True),
            sa.Column('project_id', sa.Integer(), nullable=True),
            sa.Column('alert_id', sa.Integer(), nullable=True),
            sa.Column('task_id', sa.Integer(), nullable=True),
            sa.Column('kind', sa.String(length=10), nullable=False, server_default='manual'),
            sa.Column('scene', sa.String(length=40), nullable=False, server_default=''),
            sa.Column('model', sa.String(length=80), nullable=False, server_default=''),
            sa.Column('tokens_in', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('tokens_out', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('cost', sa.Float(), nullable=False, server_default='0'),
            sa.Column('created_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=False),
            sa.PrimaryKeyConstraint('id'),
        )
        for col in ('user_id', 'project_id', 'alert_id', 'task_id', 'kind', 'created_at'):
            op.create_index(f'ix_ai_usage_logs_{col}', 'ai_usage_logs', [col])

    if 'tickets' in tables:
        cols = {c['name'] for c in inspector.get_columns('tickets')}
        if 'assignee_scope' not in cols:
            op.add_column('tickets', sa.Column('assignee_scope', sa.String(length=10), nullable=False,
                                               server_default=''))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())
    if 'tickets' in tables:
        cols = {c['name'] for c in inspector.get_columns('tickets')}
        if 'assignee_scope' in cols:
            op.drop_column('tickets', 'assignee_scope')
    if 'ai_usage_logs' in tables:
        op.drop_table('ai_usage_logs')
