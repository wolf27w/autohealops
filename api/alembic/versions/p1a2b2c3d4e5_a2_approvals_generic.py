# -*- coding: utf-8 -*-
"""A2-1 审批泛化：approvals 增加 biz_type/biz_id/project_id/target_json/action/risk/requested_by/result/executed_at

Revision ID: p1a2b2c3d4e5
Revises: p1a3c1b2c3d4
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p1a2b2c3d4e5'
down_revision: Union[str, None] = 'p1a3c1b2c3d4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('approvals', sa.Column('biz_type', sa.String(length=32), nullable=False,
                                         server_default='alert_repair'))
    op.add_column('approvals', sa.Column('biz_id', sa.Integer(), nullable=True))
    op.add_column('approvals', sa.Column('project_id', sa.Integer(), nullable=True))
    op.add_column('approvals', sa.Column('target_json', sa.Text(), nullable=True))
    op.add_column('approvals', sa.Column('action', sa.String(length=64), nullable=False, server_default=''))
    op.add_column('approvals', sa.Column('risk', sa.String(length=16), nullable=False, server_default='medium'))
    op.add_column('approvals', sa.Column('requested_by', sa.String(length=64), nullable=False, server_default=''))
    op.add_column('approvals', sa.Column('result', sa.Text(), nullable=True))
    op.add_column('approvals', sa.Column('executed_at', sa.DateTime(), nullable=True))

    op.create_index('ix_approvals_biz_type', 'approvals', ['biz_type'])
    op.create_index('ix_approvals_biz_id', 'approvals', ['biz_id'])
    op.create_index('ix_approvals_project_id', 'approvals', ['project_id'])
    op.create_index('ix_approvals_status_biz', 'approvals', ['status', 'biz_type'])

    # 回填：旧单默认为告警修复；plan_id → biz_id；按告警所在集群回填 project_id（多项目取最小 id）
    op.execute("UPDATE approvals SET biz_type='alert_repair' WHERE biz_type IS NULL OR biz_type=''")
    op.execute("UPDATE approvals SET biz_id=plan_id WHERE biz_id IS NULL AND plan_id IS NOT NULL")
    op.execute(
        """
        UPDATE approvals a
        JOIN alerts al ON a.alert_id = al.id
        JOIN (
            SELECT cluster_id, MIN(project_id) AS project_id
            FROM project_cluster_ns
            GROUP BY cluster_id
        ) pcn ON pcn.cluster_id = al.cluster_id
        SET a.project_id = pcn.project_id
        WHERE a.project_id IS NULL
        """
    )


def downgrade() -> None:
    op.drop_index('ix_approvals_status_biz', table_name='approvals')
    op.drop_index('ix_approvals_project_id', table_name='approvals')
    op.drop_index('ix_approvals_biz_id', table_name='approvals')
    op.drop_index('ix_approvals_biz_type', table_name='approvals')
    op.drop_column('approvals', 'executed_at')
    op.drop_column('approvals', 'result')
    op.drop_column('approvals', 'requested_by')
    op.drop_column('approvals', 'risk')
    op.drop_column('approvals', 'action')
    op.drop_column('approvals', 'target_json')
    op.drop_column('approvals', 'project_id')
    op.drop_column('approvals', 'biz_id')
    op.drop_column('approvals', 'biz_type')
