# -*- coding: utf-8 -*-
"""接入令牌生效期（2026-12-02）：clusters 加 agent_token_expires_at / agent_onboard_at

Revision ID: f6e5d4c3b2a1
Revises: r81a1b2c3d4e5
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'f6e5d4c3b2a1'
down_revision: Union[str, None] = 'r81a1b2c3d4e5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('clusters', sa.Column('agent_token_expires_at', sa.DateTime(), nullable=True))
    op.add_column('clusters', sa.Column('agent_onboard_at', sa.DateTime(), nullable=True))


def downgrade() -> None:
    op.drop_column('clusters', 'agent_onboard_at')
    op.drop_column('clusters', 'agent_token_expires_at')
