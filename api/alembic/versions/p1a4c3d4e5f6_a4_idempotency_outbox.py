# -*- coding: utf-8 -*-
"""A4-3 一致性：idempotency_keys + outbox_events

Revision ID: p1a4c3d4e5f6
Revises: p1a2b2c3d4e5

说明：A4-1「告警活动键」不新建 active_alert_keys —— 平台已有
alerts.dedup_key（STORED 生成列，活跃时非空 + ux_alerts_dedup_key 唯一索引），
机制等价且已在线验证。详见 docs/PHASE1-IMPLEMENTATION-SPEC.md 实现偏差记录。
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'p1a4c3d4e5f6'
down_revision: Union[str, None] = 'p1a2b2c3d4e5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'idempotency_keys',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('scope', sa.String(length=64), nullable=False),
        sa.Column('idem_key', sa.String(length=128), nullable=False),
        sa.Column('status', sa.String(length=16), nullable=False, server_default='pending'),
        sa.Column('response_json', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.Column('expires_at', sa.DateTime(), nullable=True),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('scope', 'idem_key', name='uq_idem'),
        mysql_engine='InnoDB',
        mysql_charset='utf8mb4',
    )
    op.create_index('ix_idempotency_keys_expires_at', 'idempotency_keys', ['expires_at'])

    op.create_table(
        'outbox_events',
        sa.Column('id', sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column('topic', sa.String(length=64), nullable=False),
        sa.Column('payload', sa.Text(), nullable=False),
        sa.Column('status', sa.String(length=16), nullable=False, server_default='pending'),
        sa.Column('retries', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('next_retry_at', sa.DateTime(), nullable=True),
        sa.Column('last_error', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.text('CURRENT_TIMESTAMP'), nullable=True),
        sa.PrimaryKeyConstraint('id'),
        mysql_engine='InnoDB',
        mysql_charset='utf8mb4',
    )
    op.create_index('ix_outbox_status_retry', 'outbox_events', ['status', 'next_retry_at'])


def downgrade() -> None:
    op.drop_index('ix_outbox_status_retry', table_name='outbox_events')
    op.drop_table('outbox_events')
    op.drop_index('ix_idempotency_keys_expires_at', table_name='idempotency_keys')
    op.drop_table('idempotency_keys')
