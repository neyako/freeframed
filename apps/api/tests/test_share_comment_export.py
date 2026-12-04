"""Guest comment export is constrained by the share link's visible scope."""
import uuid
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

from apps.api.models.asset import AssetType, ProcessingStatus
from apps.api.models.share import SharePermission


def _asset(asset_id=None):
    asset = MagicMock()
    asset.id = asset_id or uuid.uuid4()
    asset.name = "Client Cut.mp4"
    asset.asset_type = AssetType.video
    return asset


def _version(asset_id, number=3):
    version = MagicMock()
    version.id = uuid.uuid4()
    version.asset_id = asset_id
    version.version_number = number
    version.processing_status = ProcessingStatus.ready
    version.deleted_at = None
    return version


def _comment(version_id, *, visibility="public", resolved=False):
    comment = MagicMock()
    comment.id = uuid.uuid4()
    comment.version_id = version_id
    comment.asset_id = None
    comment.parent_id = None
    comment.author_id = None
    comment.guest_author_id = None
    comment.body = "Fix the logo"
    comment.timecode_start = 2.0
    comment.timecode_end = None
    comment.visibility = visibility
    comment.resolved = resolved
    comment.created_at = datetime(2026, 12, 4, tzinfo=timezone.utc)
    return comment


@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_export_csv_uses_password_session_and_only_public_comments(
    validate_link, get_asset, resolve_version, validate_asset, client, mock_db,
):
    aid = uuid.uuid4()
    asset, version = _asset(aid), _version(aid)
    link = MagicMock(asset_id=aid, show_versions=False)
    validate_link.return_value = link
    get_asset.return_value = asset
    resolve_version.return_value = version
    public = _comment(version.id)
    mock_db.join.return_value = mock_db
    mock_db.first.return_value = None  # Media lookup is optional for CSV.
    mock_db.all.side_effect = [[public], [version]]

    response = client.get(
        f"/share/token/comments/export?asset_id={aid}&format=csv&include_resolved=false&share_session=secret"
    )

    assert response.status_code == 200
    assert response.headers["content-disposition"].startswith("attachment;")
    assert "Fix the logo" in response.text
    assert "private" not in response.text
    filters = [call.args for call in mock_db.filter.call_args_list]
    assert any(any(getattr(arg, "right", None) is not None for arg in args) for args in filters)
    validate_link.assert_called_once()
    assert validate_link.call_args.kwargs["share_session"] == "secret"
    validate_asset.assert_called_once_with(mock_db, link, asset)
    resolve_version.assert_called_once_with(mock_db, link, asset, None)


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_export_requires_asset_for_folder_share(validate_link, client):
    validate_link.return_value = MagicMock(asset_id=None)
    response = client.get("/share/token/comments/export")
    assert response.status_code == 400


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_export_propagates_password_session_failure(validate_link, client):
    validate_link.side_effect = HTTPException(status_code=403, detail="Password required")
    response = client.get("/share/token/comments/export?asset_id=" + str(uuid.uuid4()))
    assert response.status_code == 403


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_export_rejects_unknown_format(validate_link, client):
    validate_link.return_value = MagicMock()
    response = client.get("/share/token/comments/export?format=unknown")
    assert response.status_code == 422
