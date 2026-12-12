# -*- coding: utf-8 -*-
"""Jenkins 实例增加 agent_key（agent 侧配置名，token 不上平台）

Revision ID: p15jenkinskey001
Revises: p14jenkinsagent001
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p15jenkinskey001'
down_revision: Union[str, None] = 'p14jenkinsagent001'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if 'jenkins_instances' not in set(inspector.get_table_names()):
        return
    cols = {c['name'] for c in inspector.get_columns('jenkins_instances')}
    if 'agent_key' not in cols:
        op.add_column('jenkins_instances', sa.Column('agent_key', sa.String(length=100), nullable=False,
                                                     server_default=''))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if 'jenkins_instances' not in set(inspector.get_table_names()):
        return
    cols = {c['name'] for c in inspector.get_columns('jenkins_instances')}
    if 'agent_key' in cols:
        op.drop_column('jenkins_instances', 'agent_key')
