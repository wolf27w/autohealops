# -*- coding: utf-8 -*-
"""D2 Evidence Bus：findings 表

Revision ID: p3d2e5f6a7b8
Revises: p2b1c2d3e4f5
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p3d2e5f6a7b8'
down_revision: Union[str, None] = 'p2b1c2d3e4f5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'findings',
        sa.Column('id', sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column('incident_id', sa.String(length=64), nullable=False),
        sa.Column('trace_id', sa.String(length=64), nullable=False),
        sa.Column('agent', sa.String(length=32), nullable=False),
        sa.Column('source', sa.String(length=32), nullable=False),
        sa.Column('target_json', sa.Text(), nullable=True),
        sa.Column('query_text', sa.Text(), nullable=True),
        sa.Column('result_summary', sa.Text(), nullable=True),
        sa.Column('result_ref', sa.String(length=500), nullable=True),
        sa.Column('confidence', sa.Numeric(4, 3), nullable=False, server_default='0'),
        sa.Column('hypothesis', sa.Text(), nullable=True),
        sa.Column('next_queries_json', sa.Text(), nullable=True),
        sa.Column('risk', sa.String(length=16), nullable=False, server_default='low'),
        sa.Column('created_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.PrimaryKeyConstraint('id'),
        mysql_engine='InnoDB',
        mysql_charset='utf8mb4',
    )
    op.create_index('ix_findings_incident', 'findings', ['incident_id'])
    op.create_index('ix_findings_trace', 'findings', ['trace_id'])
    op.create_index('ix_findings_agent', 'findings', ['agent'])
    op.create_index('ix_findings_created_at', 'findings', ['created_at'])


def downgrade() -> None:
    op.drop_index('ix_findings_created_at', table_name='findings')
    op.drop_index('ix_findings_agent', table_name='findings')
    op.drop_index('ix_findings_trace', table_name='findings')
    op.drop_index('ix_findings_incident', table_name='findings')
    op.drop_table('findings')
