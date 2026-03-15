import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse


ROOT_DIR = Path(__file__).resolve().parent
STATIC_DIR = ROOT_DIR / "static"
RUNTIME_DIR = ROOT_DIR / "runtime"
JOBS_DIR = RUNTIME_DIR / "jobs"
LIBRARY_DIR = RUNTIME_DIR / "library"
CACHE_DIR = RUNTIME_DIR / "cache"
VENDOR_DIR = ROOT_DIR / "vendor"
MAX_JOB_AGE_SECONDS = 60 * 60 * 6
BRAND_NAME = "7R Cutter"
MAX_CACHE_AGE_SECONDS = 60 * 60 * 24
CACHE_LAYOUT_VERSION = "v2"

for directory in (STATIC_DIR, JOBS_DIR, CACHE_DIR, LIBRARY_DIR):
    directory.mkdir(parents=True, exist_ok=True)

if VENDOR_DIR.exists():
    sys.path.insert(0, str(VENDOR_DIR))

try:
    from yt_dlp import YoutubeDL
    from yt_dlp.utils import DownloadError
except ImportError as exc:  # pragma: no cover - startup guard
    raise SystemExit(
        "yt-dlp is missing. Run `python -m pip install yt-dlp --target .\\vendor` in this project."
    ) from exc


FFMPEG_BIN = shutil.which("ffmpeg")
if not FFMPEG_BIN:  # pragma: no cover - startup guard
    raise SystemExit("ffmpeg is not available on PATH.")


MP4_QUALITY_PROFILES = {
    "high": {
        "label": "1080p High",
        "max_height": 1080,
        "crf": "18",
        "preset": "medium",
        "audio_bitrate": "192k",
        "filename_tag": "1080p-high",
    },
    "balanced": {
        "label": "720p Balanced",
        "max_height": 720,
        "crf": "20",
        "preset": "veryfast",
        "audio_bitrate": "160k",
        "filename_tag": "720p-balanced",
    },
    "compact": {
        "label": "480p Compact",
        "max_height": 480,
        "crf": "24",
        "preset": "veryfast",
        "audio_bitrate": "128k",
        "filename_tag": "480p-compact",
    },
}

MP3_QUALITY_PROFILES = {
    "high": {
        "label": "320 kbps",
        "audio_bitrate": "320k",
        "filename_tag": "320kbps",
    },
    "balanced": {
        "label": "192 kbps",
        "audio_bitrate": "192k",
        "filename_tag": "192kbps",
    },
    "compact": {
        "label": "128 kbps",
        "audio_bitrate": "128k",
        "filename_tag": "128kbps",
    },
}


JOBS: dict[str, dict] = {}
JOBS_LOCK = threading.Lock()


def cleanup_directory(directory: Path, max_age_seconds: int) -> None:
    cutoff = time.time() - max_age_seconds
    for child in directory.iterdir():
        try:
            if child.stat().st_mtime < cutoff:
                if child.is_dir():
                    shutil.rmtree(child, ignore_errors=True)
                else:
                    child.unlink(missing_ok=True)
        except OSError:
            continue


def cleanup_runtime() -> None:
    cleanup_directory(JOBS_DIR, MAX_JOB_AGE_SECONDS)
    cleanup_directory(CACHE_DIR, MAX_CACHE_AGE_SECONDS)

    cutoff = time.time() - MAX_JOB_AGE_SECONDS
    with JOBS_LOCK:
        stale_job_ids = [
            job_id
            for job_id, job in JOBS.items()
            if job["status"] != "running" and job["updated_at"] < cutoff
        ]
        for job_id in stale_job_ids:
            del JOBS[job_id]


def clamp_progress(value: float) -> int:
    return max(0, min(100, int(round(value))))


def json_response(handler: BaseHTTPRequestHandler, status: int, payload: dict) -> None:
    body = json.dumps(payload).encode("utf-8")
    try:
        handler.send_response(status)
        handler.send_header("Content-Type", "application/json; charset=utf-8")
        handler.send_header("Content-Length", str(len(body)))
        handler.send_header("Cache-Control", "no-store")
        handler.end_headers()
        handler.wfile.write(body)
    except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
        return


def read_json_body(handler: BaseHTTPRequestHandler) -> dict:
    raw_length = handler.headers.get("Content-Length", "0")
    try:
        content_length = int(raw_length)
    except ValueError as exc:
        raise ValueError("Invalid request body length.") from exc

    if content_length <= 0:
        raise ValueError("Request body is required.")

    body = handler.rfile.read(content_length)
    try:
        return json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("Request body must be valid JSON.") from exc


def validate_video_url(url: str) -> str:
    candidate = (url or "").strip()
    if not candidate:
        raise ValueError("A YouTube video URL is required.")

    parsed = urlparse(candidate)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("Use a full YouTube URL starting with http:// or https://.")

    host = parsed.netloc.lower()
    valid_hosts = {
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtu.be",
        "www.youtu.be",
    }
    if host not in valid_hosts:
        raise ValueError("Only YouTube video URLs are supported.")

    return candidate


def sanitize_filename(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._ -]+", "", value).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned[:90] or "clip"


def build_output_filename(
    title: str,
    start_time: float,
    end_time: float,
    quality_profile: dict,
    export_format: str,
) -> str:
    safe_title = sanitize_filename(title)
    brand_tag = sanitize_filename(BRAND_NAME)
    return (
        f"{safe_title}_{format_seconds_for_name(start_time)}_to_"
        f"{format_seconds_for_name(end_time)}_{quality_profile['filename_tag']}_{brand_tag}.{export_format}"
    )


