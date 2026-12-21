import uuid
import sys
import os
import json
import logging
from dataclasses import dataclass
from sqlalchemy import text

# Ensure the workspace root is on the path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))))

from .celery_app import celery_app
from ..database import SessionLocal
from ..models.asset import AssetVersion, FileType, MediaFile, ProcessingStatus, AssetType
from ..models.asset import Asset
from ..services.redis_service import get_redis
from ..services.s3_service import get_s3_client
from ..config import settings
from packages.transcoder.redact import redact_presigned_urls

log = logging.getLogger("celery.transcode")


@dataclass(frozen=True, slots=True)
class TranscodeProcessingError(Exception):
    error: str | None

    def __str__(self) -> str:
        return f"Transcode failed: {self.error}"


def _transcode_lock_key(version_id: uuid.UUID) -> int:
    """Derive a deterministic signed 64-bit Postgres advisory lock key for a version."""
    return int.from_bytes(version_id.bytes[:8], "big", signed=True)


def _try_claim_transcode_lock(db, version_id: uuid.UUID):
    """Acquire a non-blocking per-version session advisory lock on a dedicated connection.

    Keeping the lock on its own checked-out connection prevents db.commit() /
    db.rollback() inside process_asset from returning the locked connection to
    the pool while transcoding is still in flight. Returns (claimed, lock_conn).
    """
    bind = db.get_bind() if hasattr(db, "get_bind") else None
    engine = getattr(bind, "engine", bind)
    lock_conn = engine.connect() if engine is not None and hasattr(engine, "connect") else None
    target = lock_conn if lock_conn is not None else db
    claimed = False
    try:
        claimed = bool(
            target.execute(
                text("SELECT pg_try_advisory_lock(:key)"),
                {"key": _transcode_lock_key(version_id)},
            ).scalar()
        )
        if lock_conn is not None:
            # End the implicit transaction so the connection stays "idle" (not
            # "idle in transaction") while still holding the session lock.
            lock_conn.commit()
    except Exception:
        if lock_conn is not None:
            if claimed:
                try:
                    lock_conn.invalidate()
                except Exception:
                    pass
            lock_conn.close()
        raise
    if not claimed and lock_conn is not None:
        lock_conn.close()
        return False, None
    return claimed, lock_conn


def _release_transcode_lock(db, lock_conn, version_id: uuid.UUID) -> None:
    """Release the per-version session advisory lock and close its dedicated connection."""
    target = lock_conn if lock_conn is not None else db
    try:
        target.rollback()
        target.execute(
            text("SELECT pg_advisory_unlock(:key)"),
            {"key": _transcode_lock_key(version_id)},
        )
        if lock_conn is not None:
            lock_conn.commit()
    except Exception:
        log.warning(
            "Failed to release transcode lock for version %s; invalidating DB connection",
            version_id,
            exc_info=True,
        )
        try:
            target.invalidate()
        except Exception:
            pass
    finally:
        if lock_conn is not None:
            lock_conn.close()


