import json
import logging
import os
import shutil
import subprocess
import tempfile

log = logging.getLogger(__name__)


def process_image(s3_client, bucket: str, input_s3_key: str, output_prefix: str) -> dict:
    """Convert image to WebP + generate thumbnail. Returns dict of S3 keys."""
    with tempfile.NamedTemporaryFile(suffix=".img", delete=False) as f:
        tmp_input = f.name
    work_dir = tempfile.mkdtemp()
    result = {}
    try:
        s3_client.download_file(bucket, input_s3_key, tmp_input)

        # Dimensions let the grid show the image at its real shape (best effort)
        try:
            probe = subprocess.run(
                ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                 "-print_format", "json", tmp_input],
                check=True, capture_output=True, text=True, timeout=60,
            )
            stream = (json.loads(probe.stdout).get("streams") or [{}])[0]
            result["width"] = int(stream.get("width") or 0) or None
            result["height"] = int(stream.get("height") or 0) or None
        except (subprocess.SubprocessError, ValueError, OSError) as exc:
            log.warning("image dimension probe failed for %s: %s", input_s3_key, exc)

        webp_path = os.path.join(work_dir, "processed.webp")
        thumb_path = os.path.join(work_dir, "thumbnail.jpg")
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                tmp_input,
                "-filter_complex",
                "[0:v]split=2[full][thumb_in];"
                "[thumb_in]scale='min(400,iw)':'min(400,ih)':force_original_aspect_ratio=decrease[thumb]",
                "-map",
                "[full]",
                "-c:v",
                "libwebp",
                "-quality",
                "85",
                webp_path,
                "-map",
                "[thumb]",
                "-q:v",
                "4",
                thumb_path,
            ],
            check=True,
            capture_output=True,
            timeout=120,
        )

        webp_key = f"{output_prefix}/processed.webp"
        s3_client.upload_file(webp_path, bucket, webp_key, ExtraArgs={"ContentType": "image/webp", "CacheControl": "max-age=86400"})
        result["webp_key"] = webp_key

        thumb_key = f"{output_prefix}/thumbnail.jpg"
        s3_client.upload_file(thumb_path, bucket, thumb_key, ExtraArgs={"ContentType": "image/jpeg", "CacheControl": "max-age=86400"})
        result["thumbnail_key"] = thumb_key

    finally:
        os.unlink(tmp_input)
        shutil.rmtree(work_dir, ignore_errors=True)
    return result


def process_audio(s3_client, bucket: str, input_s3_key: str, output_prefix: str) -> dict:
    """Normalize audio to MP3. Returns dict of S3 keys."""
    with tempfile.NamedTemporaryFile(suffix=".audio", delete=False) as f:
        tmp_input = f.name
    work_dir = tempfile.mkdtemp()
    result = {}
    try:
        s3_client.download_file(bucket, input_s3_key, tmp_input)

        # Probe duration before processing (#124 upstream)
        duration_seconds = None
        try:
            probe = subprocess.run(
                ["ffprobe", "-v", "error", "-print_format", "json", "-show_format", tmp_input],
                check=True, capture_output=True, text=True, timeout=120,
            )
            duration_seconds = float(json.loads(probe.stdout).get("format", {}).get("duration") or 0) or None
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, ValueError, json.JSONDecodeError, OSError, AttributeError) as exc:
            log.warning("audio duration probe failed for %s: %s", input_s3_key, exc)  # a failed probe must not fail audio processing
        result["duration_seconds"] = duration_seconds

        # Normalize and convert to MP3
        mp3_path = os.path.join(work_dir, "processed.mp3")
        subprocess.run(
            [
                "ffmpeg", "-y", "-i", tmp_input,
                "-af", "loudnorm=I=-23:TP=-2:LRA=7",
                "-codec:a", "libmp3lame", "-qscale:a", "2",
                mp3_path,
            ],
            check=True, capture_output=True, timeout=600,
        )
        mp3_key = f"{output_prefix}/processed.mp3"
        s3_client.upload_file(mp3_path, bucket, mp3_key, ExtraArgs={"ContentType": "audio/mpeg", "CacheControl": "max-age=86400"})
        result["mp3_key"] = mp3_key

    finally:
        os.unlink(tmp_input)
        shutil.rmtree(work_dir, ignore_errors=True)
    return result
