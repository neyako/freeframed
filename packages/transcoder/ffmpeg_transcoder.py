import json
import logging
import shutil
import subprocess
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Callable, Optional

from .base import TranscodeJob, TranscodeResult, VideoMetadata
from .hwaccel import build_hls_command, build_remux_hls_command, resolve_backend
from .redact import redact_presigned_urls

logger = logging.getLogger(__name__)

# Segments go to storage a few at a time. Each PUT costs mostly a round trip, so
# a long encode (thousands of 2 s segments across the rungs) used to spend most
# of its upload phase waiting on latency. Eight, because the gain flattens above
# it and botocore's default pool holds ten connections: the workers never queue
# for a socket and the thumbnail upload after them still has room.
_UPLOAD_THREADS = 8

# The poster frame is square-pixel and fits inside 1280x1280 (never enlarged), in
# the clip's own shape. A JPEG carries no pixel aspect ratio that browsers honour,
# so an anamorphic frame has to be de-squeezed here: the first scale shrinks the
# long axis by the sample aspect ratio (1 when the source sets none) instead of
# widening, so a 2x-squeezed 4K frame never passes through an 8K one. It comes
# before the fit because force_original_aspect_ratio works on pixel dimensions and
# ignores SAR. Without the fit a 4K or 8K clip made a multi-megabyte JPEG for a
# grid card.
THUMBNAIL_VF = (
    "scale=w='trunc(iw*min(1\\,sar)/2)*2':h='trunc(ih/max(1\\,sar)/2)*2',setsar=1,"
    "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,"
    "setsar=1,format=yuvj420p"
)


def _parse_progress_percent(line: str, duration: float) -> float | None:
    """Parse one line of `ffmpeg -progress pipe:1` output into a 0-99 percent.

    Only the playback-position keys carry a timestamp: `out_time_us=<microseconds>`,
    and `out_time_ms=` which — despite its name — ffmpeg also reports in
    microseconds. Every other progress key, and anything unparsable, returns None.
    Returns None (rather than dividing by zero) when duration is 0/unknown.
    """
    if not duration:
        return None
    key, _, value = line.strip().partition("=")
    if key not in ("out_time_us", "out_time_ms"):
        return None
    try:
        out_time_us = int(value)
    except ValueError:
        return None
    percent = (out_time_us / 1_000_000) / duration * 100
    return max(0.0, min(99.0, percent))


def _stderr_tail(stderr: str | bytes | None, sensitive_url: str) -> str:
    if isinstance(stderr, bytes):
        stderr = stderr.decode("utf-8", errors="replace")
    scrubbed = (stderr or "").replace(sensitive_url, "<redacted input URL>")
    return redact_presigned_urls(scrubbed)[-2000:]


def _failure_message(error: Exception, sensitive_url: str) -> str:
    """What a failed transcode reports. A CalledProcessError's own text is only
    the argv (which holds the presigned input URL), so report ffmpeg's stderr
    instead: that is what says why it failed. Always scrubbed of signed URLs,
    since this text reaches the transcode_failed event and the logs."""
    if isinstance(error, subprocess.CalledProcessError):
        cmd = error.cmd if isinstance(error.cmd, (list, tuple)) and error.cmd else ["ffmpeg"]
        text = (
            f"{Path(str(cmd[0])).name} exited {error.returncode}: "
            f"{_stderr_tail(error.stderr, sensitive_url) or 'no stderr output'}"
        )
    else:
        text = str(error)
    return redact_presigned_urls(text)


def _reset_hls_dir(hls_dir: Path) -> None:
    # ffmpeg creates the per-rendition %v directories itself.
    for child in hls_dir.iterdir():
        if child.is_dir() and not child.is_symlink():
            shutil.rmtree(child, ignore_errors=True)
        else:
            child.unlink(missing_ok=True)


LADDER: dict[str, tuple[int, int]] = {
    "2160p": (2160, 18),
    "1080p": (1080, 18),
    "720p": (720, 21),
    "360p": (360, 26),
}
_FALLBACK_BOXES = {
    "2160p": "3840:2160",
    "1080p": "1920:1080",
    "720p": "1280:720",
    "360p": "640:360",
}


def _even(value: float) -> int:
    return max(2, int(round(value / 2)) * 2)


