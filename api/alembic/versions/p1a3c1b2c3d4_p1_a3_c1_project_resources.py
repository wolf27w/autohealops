# -*- coding: utf-8 -*-
"""Phase 1 地基：project_hosts / project_app_env / applications

Revision ID: p1a3c1b2c3d4
Revises: ab12cd34ef56

对应 docs/PHASE1-IMPLEMENTATION-SPEC.md：
- A3-1 项目主机/应用授权表
- C1-1 Application 统一模型表
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p1a3c1b2c3d4'
down_revision: Union[str, None] = 'ab12cd34ef56'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'project_hosts',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('project_id', sa.Integer(), nullable=False),
        sa.Column('host_id', sa.Integer(), nullable=False),
        sa.Column('permission', sa.String(length=16), nullable=False, server_default='read'),
        sa.Column('created_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('project_id', 'host_id', name='uq_project_host'),
        mysql_engine='InnoDB',
        mysql_charset='utf8mb4',
    )
    op.create_index('ix_project_hosts_project', 'project_hosts', ['project_id'])
    op.create_index('ix_project_hosts_host', 'project_hosts', ['host_id'])

    op.create_table(
        'project_app_env',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('project_id', sa.Integer(), nullable=False),
        sa.Column('application_id', sa.Integer(), nullable=False),
        sa.Column('environment', sa.String(length=32), nullable=False, server_default=''),
        sa.Column('permission', sa.String(length=16), nullable=False, server_default='read'),
        sa.Column('created_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('project_id', 'application_id', 'environment', name='uq_project_app_env'),
        mysql_engine='InnoDB',
        mysql_charset='utf8mb4',
    )
    op.create_index('ix_project_app_env_project', 'project_app_env', ['project_id'])
    op.create_index('ix_project_app_env_app', 'project_app_env', ['application_id'])

    op.create_table(
        'applications',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('project_id', sa.Integer(), nullable=False),
        sa.Column('environment', sa.String(length=32), nullable=False, server_default=''),
        sa.Column('name', sa.String(length=128), nullable=False),
        sa.Column('runtime_type', sa.String(length=16), nullable=False),
        sa.Column('target_json', sa.Text(), nullable=False),
        sa.Column('health_check_json', sa.Text(), nullable=True),
        sa.Column('log_path', sa.String(length=500), nullable=False, server_default=''),
        sa.Column('config_json', sa.Text(), nullable=True),
        sa.Column('status', sa.String(length=16), nullable=False, server_default='unknown'),
        sa.Column('created_by', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('created_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('project_id', 'name', 'runtime_type', name='uq_app_project_name_runtime'),
        mysql_engine='InnoDB',
        mysql_charset='utf8mb4',
    )
    op.create_index('ix_app_project_runtime', 'applications', ['project_id', 'runtime_type'])
    op.create_index('ix_app_status', 'applications', ['status'])


def downgrade() -> None:
    op.drop_index('ix_app_status', table_name='applications')
    op.drop_index('ix_app_project_runtime', table_name='applications')
    op.drop_table('applications')

    op.drop_index('ix_project_app_env_app', table_name='project_app_env')
    op.drop_index('ix_project_app_env_project', table_name='project_app_env')
    op.drop_table('project_app_env')

    op.drop_index('ix_project_hosts_host', table_name='project_hosts')
    op.drop_index('ix_project_hosts_project', table_name='project_hosts')
    op.drop_table('project_hosts')
