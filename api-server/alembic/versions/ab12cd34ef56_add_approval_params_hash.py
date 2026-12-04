# -*- coding: utf-8 -*-
"""审批单绑定参数哈希（EXE-23）：approvals 加 params_hash

Revision ID: ab12cd34ef56
Revises: f6e5d4c3b2a1
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'ab12cd34ef56'
down_revision: Union[str, None] = 'f6e5d4c3b2a1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('approvals', sa.Column('params_hash', sa.String(length=64), nullable=False, server_default=''))


def downgrade() -> None:
    op.drop_column('approvals', 'params_hash')
