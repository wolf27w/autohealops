# -*- coding: utf-8 -*-
"""P5：agent_steps 增加调用树/参数/返回/Token 字段

Revision ID: p8p5a1b2c3d4
Revises: p7p3c1d2e3f4
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p8p5a1b2c3d4'
down_revision: Union[str, None] = 'p7p3c1d2e3f4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('agent_steps', sa.Column('parent_step_id', sa.BigInteger(), nullable=True))
    op.add_column('agent_steps', sa.Column('params_json', sa.Text(), nullable=True))
    op.add_column('agent_steps', sa.Column('result_json', sa.Text(), nullable=True))
    op.add_column('agent_steps', sa.Column('tokens', sa.Integer(), nullable=False, server_default='0'))
    op.create_index('ix_agent_steps_parent_step_id', 'agent_steps', ['parent_step_id'])


def downgrade() -> None:
    op.drop_index('ix_agent_steps_parent_step_id', table_name='agent_steps')
    op.drop_column('agent_steps', 'tokens')
    op.drop_column('agent_steps', 'result_json')
    op.drop_column('agent_steps', 'params_json')
    op.drop_column('agent_steps', 'parent_step_id')
