"""Guest share comment export authorization and serialization."""
import uuid
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from apps.api.models.asset import AssetType


def _asset():
    asset = MagicMock()
    asset.id = uuid.uuid4()
    asset.name = "Client Cut.mp4"
    asset.asset_type = AssetType.video
    return asset


def _version():
    version = MagicMock()
    version.id = uuid.uuid4()
    version.version_number = 3
    return version


def _comment(body="Visible note", *, resolved=False, visibility="public"):
    comment = MagicMock()
    comment.id = uuid.uuid4()
    comment.parent_id = None
    comment.author_id = None
    comment.guest_author_id = None
    comment.body = body
    comment.timecode_start = 1.0
    comment.timecode_end = None
    comment.resolved = resolved
    comment.visibility = visibility
    comment.created_at = datetime(2026, 12, 4, tzinfo=timezone.utc)
    return comment


@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_share_csv_export_uses_share_scope_and_filename(
    validate_link, get_asset, validate_asset, resolve_version, client, mock_db,
):
    asset, version = _asset(), _version()
    link = MagicMock(asset_id=asset.id, show_versions=False)
    validate_link.return_value = link
    get_asset.return_value = asset
    resolve_version.return_value = version
    mock_db.first.return_value = None
    mock_db.order_by.return_value = mock_db
    mock_db.all.return_value = [_comment()]

    response = client.get("/share/secret-token/comments/export")

    assert response.status_code == 200
    assert response.headers["content-disposition"] == (
        'attachment; filename="Client Cut.mp4_v3_comments.csv"; '
        "filename*=UTF-8''Client%20Cut.mp4_v3_comments.csv"
    )
    assert "Visible note" in response.text
    validate_link.assert_called_once()
    validate_asset.assert_called_once_with(mock_db, link, asset)
    resolve_version.assert_called_once_with(mock_db, link, asset, None)


@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_folder_export_requires_member_asset_and_carries_password_session(
    validate_link, get_asset, validate_asset, resolve_version, client, mock_db,
):
    link = MagicMock(asset_id=None, show_versions=True)
    validate_link.return_value = link
    asset, version = _asset(), _version()
    get_asset.return_value = asset
    resolve_version.return_value = version
    mock_db.first.return_value = None
    mock_db.order_by.return_value = mock_db
    mock_db.all.return_value = []

    response = client.get(
        f"/share/secret-token/comments/export?asset_id={asset.id}&share_session=verified"
        f"&version_id={version.id}&include_resolved=false",
    )

    assert response.status_code == 200
    validate_link.assert_called_once()
    assert validate_link.call_args.kwargs["share_session"] == "verified"
    validate_asset.assert_called_once_with(mock_db, link, asset)
    resolve_version.assert_called_once_with(mock_db, link, asset, version.id)


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_folder_export_requires_asset_id(validate_link, client):
    validate_link.return_value = MagicMock(asset_id=None)

    response = client.get("/share/secret-token/comments/export")

    assert response.status_code == 400
    assert "asset_id is required" in response.json()["detail"]


def test_share_export_rejects_unknown_format(client):
    response = client.get("/share/secret-token/comments/export?format=unknown")
    assert response.status_code == 422


@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_export_omits_orphan_public_replies(
    validate_link, get_asset, validate_asset, resolve_version, client, mock_db,
):
    asset, version = _asset(), _version()
    validate_link.return_value = MagicMock(asset_id=asset.id, show_versions=True)
    get_asset.return_value = asset
    resolve_version.return_value = version
    mock_db.first.return_value = None
    root = _comment("Visible root")
    orphan = _comment("Orphan of hidden parent")
    orphan.parent_id = uuid.uuid4()
    mock_db.order_by.return_value = mock_db
    mock_db.all.return_value = [root, orphan]

    response = client.get("/share/secret-token/comments/export")

    assert response.status_code == 200
    assert "Visible root" in response.text
    assert "Orphan of hidden parent" not in response.text