def format_seconds_for_name(value: float) -> str:
    total = max(0, int(round(value)))
    hours, remainder = divmod(total, 3600)
    minutes, seconds = divmod(remainder, 60)
    if hours:
        return f"{hours:02d}-{minutes:02d}-{seconds:02d}"
    return f"{minutes:02d}-{seconds:02d}"


def format_eta(seconds: int | float | None) -> str:
    if seconds is None:
        return ""
    total = max(0, int(seconds))
    minutes, secs = divmod(total, 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f"{hours:02d}:{minutes:02d}:{secs:02d}"
    return f"{minutes:02d}:{secs:02d}"


def format_speed(speed_bytes_per_second: int | float | None) -> str:
    if not speed_bytes_per_second:
        return ""

    speed = float(speed_bytes_per_second)
    units = ["B", "KB", "MB", "GB"]
    unit_index = 0
    while speed >= 1024 and unit_index < len(units) - 1:
        speed /= 1024
        unit_index += 1
    return f"{speed:.1f} {units[unit_index]}/s"


def extract_video_info(url: str) -> dict:
    options = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "extract_flat": False,
        "skip_download": True,
    }
    with YoutubeDL(options) as ydl:
        info = ydl.extract_info(url, download=False)

    if not info:
        raise ValueError("The video metadata could not be loaded.")

    if info.get("_type") == "playlist":
        raise ValueError("Playlists are not supported. Paste a single video URL.")

    duration = info.get("duration")
    if not duration or duration <= 0:
        raise ValueError("This video is missing a usable duration.")

    thumbnails = info.get("thumbnails") or []
    thumbnail = thumbnails[-1]["url"] if thumbnails else info.get("thumbnail")

    return {
        "id": info.get("id"),
        "title": info.get("title") or "Untitled video",
        "uploader": info.get("uploader") or info.get("channel") or "Unknown channel",
        "duration": int(duration),
        "thumbnail": thumbnail,
        "webpage_url": info.get("webpage_url") or url,
        "embed_url": f"https://www.youtube.com/embed/{info.get('id')}",
    }


def get_quality_profile(export_format: str, quality_key: str | None) -> dict:
    if export_format == "mp4":
        profiles = MP4_QUALITY_PROFILES
        default_key = "balanced"
    elif export_format == "mp3":
        profiles = MP3_QUALITY_PROFILES
        default_key = "balanced"
    else:
        raise ValueError("Export format must be mp4 or mp3.")

    resolved_key = quality_key or default_key
    profile = profiles.get(resolved_key)
    if not profile:
        raise ValueError(f"Invalid {export_format.upper()} quality option.")
    return profile


def find_media_file(directory: Path) -> Path | None:
    if not directory.exists():
        return None

    candidates = [
        path
        for path in directory.iterdir()
        if path.is_file() and path.suffix.lower() not in {".part", ".temp", ".json", ".description", ".ytdl"}
    ]
    if not candidates:
        return None
    return max(candidates, key=lambda path: path.stat().st_size)


def build_quick_video_format(max_height: int) -> str:
    return (
        f"bestvideo*[height<={max_height}][ext=mp4]+bestaudio[ext=m4a]/"
        f"bestvideo[height<={max_height}][ext=mp4]+bestaudio[ext=m4a]/"
        f"best[height<={max_height}][ext=mp4]/"
        f"bestvideo*[height<={max_height}]+bestaudio/"
        f"best[height<={max_height}]/best"
    )


def build_library_video_format(max_height: int) -> str:
    return (
        f"bestvideo*[height<={max_height}][ext=mp4]+bestaudio[ext=m4a]/"
        f"bestvideo[height<={max_height}][ext=mp4]+bestaudio[ext=m4a]/"
        f"bestvideo*[height<={max_height}][ext=webm]+bestaudio[ext=webm]/"
        f"bestvideo[height<={max_height}][ext=webm]+bestaudio[ext=webm]/"
        f"best[height<={max_height}][ext=mp4]/"
        f"best[height<={max_height}][ext=webm]/best"
    )


def build_audio_format() -> str:
    return "bestaudio[ext=m4a]/bestaudio/best"


def build_download_ranges(start_time: float, end_time: float):
    def callback(info_dict: dict, ydl: YoutubeDL):  # pragma: no cover - yt-dlp callback
        del info_dict, ydl
        return (
            {
                "start_time": float(start_time),
                "end_time": float(end_time),
            },
        )

    return callback


def get_library_item_dir(video_id: str) -> Path:
    return LIBRARY_DIR / video_id


def get_library_manifest_path(video_id: str) -> Path:
    return get_library_item_dir(video_id) / "manifest.json"


def load_library_manifest(video_id: str) -> dict | None:
    manifest_path = get_library_manifest_path(video_id)
    if not manifest_path.exists():
        return None

    try:
        return json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def get_library_source_path(manifest: dict | None) -> Path | None:
    if not manifest:
        return None

    video_id = manifest.get("video_id")
    source_name = manifest.get("source_name")
    if not video_id or not source_name:
        return None

    source_path = get_library_item_dir(str(video_id)) / str(source_name)
    if source_path.exists() and source_path.is_file():
        return source_path
    return None


def serialize_library_item(manifest: dict) -> dict:
    return {
        "video_id": manifest.get("video_id"),
        "title": manifest.get("title"),
        "uploader": manifest.get("uploader"),
        "duration": manifest.get("duration"),
        "thumbnail": manifest.get("thumbnail"),
        "webpage_url": manifest.get("webpage_url"),
        "source_quality": manifest.get("source_quality"),
        "source_label": manifest.get("source_label"),
        "source_max_height": manifest.get("source_max_height"),
        "source_ext": manifest.get("source_ext"),
        "source_size": manifest.get("source_size"),
        "downloaded_at": manifest.get("downloaded_at"),
        "media_url": f"/api/library/{manifest.get('video_id')}/media",
    }


