# -*- coding: utf-8 -*-
"""日志源支持 agent 代查：source + cluster_id

Revision ID: p9es1a2b3c4d
Revises: p8p5a1b2c3d4
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p9es1a2b3c4d'
down_revision: Union[str, None] = 'p8p5a1b2c3d4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('log_sources', sa.Column('source', sa.String(length=10), nullable=False, server_default='direct'))
    op.add_column('log_sources', sa.Column('cluster_id', sa.Integer(), nullable=True))
    op.create_index('ix_log_sources_cluster_id', 'log_sources', ['cluster_id'])


def downgrade() -> None:
    op.drop_index('ix_log_sources_cluster_id', table_name='log_sources')
    op.drop_column('log_sources', 'cluster_id')
    op.drop_column('log_sources', 'source')
