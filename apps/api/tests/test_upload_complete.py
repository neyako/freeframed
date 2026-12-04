"""Unit tests for POST /upload/complete resilience and retry idempotency."""
from __future__ import annotations

import uuid
from unittest.mock import MagicMock, patch

from apps.api.models.asset import ProcessingStatus
from apps.api.tasks import celery_app as celery_module


def _mock_upload_records(user_id: uuid.UUID, status: ProcessingStatus = ProcessingStatus.uploading):
    asset_id = uuid.uuid4()
    version_id = uuid.uuid4()

    version = MagicMock()
    version.id = version_id
    version.asset_id = asset_id
    version.created_by = user_id
    version.processing_status = status

    media_file = MagicMock()
    media_file.version_id = version_id
    media_file.s3_key_raw = f"raw/proj/{version_id}/clip.mp4"
    media_file.upload_id = "multipart-upload-1"
    return version, media_file


def test_complete_upload_survives_executor_shutdown_and_dispatches_directly(
    client, auth_headers, mock_db, test_user, monkeypatch
):
    version, media_file = _mock_upload_records(test_user.id, ProcessingStatus.uploading)
    mock_db.first.side_effect = [version, media_file]

    monkeypatch.setattr(
        celery_module._dispatch_executor,
        "submit",
        MagicMock(side_effect=RuntimeError("executor shut down")),
    )

    with (
        patch("apps.api.routers.upload.complete_multipart_upload") as mock_s3_complete,
        patch("apps.api.tasks.transcode_tasks.process_asset") as mock_task,
    ):
        mock_task.name = "process_asset"
        resp = client.post(
            "/upload/complete",
            json={
                "upload_id": media_file.upload_id,
                "s3_key": media_file.s3_key_raw,
                "asset_id": str(version.asset_id),
                "version_id": str(version.id),
                "parts": [{"PartNumber": 1, "ETag": '"etag-1"'}],
            },
            headers=auth_headers,
        )

    assert resp.status_code == 200
    assert resp.json()["status"] == "processing"
    mock_s3_complete.assert_called_once()
    assert version.processing_status == ProcessingStatus.processing
    mock_db.commit.assert_called_once()
    mock_task.apply_async.assert_called_once_with(
        args=(str(version.asset_id), str(version.id)),
        kwargs={},
        ignore_result=True,
    )


def test_complete_upload_retry_when_already_processing_skips_s3_complete(
    client, auth_headers, mock_db, test_user
):
    version, media_file = _mock_upload_records(test_user.id, ProcessingStatus.processing)
    mock_db.first.side_effect = [version, media_file]

    with (
        patch("apps.api.routers.upload.complete_multipart_upload") as mock_s3_complete,
        patch("apps.api.tasks.celery_app.send_task_safe") as mock_send,
    ):
        resp = client.post(
            "/upload/complete",
            json={
                "upload_id": media_file.upload_id,
                "s3_key": media_file.s3_key_raw,
                "asset_id": str(version.asset_id),
                "version_id": str(version.id),
                "parts": [{"PartNumber": 1, "ETag": '"etag-1"'}],
            },
            headers=auth_headers,
        )

    assert resp.status_code == 200
    assert resp.json()["status"] == "processing"
    mock_s3_complete.assert_not_called()
    mock_db.commit.assert_not_called()
    mock_send.assert_called_once()


def test_process_asset_skips_when_exclusive_lock_is_already_held():
    from apps.api.tasks import transcode_tasks

    asset_id = str(uuid.uuid4())
    version_id = str(uuid.uuid4())
    fake_db = MagicMock()
    lock_conn = fake_db.get_bind.return_value.engine.connect.return_value
    lock_conn.execute.return_value.scalar.return_value = False

    with (
        patch.object(transcode_tasks, "SessionLocal", return_value=fake_db),
        patch.object(transcode_tasks, "_process_video") as mock_video,
        patch.object(transcode_tasks, "_release_transcode_lock") as mock_release,
    ):
        transcode_tasks.process_asset.run(asset_id, version_id)

    mock_video.assert_not_called()
    fake_db.query.assert_not_called()
    mock_release.assert_not_called()
    lock_conn.close.assert_called_once()
    fake_db.close.assert_called_once()


def test_process_asset_releases_exclusive_lock_after_completion():
    from apps.api.models.asset import AssetType
    from apps.api.tasks import transcode_tasks

    asset_id = uuid.uuid4()
    version_id = uuid.uuid4()
    version = MagicMock()
    version.id = version_id
    version.processing_status = ProcessingStatus.processing
    asset = MagicMock()
    asset.id = asset_id
    asset.project_id = uuid.uuid4()
    asset.asset_type = AssetType.video
    media_file = MagicMock()

    fake_db = MagicMock()
    lock_conn = fake_db.get_bind.return_value.engine.connect.return_value
    lock_conn.execute.return_value.scalar.return_value = True
    fake_db.query.return_value.filter.return_value.first.side_effect = [version, asset, media_file]

    with (
        patch.object(transcode_tasks, "SessionLocal", return_value=fake_db),
        patch.object(transcode_tasks, "get_s3_client", return_value=MagicMock()),
        patch.object(transcode_tasks, "_process_video") as mock_video,
        patch.object(transcode_tasks, "_publish_event"),
    ):
        transcode_tasks.process_asset.run(str(asset_id), str(version_id))

    mock_video.assert_called_once()
    assert version.processing_status == ProcessingStatus.ready
    # Both pg_try_advisory_lock and pg_advisory_unlock ran on the dedicated lock connection
    assert lock_conn.execute.call_count == 2
    lock_conn.close.assert_called_once()
    fake_db.close.assert_called_once()


def test_try_claim_transcode_lock_invalidates_connection_if_post_lock_commit_fails():
    import pytest
    from apps.api.tasks import transcode_tasks

    fake_db = MagicMock()
    lock_conn = fake_db.get_bind.return_value.engine.connect.return_value
    lock_conn.execute.return_value.scalar.return_value = True
    lock_conn.commit.side_effect = RuntimeError("commit lost")

    with pytest.raises(RuntimeError, match="commit lost"):
        transcode_tasks._try_claim_transcode_lock(fake_db, uuid.uuid4())

    lock_conn.invalidate.assert_called_once()
    lock_conn.close.assert_called_once()