def list_library_items() -> list[dict]:
    items: list[dict] = []
    for child in LIBRARY_DIR.iterdir():
        if not child.is_dir():
            continue
        manifest = load_library_manifest(child.name)
        if not manifest or not get_library_source_path(manifest):
            continue
        items.append(serialize_library_item(manifest))

    items.sort(key=lambda item: float(item.get("downloaded_at") or 0), reverse=True)
    return items


def save_library_manifest(info: dict, source_path: Path, quality_key: str, quality_profile: dict) -> dict:
    manifest = {
        "video_id": info["id"],
        "title": info["title"],
        "uploader": info["uploader"],
        "duration": info["duration"],
        "thumbnail": info["thumbnail"],
        "webpage_url": info["webpage_url"],
        "source_quality": quality_key,
        "source_label": quality_profile["label"],
        "source_max_height": quality_profile["max_height"],
        "source_name": source_path.name,
        "source_ext": source_path.suffix.lower(),
        "source_size": source_path.stat().st_size,
        "downloaded_at": time.time(),
    }
    get_library_manifest_path(info["id"]).write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def delete_library_item(video_id: str) -> dict:
    manifest = load_library_manifest(video_id)
    item_dir = get_library_item_dir(video_id)
    if not manifest or not item_dir.exists():
        raise FileNotFoundError("Library item not found.")

    deleted = {
        "video_id": video_id,
        "title": manifest.get("title"),
    }
    shutil.rmtree(item_dir)
    return deleted


def get_cache_bucket(export_format: str, quality_profile: dict) -> str:
    if export_format == "mp4":
        return f"{CACHE_LAYOUT_VERSION}_video_{quality_profile['max_height']}"
    return f"{CACHE_LAYOUT_VERSION}_audio"


def get_cached_source(video_id: str, export_format: str, quality_profile: dict) -> Path | None:
    cache_root = CACHE_DIR / video_id
    requested_bucket = get_cache_bucket(export_format, quality_profile)
    cached = find_media_file(cache_root / requested_bucket)
    if cached:
        return cached

    if export_format == "mp4":
        required_height = quality_profile["max_height"]
        fallback_heights = sorted(
            [profile["max_height"] for profile in MP4_QUALITY_PROFILES.values() if profile["max_height"] > required_height],
            reverse=True,
        )
        for height in fallback_heights:
            fallback = find_media_file(cache_root / f"{CACHE_LAYOUT_VERSION}_video_{height}")
            if fallback:
                return fallback
        return None

    audio_cached = find_media_file(cache_root / f"{CACHE_LAYOUT_VERSION}_audio")
    if audio_cached:
        return audio_cached

    for height in sorted([profile["max_height"] for profile in MP4_QUALITY_PROFILES.values()], reverse=True):
        fallback = find_media_file(cache_root / f"{CACHE_LAYOUT_VERSION}_video_{height}")
        if fallback:
            return fallback
    return None


def create_job(job_id: str, job_type: str, payload: dict) -> None:
    now = time.time()
    with JOBS_LOCK:
        JOBS[job_id] = {
            "job_id": job_id,
            "job_type": job_type,
            "status": "queued",
            "stage_key": "queued",
            "stage_label": "Queued",
            "detail": "Waiting to start.",
            "progress": 0,
            "error": None,
            "file_name": None,
            "output_path": None,
            "download_url": None,
            "result": None,
            "created_at": now,
            "updated_at": now,
            "payload": payload,
        }


def update_job(
    job_id: str,
    *,
    status: str | None = None,
    stage_key: str | None = None,
    stage_label: str | None = None,
    detail: str | None = None,
    progress: float | int | None = None,
    error: str | None = None,
    file_name: str | None = None,
    output_path: str | None = None,
    result: dict | None = None,
) -> None:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            return

        if status is not None:
            job["status"] = status
        if stage_key is not None:
            job["stage_key"] = stage_key
        if stage_label is not None:
            job["stage_label"] = stage_label
        if detail is not None:
            job["detail"] = detail
        if progress is not None:
            job["progress"] = clamp_progress(progress)
        if error is not None:
            job["error"] = error
        if file_name is not None:
            job["file_name"] = file_name
        if output_path is not None:
            job["output_path"] = output_path
            job["download_url"] = f"/api/jobs/{job_id}/download"
        if result is not None:
            job["result"] = result
        job["updated_at"] = time.time()


def get_job_snapshot(job_id: str) -> dict | None:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            return None

        return {
            "job_id": job["job_id"],
            "job_type": job["job_type"],
            "status": job["status"],
            "stage_key": job["stage_key"],
            "stage_label": job["stage_label"],
            "detail": job["detail"],
            "progress": job["progress"],
            "error": job["error"],
            "file_name": job["file_name"],
            "download_url": job["download_url"],
            "result": job["result"],
        }


def get_job_stage_key(job_id: str) -> str:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            return "prepare"
        return job["stage_key"]


def validate_trim_window(duration: int, start_time: float, end_time: float, export_format: str) -> None:
    if start_time < 0:
        raise ValueError("Start time cannot be negative.")
    if end_time <= start_time:
        raise ValueError("End time must be greater than the start time.")
    if end_time > duration:
        raise ValueError("End time is beyond the video duration.")
    if export_format not in {"mp4", "mp3"}:
        raise ValueError("Export format must be mp4 or mp3.")