@celery_app.task(bind=True, max_retries=3, default_retry_delay=60)
def process_asset(self, asset_id: str, version_id: str):
    """Main processing task dispatched after upload completes."""
    asset_uuid = uuid.UUID(asset_id)
    version_uuid = uuid.UUID(version_id)
    db = SessionLocal()
    claimed = False
    lock_conn = None
    try:
        claimed, lock_conn = _try_claim_transcode_lock(db, version_uuid)
        if not claimed:
            log.info("Transcode already in progress for version %s; skipping duplicate task", version_id)
            return

        version = (
            db.query(AssetVersion)
            .filter(
                AssetVersion.id == version_uuid,
                AssetVersion.deleted_at.is_(None),
            )
            .first()
        )
        if not version or version.processing_status == ProcessingStatus.ready:
            return  # already cleaned up or transcoded

        asset = (
            db.query(Asset)
            .filter(
                Asset.id == asset_uuid,
                Asset.deleted_at.is_(None),
            )
            .first()
        )
        if not asset:
            version.processing_status = ProcessingStatus.failed
            db.commit()
            return

        media_file = db.query(MediaFile).filter(MediaFile.version_id == version.id).first()
        if not media_file:
            version.processing_status = ProcessingStatus.failed
            db.commit()
            return

        # Reset to processing status before each attempt
        version.processing_status = ProcessingStatus.processing
        db.commit()

        output_prefix = f"processed/{asset.project_id}/{asset_id}/{version_id}"
        s3 = get_s3_client()

        try:
            if asset.asset_type == AssetType.video:
                _process_video(db, asset, version, media_file, s3, output_prefix)
            elif asset.asset_type == AssetType.audio:
                _process_audio(db, asset, version, media_file, s3, output_prefix)
            elif asset.asset_type == AssetType.image:
                _process_image(db, asset, version, media_file, s3, output_prefix)

            if version.processing_status == ProcessingStatus.ready:
                db.commit()
            else:
                _mark_ready(db, asset, version)

        except Exception as exc:  # noqa  # noqa: BROAD_EXCEPT_OK - task boundary retries, then marks failed.
            db.rollback()
            # Stay "processing" while retries remain: the web stops polling and
            # the upload panel gives up as soon as it sees "failed".
            if self.request.retries < self.max_retries:
                raise self.retry(exc=exc)
            version.processing_status = ProcessingStatus.failed
            db.commit()
            # Every project member receives this event, so never let a presigned
            # URL (signature + access key id) through in it.
            _publish_event(str(asset.project_id), "transcode_failed", {
                "asset_id": asset_id,
                "error": redact_presigned_urls(str(exc)),
            })
            raise

    finally:
        if claimed:
            _release_transcode_lock(db, lock_conn, version_uuid)
        db.close()


def _mark_ready(db, asset, version) -> None:
    version.processing_status = ProcessingStatus.ready
    db.commit()
    _publish_event(str(asset.project_id), "transcode_complete", {
        "asset_id": str(asset.id),
        "version_id": str(version.id),
    })


def _save_video_result(media_file, result) -> None:
    media_file.s3_key_processed = result.hls_prefix
    if result.thumbnail_key:
        media_file.s3_key_thumbnail = result.thumbnail_key
    if result.duration_seconds:
        media_file.duration_seconds = result.duration_seconds
    if result.width:
        media_file.width = result.width
    if result.height:
        media_file.height = result.height
    if result.fps:
        media_file.fps = result.fps


def _process_video(db, asset, version, media_file, s3, output_prefix):
    from packages.transcoder.ffmpeg_transcoder import FFmpegTranscoder
    from packages.transcoder.base import TranscodeJob

    transcoder = FFmpegTranscoder(
        s3,
        settings.s3_bucket,
        hwaccel=settings.transcode_hwaccel,
        vaapi_device=settings.transcode_vaapi_device,
    )
    job = TranscodeJob(
        version_id=str(version.id),
        input_s3_key=media_file.s3_key_raw,
        output_s3_prefix=output_prefix,
        qualities=["2160p", "1080p", "720p", "360p"],
    )

    def _on_progress(percent):
        _publish_event(str(asset.project_id), "transcode_progress", {
            "asset_id": str(asset.id),
            "version_id": str(version.id),
            "percent": int(percent),
        })

    def _on_playable(result):
        _save_video_result(media_file, result)
        _mark_ready(db, asset, version)

    result = transcoder.transcode(job, progress_callback=_on_progress, on_playable=_on_playable)

    if result.no_video_stream:
        # Browsers type an audio-only .mp4/.mpg as video/*, which routed it here.
        # The file is fine; it just is not video. Retype it and use the audio
        # pipeline instead of failing an upload the user had no reason to doubt.
        log.info("asset %s has no video stream; processing it as audio", asset.id)
        asset.asset_type = AssetType.audio
        media_file.file_type = FileType.audio
        db.flush()
        _process_audio(db, asset, version, media_file, s3, output_prefix)
        return

    if not result.success:
        raise TranscodeProcessingError(result.error)

    _save_video_result(media_file, result)
    db.flush()


