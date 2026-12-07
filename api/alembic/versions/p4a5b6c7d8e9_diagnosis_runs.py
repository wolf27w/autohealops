# -*- coding: utf-8 -*-
"""故障处理 Run 模型：diagnosis_runs + agent_steps

Revision ID: p4a5b6c7d8e9
Revises: p3d2e5f6a7b8
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p4a5b6c7d8e9'
down_revision: Union[str, None] = 'p3d2e5f6a7b8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'diagnosis_runs',
        sa.Column('id', sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column('title', sa.String(length=255), nullable=False),
        sa.Column('source', sa.String(length=16), nullable=False, server_default='manual'),
        sa.Column('resource_type', sa.String(length=16), nullable=False, server_default='k8s'),
        sa.Column('object_name', sa.String(length=255), nullable=False, server_default=''),
        sa.Column('target_json', sa.Text(), nullable=True),
        sa.Column('status', sa.String(length=16), nullable=False, server_default='pending'),
        sa.Column('progress', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('confidence', sa.Numeric(4, 3), nullable=False, server_default='0'),
        sa.Column('conclusion', sa.Text(), nullable=True),
        sa.Column('result_json', sa.Text(), nullable=True),
        sa.Column('cause_json', sa.Text(), nullable=True),
        sa.Column('action_json', sa.Text(), nullable=True),
        sa.Column('alert_id', sa.BigInteger(), nullable=True),
        sa.Column('ticket_id', sa.BigInteger(), nullable=True),
        sa.Column('project_id', sa.Integer(), nullable=True),
        sa.Column('created_by', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('started_at', sa.DateTime(), nullable=True),
        sa.Column('resolved_at', sa.DateTime(), nullable=True),
        sa.Column('created_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.PrimaryKeyConstraint('id'),
        mysql_engine='InnoDB',
        mysql_charset='utf8mb4',
    )
    op.create_index('ix_diagnosis_runs_status', 'diagnosis_runs', ['status'])
    op.create_index('ix_diagnosis_runs_resource_type', 'diagnosis_runs', ['resource_type'])
    op.create_index('ix_diagnosis_runs_alert_id', 'diagnosis_runs', ['alert_id'])
    op.create_index('ix_diagnosis_runs_ticket_id', 'diagnosis_runs', ['ticket_id'])
    op.create_index('ix_diagnosis_runs_project_id', 'diagnosis_runs', ['project_id'])

    op.create_table(
        'agent_steps',
        sa.Column('id', sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column('run_id', sa.BigInteger(), nullable=False),
        sa.Column('seq', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('agent', sa.String(length=32), nullable=False),
        sa.Column('call_no', sa.Integer(), nullable=False, server_default='1'),
        sa.Column('depth', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('status', sa.String(length=16), nullable=False, server_default='running'),
        sa.Column('action', sa.Text(), nullable=False),
        sa.Column('tool', sa.String(length=255), nullable=True),
        sa.Column('result_summary', sa.Text(), nullable=True),
        sa.Column('started_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.Column('finished_at', sa.DateTime(), nullable=True),
        sa.Column('created_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.PrimaryKeyConstraint('id'),
        mysql_engine='InnoDB',
        mysql_charset='utf8mb4',
    )
    op.create_index('ix_agent_steps_run_id', 'agent_steps', ['run_id'])
    op.create_index('ix_agent_steps_agent', 'agent_steps', ['agent'])
    op.create_index('ix_agent_steps_status', 'agent_steps', ['status'])


def downgrade() -> None:
    op.drop_index('ix_agent_steps_status', table_name='agent_steps')
    op.drop_index('ix_agent_steps_agent', table_name='agent_steps')
    op.drop_index('ix_agent_steps_run_id', table_name='agent_steps')
    op.drop_table('agent_steps')

    op.drop_index('ix_diagnosis_runs_project_id', table_name='diagnosis_runs')
    op.drop_index('ix_diagnosis_runs_ticket_id', table_name='diagnosis_runs')
    op.drop_index('ix_diagnosis_runs_alert_id', table_name='diagnosis_runs')
    op.drop_index('ix_diagnosis_runs_resource_type', table_name='diagnosis_runs')
    op.drop_index('ix_diagnosis_runs_status', table_name='diagnosis_runs')
    op.drop_table('diagnosis_runs')
