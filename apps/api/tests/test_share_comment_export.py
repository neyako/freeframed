"""Guest share comment export honors the same visibility as share comment listing."""
import uuid
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

from apps.api.models.asset import AssetType, ProcessingStatus
from apps.api.models.comment import Comment
from apps.api.models.share import SharePermission
from apps.api.routers import comments as comments_router


def _asset():
    asset = MagicMock()
    asset.id = uuid.uuid4()
    asset.name = "Client Cut.mp4"
    asset.asset_type = AssetType.video
    return asset


def _version(asset):
    version = MagicMock()
    version.id = uuid.uuid4()
    version.asset_id = asset.id
    version.version_number = 3
    version.processing_status = ProcessingStatus.ready
    return version


def _comment(version, body="Public feedback"):
    comment = MagicMock()
    comment.id = uuid.uuid4()
    comment.version_id = version.id
    comment.parent_id = None
    comment.author_id = None
    comment.guest_author_id = None
    comment.body = body
    comment.timecode_start = 1.25
    comment.timecode_end = None
    comment.resolved = False
    comment.created_at = datetime(2026, 12, 4, tzinfo=timezone.utc)
    return comment


def _db_for_export(comments):
    db = MagicMock()
    media_query = MagicMock()
    media_query.filter.return_value = media_query
    media_query.first.return_value = MagicMock(fps=25.0, duration_seconds=30.0)
    comments_query = MagicMock()
    comments_query.filter.return_value = comments_query
    comments_query.order_by.return_value = comments_query
    comments_query.all.return_value = comments
    db.query.side_effect = lambda model: media_query if model is comments_router.MediaFile else comments_query
    return db, comments_query


@patch("apps.api.routers.comments.resolve_share_version")
@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_guest_csv_export_is_scoped_and_has_download_filename(
    validate_link, get_asset, validate_asset, resolve_version, client,
):
    asset = _asset()
    version = _version(asset)
    link = MagicMock(asset_id=asset.id, folder_id=None, show_versions=False)
    comment = _comment(version)
    validate_link.return_value = link
    get_asset.return_value = asset
    resolve_version.return_value = version
    db, _ = _db_for_export([comment])
    client.app.dependency_overrides[comments_router.get_db] = lambda: db

    response = client.get("/share/token/comments/export?include_resolved=false")

    assert response.status_code == 200
    assert response.headers["content-disposition"] == (
        'attachment; filename="Client Cut.mp4_v3_comments.csv"; '
        "filename*=UTF-8''Client%20Cut.mp4_v3_comments.csv"
    )
    assert "Public feedback" in response.text
    validate_link.assert_called_once()
    validate_asset.assert_called_once()
    resolve_version.assert_called_once_with(db, link, asset, None)


@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_guest_export_requires_password_session(mock_validate, client):
    mock_validate.side_effect = HTTPException(status_code=403, detail="Password required")
    response = client.get("/share/token/comments/export?share_session=bad")
    assert response.status_code == 403


@patch("apps.api.routers.comments.validate_asset_in_share")
@patch("apps.api.routers.comments._get_asset")
@patch("apps.api.routers.comments.validate_share_link_with_session")
def test_folder_export_rejects_asset_outside_share(mock_validate, get_asset, validate_asset, client):
    asset = _asset()
    mock_validate.return_value = MagicMock(asset_id=None, folder_id=uuid.uuid4())
    get_asset.return_value = asset
    validate_asset.side_effect = HTTPException(status_code=403, detail="Asset is not within the shared folder")

    response = client.get(f"/share/token/comments/export?asset_id={asset.id}")

    assert response.status_code == 403


def test_guest_export_defaults_to_csv_and_filters_private_comments(monkeypatch, client):
    asset = _asset()
    version = _version(asset)
    public = _comment(version)
    query_db, comments_query = _db_for_export([public])
    monkeypatch.setattr(comments_router, "validate_share_link_with_session", lambda *a, **k: MagicMock(asset_id=asset.id, folder_id=None, show_versions=True))
    monkeypatch.setattr(comments_router, "_get_asset", lambda *_: asset)
    monkeypatch.setattr(comments_router, "validate_asset_in_share", lambda *a: None)
    monkeypatch.setattr(comments_router, "resolve_share_version", lambda *a: version)
    client.app.dependency_overrides[comments_router.get_db] = lambda: query_db

    response = client.get("/share/token/comments/export")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    assert "Public feedback" in response.text
    predicates = [arg for call in comments_query.filter.call_args_list for arg in call.args]
    visibility_filter = next(predicate for predicate in predicates if getattr(predicate, "left", None) is not None and predicate.left.name == "visibility")
    assert visibility_filter.right.value == "public"
