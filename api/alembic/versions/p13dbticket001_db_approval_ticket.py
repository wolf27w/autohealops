# -*- coding: utf-8 -*-
"""数据库审核单关联平台工单

Revision ID: p13dbticket001
Revises: p12quota001
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p13dbticket001'
down_revision: Union[str, None] = 'p12quota001'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())
    if 'db_approval_requests' in tables:
        cols = {c['name'] for c in inspector.get_columns('db_approval_requests')}
        if 'ticket_id' not in cols:
            op.add_column('db_approval_requests', sa.Column('ticket_id', sa.Integer(), nullable=True))
            op.create_index('ix_db_approval_requests_ticket_id', 'db_approval_requests', ['ticket_id'])


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())
    if 'db_approval_requests' in tables:
        cols = {c['name'] for c in inspector.get_columns('db_approval_requests')}
        if 'ticket_id' in cols:
            op.drop_index('ix_db_approval_requests_ticket_id', table_name='db_approval_requests')
            op.drop_column('db_approval_requests', 'ticket_id')
