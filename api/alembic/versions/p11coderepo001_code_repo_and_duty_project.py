# -*- coding: utf-8 -*-
"""新增代码仓库与安全扫描任务表，以及值班排班 project_id 列

Revision ID: p11coderepo001
Revises: p10runoutcome1
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p11coderepo001'
down_revision: Union[str, None] = 'p10runoutcome1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing_tables = set(inspector.get_table_names())

    if 'on_duty_schedules' in existing_tables:
        duty_cols = {c['name'] for c in inspector.get_columns('on_duty_schedules')}
        if 'project_id' not in duty_cols:
            op.add_column('on_duty_schedules', sa.Column('project_id', sa.Integer(), nullable=True))
        duty_indexes = {idx['name'] for idx in inspector.get_indexes('on_duty_schedules')}
        if 'ix_on_duty_schedules_project_id' not in duty_indexes:
            op.create_index('ix_on_duty_schedules_project_id', 'on_duty_schedules', ['project_id'])

    if 'code_repositories' not in existing_tables:
        op.create_table(
            'code_repositories',
            sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
            sa.Column('project_id', sa.Integer(), nullable=False),
            sa.Column('name', sa.String(length=128), nullable=False),
            sa.Column('repo_url', sa.String(length=500), nullable=False),
            sa.Column('default_branch', sa.String(length=100), nullable=False, server_default='main'),
            sa.Column('auth_type', sa.String(length=20), nullable=False, server_default='token'),
            sa.Column('encrypted_credential', sa.Text(), nullable=True),
            sa.Column('last_scan_status', sa.String(length=32), nullable=False, server_default='never'),
            sa.Column('last_scan_at', sa.DateTime(), nullable=True),
            sa.Column('created_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
            sa.PrimaryKeyConstraint('id'),
            mysql_engine='InnoDB',
            mysql_charset='utf8mb4',
        )
        op.create_index('ix_code_repositories_project_id', 'code_repositories', ['project_id'])

    if 'security_scan_tasks' not in existing_tables:
        op.create_table(
            'security_scan_tasks',
            sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
            sa.Column('repo_id', sa.Integer(), nullable=False),
            sa.Column('project_id', sa.Integer(), nullable=False),
            sa.Column('task_type', sa.String(length=32), nullable=False),
            sa.Column('target_plugin', sa.String(length=200), nullable=False, server_default=''),
            sa.Column('target_version', sa.String(length=64), nullable=False, server_default=''),
            sa.Column('work_branch', sa.String(length=128), nullable=False, server_default=''),
            sa.Column('status', sa.String(length=32), nullable=False, server_default='pending'),
            sa.Column('sbom_json', sa.Text(), nullable=True),
            sa.Column('report_json', sa.Text(), nullable=True),
            sa.Column('pr_url', sa.String(length=500), nullable=False, server_default=''),
            sa.Column('created_by', sa.Integer(), nullable=False, server_default='0'),
            sa.Column('created_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
            sa.Column('finished_at', sa.DateTime(), nullable=True),
            sa.PrimaryKeyConstraint('id'),
            mysql_engine='InnoDB',
            mysql_charset='utf8mb4',
        )
        op.create_index('ix_security_scan_tasks_repo_id', 'security_scan_tasks', ['repo_id'])
        op.create_index('ix_security_scan_tasks_project_id', 'security_scan_tasks', ['project_id'])
        op.create_index('ix_security_scan_tasks_task_type', 'security_scan_tasks', ['task_type'])
        op.create_index('ix_security_scan_tasks_status', 'security_scan_tasks', ['status'])


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing_tables = set(inspector.get_table_names())

    if 'security_scan_tasks' in existing_tables:
        scan_indexes = {idx['name'] for idx in inspector.get_indexes('security_scan_tasks')}
        for idx_name in (
            'ix_security_scan_tasks_status',
            'ix_security_scan_tasks_task_type',
            'ix_security_scan_tasks_project_id',
            'ix_security_scan_tasks_repo_id',
        ):
            if idx_name in scan_indexes:
                op.drop_index(idx_name, table_name='security_scan_tasks')
        op.drop_table('security_scan_tasks')

    if 'code_repositories' in existing_tables:
        repo_indexes = {idx['name'] for idx in inspector.get_indexes('code_repositories')}
        if 'ix_code_repositories_project_id' in repo_indexes:
            op.drop_index('ix_code_repositories_project_id', table_name='code_repositories')
        op.drop_table('code_repositories')

    if 'on_duty_schedules' in existing_tables:
        duty_indexes = {idx['name'] for idx in inspector.get_indexes('on_duty_schedules')}
        if 'ix_on_duty_schedules_project_id' in duty_indexes:
            op.drop_index('ix_on_duty_schedules_project_id', table_name='on_duty_schedules')
        duty_cols = {c['name'] for c in inspector.get_columns('on_duty_schedules')}
        if 'project_id' in duty_cols:
            op.drop_column('on_duty_schedules', 'project_id')
