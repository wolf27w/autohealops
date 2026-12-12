# -*- coding: utf-8 -*-
"""Jenkins 实例支持经 agent 代理

Revision ID: p14jenkinsagent001
Revises: p13dbticket001
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p14jenkinsagent001'
down_revision: Union[str, None] = 'p13dbticket001'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if 'jenkins_instances' not in set(inspector.get_table_names()):
        return
    cols = {c['name'] for c in inspector.get_columns('jenkins_instances')}
    if 'mode' not in cols:
        op.add_column('jenkins_instances', sa.Column('mode', sa.String(length=10), nullable=False,
                                                     server_default='direct'))
    if 'cluster_id' not in cols:
        op.add_column('jenkins_instances', sa.Column('cluster_id', sa.Integer(), nullable=True))
        op.create_index('ix_jenkins_instances_cluster_id', 'jenkins_instances', ['cluster_id'])


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if 'jenkins_instances' not in set(inspector.get_table_names()):
        return
    cols = {c['name'] for c in inspector.get_columns('jenkins_instances')}
    if 'cluster_id' in cols:
        op.drop_index('ix_jenkins_instances_cluster_id', table_name='jenkins_instances')
        op.drop_column('jenkins_instances', 'cluster_id')
    if 'mode' in cols:
        op.drop_column('jenkins_instances', 'mode')
