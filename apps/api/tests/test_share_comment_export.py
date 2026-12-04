"""Share-link comment exports must enforce the same guest scope as review APIs."""
import uuid
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

from apps.api.models.comment import Comment
from apps.api.models.share import SharePermission
from apps.api.services.comment_export import CSV_COLUMNS


def _link(*, asset_id=None, allow_download=True, show_watermark=False, show_versions=True):
    link = MagicMock()
    link.id = uuid.uuid4()
    link.asset_id = asset_id
    link.folder_id = None if asset_id else uuid.uuid4()
    link.allow_download = allow_download
    link.show_watermark = show_watermark
    link.show_versions = show_versions
    link.permission = SharePermission.comment
    return link


def _asset(asset_id):
    asset = MagicMock()
    asset.id = asset_id
    asset.name = "Client Cut.mp4"
    asset.asset_type = "video"
    return asset


def _version(asset_id, *, n=3):
    version = MagicMock()
    version.id = uuid.uuid4()
    version.asset_id = asset_id
    version.version_number = n
    return version


def _comment(asset_id, version_id, *, visibility="public", body="Looks good"):
    comment = MagicMock()
    comment.id = uuid.uuid4()
    comment.asset_id = asset_id
    comment.version_id = version_id
    comment.parent_id = None
    comment.author_id = None
    comment.guest_author_id = None
    comment.body = body
    comment.timecode_start = None
    comment.timecode_end = None
    comment.resolved = False
    comment.visibility = visibility
    comment.created_at = datetime(2026, 12, 1, tzinfo=timezone.utc)
    return comment


@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_share_export_defaults_to_csv_and_uses_export_filename(
    validate_session, get_asset, resolve_version, validate_asset, client, mock_db,
):
    asset_id = uuid.uuid4()
    link = _link(asset_id=asset_id)
    asset = _asset(asset_id)
    version = _version(asset_id)
    validate_session.return_value = link
    get_asset.return_value = asset
    resolve_version.return_value = version
    comment = _comment(asset_id, version.id)
    comment.author_id = uuid.uuid4()
    private_comment = _comment(asset_id, version.id, visibility="internal", body="Private note")
    mock_author = MagicMock(name="Visible Author")
    mock_author.id = comment.author_id
    mock_author.name = "Visible Author"
    mock_author.email = "private@example.com"
    mock_db.all.side_effect = [[comment, private_comment], [mock_author]]
    mock_db.first.return_value = None  # no media file; CSV does not require FPS

    response = client.get("/share/review-token/comments/export")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    assert response.headers["content-disposition"] == (
        'attachment; filename="Client Cut.mp4_v3_comments.csv"; '
        "filename*=UTF-8''Client%20Cut.mp4_v3_comments.csv"
    )
    assert response.text.lstrip("\ufeff").startswith(",".join(CSV_COLUMNS))
    assert "Looks good" in response.text
    assert "Visible Author" in response.text
    assert "private@example.com" not in response.text
    validate_session.assert_called_once_with(
        mock_db, "review-token", share_session=None, current_user=None,
    )
    resolve_version.assert_called_once_with(mock_db, link, asset, None)
    validate_asset.assert_called_once_with(mock_db, link, asset)
    assert "Private note" not in response.text


@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_folder_share_export_requires_asset_id(
    validate_session, get_asset, resolve_version, validate_asset, client,
):
    validate_session.return_value = _link()

    response = client.get("/share/folder-token/comments/export")

    assert response.status_code == 422
    assert "asset_id is required" in response.json()["detail"]
    get_asset.assert_not_called()
    resolve_version.assert_not_called()
    validate_asset.assert_not_called()


@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_folder_share_export_validates_asset_and_visible_version(
    validate_session, get_asset, resolve_version, validate_asset, client, mock_db,
):
    asset_id, version_id = uuid.uuid4(), uuid.uuid4()
    link = _link()
    asset = _asset(asset_id)
    version = _version(asset_id)
    validate_session.return_value = link
    get_asset.return_value = asset
    resolve_version.return_value = version
    mock_db.all.return_value = []

    response = client.get(
        f"/share/folder-token/comments/export?asset_id={asset_id}"
        f"&version_id={version_id}&format=csv&share_session=session-123",
    )

    assert response.status_code == 200
    get_asset.assert_called_once_with(mock_db, asset_id)
    validate_asset.assert_called_once_with(mock_db, link, asset)
    resolve_version.assert_called_once_with(mock_db, link, asset, version_id)
    validate_session.assert_called_once_with(
        mock_db, "folder-token", share_session="session-123", current_user=None,
    )


@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_export_requires_download_permission_and_disallows_watermarked_links(
    validate_session, get_asset, validate_asset, client,
):
    for link in (_link(allow_download=False), _link(show_watermark=True)):
        validate_session.return_value = link
        response = client.get("/share/review-token/comments/export")
        assert response.status_code == 403
    get_asset.assert_not_called()
    validate_asset.assert_not_called()


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_export_requires_password_session(mock_validate_session, client):
    mock_validate_session.side_effect = HTTPException(status_code=403, detail="Password required")

    response = client.get("/share/password-token/comments/export")

    assert response.status_code == 403


@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_export_rejects_asset_outside_folder_share(
    validate_session, get_asset, validate_asset, client,
):
    asset_id = uuid.uuid4()
    validate_session.return_value = _link()
    get_asset.return_value = _asset(asset_id)
    validate_asset.side_effect = HTTPException(status_code=403, detail="Asset is not within the shared folder")

    response = client.get(f"/share/folder-token/comments/export?asset_id={asset_id}")

    assert response.status_code == 403


def test_export_rejects_unsupported_format(client):
    response = client.get("/share/review-token/comments/export?format=avid")

    assert response.status_code == 422


@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_export_only_queries_public_comments_for_resolved_visible_version(
    validate_session, get_asset, resolve_version, validate_asset, client, mock_db,
):
    asset_id = uuid.uuid4()
    link = _link(asset_id=asset_id, show_versions=False)
    asset = _asset(asset_id)
    version = _version(asset_id)
    validate_session.return_value = link
    get_asset.return_value = asset
    resolve_version.return_value = version
    mock_db.all.return_value = []

    requested_version_id = uuid.uuid4()
    response = client.get(
        f"/share/review-token/comments/export?version_id={requested_version_id}&include_resolved=false",
    )

    assert response.status_code == 200
    resolve_version.assert_called_once_with(mock_db, link, asset, requested_version_id)
    assert validate_asset.call_count == 1