def make_download_hook(
    job_id: str,
    *,
    stage_label: str,
    start_progress: int,
    end_progress: int,
    finished_label: str,
    finished_detail: str,
) -> list:
    def progress_hook(progress_data: dict) -> None:  # pragma: no cover - yt-dlp callback
        status = progress_data.get("status")
        if status == "downloading":
            total_bytes = progress_data.get("total_bytes") or progress_data.get("total_bytes_estimate") or 0
            downloaded_bytes = progress_data.get("downloaded_bytes", 0)
            fraction = downloaded_bytes / total_bytes if total_bytes else 0
            parts = [f"{fraction * 100:.0f}%"]
            speed = format_speed(progress_data.get("speed"))
            eta = format_eta(progress_data.get("eta"))
            if speed:
                parts.append(speed)
            if eta:
                parts.append(f"ETA {eta}")

            update_job(
                job_id,
                stage_key="download",
                stage_label=stage_label,
                detail=" | ".join(parts),
                progress=start_progress + (fraction * (end_progress - start_progress)),
            )
        elif status == "finished":
            update_job(
                job_id,
                stage_key="download",
                stage_label=finished_label,
                detail=finished_detail,
                progress=end_progress,
            )

    return [progress_hook]


def run_yt_dlp_download(url: str, output_dir: Path, options: dict, hook_args: dict, job_id: str) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    base_options = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "restrictfilenames": True,
        "nopart": True,
        "noprogress": True,
        "retries": 3,
        "concurrent_fragment_downloads": 4,
        "ffmpeg_location": str(Path(FFMPEG_BIN).parent),
        "progress_hooks": make_download_hook(job_id, **hook_args),
        "outtmpl": str(output_dir / "source.%(ext)s"),
    }
    base_options.update(options)

    with YoutubeDL(base_options) as ydl:
        ydl.extract_info(url, download=True)

    source_file = find_media_file(output_dir)
    if not source_file:
        raise RuntimeError("The media download finished without a usable file.")
    return source_file


def parse_ffmpeg_progress_time(line: str) -> float | None:
    if line.startswith("out_time_ms=") or line.startswith("out_time_us="):
        raw_value = line.split("=", 1)[1]
        try:
            return int(raw_value) / 1_000_000
        except ValueError:
            return None
    return None


def run_ffmpeg_command(
    command: list[str],
    *,
    duration_seconds: float,
    job_id: str,
    stage_key: str,
    stage_label: str,
    detail_prefix: str,
    start_progress: int,
    end_progress: int,
    error_message: str,
) -> None:
    update_job(
        job_id,
        stage_key=stage_key,
        stage_label=stage_label,
        detail=detail_prefix,
        progress=start_progress,
    )

    process = subprocess.Popen(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )

    if not process.stdout or not process.stderr:
        raise RuntimeError("ffmpeg did not start correctly.")

    safe_duration = max(duration_seconds, 1.0)
    for raw_line in process.stdout:
        line = raw_line.strip()
        if not line:
            continue

        elapsed_seconds = parse_ffmpeg_progress_time(line)
        if elapsed_seconds is None:
            continue

        fraction = min(max(elapsed_seconds / safe_duration, 0), 1)
        update_job(
            job_id,
            stage_key=stage_key,
            stage_label=stage_label,
            detail=f"{detail_prefix} {fraction * 100:.0f}%",
            progress=start_progress + (fraction * (end_progress - start_progress)),
        )

    stderr_output = process.stderr.read().strip()
    return_code = process.wait()
    if return_code != 0:
        raise RuntimeError(stderr_output or error_message)


def download_quick_source(
    url: str,
    start_time: float,
    end_time: float,
    export_format: str,
    quality_profile: dict,
    job_id: str,
) -> Path:
    output_dir = JOBS_DIR / job_id / "source"
    options = {
        "download_ranges": build_download_ranges(start_time, end_time),
        "force_keyframes_at_cuts": True,
    }

    if export_format == "mp4":
        options["format"] = build_quick_video_format(quality_profile["max_height"])
        options["merge_output_format"] = "mp4"
        hook_args = {
            "stage_label": "Downloading selected video range",
            "start_progress": 14,
            "end_progress": 72,
            "finished_label": "Finalizing selected range",
            "finished_detail": "Only the selected range was fetched. Preparing the MP4 clip.",
        }
    else:
        options["format"] = build_audio_format()
        hook_args = {
            "stage_label": "Downloading selected audio range",
            "start_progress": 14,
            "end_progress": 72,
            "finished_label": "Preparing selected audio",
            "finished_detail": "Only the selected range was fetched. Preparing the MP3 clip.",
        }

    return run_yt_dlp_download(url, output_dir, options, hook_args, job_id)


def should_reuse_library_item(manifest: dict | None, quality_profile: dict) -> bool:
    if not manifest or not get_library_source_path(manifest):
        return False
    existing_height = int(manifest.get("source_max_height") or 0)
    return existing_height >= quality_profile["max_height"]


def normalize_library_media(source_path: Path, duration_seconds: float, quality_profile: dict, job_id: str) -> Path:
    if source_path.suffix.lower() in {".mp4", ".webm"}:
        return source_path

    normalized_path = source_path.with_suffix(".mp4")
    copy_command = [
        FFMPEG_BIN,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostats",
        "-progress",
        "pipe:1",
        "-i",
        str(source_path),
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        str(normalized_path),
    ]

    try:
        run_ffmpeg_command(
            copy_command,
            duration_seconds=duration_seconds,
            job_id=job_id,
            stage_key="finalize",
            stage_label="Preparing local playback",
            detail_prefix="Making the saved source playable in the browser.",
            start_progress=90,
            end_progress=97,
            error_message="ffmpeg failed while preparing the saved source.",
        )
    except RuntimeError:
        transcode_command = [
            FFMPEG_BIN,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostats",
            "-progress",
            "pipe:1",
            "-i",
            str(source_path),
            "-vf",
            (
                "scale="
                f"w=-2:h={quality_profile['max_height']}:"
                "force_original_aspect_ratio=decrease:"
                "force_divisible_by=2"
            ),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-movflags",
            "+faststart",
            str(normalized_path),
        ]
        run_ffmpeg_command(
            transcode_command,
            duration_seconds=duration_seconds,
            job_id=job_id,
            stage_key="finalize",
            stage_label="Preparing local playback",
            detail_prefix="Converting the saved source for browser playback.",
            start_progress=90,
            end_progress=97,
            error_message="ffmpeg failed while converting the saved source.",
        )

    source_path.unlink(missing_ok=True)
    return normalized_path


