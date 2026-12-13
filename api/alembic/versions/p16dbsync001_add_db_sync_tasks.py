"""db sync tasks (R17)

Revision ID: p16dbsync001
Revises: p15jenkinskey001
Create Date: 2026-12-13
"""
from alembic import op
import sqlalchemy as sa

revision = "p16dbsync001"
down_revision = "p15jenkinskey001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "db_sync_tasks",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True, nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("source_conn_id", sa.Integer(), nullable=False),
        sa.Column("target_conn_id", sa.Integer(), nullable=False),
        sa.Column("tables", sa.Text(), nullable=True),
        sa.Column("status", sa.String(length=16), server_default="idle", nullable=True),
        sa.Column("last_run_at", sa.DateTime(), nullable=True),
        sa.Column("last_result", sa.Text(), nullable=True),
        sa.Column("created_by", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=True),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=True),
    )
    op.create_index("ix_db_sync_tasks_source_conn_id", "db_sync_tasks", ["source_conn_id"])
    op.create_index("ix_db_sync_tasks_target_conn_id", "db_sync_tasks", ["target_conn_id"])
    op.create_index("ix_db_sync_tasks_status", "db_sync_tasks", ["status"])


def downgrade() -> None:
    op.drop_table("db_sync_tasks")