def plan_renditions(qualities: list[str], width: int, height: int) -> dict[str, tuple[str, int]]:
    rungs = [q for q in qualities if q in LADDER]
    if not width or not height:
        fallback_rungs = [q for q in rungs if q != "2160p"] or rungs
        return {q: (_FALLBACK_BOXES[q], LADDER[q][1]) for q in fallback_rungs}
    short, long_ = min(width, height), max(width, height)
    plan: dict[str, tuple[str, int]] = {}
    seen: set[int] = set()
    for idx, quality in enumerate(rungs):
        target, crf = LADDER[quality]
        if any(LADDER[later][0] >= short for later in rungs[idx + 1:]):
            continue
        out_short = _even(min(target, short))
        if out_short in seen:
            continue
        seen.add(out_short)
        out_long = _even(long_ * out_short / short)
        w, h = (out_long, out_short) if width >= height else (out_short, out_long)
        plan[quality] = (f"{w}:{h}", crf)
    return plan


def _rotation(stream: dict) -> int:
    for side_data in stream.get("side_data_list") or []:
        if "rotation" in side_data:
            try:
                return int(float(side_data["rotation"]))
            except (TypeError, ValueError):
                return 0
    try:
        return int(float((stream.get("tags") or {}).get("rotate") or 0))
    except (TypeError, ValueError):
        return 0


def _is_attached_pic(stream: dict) -> bool:
    """A cover image carried as a "video" stream (artwork on a file, a poster
    frame). It is a single still, not a timeline, so it must never be treated as
    the picture: ffmpeg's `V` stream specifier (below) skips these too."""
    try:
        return int((stream.get("disposition") or {}).get("attached_pic") or 0) == 1
    except (TypeError, ValueError):
        return False


def _primary_video_stream(data: dict) -> Optional[dict]:
    """The first real video stream: what `-map 0:V:0` selects."""
    return next(
        (
            s
            for s in data.get("streams") or []
            if s.get("codec_type", "video") == "video" and not _is_attached_pic(s)
        ),
        None,
    )


def is_rotated_90(data: dict) -> bool:
    video = _primary_video_stream(data)
    return video is not None and abs(_rotation(video)) % 180 == 90


_MAX_REMUX_SHORT_EDGE = 1080
_MAX_REMUX_BITRATE = 20_000_000


def _primary_audio_stream(data: dict) -> Optional[dict]:
    return next(
        (s for s in data.get("streams") or [] if s.get("codec_type") == "audio"),
        None,
    )


def has_audio_stream(data: dict) -> bool:
    return _primary_audio_stream(data) is not None


def is_aac_audio(data: dict) -> bool:
    audio = _primary_audio_stream(data)
    return audio is not None and (audio.get("codec_name") or "").lower() == "aac"


def can_remux_copy(data: dict) -> bool:
    video = _primary_video_stream(data)
    if video is None:
        return False
    if (video.get("codec_name") or "").lower() != "h264":
        return False
    if (video.get("pix_fmt") or "").lower() not in ("yuv420p", "yuvj420p"):
        return False
    if _rotation(video) % 360 != 0:
        return False
    width = int(video.get("width") or 0)
    height = int(video.get("height") or 0)
    if width <= 0 or height <= 0 or min(width, height) > _MAX_REMUX_SHORT_EDGE:
        return False
    raw_bitrate = video.get("bit_rate") or (data.get("format") or {}).get("bit_rate")
    if raw_bitrate:
        try:
            if int(float(raw_bitrate)) > _MAX_REMUX_BITRATE:
                return False
        except (TypeError, ValueError):
            pass
    return True


