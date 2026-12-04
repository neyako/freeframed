"""Share-link comment export stays inside the public, visible share scope."""
import uuid
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from fastapi import HTTPException
from apps.api.models.share import SharePermission
from apps.api.models.asset import AssetType


def _asset(asset_id):
    asset = MagicMock()
    asset.id = asset_id
    asset.name = "Shared cut.mp4"
    asset.asset_type = AssetType.video
    return asset


def _version(asset_id, version_id):
    version = MagicMock(id=version_id, asset_id=asset_id, version_number=3)
    return version


def _comment(asset_id, version_id):
    return MagicMock(
        id=uuid.uuid4(), asset_id=asset_id, version_id=version_id,
        parent_id=None, deleted_at=None, visibility="public", author_id=None,
        guest_author_id=None, body="Visible note", timecode_start=1.0,
        timecode_end=None, resolved=False,
        created_at=datetime(2026, 12, 4, tzinfo=timezone.utc),
    )


@patch("apps.api.routers.comments._fetch_comment_tree_data")
@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_share_csv_export_filters_private_comments_and_sets_download_name(
    validate_session, get_asset, validate_scope, resolve_version, fetch_tree, client, mock_db,
):
    asset_id, version_id = uuid.uuid4(), uuid.uuid4()
    link = MagicMock(asset_id=asset_id, permission=SharePermission.view)
    validate_session.return_value = link
    get_asset.return_value = _asset(asset_id)
    resolve_version.return_value = _version(asset_id, version_id)
    fetch_tree.return_value = {"comments_by_parent": {}}
    mock_db.first.return_value = None  # no media metadata
    mock_db.order_by.return_value = mock_db
    mock_db.all.return_value = [_comment(asset_id, version_id)]

    response = client.get(f"/share/token/comments/export?version_id={version_id}")

    assert response.status_code == 200
    assert response.headers["content-disposition"].startswith(
        'attachment; filename="Shared cut.mp4_v3_comments.csv";'
    )
    assert "Visible note" in response.text
    assert "author_email" in response.text
    validate_scope.assert_called_once_with(mock_db, link, get_asset.return_value)
    validate_session.assert_called_once()


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_share_export_requires_password_session(mock_validate, client):
    mock_validate.side_effect = HTTPException(status_code=403, detail="Password required")
    response = client.get("/share/token/comments/export")
    assert response.status_code == 403


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_folder_share_requires_asset_id(mock_validate, client):
    mock_validate.return_value = MagicMock(asset_id=None)
    response = client.get("/share/token/comments/export")
    assert response.status_code == 400
