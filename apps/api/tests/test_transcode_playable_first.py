import shutil
import subprocess
import uuid
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from apps.api.models.asset import ProcessingStatus
from apps.api.tasks import transcode_tasks
from packages.transcoder.base import TranscodeJob, TranscodeResult
from packages.transcoder.ffmpeg_transcoder import FFmpegTranscoder

needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")


class _DiskStore:
    def __init__(self, source: Path):
        self.source = source
        self.objects: dict[str, bytes] = {}

    def generate_presigned_url(self, *_args, **_kwargs) -> str:
        return str(self.source)

    def upload_file(self, path, _bucket, key, ExtraArgs=None) -> None:
        self.objects[key] = Path(path).read_bytes()


def _source(tmp_path: Path) -> Path:
    source = tmp_path / "source.mp4"
    subprocess.run(
        ["ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=25:d=9", "-f", "lavfi", "-i", "sine=d=9",
         "-c:v", "libx264", "-preset", "ultrafast", "-g", "75", "-pix_fmt", "yuv420p", "-c:a", "aac", str(source)],
        check=True, capture_output=True,
    )
    return source


def _first_video_pts(segment: bytes) -> str:
    probed = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "packet=pts",
         "-read_intervals", "%+#1", "-of", "csv=p=0", "-"],
        input=segment, check=True, capture_output=True,
    )
    return probed.stdout.decode().strip().strip(",")


def _job() -> TranscodeJob:
    return TranscodeJob(version_id="v", input_s3_key="raw/a.mp4", output_s3_prefix="p", qualities=["720p", "360p"])


@needs_ffmpeg
def test_source_copy_is_published_before_the_lower_renditions(tmp_path):
    store = _DiskStore(_source(tmp_path))
    published: dict[str, bytes] = {}
    results: list[TranscodeResult] = []

    def on_playable(result: TranscodeResult) -> None:
        results.append(result)
        published.update(store.objects)

    final = FFmpegTranscoder(store, "bucket", hwaccel="software").transcode(_job(), on_playable=on_playable)

    assert final.success and results == [final]
    assert "p/thumbnail.jpg" in published
    assert not any(key.startswith("p/1/") for key in published)
    assert published["p/master.m3u8"].count(b"#EXT-X-STREAM-INF") == 1
    assert store.objects["p/master.m3u8"].count(b"#EXT-X-STREAM-INF") == 2

    source_rendition = {key: data for key, data in published.items() if key.startswith("p/0/")}
    assert source_rendition == {key: data for key, data in store.objects.items() if key.startswith("p/0/")}
    assert _first_video_pts(store.objects["p/0/seg_001.ts"]) == _first_video_pts(store.objects["p/1/seg_001.ts"])


@needs_ffmpeg
def test_a_broken_gpu_never_replaces_the_published_source_copy(tmp_path):
    store = _DiskStore(_source(tmp_path))
    published: dict[str, bytes] = {}
    transcoder = FFmpegTranscoder(store, "bucket", hwaccel="vaapi", vaapi_device=str(tmp_path / "no-gpu"))

    final = transcoder.transcode(_job(), on_playable=lambda _result: published.update(store.objects))

    assert final.success
    assert store.objects["p/master.m3u8"].count(b"#EXT-X-STREAM-INF") == 2
    assert {key: store.objects[key] for key in published if key.startswith("p/0/")} == {
        key: data for key, data in published.items() if key.startswith("p/0/")
    }


@needs_ffmpeg
def test_a_failed_source_copy_falls_back_to_a_single_publish(tmp_path):
    store = _DiskStore(_source(tmp_path))
    on_playable = MagicMock()

    with patch(
        "packages.transcoder.ffmpeg_transcoder.build_remux_hls_command", return_value=["ffmpeg", "-i", "missing"],
    ):
        final = FFmpegTranscoder(store, "bucket", hwaccel="software").transcode(_job(), on_playable=on_playable)

    assert final.success
    on_playable.assert_not_called()


def test_version_becomes_ready_while_the_transcode_is_still_running():
    asset = MagicMock(id=uuid.uuid4(), project_id=uuid.uuid4())
    version = MagicMock(id=uuid.uuid4(), processing_status=ProcessingStatus.processing)
    media_file = MagicMock(s3_key_raw="raw/a.mp4", s3_key_processed=None)
    result = TranscodeResult(success=True, hls_prefix="p")
    seen: list[tuple] = []

    def transcode(_job, progress_callback, on_playable):
        on_playable(result)
        seen.append((version.processing_status, media_file.s3_key_processed))
        return result

    with (
        patch("packages.transcoder.ffmpeg_transcoder.FFmpegTranscoder") as transcoder,
        patch.object(transcode_tasks, "_publish_event") as publish,
    ):
        transcoder.return_value.transcode.side_effect = transcode
        transcode_tasks._process_video(MagicMock(), asset, version, media_file, MagicMock(), "p")

    assert seen == [(ProcessingStatus.ready, "p")]
    assert [call.args[1] for call in publish.call_args_list] == ["transcode_complete"]
