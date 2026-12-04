"""Guest share comment exports retain the visibility rules of share comments."""
import uuid
from datetime import datetime, timezone

import pytest
from unittest.mock import MagicMock, patch

from fastapi import HTTPException


def _asset():
    asset = MagicMock()
    asset.id = uuid.uuid4()
    asset.name = "Client Cut.mp4"
    asset.asset_type = "video"
    return asset


def _version(asset_id):
    version = MagicMock()
    version.id = uuid.uuid4()
    version.asset_id = asset_id
    version.version_number = 3
    version.processing_status = "ready"
    version.deleted_at = None
    return version


def _comment(asset_id, version_id, *, body="Visible note", resolved=False):
    comment = MagicMock()
    comment.id = uuid.uuid4()
    comment.asset_id = asset_id
    comment.version_id = version_id
    comment.parent_id = None
    comment.author_id = None
    comment.guest_author_id = None
    comment.body = body
    comment.timecode_start = 1.2
    comment.timecode_end = None
    comment.resolved = resolved
    comment.created_at = datetime(2026, 12, 4, tzinfo=timezone.utc)
    return comment


@patch("apps.api.routers.comments._fetch_comment_tree_data")
@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_share_export_csv_includes_only_public_visible_comments(
    validate_session, get_asset, validate_asset, resolve_version, fetch_tree,
    client, mock_db,
):
    asset = _asset()
    version = _version(asset.id)
    visible = _comment(asset.id, version.id)
    resolved = _comment(asset.id, version.id, body="Resolved note", resolved=True)
    link = MagicMock(asset_id=asset.id, folder_id=None, show_versions=False)
    validate_session.return_value = link
    get_asset.return_value = asset
    resolve_version.return_value = version
    fetch_tree.return_value = {"comments_by_parent": {}}
    mock_db.first.return_value = None  # no media metadata needed for CSV
    mock_db.all.return_value = [visible, resolved]

    response = client.get("/share/token/comments/export?include_resolved=false")

    assert response.status_code == 200
    assert response.headers["content-disposition"].startswith(
        'attachment; filename="Client Cut.mp4_v3_comments.csv";'
    )
    assert "Visible note" in response.text
    assert "Resolved note" not in response.text
    assert "author_email" in response.text
    validate_session.assert_called_once()
    assert validate_session.call_args.kwargs["share_session"] is None
    validate_asset.assert_called_once_with(mock_db, link, asset)
    resolve_version.assert_called_once_with(mock_db, link, asset, None)
    fetch_tree.assert_called_once_with(
        mock_db, [visible, resolved], asset_id=asset.id,
        version_id=version.id, public_only=True,
    )


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_share_export_for_folder_requires_asset_id(validate_session, client):
    validate_session.return_value = MagicMock(asset_id=None, folder_id=uuid.uuid4())

    response = client.get("/share/token/comments/export")

    assert response.status_code == 400
    assert response.json()["detail"] == "asset_id is required for folder shares"


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_share_export_propagates_password_and_share_session_failures(validate_session, client):
    validate_session.side_effect = HTTPException(status_code=403, detail="Password required")

    response = client.get("/share/token/comments/export?share_session=bad-session")

    assert response.status_code == 403
    assert response.json()["detail"] == "Password required"
    assert validate_session.call_args.kwargs["share_session"] == "bad-session"


def test_share_export_rejects_unknown_format(client):
    response = client.get("/share/token/comments/export?format=unknown")
    assert response.status_code == 422


@pytest.mark.parametrize(
    ("export_format", "extension"),
    [("edl", "edl"), ("fcpxml", "fcpxml"), ("premiere_xml", "xml")],
)
@patch("apps.api.routers.comments._fetch_comment_tree_data")
@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_share_export_supports_nle_formats(
    validate_session, get_asset, validate_asset, resolve_version, fetch_tree,
    client, mock_db, export_format, extension,
):
    asset = _asset()
    version = _version(asset.id)
    visible = _comment(asset.id, version.id)
    validate_session.return_value = MagicMock(asset_id=asset.id, folder_id=None)
    get_asset.return_value = asset
    resolve_version.return_value = version
    fetch_tree.return_value = {"comments_by_parent": {}}
    mock_db.first.return_value = None
    mock_db.all.return_value = [visible]

    response = client.get(
        f"/share/token/comments/export?format={export_format}&fps=25"
    )

    assert response.status_code == 200
    assert response.headers["content-disposition"].endswith(f".{extension}")
    assert "Visible note" in response.text
