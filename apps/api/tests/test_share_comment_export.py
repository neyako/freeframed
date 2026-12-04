"""Guest comment export must follow the same share visibility boundaries as listing."""
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

from apps.api.models.asset import AssetType
from apps.api.routers import comments


def _asset():
    return SimpleNamespace(id=uuid.uuid4(), name="Shared clip", asset_type=AssetType.video)


def _version():
    return SimpleNamespace(id=uuid.uuid4(), version_number=3)


def _comment(*, visibility="public", resolved=False):
    return SimpleNamespace(
        id=uuid.uuid4(), parent_id=None, author_id=None, guest_author_id=None,
        body="Review note", timecode_start=1.0, timecode_end=None,
        resolved=resolved, created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
        visibility=visibility,
    )


def _invoke(monkeypatch, *, rows, include_resolved=True, format="csv"):
    asset, version = _asset(), _version()
    link = SimpleNamespace(asset_id=asset.id, show_versions=False)
    monkeypatch.setattr(comments, "validate_share_link_with_session", lambda *a, **k: link)
    monkeypatch.setattr(comments, "_get_asset", lambda *_: asset)
    monkeypatch.setattr(comments, "validate_asset_in_share", lambda *_: None)
    monkeypatch.setattr(comments, "resolve_share_version", lambda *_: version)
    monkeypatch.setattr(comments, "_fetch_comment_tree_data", lambda *_a, **_k: {
        "users": {}, "guests": {}, "comments_by_parent": {}, "annotations": {},
        "attachments": {}, "reactions": {},
    })
    query = MagicMock()
    query.filter.return_value = query
    query.order_by.return_value = query
    query.first.return_value = SimpleNamespace(fps=25.0, duration_seconds=4.0)
    query.all.return_value = rows
    db = MagicMock()
    db.query.return_value = query
    response = comments.export_share_comments(
        token="guest-token", asset_id=None, version_id=None, format=format,
        include_resolved=include_resolved, fps=None, start_tc="01:00:00:00",
        share_session="session", db=db, current_user=None,
    )
    return response, link


def test_share_csv_export_only_queries_public_top_level_comments(monkeypatch):
    visible = _comment()
    response, _ = _invoke(monkeypatch, rows=[visible])

    assert response.status_code == 200
    assert response.media_type == "text/csv; charset=utf-8"
    assert response.headers["content-disposition"].endswith("filename*=UTF-8''Shared%20clip_v3_comments.csv")
    assert "Review note" in response.body.decode("utf-8-sig")


def test_share_export_passes_session_and_filters_resolved_rows(monkeypatch):
    resolved = _comment(resolved=True)
    response, _ = _invoke(monkeypatch, rows=[resolved], include_resolved=False)

    assert "Review note" not in response.body.decode("utf-8-sig")


def test_share_export_requires_asset_for_folder_links(monkeypatch):
    monkeypatch.setattr(comments, "validate_share_link_with_session", lambda *a, **k: SimpleNamespace(asset_id=None))
    from fastapi import HTTPException
    import pytest

    with pytest.raises(HTTPException) as exc:
        comments.export_share_comments(
            token="folder-token", asset_id=None, version_id=None, format="csv",
            include_resolved=True, fps=None, start_tc="01:00:00:00",
            share_session=None, db=MagicMock(), current_user=None,
        )
    assert exc.value.status_code == 400
