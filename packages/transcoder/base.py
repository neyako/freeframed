from dataclasses import dataclass, field
from typing import Optional

@dataclass
class TranscodeJob:
    version_id: str
    input_s3_key: str
    output_s3_prefix: str
    qualities: list[str] = field(default_factory=lambda: ["1080p", "720p", "360p"])

@dataclass
class TranscodeResult:
    success: bool
    hls_prefix: Optional[str] = None
    thumbnail_key: Optional[str] = None
    error: Optional[str] = None
    duration_seconds: Optional[float] = None
    width: Optional[int] = None
    height: Optional[int] = None
    fps: Optional[float] = None
    # The input has audio but no video stream at all: a good file that is not
    # video, so the caller can treat it as audio instead of reporting a failure.
    no_video_stream: bool = False

@dataclass
class VideoMetadata:
    duration_seconds: float
    width: int
    height: int
    fps: float
