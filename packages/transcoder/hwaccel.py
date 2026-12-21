from __future__ import annotations

import os
import shutil
import subprocess

BACKENDS: tuple[str, ...] = ("nvenc", "qsv", "vaapi", "software")
HLS_SEGMENT_SECONDS = 4
_FIXED_TIMELINE_ARGS = ["-avoid_negative_ts", "disabled", "-output_ts_offset", "1"]


def select_backend(setting: str, encoders_text: str, has_dri: bool, has_nvidia: bool) -> str:
    selected = (setting or "auto").strip().lower()
    if selected in BACKENDS:
        return selected
    if has_nvidia and "h264_nvenc" in encoders_text:
        return "nvenc"
    if has_dri and "h264_vaapi" in encoders_text:
        return "vaapi"
    if has_dri and "h264_qsv" in encoders_text:
        return "qsv"
    return "software"


def probe_encoders() -> str:
    try:
        result = subprocess.run(
            ["ffmpeg", "-hide_banner", "-encoders"],
            capture_output=True,
            text=True,
            timeout=30,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    return result.stdout or ""


def resolve_backend(setting: str, vaapi_device: str = "/dev/dri/renderD128") -> str:
    device_dir = os.path.dirname(vaapi_device) or "/dev/dri"
    has_dri = os.path.isdir(device_dir)
    has_nvidia = os.path.exists("/dev/nvidiactl") or shutil.which("nvidia-smi") is not None
    return select_backend(setting, probe_encoders(), has_dri, has_nvidia)


def _global_args(backend: str, device: str) -> list[str]:
    if backend == "vaapi":
        return ["-vaapi_device", device]
    if backend == "qsv":
        return ["-init_hw_device", f"qsv=hw:{device}", "-filter_hw_device", "hw"]
    return []


def _filter_suffix(backend: str) -> str:
    if backend == "vaapi":
        return ",format=nv12,hwupload"
    if backend == "qsv":
        return ",hwupload=extra_hw_frames=64,format=qsv"
    return ""


def _hw_decode_args(backend: str) -> list[str]:
    if backend == "vaapi":
        return ["-hwaccel", "vaapi", "-hwaccel_output_format", "vaapi"]
    if backend == "nvenc":
        return ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]
    if backend == "qsv":
        return ["-hwaccel", "qsv", "-hwaccel_output_format", "qsv"]
    return []


def _hw_scale_filter(backend: str, index: int, scale: str, quality: str) -> str:
    width, height = scale.split(":", 1)
    if backend == "vaapi":
        return (
            f"[v{index}]scale_vaapi=w={width}:h={height}:"
            "force_original_aspect_ratio=decrease:force_divisible_by=2:format=nv12"
            f"[{quality}]"
        )
    if backend == "nvenc":
        return (
            f"[v{index}]scale_cuda=w={width}:h={height}:"
            "force_original_aspect_ratio=decrease:force_divisible_by=2:format=nv12"
            f"[{quality}]"
        )
    if backend == "qsv":
        return f"[v{index}]scale_qsv=w={width}:h={height}:format=nv12[{quality}]"
    raise ValueError(f"Hardware scale unsupported for backend: {backend}")


def _encoder_args(backend: str, index: int, quality: int) -> list[str]:
    if backend == "software":
        return [
            f"-c:v:{index}",
            "libx264",
            f"-crf:v:{index}",
            str(quality),
            f"-preset:v:{index}",
            "veryfast",
            f"-pix_fmt:v:{index}",
            "yuv420p",
        ]
    if backend == "nvenc":
        return [
            f"-c:v:{index}",
            "h264_nvenc",
            f"-rc:v:{index}",
            "vbr",
            f"-cq:v:{index}",
            str(quality),
            f"-b:v:{index}",
            "0",
            f"-preset:v:{index}",
            "p5",
        ]
    if backend == "vaapi":
        return [
            f"-c:v:{index}",
            "h264_vaapi",
            f"-rc_mode:v:{index}",
            "CQP",
            f"-qp:v:{index}",
            str(quality),
        ]
    if backend == "qsv":
        return [
            f"-c:v:{index}",
            "h264_qsv",
            f"-global_quality:v:{index}",
            str(quality),
            f"-preset:v:{index}",
            "medium",
        ]
    raise ValueError(f"Unknown backend: {backend}")