def parse_probe_metadata(data: dict) -> Optional[VideoMetadata]:
    """Parse ffprobe JSON (-show_streams -show_format) into VideoMetadata.

    Returns None when there is no video stream. Guards r_frame_rate "0/0"
    (fps stays 0.0 — never fabricate a rate) and falls back to format-level
    duration when the stream lacks one (common for MKV/WebM). Width/height
    are display dimensions: phone footage stored landscape with a 90° rotation
    flag reports as portrait, matching what ffmpeg's autorotate decodes.
    """
    stream = _primary_video_stream(data)
    if stream is None:
        return None
    fps = 0.0
    raw_rate = stream.get("r_frame_rate") or ""
    if "/" in raw_rate:
        num, _, den = raw_rate.partition("/")
        try:
            if float(den) != 0:
                fps = float(num) / float(den)
        except ValueError:
            fps = 0.0
    duration = float(stream.get("duration") or 0)
    if not duration:
        duration = float((data.get("format") or {}).get("duration") or 0)
    width = int(stream.get("width") or 0)
    height = int(stream.get("height") or 0)
    if abs(_rotation(stream)) % 180 == 90:
        width, height = height, width
    return VideoMetadata(duration_seconds=duration, width=width, height=height, fps=fps)


class FFmpegTranscoder:
    def __init__(
        self,
        s3_client,
        bucket: str,
        hwaccel: str = "auto",
        vaapi_device: str = "/dev/dri/renderD128",
    ):
        self.s3 = s3_client
        self.bucket = bucket
        self.hwaccel = hwaccel
        self.vaapi_device = vaapi_device
    
    def _get_presigned_url(self, s3_key: str, expires_in: int = 7200) -> str:
        """Generate a presigned URL for streaming input to FFmpeg."""
        return self.s3.generate_presigned_url(
            "get_object",
            Params={"Bucket": self.bucket, "Key": s3_key},
            ExpiresIn=expires_in,
        )

    def _upload_directory(self, source_dir: Path, s3_prefix: str) -> list[str]:
        """Upload every file under `source_dir` to `s3_prefix`, several at a time.
        The master playlist goes last, so it never lists a rendition whose files
        are missing.

        boto3 clients are thread-safe and HLS segments are far below the
        multipart threshold, so each upload_file is one plain PUT. list() drains
        the results inside the pool: a failed upload must fail the transcode, not
        sit unread in a future while the version goes ready with segments missing.
        """
        files = sorted(f for f in source_dir.rglob("*") if f.is_file())
        if not files:
            return []

        def upload(path: Path) -> str:
            s3_key = f"{s3_prefix}/{path.relative_to(source_dir)}"
            content_type, cache_control = self._get_content_type(path.name)
            self.s3.upload_file(
                str(path), self.bucket, s3_key,
                ExtraArgs={"ContentType": content_type, "CacheControl": cache_control},
            )
            return s3_key

        media = [f for f in files if f.name != "master.m3u8"]
        masters = [f for f in files if f.name == "master.m3u8"]
        with ThreadPoolExecutor(max_workers=_UPLOAD_THREADS) as pool:
            uploaded = list(pool.map(upload, media))
        return uploaded + [upload(f) for f in masters]

    def transcode(
        self,
        job: TranscodeJob,
        progress_callback: Callable[[float], None] | None = None,
        on_playable: Callable[[TranscodeResult], None] | None = None,
    ) -> TranscodeResult:
        """
        Transcode video using streaming input from S3.
        When the source can be copied, `on_playable` fires once that copy is in
        storage; the lower renditions follow and replace the master playlist.
        FFmpeg reads directly from presigned URL - no full download needed.
        Only output files are written to disk, reducing disk usage by ~2/3.
        """
        work_dir = Path(tempfile.mkdtemp(prefix=f"transcode_{job.version_id}_"))

        # Generate presigned URL for streaming input (2 hour expiry for large files)
        input_url = self._get_presigned_url(job.input_s3_key, expires_in=7200)

        try:
            # 1. Get metadata via streaming (no download); also sizes progress %.
            cmd = [
                "ffprobe", "-v", "quiet", "-print_format", "json",
                "-show_format", "-show_streams", input_url,
            ]
            probe = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
            meta = None
            has_audio = True
            copy_audio = False
            remux_eligible = False
            rotated = False
            probed_streams = False
            try:
                probe_data = json.loads(probe.stdout)
                meta = parse_probe_metadata(probe_data)
                has_audio = has_audio_stream(probe_data)
                copy_audio = is_aac_audio(probe_data)
                remux_eligible = can_remux_copy(probe_data)
                rotated = is_rotated_90(probe_data)
                probed_streams = bool(probe_data.get("streams"))
            except (ValueError, TypeError, IndexError, json.JSONDecodeError):
                meta = None
            if meta is None and probed_streams:
                # Streams were read and none is video (a .mp4/.mpg that only
                # carries audio). Every rung would be empty and ffmpeg would die
                # on "[v:0] matches no streams", which says nothing about the
                # real cause. Report it so the caller can process it as audio.
                return TranscodeResult(
                    success=False,
                    no_video_stream=True,
                    error=f"No video stream in {job.input_s3_key}",
                )
            duration = meta.duration_seconds if meta else 0.0

            backend = resolve_backend(self.hwaccel, self.vaapi_device)
            requested_qualities = (
                [q for q in job.qualities if q != "2160p"] or job.qualities
                if backend == "software"
                else job.qualities
            )
            quality_map = plan_renditions(
                requested_qualities,
                meta.width if meta else 0,
                meta.height if meta else 0,
            )
            qualities = list(quality_map)

            thumbnail_key: str | None = None

            def result() -> TranscodeResult:
                return TranscodeResult(
                    success=True,
                    hls_prefix=job.output_s3_prefix,
                    thumbnail_key=thumbnail_key,
                    duration_seconds=(meta.duration_seconds or None) if meta else None,
                    width=(meta.width or None) if meta else None,
                    height=(meta.height or None) if meta else None,
                    fps=(meta.fps or None) if meta else None,
                )

            published = False
            if on_playable and remux_eligible and len(qualities) > 1:
                published = self._publish_source_copy(input_url, work_dir, job, has_audio, copy_audio)
                if published:
                    thumbnail_key = self._publish_thumbnail(input_url, work_dir, job, duration)
                    on_playable(result())
                    progress_callback = None

            hls_dir = work_dir / "hls"
            hls_dir.mkdir()

            initial_hw_decode = backend in ("vaapi", "nvenc", "qsv") and not rotated
            logger.info(
                "Starting HLS transcode: backend=%s hw_decode=%s remux=%s",
                backend,
                initial_hw_decode,
                remux_eligible,
            )
            attempts: list[tuple[str, bool, str, bool]] = []
            if remux_eligible:
                if len(qualities) == 1:
                    attempts.append(("remux", False, "remux-copy", True))
                else:
                    if initial_hw_decode:
                        attempts.append((backend, True, f"{backend}-copy-top-full-hw", True))
                    attempts.append((backend, False, f"{backend}-copy-top", True))
                    if backend != "software":
                        attempts.append(("software", False, "software-copy-top", True))
            if not published:
                if backend in ("vaapi", "nvenc", "qsv"):
                    if initial_hw_decode:
                        attempts.append((backend, True, f"{backend}-full-hw", False))
                    attempts.append((backend, False, f"{backend}-hwupload", False))
                attempts.append(("software", False, "software", False))

            for attempt_index, (attempt_backend, hw_decode, mode_name, copy_top_video) in enumerate(attempts):
                if attempt_backend == "remux":
                    ffmpeg_cmd = build_remux_hls_command(
                        input_url,
                        hls_dir,
                        has_audio=has_audio,
                        copy_audio=copy_audio,
                    )
                else:
                    ffmpeg_cmd = build_hls_command(
                        input_url,
                        qualities,
                        quality_map,
                        hls_dir,
                        attempt_backend,
                        self.vaapi_device,
                        hw_decode=hw_decode,
                        has_audio=has_audio,
                        copy_audio=copy_audio,
                        copy_top_video=copy_top_video,
                    )
                try:
                    self._run_ffmpeg_with_progress(ffmpeg_cmd, duration, progress_callback)
                except subprocess.CalledProcessError as error:
                    if attempt_index == len(attempts) - 1:
                        raise
                    logger.warning(
                        "FFmpeg transcode mode failed: mode=%s stderr_tail=%s",
                        mode_name,
                        _stderr_tail(error.stderr, input_url),
                    )
                    _reset_hls_dir(hls_dir)
                else:
                    break

            # 3. Upload HLS files to S3
            self._upload_directory(hls_dir, job.output_s3_prefix)

            if thumbnail_key is None:
                thumbnail_key = self._publish_thumbnail(input_url, work_dir, job, duration)

            return result()

        except Exception as e:  # noqa  # noqa: BROAD_EXCEPT_OK - boundary converts failure to result.
            return TranscodeResult(success=False, error=_failure_message(e, input_url))
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)

    def _publish_source_copy(
        self,
        input_url: str,
        work_dir: Path,
        job: TranscodeJob,
        has_audio: bool,
        copy_audio: bool,
    ) -> bool:
        copy_dir = work_dir / "copy"
        copy_dir.mkdir()
        cmd = build_remux_hls_command(input_url, copy_dir, has_audio=has_audio, copy_audio=copy_audio)
        try:
            subprocess.run(cmd, check=True, capture_output=True, timeout=14400)
        except subprocess.SubprocessError as error:
            logger.warning("Source copy failed: %s", _failure_message(error, input_url))
            return False
        self._upload_directory(copy_dir, job.output_s3_prefix)
        shutil.rmtree(copy_dir, ignore_errors=True)
        return True

    def _publish_thumbnail(
        self,
        input_url: str,
        work_dir: Path,
        job: TranscodeJob,
        duration: float,
    ) -> str | None:
        """Best effort: a thumbnail failure must not fail the transcode. Seeks
        past frame 0, which is often black."""
        thumb_path = work_dir / "thumbnail.jpg"
        thumb_cmd = [
            "ffmpeg", "-y", "-ss", f"{min(1.0, duration / 2):.3f}", "-i", input_url,
            "-map", "0:V:0", "-vf", THUMBNAIL_VF,
            "-q:v", "4", "-frames:v", "1", str(thumb_path),
        ]
        try:
            subprocess.run(thumb_cmd, capture_output=True, timeout=300)
        except subprocess.SubprocessError as error:
            logger.warning("Thumbnail generation failed: %s", redact_presigned_urls(str(error)))
        if not thumb_path.exists():
            return None
        thumbnail_key = f"{job.output_s3_prefix}/thumbnail.jpg"
        self.s3.upload_file(
            str(thumb_path), self.bucket, thumbnail_key,
            ExtraArgs={"ContentType": "image/jpeg", "CacheControl": "max-age=86400"},
        )
        return thumbnail_key

    def _run_ffmpeg_with_progress(
        self,
        ffmpeg_cmd: list[str],
        duration: float,
        progress_callback: Callable[[float], None] | None,
    ) -> None:
        """Run ffmpeg_cmd to completion, reporting integer-percent progress.

        Falls back to a plain `subprocess.run` — identical to the pre-progress
        behavior, including check=True raising CalledProcessError on failure —
        when there's no callback or the source duration is unknown, since
        percent-complete is meaningless without a duration to divide by.
        """
        if not progress_callback or not duration:
            subprocess.run(ffmpeg_cmd, check=True, capture_output=True, timeout=14400)
            return

        cmd = [ffmpeg_cmd[0], "-progress", "pipe:1", "-nostats", *ffmpeg_cmd[1:]]
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

        # Drain stderr on a thread: ffmpeg can fill the pipe buffer with warnings
        # mid-encode, and reading only stdout here would then deadlock against it.
        stderr_chunks: list[str] = []
        stderr_reader = threading.Thread(target=lambda: stderr_chunks.append(proc.stderr.read()))
        stderr_reader.start()

        last_percent = -1
        stdout_chunks: list[str] = []
        try:
            for line in proc.stdout:
                stdout_chunks.append(line)
                percent = _parse_progress_percent(line, duration)
                if percent is None:
                    continue
                int_percent = int(percent)
                if int_percent > last_percent:
                    last_percent = int_percent
                    try:
                        progress_callback(percent)
                    except Exception:  # noqa  # noqa: BROAD_EXCEPT_OK - callback errors must not break transcode.
                        pass
            proc.wait(timeout=14400)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            raise
        finally:
            stderr_reader.join(timeout=14400)

        if proc.returncode != 0:
            raise subprocess.CalledProcessError(
                proc.returncode, cmd, output="".join(stdout_chunks), stderr="".join(stderr_chunks)
            )

    @staticmethod
    def _get_content_type(filename: str) -> tuple[str, str]:
        ext = Path(filename).suffix.lower()
        MAP = {
            ".m3u8": ("application/vnd.apple.mpegurl", "no-cache"),
            ".ts": ("video/mp2t", "max-age=31536000"),
        }
        return MAP.get(ext, ("application/octet-stream", "no-cache"))
