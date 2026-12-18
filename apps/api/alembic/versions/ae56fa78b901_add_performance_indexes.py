"""add performance indexes for hot queries

Revision ID: ae56fa78b901
Revises: ad45ef67a890
Create Date: 2026-12-19 04:00:00.000000
"""

from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa


revision: str = "ae56fa78b901"
down_revision: Union[str, None] = "ad45ef67a890"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_index("ix_annotations_comment_id", "annotations", ["comment_id"], if_not_exists=True)
    op.create_index("ix_comment_attachments_comment_id", "comment_attachments", ["comment_id"], if_not_exists=True)
    op.create_index("ix_share_links_asset_id", "share_links", ["asset_id"], if_not_exists=True)
    op.create_index("ix_media_files_s3_key_raw", "media_files", ["s3_key_raw"], if_not_exists=True)

    op.create_index(
        "ix_assets_project_created_active",
        "assets",
        ["project_id", sa.text("created_at DESC")],
        postgresql_where=sa.text("deleted_at IS NULL"),
        if_not_exists=True,
    )
    op.create_index(
        "ix_assets_folder_created_active",
        "assets",
        ["folder_id", sa.text("created_at DESC"), sa.text("id DESC")],
        postgresql_where=sa.text("deleted_at IS NULL"),
        if_not_exists=True,
    )
    op.create_index(
        "ix_assets_created_active",
        "assets",
        [sa.text("created_at DESC")],
        postgresql_where=sa.text("deleted_at IS NULL"),
        if_not_exists=True,
    )
    op.create_index(
        "ix_comments_version_created_active",
        "comments",
        ["version_id", "created_at"],
        postgresql_where=sa.text("deleted_at IS NULL"),
        if_not_exists=True,
    )
    op.create_index(
        "ix_comments_version_open_top_level",
        "comments",
        ["version_id"],
        postgresql_where=sa.text("parent_id IS NULL AND resolved IS FALSE AND deleted_at IS NULL"),
        if_not_exists=True,
    )
    op.create_index(
        "ix_approvals_version_approved_active",
        "approvals",
        ["version_id"],
        postgresql_where=sa.text("status = 'approved' AND deleted_at IS NULL"),
        if_not_exists=True,
    )


def downgrade() -> None:
    op.drop_index("ix_approvals_version_approved_active", table_name="approvals", if_exists=True)
    op.drop_index("ix_comments_version_open_top_level", table_name="comments", if_exists=True)
    op.drop_index("ix_comments_version_created_active", table_name="comments", if_exists=True)
    op.drop_index("ix_assets_created_active", table_name="assets", if_exists=True)
    op.drop_index("ix_assets_folder_created_active", table_name="assets", if_exists=True)
    op.drop_index("ix_assets_project_created_active", table_name="assets", if_exists=True)
    op.drop_index("ix_media_files_s3_key_raw", table_name="media_files", if_exists=True)
    op.drop_index("ix_share_links_asset_id", table_name="share_links", if_exists=True)
    op.drop_index("ix_comment_attachments_comment_id", table_name="comment_attachments", if_exists=True)
    op.drop_index("ix_annotations_comment_id", table_name="annotations", if_exists=True)