def _process_audio(db, asset, version, media_file, s3, output_prefix):
    from packages.transcoder.image_processor import process_audio
    result = process_audio(s3, settings.s3_bucket, media_file.s3_key_raw, output_prefix)
    media_file.s3_key_processed = result.get("mp3_key")
    if result.get("duration_seconds"):
        media_file.duration_seconds = result["duration_seconds"]
    db.flush()


def _process_image(db, asset, version, media_file, s3, output_prefix):
    from packages.transcoder.image_processor import process_image
    result = process_image(s3, settings.s3_bucket, media_file.s3_key_raw, output_prefix)
    media_file.s3_key_processed = result.get("webp_key")
    media_file.s3_key_thumbnail = result.get("thumbnail_key")
    if result.get("width") and result.get("height"):
        media_file.width = result["width"]
        media_file.height = result["height"]
    db.flush()


def _publish_event(project_id: str, event_type: str, payload: dict):
    """Publish SSE event via Redis from Celery worker context."""
    try:
        r = get_redis()
        message = json.dumps({"type": event_type, "payload": payload})
        r.publish(f"project:{project_id}", message)
    except Exception:  # noqa  # noqa: BROAD_EXCEPT_OK - SSE publish is best-effort.
        return


def _eligible_media_rows(db):
    """Rows the #124 backfill still needs: (MediaFile, asset_type) pairs."""
    return (
        db.query(MediaFile, Asset.asset_type)
        .join(AssetVersion, MediaFile.version_id == AssetVersion.id)
        .join(Asset, AssetVersion.asset_id == Asset.id)
        .filter(
            AssetVersion.processing_status == ProcessingStatus.ready,
            AssetVersion.deleted_at.is_(None),
            Asset.deleted_at.is_(None),
            MediaFile.duration_seconds.is_(None),
            Asset.asset_type.in_([AssetType.video, AssetType.audio]),
        )
        .all()
    )


@celery_app.task(bind=True)
def backfill_media_metadata(self):
    """One-off backfill for #124: probe raw S3 files to populate missing
    duration/width/height/fps on already-processed media. Idempotent —
    only touches rows where duration_seconds IS NULL."""
    import subprocess
    from packages.transcoder.ffmpeg_transcoder import parse_probe_metadata

    db = SessionLocal()
    updated = skipped = 0
    try:
        rows = _eligible_media_rows(db)
        s3 = get_s3_client()
        for media_file, asset_type in rows:
            row_id = media_file.id
            try:
                url = s3.generate_presigned_url(
                    "get_object",
                    Params={"Bucket": settings.s3_bucket, "Key": media_file.s3_key_raw},
                    ExpiresIn=3600,
                )
                cmd = ["ffprobe", "-v", "error", "-print_format", "json", "-show_format"]
                if asset_type == AssetType.video:
                    cmd += ["-show_streams", "-select_streams", "V:0"]  # not cover art
                probe = subprocess.run(cmd + [url], capture_output=True, text=True, timeout=300)
                if probe.returncode != 0:
                    skipped += 1
                    continue
                try:
                    data = json.loads(probe.stdout)
                except json.JSONDecodeError:
                    skipped += 1
                    continue
                if asset_type == AssetType.video:
                    meta = parse_probe_metadata(data)
                    if meta is None:
                        skipped += 1
                        continue
                    media_file.duration_seconds = meta.duration_seconds or None
                    media_file.width = meta.width or None
                    media_file.height = meta.height or None
                    media_file.fps = meta.fps or None
                else:
                    duration = float((data.get("format") or {}).get("duration") or 0)
                    media_file.duration_seconds = duration or None
                db.commit()
                updated += 1
            except Exception as exc:
                db.rollback()
                skipped += 1
                # A probe timeout quotes its argv, presigned URL included.
                log.warning("backfill: skipping media_file %s: %s", row_id, redact_presigned_urls(str(exc)))
                continue
        return {"updated": updated, "skipped": skipped}
    finally:
        db.close()
