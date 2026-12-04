"""Real Postgres integration tests for exclusive per-version transcode claims."""
from __future__ import annotations

import threading
from unittest.mock import MagicMock, patch

from sqlalchemy.orm import sessionmaker

from apps.api.models.asset import (
    Asset,
    AssetType,
    AssetVersion,
    FileType,
    MediaFile,
    ProcessingStatus,
)
from apps.api.tasks import transcode_tasks


def _seed_processing_version(db, make_project):
    project, owner = make_project()
    asset = Asset(
        project_id=project.id,
        name="clip.mp4",
        asset_type=AssetType.video,
        created_by=owner.id,
    )
    db.add(asset)
    db.flush()

    version = AssetVersion(
        asset_id=asset.id,
        version_number=1,
        processing_status=ProcessingStatus.processing,
        created_by=owner.id,
    )
    db.add(version)
    db.flush()

    media_file = MediaFile(
        version_id=version.id,
        file_type=FileType.video,
        original_filename="clip.mp4",
        mime_type="video/mp4",
        file_size_bytes=1024,
        s3_key_raw=f"raw/{project.id}/{version.id}/clip.mp4",
    )
    db.add(media_file)
    db.commit()
    return asset, version


def test_concurrent_process_asset_runs_transcode_only_once(
    db, migrated_engine, make_project
) -> None:
    asset, version = _seed_processing_version(db, make_project)
    session_factory = sessionmaker(bind=migrated_engine)

    entered = threading.Event()
    release = threading.Event()
    transcode_calls = 0
    calls_lock = threading.Lock()

    def slow_video(*_args, **_kwargs):
        nonlocal transcode_calls
        with calls_lock:
            transcode_calls += 1
        entered.set()
        assert release.wait(timeout=5)

    with (
        patch.object(transcode_tasks, "SessionLocal", session_factory),
        patch.object(transcode_tasks, "get_s3_client", return_value=MagicMock()),
        patch.object(transcode_tasks, "_process_video", side_effect=slow_video),
        patch.object(transcode_tasks, "_publish_event"),
    ):
        worker1 = threading.Thread(
            target=transcode_tasks.process_asset.run,
            args=(str(asset.id), str(version.id)),
        )
        worker1.start()
        assert entered.wait(timeout=5)

        # Second worker dispatched by a /upload/complete retry must skip while worker 1 holds the lock.
        transcode_tasks.process_asset.run(str(asset.id), str(version.id))
        assert transcode_calls == 1

        release.set()
        worker1.join(timeout=5)
        assert not worker1.is_alive()

        # A late retry after worker 1 finished must see status=ready and skip too.
        transcode_tasks.process_asset.run(str(asset.id), str(version.id))
        assert transcode_calls == 1

    db.expire_all()
    refreshed = db.query(AssetVersion).filter(AssetVersion.id == version.id).one()
    assert refreshed.processing_status == ProcessingStatus.ready


def test_process_asset_recovers_after_unclaimed_processing_version(
    db, migrated_engine, make_project
) -> None:
    """When upload/complete committed status=processing but dispatch failed, a retry claims and completes."""
    asset, version = _seed_processing_version(db, make_project)
    session_factory = sessionmaker(bind=migrated_engine)

    with (
        patch.object(transcode_tasks, "SessionLocal", session_factory),
        patch.object(transcode_tasks, "get_s3_client", return_value=MagicMock()),
        patch.object(transcode_tasks, "_process_video") as mock_video,
        patch.object(transcode_tasks, "_publish_event"),
    ):
        transcode_tasks.process_asset.run(str(asset.id), str(version.id))

    mock_video.assert_called_once()
    db.expire_all()
    refreshed = db.query(AssetVersion).filter(AssetVersion.id == version.id).one()
    assert refreshed.processing_status == ProcessingStatus.ready