def download_library_source(url: str, info: dict, quality_key: str, quality_profile: dict, job_id: str) -> dict:
    existing_manifest = load_library_manifest(info["id"])
    if should_reuse_library_item(existing_manifest, quality_profile):
        return existing_manifest or {}

    library_dir = get_library_item_dir(info["id"])
    if library_dir.exists():
        shutil.rmtree(library_dir, ignore_errors=True)
    library_dir.mkdir(parents=True, exist_ok=True)

    source_path = run_yt_dlp_download(
        url,
        library_dir,
        {
            "format": build_library_video_format(quality_profile["max_height"]),
        },
        {
            "stage_label": "Downloading full source video",
            "start_progress": 16,
            "end_progress": 88,
            "finished_label": "Preparing library source",
            "finished_detail": "Full download finished. Preparing it for the offline editor.",
        },
        job_id,
    )

    source_path = normalize_library_media(source_path, info["duration"], quality_profile, job_id)
    return save_library_manifest(info, source_path, quality_key, quality_profile)


def remux_to_mp4(source_path: Path, output_path: Path, clip_length: float, job_id: str) -> None:
    command = [
        FFMPEG_BIN,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostats",
        "-progress",
        "pipe:1",
        "-i",
        str(source_path),
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        str(output_path),
    ]
    run_ffmpeg_command(
        command,
        duration_seconds=clip_length,
        job_id=job_id,
        stage_key="render",
        stage_label="Finalizing clip",
        detail_prefix="Preparing the MP4 file.",
        start_progress=78,
        end_progress=96,
        error_message="ffmpeg failed while preparing the MP4 file.",
    )


def run_ffmpeg(
    source_path: Path,
    output_path: Path,
    start_time: float,
    clip_length: float,
    export_format: str,
    quality_profile: dict,
    job_id: str,
) -> None:
    base_command = [
        FFMPEG_BIN,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostats",
        "-progress",
        "pipe:1",
        "-i",
        str(source_path),
        "-ss",
        f"{start_time:.3f}",
        "-t",
        f"{clip_length:.3f}",
    ]

    if export_format == "mp3":
        command = base_command + [
            "-vn",
            "-c:a",
            "libmp3lame",
            "-b:a",
            quality_profile["audio_bitrate"],
            str(output_path),
        ]
        detail_prefix = "Encoding the MP3 clip."
    else:
        command = base_command + [
            "-vf",
            (
                "scale="
                f"w=-2:h={quality_profile['max_height']}:"
                "force_original_aspect_ratio=decrease:"
                "force_divisible_by=2"
            ),
            "-c:v",
            "libx264",
            "-preset",
            quality_profile["preset"],
            "-crf",
            quality_profile["crf"],
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            quality_profile["audio_bitrate"],
            "-movflags",
            "+faststart",
            str(output_path),
        ]
        detail_prefix = "Encoding the MP4 clip."

    run_ffmpeg_command(
        command,
        duration_seconds=clip_length,
        job_id=job_id,
        stage_key="render",
        stage_label="Rendering clip",
        detail_prefix=detail_prefix,
        start_progress=76,
        end_progress=96,
        error_message="ffmpeg failed while rendering the clip.",
    )


def finalize_quick_mp4(source_path: Path, output_path: Path, clip_length: float, quality_profile: dict, job_id: str) -> None:
    update_job(
        job_id,
        stage_key="render",
        stage_label="Finalizing clip",
        detail="Preparing the MP4 download.",
        progress=78,
    )

    if source_path.suffix.lower() == ".mp4":
        shutil.move(str(source_path), str(output_path))
        update_job(
            job_id,
            stage_key="render",
            stage_label="Finalizing clip",
            detail="Selected range is ready as an MP4 file.",
            progress=96,
        )
        return

    try:
        remux_to_mp4(source_path, output_path, clip_length, job_id)
    except RuntimeError:
        run_ffmpeg(source_path, output_path, 0, clip_length, "mp4", quality_profile, job_id)


