import uuid
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

from apps.api.models.share import SharePermission


def _share_link(asset_id=None):
    link = MagicMock()
    link.asset_id = asset_id
    link.folder_id = None if asset_id else uuid.uuid4()
    link.show_versions = False
    link.permission = SharePermission.view
    return link


def _asset(asset_id):
    asset = MagicMock()
    asset.id = asset_id
    asset.name = "Client Cut.mp4"
    asset.asset_type = "video"
    return asset


@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_share_comment_export_defaults_to_csv_and_checks_share_scope(
    validate_link, get_asset, validate_asset, resolve_version, client, mock_db,
):
    asset_id = uuid.uuid4()
    version = MagicMock(id=uuid.uuid4(), version_number=3)
    validate_link.return_value = _share_link(asset_id)
    get_asset.return_value = _asset(asset_id)
    resolve_version.return_value = version
    mock_db.all.return_value = []

    response = client.get("/share/token/comments/export?share_session=session")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    assert response.headers["content-disposition"].startswith(
        'attachment; filename="Client Cut.mp4_v3_comments.csv"; filename*='
    )
    validate_link.assert_called_once_with(
        mock_db, "token", share_session="session", current_user=None,
    )
    validate_asset.assert_called_once_with(mock_db, validate_link.return_value, get_asset.return_value)
    resolve_version.assert_called_once_with(mock_db, validate_link.return_value, get_asset.return_value, None)


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_share_comment_export_requires_asset_for_folder_share(validate_link, client):
    validate_link.return_value = _share_link()
    response = client.get("/share/token/comments/export")
    assert response.status_code == 400


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_share_comment_export_preserves_password_session_failures(validate_link, client):
    validate_link.side_effect = HTTPException(status_code=403, detail="Password required")
    response = client.get("/share/token/comments/export")
    assert response.status_code == 403
    assert response.json()["detail"] == "Password required"


def test_share_comment_export_rejects_unknown_format(client):
    response = client.get("/share/token/comments/export?format=pdf")
    assert response.status_code == 422
