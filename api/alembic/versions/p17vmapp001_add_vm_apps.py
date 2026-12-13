"""vm apps (R41 vm-app)

Revision ID: p17vmapp001
Revises: p16dbsync001
Create Date: 2026-12-13
"""
from alembic import op
import sqlalchemy as sa

revision = "p17vmapp001"
down_revision = "p16dbsync001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "vm_apps",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True, nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("host_id", sa.Integer(), nullable=False),
        sa.Column("service_unit", sa.String(length=100), server_default="", nullable=True),
        sa.Column("deploy_dir", sa.String(length=300), server_default="", nullable=True),
        sa.Column("log_paths", sa.Text(), nullable=True),
        sa.Column("ports", sa.Text(), nullable=True),
        sa.Column("description", sa.String(length=300), server_default="", nullable=True),
        sa.Column("enabled", sa.Boolean(), server_default=sa.text("1"), nullable=True),
        sa.Column("created_by", sa.Integer(), server_default="0", nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=True),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=True),
    )
    op.create_index("ix_vm_apps_host_id", "vm_apps", ["host_id"])
    op.create_index("ix_vm_apps_name", "vm_apps", ["name"])


def downgrade() -> None:
    op.drop_table("vm_apps")