def process_download_job(job_id: str) -> None:
    snapshot = get_job_snapshot(job_id)
    if not snapshot:
        return

    with JOBS_LOCK:
        payload = JOBS[job_id]["payload"]

    url = payload["url"]
    start_time = payload["start"]
    end_time = payload["end"]
    export_format = payload["format"]
    quality = payload["quality"]
    quality_profile = get_quality_profile(export_format, quality)

    try:
        update_job(
            job_id,
            status="running",
            stage_key="prepare",
            stage_label="Checking video",
            detail="Loading video metadata and validating the selected range.",
            progress=4,
            error=None,
        )

        info = extract_video_info(url)
        validate_trim_window(info["duration"], start_time, end_time, export_format)
        clip_length = end_time - start_time

        update_job(
            job_id,
            stage_key="prepare",
            stage_label="Preparing quick cut",
            detail=f"Quick cut will download only {format_seconds_for_name(clip_length)} from the source video.",
            progress=10,
        )

        source_path = download_quick_source(url, start_time, end_time, export_format, quality_profile, job_id)

        job_dir = JOBS_DIR / job_id
        output_dir = job_dir / "output"
        output_dir.mkdir(parents=True, exist_ok=True)

        output_filename = build_output_filename(
            info["title"],
            start_time,
            end_time,
            quality_profile,
            export_format,
        )
        output_path = output_dir / output_filename

        if export_format == "mp4":
            finalize_quick_mp4(source_path, output_path, clip_length, quality_profile, job_id)
        else:
            run_ffmpeg(source_path, output_path, 0, clip_length, export_format, quality_profile, job_id)

        update_job(
            job_id,
            status="complete",
            stage_key="ready",
            stage_label="Ready to download",
            detail="Quick cut finished successfully.",
            progress=100,
            file_name=output_filename,
            output_path=str(output_path),
            result={"video_id": info["id"], "mode": "quick"},
        )
    except (ValueError, DownloadError) as exc:
        update_job(
            job_id,
            status="error",
            stage_key=get_job_stage_key(job_id),
            stage_label="Quick cut failed",
            detail=str(exc),
            error=str(exc),
            progress=100,
        )
    except Exception as exc:
        update_job(
            job_id,
            status="error",
            stage_key=get_job_stage_key(job_id),
            stage_label="Quick cut failed",
            detail=str(exc) or "Quick cut failed.",
            error=str(exc) or "Quick cut failed.",
            progress=100,
        )


def process_library_download_job(job_id: str) -> None:
    snapshot = get_job_snapshot(job_id)
    if not snapshot:
        return

    with JOBS_LOCK:
        payload = JOBS[job_id]["payload"]

    url = payload["url"]
    quality_key = payload["quality"]
    quality_profile = get_quality_profile("mp4", quality_key)

    try:
        update_job(
            job_id,
            status="running",
            stage_key="prepare",
            stage_label="Checking video",
            detail="Loading video metadata for the offline library.",
            progress=5,
            error=None,
        )

        info = extract_video_info(url)
        existing_manifest = load_library_manifest(info["id"])
        if should_reuse_library_item(existing_manifest, quality_profile):
            update_job(
                job_id,
                status="complete",
                stage_key="ready",
                stage_label="Already in library",
                detail="This video is already saved locally at the same or higher source quality.",
                progress=100,
                result=serialize_library_item(existing_manifest or {}),
            )
            return

        update_job(
            job_id,
            stage_key="prepare",
            stage_label="Preparing library download",
            detail=f"Saving the full video once for offline trimming at {quality_profile['label']}.",
            progress=12,
        )

        manifest = download_library_source(url, info, quality_key, quality_profile, job_id)
        update_job(
            job_id,
            status="complete",
            stage_key="ready",
            stage_label="Saved to library",
            detail="The full source video is ready in the offline editor.",
            progress=100,
            result=serialize_library_item(manifest),
        )
    except (ValueError, DownloadError) as exc:
        update_job(
            job_id,
            status="error",
            stage_key=get_job_stage_key(job_id),
            stage_label="Library download failed",
            detail=str(exc),
            error=str(exc),
            progress=100,
        )
    except Exception as exc:
        update_job(
            job_id,
            status="error",
            stage_key=get_job_stage_key(job_id),
            stage_label="Library download failed",
            detail=str(exc) or "Library download failed.",
            error=str(exc) or "Library download failed.",
            progress=100,
        )


def process_library_export_job(job_id: str) -> None:
    snapshot = get_job_snapshot(job_id)
    if not snapshot:
        return

    with JOBS_LOCK:
        payload = JOBS[job_id]["payload"]

    video_id = payload["video_id"]
    start_time = payload["start"]
    end_time = payload["end"]
    export_format = payload["format"]
    quality_key = payload["quality"]
    quality_profile = get_quality_profile(export_format, quality_key)

    try:
        update_job(
            job_id,
            status="running",
            stage_key="prepare",
            stage_label="Preparing export",
            detail="Loading the saved source and validating the clip range.",
            progress=6,
            error=None,
        )

        manifest = load_library_manifest(video_id)
        source_path = get_library_source_path(manifest)
        if not manifest or not source_path:
            raise ValueError("The selected offline source is missing. Download it again.")

        validate_trim_window(int(manifest["duration"]), start_time, end_time, export_format)
        clip_length = end_time - start_time

        update_job(
            job_id,
            stage_key="prepare",
            stage_label="Starting export",
            detail=f"Exporting {format_seconds_for_name(clip_length)} from the saved local source.",
            progress=20,
        )

        job_dir = JOBS_DIR / job_id
        output_dir = job_dir / "output"
        output_dir.mkdir(parents=True, exist_ok=True)

        output_filename = build_output_filename(
            str(manifest["title"]),
            start_time,
            end_time,
            quality_profile,
            export_format,
        )
        output_path = output_dir / output_filename

        run_ffmpeg(source_path, output_path, start_time, clip_length, export_format, quality_profile, job_id)

        update_job(
            job_id,
            status="complete",
            stage_key="ready",
            stage_label="Ready to download",
            detail="Offline clip export finished successfully.",
            file_name=output_filename,
            output_path=str(output_path),
            result={"video_id": video_id, "mode": "offline"},
            progress=100,
        )
    except (ValueError, DownloadError) as exc:
        update_job(
            job_id,
            status="error",
            stage_key=get_job_stage_key(job_id),
            stage_label="Offline export failed",
            detail=str(exc),
            error=str(exc),
            progress=100,
        )
    except Exception as exc:
        update_job(
            job_id,
            status="error",
            stage_key=get_job_stage_key(job_id),
            stage_label="Offline export failed",
            detail=str(exc) or "Offline export failed.",
            error=str(exc) or "Offline export failed.",
            progress=100,
        )


