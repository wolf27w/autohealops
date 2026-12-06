# -*- coding: utf-8 -*-
"""B1 AgentEndpoint 统一注册表 + K8s 集群回填

Revision ID: p2b1c2d3e4f5
Revises: p1a4c3d4e5f6
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p2b1c2d3e4f5'
down_revision: Union[str, None] = 'p1a4c3d4e5f6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'agent_endpoints',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('name', sa.String(length=100), nullable=False),
        sa.Column('runtime_type', sa.String(length=16), nullable=False),
        sa.Column('project_id', sa.Integer(), nullable=True),
        sa.Column('environment', sa.String(length=32), nullable=False, server_default=''),
        sa.Column('status', sa.String(length=20), nullable=False, server_default='pending'),
        sa.Column('token_hash', sa.String(length=128), nullable=False, server_default=''),
        sa.Column('token_expires_at', sa.DateTime(), nullable=True),
        sa.Column('version', sa.String(length=50), nullable=False, server_default=''),
        sa.Column('last_seen_at', sa.DateTime(), nullable=True),
        sa.Column('target_json', sa.Text(), nullable=True),
        sa.Column('labels_json', sa.Text(), nullable=True),
        sa.Column('cluster_id', sa.Integer(), nullable=True),
        sa.Column('created_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('name', name='uq_agent_endpoint_name'),
        mysql_engine='InnoDB',
        mysql_charset='utf8mb4',
    )
    op.create_index('ix_agent_endpoint_project', 'agent_endpoints', ['project_id'])
    op.create_index('ix_agent_endpoint_runtime', 'agent_endpoints', ['runtime_type'])
    op.create_index('ix_agent_endpoint_status', 'agent_endpoints', ['status'])
    op.create_index('ix_agent_endpoint_cluster', 'agent_endpoints', ['cluster_id'])

    # 回填：source='agent' 的集群 → endpoint；project_id 取该项目关联的最小项目
    op.execute(
        """
        INSERT INTO agent_endpoints
            (name, runtime_type, project_id, environment, status, token_hash,
             version, last_seen_at, cluster_id, created_at, updated_at)
        SELECT CONCAT('k8s-', c.name), 'k8s',
               (SELECT MIN(pcn.project_id) FROM project_cluster_ns pcn WHERE pcn.cluster_id = c.id),
               '', CASE WHEN c.agent_status = '' THEN 'pending' ELSE c.agent_status END,
               c.agent_token_hash, c.agent_version, c.agent_last_seen_at, c.id,
               CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        FROM clusters c
        WHERE c.source = 'agent'
        """
    )


def downgrade() -> None:
    op.drop_index('ix_agent_endpoint_cluster', table_name='agent_endpoints')
    op.drop_index('ix_agent_endpoint_status', table_name='agent_endpoints')
    op.drop_index('ix_agent_endpoint_runtime', table_name='agent_endpoints')
    op.drop_index('ix_agent_endpoint_project', table_name='agent_endpoints')
    op.drop_table('agent_endpoints')
