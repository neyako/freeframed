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