def parse_range_header(range_header: str, file_size: int) -> tuple[int, int]:
    if not range_header.startswith("bytes="):
        raise ValueError("Invalid range unit.")

    range_spec = range_header.split("=", 1)[1].split(",", 1)[0].strip()
    if "-" not in range_spec:
        raise ValueError("Invalid range request.")

    start_raw, end_raw = range_spec.split("-", 1)
    if not start_raw:
        try:
            suffix_length = int(end_raw)
        except ValueError as exc:
            raise ValueError("Invalid suffix byte range.") from exc
        if suffix_length <= 0:
            raise ValueError("Invalid suffix byte range.")
        start = max(file_size - suffix_length, 0)
        end = file_size - 1
    else:
        try:
            start = int(start_raw)
            end = int(end_raw) if end_raw else file_size - 1
        except ValueError as exc:
            raise ValueError("Invalid byte range.") from exc

    if start < 0 or start >= file_size or end < start:
        raise IndexError("Byte range out of bounds.")

    return start, min(end, file_size - 1)


class TrimmerHandler(BaseHTTPRequestHandler):
    server_version = "7RCutter/3.0"

    def log_message(self, format: str, *args) -> None:
        return

    def do_DELETE(self) -> None:
        cleanup_runtime()
        parsed = urlparse(self.path)

        if parsed.path.startswith("/api/library/"):
            self.handle_library_delete(parsed.path)
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def do_GET(self) -> None:
        cleanup_runtime()
        parsed = urlparse(self.path)
        route = parsed.path

        if route == "/":
            self.serve_file(STATIC_DIR / "index.html")
            return

        if route == "/offline":
            self.serve_file(STATIC_DIR / "offline.html")
            return

        if route == "/health":
            json_response(self, HTTPStatus.OK, {"status": "ok"})
            return

        if route == "/api/library":
            self.handle_library_list()
            return

        if route.startswith("/api/jobs/"):
            self.handle_job_get(route)
            return

        if route.startswith("/api/library/"):
            self.handle_library_get(route)
            return

        if route.startswith("/static/"):
            relative_path = route.removeprefix("/static/")
            self.serve_file(STATIC_DIR / relative_path)
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def do_POST(self) -> None:
        cleanup_runtime()
        parsed = urlparse(self.path)

        try:
            payload = read_json_body(self)
        except ValueError as exc:
            json_response(self, HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed.path == "/api/preview":
            self.handle_preview(payload)
            return

        if parsed.path in {"/api/download-jobs", "/api/download"}:
            self.handle_create_download_job(payload)
            return

        if parsed.path == "/api/library-jobs":
            self.handle_create_library_job(payload)
            return

        if parsed.path == "/api/library-export-jobs":
            self.handle_create_library_export_job(payload)
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def handle_preview(self, payload: dict) -> None:
        try:
            url = validate_video_url(payload.get("url", ""))
            info = extract_video_info(url)
        except (ValueError, DownloadError) as exc:
            json_response(self, HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return
        except Exception:
            json_response(
                self,
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"error": "The video could not be loaded right now."},
            )
            return

        json_response(self, HTTPStatus.OK, info)

    def handle_create_download_job(self, payload: dict) -> None:
        try:
            url = validate_video_url(payload.get("url", ""))
            start_time = float(payload.get("start", 0))
            end_time = float(payload.get("end", 0))
            export_format = str(payload.get("format", "mp4")).lower()
            quality = str(payload.get("quality", "balanced")).lower()
            if start_time < 0:
                raise ValueError("Start time cannot be negative.")
            if end_time <= start_time:
                raise ValueError("End time must be greater than the start time.")
            if export_format not in {"mp4", "mp3"}:
                raise ValueError("Export format must be mp4 or mp3.")
            get_quality_profile(export_format, quality)
        except ValueError as exc:
            json_response(self, HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        job_id = uuid.uuid4().hex
        create_job(
            job_id,
            "quick_export",
            {
                "url": url,
                "start": start_time,
                "end": end_time,
                "format": export_format,
                "quality": quality,
            },
        )

        worker = threading.Thread(target=process_download_job, args=(job_id,), daemon=True)
        worker.start()

        snapshot = get_job_snapshot(job_id)
        json_response(self, HTTPStatus.ACCEPTED, snapshot or {"job_id": job_id})

    def handle_create_library_job(self, payload: dict) -> None:
        try:
            url = validate_video_url(payload.get("url", ""))
            quality = str(payload.get("quality", "balanced")).lower()
            get_quality_profile("mp4", quality)
        except ValueError as exc:
            json_response(self, HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        job_id = uuid.uuid4().hex
        create_job(
            job_id,
            "library_download",
            {
                "url": url,
                "quality": quality,
            },
        )

        worker = threading.Thread(target=process_library_download_job, args=(job_id,), daemon=True)
        worker.start()

        snapshot = get_job_snapshot(job_id)
        json_response(self, HTTPStatus.ACCEPTED, snapshot or {"job_id": job_id})

    def handle_create_library_export_job(self, payload: dict) -> None:
        try:
            video_id = str(payload.get("video_id", "")).strip()
            if not video_id:
                raise ValueError("Choose a downloaded offline source first.")
            start_time = float(payload.get("start", 0))
            end_time = float(payload.get("end", 0))
            export_format = str(payload.get("format", "mp4")).lower()
            quality = str(payload.get("quality", "balanced")).lower()
            if start_time < 0:
                raise ValueError("Start time cannot be negative.")
            if end_time <= start_time:
                raise ValueError("End time must be greater than the start time.")
            if export_format not in {"mp4", "mp3"}:
                raise ValueError("Export format must be mp4 or mp3.")
            get_quality_profile(export_format, quality)
        except ValueError as exc:
            json_response(self, HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        job_id = uuid.uuid4().hex
        create_job(
            job_id,
            "offline_export",
            {
                "video_id": video_id,
                "start": start_time,
                "end": end_time,
                "format": export_format,
                "quality": quality,
            },
        )

        worker = threading.Thread(target=process_library_export_job, args=(job_id,), daemon=True)
        worker.start()

        snapshot = get_job_snapshot(job_id)
        json_response(self, HTTPStatus.ACCEPTED, snapshot or {"job_id": job_id})

    def handle_job_get(self, route: str) -> None:
        parts = [part for part in route.split("/") if part]
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "jobs":
            self.handle_job_status(parts[2])
            return

        if len(parts) == 4 and parts[0] == "api" and parts[1] == "jobs" and parts[3] == "download":
            self.handle_job_download(parts[2])
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def handle_library_get(self, route: str) -> None:
        parts = [part for part in route.split("/") if part]
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "library":
            self.handle_library_item(parts[2])
            return

        if len(parts) == 4 and parts[0] == "api" and parts[1] == "library" and parts[3] == "media":
            self.handle_library_media(parts[2])
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def handle_library_delete(self, route: str) -> None:
        parts = [part for part in route.split("/") if part]
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "library":
            self.handle_delete_library_item(parts[2])
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def handle_job_status(self, job_id: str) -> None:
        snapshot = get_job_snapshot(job_id)
        if not snapshot:
            json_response(self, HTTPStatus.NOT_FOUND, {"error": "Job not found."})
            return

        json_response(self, HTTPStatus.OK, snapshot)

    def handle_job_download(self, job_id: str) -> None:
        with JOBS_LOCK:
            job = JOBS.get(job_id)
            output_path = Path(job["output_path"]) if job and job.get("output_path") else None

        if not job or not output_path or not output_path.exists():
            json_response(self, HTTPStatus.NOT_FOUND, {"error": "Finished file not found."})
            return

        if job["status"] != "complete":
            json_response(self, HTTPStatus.CONFLICT, {"error": "The file is not ready yet."})
            return

        self.stream_file(output_path, as_attachment=True, allow_range=False)

    def handle_library_list(self) -> None:
        json_response(self, HTTPStatus.OK, {"items": list_library_items()})

    def handle_library_item(self, video_id: str) -> None:
        manifest = load_library_manifest(video_id)
        source_path = get_library_source_path(manifest)
        if not manifest or not source_path:
            json_response(self, HTTPStatus.NOT_FOUND, {"error": "Library item not found."})
            return

        json_response(self, HTTPStatus.OK, serialize_library_item(manifest))

    def handle_library_media(self, video_id: str) -> None:
        manifest = load_library_manifest(video_id)
        source_path = get_library_source_path(manifest)
        if not manifest or not source_path:
            json_response(self, HTTPStatus.NOT_FOUND, {"error": "Library media not found."})
            return

        self.stream_file(source_path, as_attachment=False, allow_range=True)

    def handle_delete_library_item(self, video_id: str) -> None:
        try:
            deleted = delete_library_item(video_id)
        except FileNotFoundError:
            json_response(self, HTTPStatus.NOT_FOUND, {"error": "Library item not found."})
            return
        except OSError:
            json_response(
                self,
                HTTPStatus.CONFLICT,
                {"error": "The local file is busy right now. Pause playback or wait for exports to finish, then try again."},
            )
            return

        json_response(self, HTTPStatus.OK, {"deleted": deleted})

    def serve_file(self, path: Path) -> None:
        target = path.resolve()
        try:
            target.relative_to(STATIC_DIR.resolve())
        except ValueError:
            self.send_error(HTTPStatus.FORBIDDEN, "Forbidden")
            return

        if not target.exists() or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return

        mime_type, _ = mimetypes.guess_type(str(target))
        content_type = mime_type or "application/octet-stream"
        data = target.read_bytes()

        try:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            return

    def stream_file(self, path: Path, *, as_attachment: bool, allow_range: bool) -> None:
        file_size = path.stat().st_size
        content_type, _ = mimetypes.guess_type(str(path))
        range_header = self.headers.get("Range") if allow_range else None
        start = 0
        end = file_size - 1
        status = HTTPStatus.OK

        if range_header:
            try:
                start, end = parse_range_header(range_header, file_size)
                status = HTTPStatus.PARTIAL_CONTENT
            except IndexError:
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self.send_header("Content-Range", f"bytes */{file_size}")
                self.end_headers()
                return
            except ValueError:
                self.send_error(HTTPStatus.BAD_REQUEST, "Invalid range")
                return

        content_length = end - start + 1
        disposition = "attachment" if as_attachment else "inline"
        try:
            self.send_response(status)
            self.send_header("Content-Type", content_type or "application/octet-stream")
            self.send_header("Content-Length", str(content_length))
            self.send_header("Content-Disposition", f'{disposition}; filename="{path.name}"')
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "no-store")
            if status == HTTPStatus.PARTIAL_CONTENT:
                self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
            self.end_headers()

            with path.open("rb") as file_handle:
                file_handle.seek(start)
                remaining = content_length
                while remaining > 0:
                    chunk = file_handle.read(min(64 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            return


def main() -> None:
    cleanup_runtime()
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer(("127.0.0.1", port), TrimmerHandler)
    print(f"YT Trimmer running on http://127.0.0.1:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")


if __name__ == "__main__":
    main()