def build_remux_hls_command(
    input_url: str,
    hls_dir: str | os.PathLike[str],
    has_audio: bool = True,
    copy_audio: bool = True,
) -> list[str]:
    hls_path = os.fspath(hls_dir)
    cmd = ["ffmpeg", "-y", "-i", input_url, "-map", "0:V:0"]
    if has_audio:
        cmd += ["-map", "0:a:0"]
    cmd += ["-c:v", "copy"]
    if has_audio:
        cmd += ["-c:a", "copy"] if copy_audio else ["-c:a", "aac", "-b:a", "128k"]
    cmd += [
        *_FIXED_TIMELINE_ARGS,
        "-f",
        "hls",
        "-hls_time",
        str(HLS_SEGMENT_SECONDS),
        "-hls_playlist_type",
        "vod",
        "-hls_flags",
        "independent_segments",
        "-hls_segment_type",
        "mpegts",
        "-master_pl_name",
        "master.m3u8",
        "-var_stream_map",
        "v:0,a:0" if has_audio else "v:0",
        "-hls_segment_filename",
        os.path.join(hls_path, "%v", "seg_%03d.ts"),
        os.path.join(hls_path, "%v", "playlist.m3u8"),
    ]
    return cmd


def build_hls_command(
    input_url: str,
    qualities: list[str],
    quality_map: dict[str, tuple[str, int]],
    hls_dir: str | os.PathLike[str],
    backend: str,
    device: str = "/dev/dri/renderD128",
    hw_decode: bool = False,
    has_audio: bool = True,
    copy_audio: bool = False,
    copy_top_video: bool = False,
) -> list[str]:
    if copy_top_video and len(qualities) == 1:
        return build_remux_hls_command(
            input_url,
            hls_dir,
            has_audio=has_audio,
            copy_audio=copy_audio,
        )

    hls_path = os.fspath(hls_dir)
    suffix = _filter_suffix(backend)
    use_hw_decode = backend in ("vaapi", "nvenc", "qsv") and hw_decode
    encode_qualities = qualities[1:] if copy_top_video else qualities

    filter_branches: list[str] = []
    if len(encode_qualities) == 1:
        scale = quality_map[encode_qualities[0]][0]
        if use_hw_decode:
            filter_complex = _hw_scale_filter(backend, 0, scale, encode_qualities[0]).replace("[v0]", "[0:V:0]", 1)
        else:
            filter_complex = (
                f"[0:V:0]scale={scale}:force_original_aspect_ratio=decrease,"
                f"pad=ceil(iw/2)*2:ceil(ih/2)*2{suffix}[{encode_qualities[0]}]"
            )
    else:
        split_outputs = "".join(f"[v{index}]" for index in range(len(encode_qualities)))
        filter_complex = f"[0:V:0]split={len(encode_qualities)}{split_outputs};"
        for index, quality in enumerate(encode_qualities):
            scale = quality_map[quality][0]
            if use_hw_decode:
                filter_branches.append(_hw_scale_filter(backend, index, scale, quality))
            else:
                filter_branches.append(
                    f"[v{index}]scale={scale}:force_original_aspect_ratio=decrease,"
                    f"pad=ceil(iw/2)*2:ceil(ih/2)*2{suffix}[{quality}]"
                )
        filter_complex += ";".join(filter_branches)

    cmd = ["ffmpeg", "-y"]
    cmd += _global_args(backend, device)
    if use_hw_decode:
        cmd += _hw_decode_args(backend)
    cmd += ["-i", input_url, "-filter_complex", filter_complex]

    for index, quality in enumerate(qualities):
        _scale, quality_target = quality_map[quality]
        if copy_top_video and index == 0:
            cmd += ["-map", "0:V:0"]
            if has_audio:
                cmd += ["-map", "a:0"]
            cmd += ["-c:v:0", "copy"]
        else:
            cmd += ["-map", f"[{quality}]"]
            if has_audio:
                cmd += ["-map", "a:0"]
            cmd += _encoder_args(backend, index, quality_target)
            keyframe_expr = "source" if copy_top_video else f"expr:gte(t,n_forced*{HLS_SEGMENT_SECONDS})"
            cmd += [f"-force_key_frames:v:{index}", keyframe_expr]

    if has_audio:
        cmd += ["-c:a", "copy"] if copy_audio else ["-c:a", "aac", "-b:a", "128k"]

    cmd += [
        *_FIXED_TIMELINE_ARGS,
        "-f",
        "hls",
        "-hls_time",
        str(HLS_SEGMENT_SECONDS),
        "-hls_playlist_type",
        "vod",
        "-hls_flags",
        "independent_segments",
        "-hls_segment_type",
        "mpegts",
        "-master_pl_name",
        "master.m3u8",
        "-var_stream_map",
        " ".join(
            f"v:{index},a:{index}" if has_audio else f"v:{index}"
            for index in range(len(qualities))
        ),
        "-hls_segment_filename",
        os.path.join(hls_path, "%v", "seg_%03d.ts"),
        os.path.join(hls_path, "%v", "playlist.m3u8"),
    ]
    return cmd
