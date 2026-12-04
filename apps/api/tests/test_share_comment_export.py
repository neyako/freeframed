import uuid
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch
from fastapi import HTTPException
from apps.api.models.share import SharePermission


def _link(asset_id=None, folder_id=None):
    link = MagicMock()
    link.asset_id, link.folder_id = asset_id, folder_id
    link.permission = SharePermission.view
    return link


def _asset(asset_id):
    asset = MagicMock()
    asset.id, asset.name = asset_id, "Client Cut.mp4"
    return asset


def _version(version_id):
    version = MagicMock()
    version.id, version.version_number = version_id, 3
    return version


@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_guest_csv_export_uses_share_validation_and_safe_comment_scope(
    validate_session, get_asset, validate_scope, resolve_version, client, mock_db,
):
    asset_id, version_id = uuid.uuid4(), uuid.uuid4()
    link, asset, version = _link(asset_id), _asset(asset_id), _version(version_id)
    validate_session.return_value = link
    get_asset.return_value = asset
    resolve_version.return_value = version
    comment = MagicMock()
    comment.id = uuid.uuid4()
    comment.asset_id = asset_id
    comment.version_id = version_id
    comment.parent_id = None
    comment.author_id = uuid.uuid4()
    comment.guest_author_id = None
    comment.body = "Visible note"
    comment.timecode_start, comment.timecode_end = None, None
    comment.resolved = False
    comment.created_at = datetime(2026, 12, 1, tzinfo=timezone.utc)
    author = MagicMock()
    author.id = comment.author_id
    author.name = ""
    author.email = "private@example.com"
    mock_db.all.side_effect = [[comment], [author]]

    response = client.get(
        f"/share/token/comments/export?version_id={version_id}&share_session=ok"
    )

    assert response.status_code == 200
    assert response.headers["content-disposition"] == (
        'attachment; filename="Client Cut.mp4_v3_comments.csv"; '
        "filename*=UTF-8''Client%20Cut.mp4_v3_comments.csv"
    )
    assert "Visible note" in response.text
    assert "Unknown" in response.text
    assert "private@example.com" not in response.text
    validate_session.assert_called_once_with(mock_db, "token", share_session="ok", current_user=None)
    validate_scope.assert_called_once_with(mock_db, link, asset)
    resolve_version.assert_called_once_with(mock_db, link, asset, version_id)


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_folder_export_requires_asset_id(validate_session, client):
    validate_session.return_value = _link(folder_id=uuid.uuid4())
    response = client.get("/share/token/comments/export")
    assert response.status_code == 400
    assert response.json()["detail"] == "asset_id is required for folder shares"


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_guest_export_requires_password_session(validate_session, client):
    validate_session.side_effect = HTTPException(status_code=403, detail="Password required")
    response = client.get("/share/token/comments/export")
    assert response.status_code == 403


@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_guest_export_rejects_asset_outside_share(validate_session, get_asset, validate_scope, client):
    asset_id = uuid.uuid4()
    link = _link(folder_id=uuid.uuid4())
    validate_session.return_value = link
    get_asset.return_value = _asset(asset_id)
    validate_scope.side_effect = HTTPException(status_code=403, detail="Asset is not in share")
    response = client.get(f"/share/token/comments/export?asset_id={asset_id}")
    assert response.status_code == 403
