import atexit
import base64
import hashlib
import html
import http.client
import json
import mimetypes
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import uuid
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from queue import Empty, Queue
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlparse
from urllib.request import Request, urlopen

try:
    import webview
except ImportError:
    webview = None

save_queue = Queue()

SETTINGS_LOCK = threading.Lock()
ACTIVE_PROCESSES_LOCK = threading.Lock()
OAUTH_LOCK = threading.Lock()
APP_STOP_EVENT = threading.Event()
ACTIVE_PROCESSES: set[subprocess.Popen] = set()
PENDING_OAUTH: dict[str, dict] = {}
SERVER_INSTANCE: ThreadingHTTPServer | None = None
SERVER_PORT: int | None = None
WINDOW = None
FORCED_EXIT_LOCK = threading.Lock()
FORCED_EXIT_SCHEDULED = False
FORCED_EXIT_DELAY_SECONDS = 3.0

def request_save_dialog(source_path):
    save_queue.put(source_path)

if getattr(sys, "frozen", False):
    ROOT_DIR = Path(sys._MEIPASS)
else:
    ROOT_DIR = Path(__file__).resolve().parent
VENDOR_DIR = ROOT_DIR / "vendor"
if VENDOR_DIR.exists():
    sys.path.insert(0, str(VENDOR_DIR))
STATIC_DIR = ROOT_DIR / "static"
RUNTIME_DIR = ROOT_DIR / "runtime"
JOBS_DIR = RUNTIME_DIR / "jobs"
LIBRARY_DIR = RUNTIME_DIR / "library"
CACHE_DIR = RUNTIME_DIR / "cache"
EXPORTS_DIR = RUNTIME_DIR / "exports"
SETTINGS_PATH = RUNTIME_DIR / "settings.json"
MAX_JOB_AGE_SECONDS = 60 * 60 * 6
BRAND_NAME = "7R Cutter"
MAX_CACHE_AGE_SECONDS = 60 * 60 * 24
CACHE_LAYOUT_VERSION = "v2"
DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"
GOOGLE_AUTH_SCOPES = [
    "https://www.googleapis.com/auth/youtube",
    "https://www.googleapis.com/auth/youtube.upload",
]

for directory in (STATIC_DIR, JOBS_DIR, CACHE_DIR, LIBRARY_DIR, EXPORTS_DIR):
    directory.mkdir(parents=True, exist_ok=True)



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


def find_drawtext_font() -> str | None:
    candidates = [
        Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / "arial.ttf",
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        Path("/System/Library/Fonts/Supplemental/Arial.ttf"),
    ]
    for candidate in candidates:
        if candidate.exists():
            return str(candidate)
    return None


DRAWTEXT_FONT_FILE = find_drawtext_font()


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

UPLOAD_PRIVACY_STATUSES = {"private", "unlisted", "public"}

CANVAS_PRESETS = {
    "source": {
        "label": "Original aspect",
        "width": None,
        "height": None,
        "orientation": "source",
    },
    "landscape": {
        "label": "Landscape 16:9",
        "width": 1920,
        "height": 1080,
        "orientation": "landscape",
    },
    "shorts": {
        "label": "Portrait 9:16",
        "width": 1080,
        "height": 1920,
        "orientation": "portrait",
    },
    "square": {
        "label": "Square 1:1",
        "width": 1080,
        "height": 1080,
        "orientation": "square",
    },
}
TEXT_POSITIONS = {"top", "center", "bottom"}
IMAGE_POSITIONS = {"top-left", "top-right", "bottom-left", "bottom-right", "center"}
BACKGROUND_STYLES = {"solid", "blur"}
FIT_MODES = {"contain", "cover"}
HEX_COLOR_RE = re.compile(r"^#?[0-9a-fA-F]{6}$")
SHORTS_MAX_DURATION_SECONDS = 180
MAX_OVERLAY_IMAGE_BYTES = 2 * 1024 * 1024


JOBS: dict[str, dict] = {}
JOBS_LOCK = threading.Lock()


def default_settings() -> dict:
    return {
        "youtube_api_key": "",
        "gemini_api_key": "",
        "gemini_model": DEFAULT_GEMINI_MODEL,
        "google_oauth_client_id": "",
        "google_oauth_client_secret": "",
        "auto_open_downloads": True,
        "continue_queue_on_error": True,
        "default_library_quality": "balanced",
        "default_mp4_quality": "balanced",
        "default_mp3_quality": "balanced",
        "default_canvas_preset": "source",
        "default_upload_privacy_status": "private",
        "default_upload_language": "",
        "google_oauth": {
            "access_token": "",
            "refresh_token": "",
            "expires_at": 0,
            "scope": "",
            "token_type": "Bearer",
            "channel_id": "",
            "channel_title": "",
            "channel_thumbnail": "",
            "uploads_playlist_id": "",
        },
    }


def coerce_bool(value, default: bool) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {"1", "true", "yes", "on"}:
            return True
        if normalized in {"0", "false", "no", "off"}:
            return False
        return default
    if isinstance(value, (int, float)):
        return bool(value)
    return default


def sanitize_settings_payload(settings: dict) -> dict:
    settings["auto_open_downloads"] = coerce_bool(settings.get("auto_open_downloads"), True)
    settings["continue_queue_on_error"] = coerce_bool(settings.get("continue_queue_on_error"), True)

    if str(settings.get("default_library_quality") or "").strip().lower() not in MP4_QUALITY_PROFILES:
        settings["default_library_quality"] = "balanced"
    else:
        settings["default_library_quality"] = str(settings.get("default_library_quality")).strip().lower()

    if str(settings.get("default_mp4_quality") or "").strip().lower() not in MP4_QUALITY_PROFILES:
        settings["default_mp4_quality"] = "balanced"
    else:
        settings["default_mp4_quality"] = str(settings.get("default_mp4_quality")).strip().lower()

    if str(settings.get("default_mp3_quality") or "").strip().lower() not in MP3_QUALITY_PROFILES:
        settings["default_mp3_quality"] = "balanced"
    else:
        settings["default_mp3_quality"] = str(settings.get("default_mp3_quality")).strip().lower()

    if str(settings.get("default_canvas_preset") or "").strip().lower() not in CANVAS_PRESETS:
        settings["default_canvas_preset"] = "source"
    else:
        settings["default_canvas_preset"] = str(settings.get("default_canvas_preset")).strip().lower()

    if str(settings.get("default_upload_privacy_status") or "").strip().lower() not in UPLOAD_PRIVACY_STATUSES:
        settings["default_upload_privacy_status"] = "private"
    else:
        settings["default_upload_privacy_status"] = str(settings.get("default_upload_privacy_status")).strip().lower()

    settings["default_upload_language"] = str(settings.get("default_upload_language") or "").strip()[:12]
    if not str(settings.get("gemini_model") or "").strip():
        settings["gemini_model"] = DEFAULT_GEMINI_MODEL
    return settings


def load_settings() -> dict:
    defaults = default_settings()
    try:
        raw = json.loads(SETTINGS_PATH.read_text(encoding="utf-8")) if SETTINGS_PATH.exists() else {}
    except (OSError, json.JSONDecodeError):
        raw = {}

    merged = defaults | {key: value for key, value in raw.items() if key in defaults and key != "google_oauth"}
    oauth_data = raw.get("google_oauth") if isinstance(raw.get("google_oauth"), dict) else {}
    merged["google_oauth"] = defaults["google_oauth"] | oauth_data
    return sanitize_settings_payload(merged)


def save_settings(settings: dict) -> dict:
    defaults = default_settings()
    payload = defaults | {key: value for key, value in settings.items() if key in defaults and key != "google_oauth"}
    payload["google_oauth"] = defaults["google_oauth"] | {
        key: value
        for key, value in (settings.get("google_oauth") or {}).items()
        if key in defaults["google_oauth"]
    }
    sanitize_settings_payload(payload)
    SETTINGS_PATH.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload


def update_settings(mutator) -> dict:
    with SETTINGS_LOCK:
        settings = load_settings()
        mutator(settings)
        return save_settings(settings)


def serialize_settings(settings: dict | None = None) -> dict:
    current = settings or load_settings()
    oauth = current.get("google_oauth") or {}
    return {
        "youtube_api_key": current.get("youtube_api_key", ""),
        "gemini_api_key": current.get("gemini_api_key", ""),
        "gemini_model": current.get("gemini_model", DEFAULT_GEMINI_MODEL),
        "google_oauth_client_id": current.get("google_oauth_client_id", ""),
        "google_oauth_client_secret": current.get("google_oauth_client_secret", ""),
        "auto_open_downloads": bool(current.get("auto_open_downloads", True)),
        "continue_queue_on_error": bool(current.get("continue_queue_on_error", True)),
        "default_library_quality": current.get("default_library_quality", "balanced"),
        "default_mp4_quality": current.get("default_mp4_quality", "balanced"),
        "default_mp3_quality": current.get("default_mp3_quality", "balanced"),
        "default_canvas_preset": current.get("default_canvas_preset", "source"),
        "default_upload_privacy_status": current.get("default_upload_privacy_status", "private"),
        "default_upload_language": current.get("default_upload_language", ""),
        "google_connected": bool(oauth.get("refresh_token") or oauth.get("access_token")),
        "google_channel": {
            "channel_id": oauth.get("channel_id", ""),
            "channel_title": oauth.get("channel_title", ""),
            "channel_thumbnail": oauth.get("channel_thumbnail", ""),
            "uploads_playlist_id": oauth.get("uploads_playlist_id", ""),
        },
    }


def get_export_item_dir(export_id: str) -> Path:
    return EXPORTS_DIR / export_id


def get_export_manifest_path(export_id: str) -> Path:
    return get_export_item_dir(export_id) / "manifest.json"


def load_export_manifest(export_id: str) -> dict | None:
    manifest_path = get_export_manifest_path(export_id)
    if not manifest_path.exists():
        return None

    try:
        return json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def get_export_media_path(manifest: dict | None) -> Path | None:
    if not manifest:
        return None

    export_id = manifest.get("export_id")
    file_name = manifest.get("file_name")
    if not export_id or not file_name:
        return None

    path = get_export_item_dir(str(export_id)) / str(file_name)
    if path.exists() and path.is_file():
        return path
    return None


def serialize_export_item(manifest: dict) -> dict:
    render_profile = manifest.get("render_profile") if isinstance(manifest.get("render_profile"), dict) else {}
    return {
        "export_id": manifest.get("export_id"),
        "source_video_id": manifest.get("source_video_id"),
        "source_title": manifest.get("source_title"),
        "source_uploader": manifest.get("source_uploader"),
        "source_thumbnail": manifest.get("source_thumbnail"),
        "source_url": manifest.get("source_url"),
        "mode": manifest.get("mode"),
        "start": manifest.get("start"),
        "end": manifest.get("end"),
        "clip_length": manifest.get("clip_length"),
        "format": manifest.get("format"),
        "quality": manifest.get("quality"),
        "quality_label": manifest.get("quality_label"),
        "file_name": manifest.get("file_name"),
        "file_size": manifest.get("file_size"),
        "created_at": manifest.get("created_at"),
        "render_profile": render_profile,
        "shorts_candidate": render_profile.get("shorts_candidate"),
        "download_url": f"/api/exports/{manifest.get('export_id')}/download",
        "uploads": manifest.get("uploads") or [],
        "last_upload": (manifest.get("uploads") or [None])[-1],
    }


def list_export_items() -> list[dict]:
    items: list[dict] = []
    for child in EXPORTS_DIR.iterdir():
        if not child.is_dir():
            continue
        manifest = load_export_manifest(child.name)
        if not manifest or not get_export_media_path(manifest):
            continue
        items.append(serialize_export_item(manifest))

    items.sort(key=lambda item: float(item.get("created_at") or 0), reverse=True)
    return items


def delete_export_item(export_id: str) -> dict:
    manifest = load_export_manifest(export_id)
    item_dir = get_export_item_dir(export_id)
    if not manifest or not item_dir.exists():
        raise FileNotFoundError("Export not found.")

    deleted = {
        "export_id": export_id,
        "file_name": manifest.get("file_name"),
    }
    shutil.rmtree(item_dir)
    return deleted


def reserve_export_path(
    title: str,
    start_time: float,
    end_time: float,
    quality_profile: dict,
    export_format: str,
) -> tuple[str, Path, str]:
    export_id = uuid.uuid4().hex
    export_dir = get_export_item_dir(export_id)
    export_dir.mkdir(parents=True, exist_ok=True)
    output_filename = build_output_filename(title, start_time, end_time, quality_profile, export_format)
    return export_id, export_dir / output_filename, output_filename


def write_export_manifest(
    export_id: str,
    *,
    source_video_id: str,
    source_title: str,
    source_uploader: str,
    source_thumbnail: str | None,
    source_url: str,
    mode: str,
    start_time: float,
    end_time: float,
    export_format: str,
    quality_key: str,
    quality_profile: dict,
    file_name: str,
    render_profile: dict | None = None,
) -> dict:
    output_path = get_export_item_dir(export_id) / file_name
    manifest = {
        "export_id": export_id,
        "source_video_id": source_video_id,
        "source_title": source_title,
        "source_uploader": source_uploader,
        "source_thumbnail": source_thumbnail,
        "source_url": source_url,
        "mode": mode,
        "start": start_time,
        "end": end_time,
        "clip_length": max(0, end_time - start_time),
        "format": export_format,
        "quality": quality_key,
        "quality_label": quality_profile["label"],
        "file_name": file_name,
        "file_size": output_path.stat().st_size,
        "created_at": time.time(),
        "render_profile": render_profile or {},
        "uploads": [],
    }
    get_export_manifest_path(export_id).write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def cleanup_export_dir(export_id: str | None) -> None:
    if not export_id:
        return
    shutil.rmtree(get_export_item_dir(export_id), ignore_errors=True)


def append_export_upload(export_id: str, upload_record: dict) -> dict | None:
    manifest = load_export_manifest(export_id)
    if not manifest:
        return None
    uploads = manifest.get("uploads") or []
    uploads.append(upload_record)
    manifest["uploads"] = uploads
    get_export_manifest_path(export_id).write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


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


def register_subprocess(process: subprocess.Popen) -> None:
    with ACTIVE_PROCESSES_LOCK:
        ACTIVE_PROCESSES.add(process)


def unregister_subprocess(process: subprocess.Popen) -> None:
    with ACTIVE_PROCESSES_LOCK:
        ACTIVE_PROCESSES.discard(process)


def terminate_active_processes() -> None:
    with ACTIVE_PROCESSES_LOCK:
        processes = list(ACTIVE_PROCESSES)

    for process in processes:
        try:
            if process.poll() is None:
                process.terminate()
        except OSError:
            continue

    deadline = time.time() + 2
    for process in processes:
        while process.poll() is None and time.time() < deadline:
            time.sleep(0.05)
        if process.poll() is None:
            try:
                process.kill()
            except OSError:
                continue


def process_save_dialogs(stop_event: threading.Event | None = None) -> None:
    while not (stop_event and stop_event.is_set()):
        try:
            source_path = save_queue.get(timeout=0.25)
        except Empty:
            continue

        if source_path is None:
            return

        if stop_event and stop_event.is_set():
            return

        file_name = os.path.basename(source_path)
        try:
            windows = getattr(webview, "windows", []) if webview else []
            if not windows:
                continue

            save_path = windows[0].create_file_dialog(
                webview.SAVE_DIALOG,
                save_filename=file_name,
            )
            if save_path:
                shutil.copy(source_path, save_path[0])
        except Exception:
            if stop_event and stop_event.is_set():
                return
            continue


def has_native_save_dialog() -> bool:
    return bool(webview and getattr(webview, "windows", []))


def schedule_forced_exit(delay_seconds: float = FORCED_EXIT_DELAY_SECONDS) -> None:
    global FORCED_EXIT_SCHEDULED

    with FORCED_EXIT_LOCK:
        if FORCED_EXIT_SCHEDULED:
            return
        FORCED_EXIT_SCHEDULED = True

    def force_exit_worker() -> None:
        time.sleep(max(0.5, delay_seconds))
        os._exit(0)

    threading.Thread(target=force_exit_worker, name="force-exit", daemon=True).start()


def shutdown_app() -> None:
    global SERVER_INSTANCE

    if APP_STOP_EVENT.is_set():
        return

    APP_STOP_EVENT.set()
    save_queue.put(None)
    terminate_active_processes()

    server = SERVER_INSTANCE
    SERVER_INSTANCE = None
    if server:
        try:
            server.shutdown()
        except OSError:
            pass
        try:
            server.server_close()
        except OSError:
            pass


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


def html_response(handler: BaseHTTPRequestHandler, status: int, content: str) -> None:
    body = content.encode("utf-8")
    try:
        handler.send_response(status)
        handler.send_header("Content-Type", "text/html; charset=utf-8")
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
    download_url: str | None = None,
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
        if download_url is not None:
            job["download_url"] = download_url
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


def compact_dict(value: dict) -> dict:
    cleaned = {}
    for key, item in value.items():
        if item is None:
            continue
        if isinstance(item, str) and not item.strip():
            continue
        if isinstance(item, dict):
            nested = compact_dict(item)
            if nested:
                cleaned[key] = nested
            continue
        cleaned[key] = item
    return cleaned


def validate_hex_color(value: str | None, default: str) -> str:
    candidate = str(value or "").strip() or default
    if not HEX_COLOR_RE.fullmatch(candidate):
        raise ValueError(f"Invalid color value: {candidate}")
    return "#" + candidate.lstrip("#").lower()


def validate_unit_float(value, default: float) -> float:
    try:
        candidate = float(value)
    except (TypeError, ValueError):
        candidate = default
    return max(0.0, min(1.0, candidate))


def default_text_position_xy(position: str) -> tuple[float, float]:
    y_map = {
        "top": 0.08,
        "center": 0.5,
        "bottom": 0.92,
    }
    return 0.5, y_map.get(position, 0.92)


def default_image_position_xy(position: str) -> tuple[float, float]:
    mapping = {
        "top-left": (0.04, 0.04),
        "top-right": (0.96, 0.04),
        "bottom-left": (0.04, 0.96),
        "bottom-right": (0.96, 0.96),
        "center": (0.5, 0.5),
    }
    return mapping.get(position, (0.96, 0.96))


def normalize_render_options(payload: dict | None, export_format: str) -> dict:
    raw = payload if isinstance(payload, dict) else {}
    if export_format != "mp4":
        return {
            "canvas_preset": "source",
            "fit_mode": "contain",
            "background_style": "solid",
            "background_color": "#101820",
            "scale_percent": 100,
            "crop_enabled": False,
            "crop_left": 0.0,
            "crop_top": 0.0,
            "crop_width": 1.0,
            "crop_height": 1.0,
            "overlay_text": "",
            "text_size": 56,
            "text_color": "#ffffff",
            "text_position": "bottom",
            "text_position_x": 0.5,
            "text_position_y": 0.92,
            "overlay_image_data": "",
            "overlay_image_name": "",
            "image_scale_percent": 100,
            "image_position": "bottom-right",
            "image_position_x": 0.96,
            "image_position_y": 0.96,
            "video_position_x": 0.5,
            "video_position_y": 0.5,
        }

    canvas_preset = str(raw.get("canvas_preset") or "source").strip().lower()
    if canvas_preset not in CANVAS_PRESETS:
        raise ValueError("Choose a valid output canvas preset.")

    fit_mode = str(raw.get("fit_mode") or "contain").strip().lower()
    if fit_mode not in FIT_MODES:
        raise ValueError("Fit mode must be contain or cover.")

    background_style = str(raw.get("background_style") or "solid").strip().lower()
    if background_style not in BACKGROUND_STYLES:
        raise ValueError("Background style must be solid or blur.")

    scale_percent = int(raw.get("scale_percent") or 100)
    if scale_percent < 50 or scale_percent > 200:
        raise ValueError("Scale percent must stay between 50 and 200.")

    crop_enabled = bool(raw.get("crop_enabled", False))
    crop_left = float(raw.get("crop_left") or 0)
    crop_top = float(raw.get("crop_top") or 0)
    crop_width = float(raw.get("crop_width") or 1)
    crop_height = float(raw.get("crop_height") or 1)
    if crop_enabled:
        if crop_left < 0 or crop_top < 0 or crop_width <= 0 or crop_height <= 0:
            raise ValueError("Crop values must stay positive.")
        if crop_left + crop_width > 1 or crop_top + crop_height > 1:
            raise ValueError("Crop area must stay within the frame.")

    overlay_text = str(raw.get("overlay_text") or "").strip()
    if len(overlay_text) > 160:
        raise ValueError("Overlay text must stay under 160 characters.")

    text_size = int(raw.get("text_size") or 56)
    if text_size < 18 or text_size > 120:
        raise ValueError("Text size must stay between 18 and 120.")

    text_position = str(raw.get("text_position") or "bottom").strip().lower()
    if text_position not in TEXT_POSITIONS:
        raise ValueError("Text position must be top, center, or bottom.")
    default_text_x, default_text_y = default_text_position_xy(text_position)
    text_position_x = validate_unit_float(raw.get("text_position_x", default_text_x), default_text_x)
    text_position_y = validate_unit_float(raw.get("text_position_y", default_text_y), default_text_y)

    image_position = str(raw.get("image_position") or "bottom-right").strip().lower()
    if image_position not in IMAGE_POSITIONS:
        raise ValueError("Choose a valid image overlay position.")
    default_image_x, default_image_y = default_image_position_xy(image_position)
    image_position_x = validate_unit_float(raw.get("image_position_x", default_image_x), default_image_x)
    image_position_y = validate_unit_float(raw.get("image_position_y", default_image_y), default_image_y)

    image_scale_percent = int(raw.get("image_scale_percent") or 100)
    if image_scale_percent < 10 or image_scale_percent > 200:
        raise ValueError("Image scale must stay between 10 and 200 percent.")

    video_position_x = validate_unit_float(raw.get("video_position_x", 0.5), 0.5)
    video_position_y = validate_unit_float(raw.get("video_position_y", 0.5), 0.5)
    overlay_image_data = str(raw.get("overlay_image_data") or "").strip()
    overlay_image_name = str(raw.get("overlay_image_name") or "").strip()[:120]

    return {
        "canvas_preset": canvas_preset,
        "fit_mode": fit_mode,
        "background_style": background_style,
        "background_color": validate_hex_color(raw.get("background_color"), "#101820"),
        "scale_percent": scale_percent,
        "crop_enabled": crop_enabled,
        "crop_left": crop_left,
        "crop_top": crop_top,
        "crop_width": crop_width,
        "crop_height": crop_height,
        "overlay_text": overlay_text,
        "text_size": text_size,
        "text_color": validate_hex_color(raw.get("text_color"), "#ffffff"),
        "text_position": text_position,
        "text_position_x": text_position_x,
        "text_position_y": text_position_y,
        "overlay_image_data": overlay_image_data,
        "overlay_image_name": overlay_image_name,
        "image_scale_percent": image_scale_percent,
        "image_position": image_position,
        "image_position_x": image_position_x,
        "image_position_y": image_position_y,
        "video_position_x": video_position_x,
        "video_position_y": video_position_y,
    }


def has_advanced_rendering(render_options: dict, export_format: str) -> bool:
    if export_format != "mp4":
        return False
    return any(
        [
            render_options.get("canvas_preset") != "source",
            render_options.get("scale_percent") != 100,
            render_options.get("crop_enabled"),
            render_options.get("overlay_text"),
            render_options.get("overlay_image_data"),
            abs(float(render_options.get("video_position_x", 0.5)) - 0.5) > 0.0001,
            abs(float(render_options.get("video_position_y", 0.5)) - 0.5) > 0.0001,
            abs(float(render_options.get("text_position_x", 0.5)) - 0.5) > 0.0001,
            abs(float(render_options.get("text_position_y", 0.92)) - 0.92) > 0.0001,
            abs(float(render_options.get("image_position_x", 0.96)) - 0.96) > 0.0001,
            abs(float(render_options.get("image_position_y", 0.96)) - 0.96) > 0.0001,
        ]
    )


def build_render_profile(render_options: dict, export_format: str, clip_length: float) -> dict:
    preset = CANVAS_PRESETS.get(render_options.get("canvas_preset") or "source", CANVAS_PRESETS["source"])
    orientation = preset["orientation"]
    shorts_candidate = None
    if export_format == "mp4" and orientation in {"portrait", "square"}:
        shorts_candidate = clip_length <= SHORTS_MAX_DURATION_SECONDS

    return compact_dict(
        {
            "canvas_preset": render_options.get("canvas_preset"),
            "canvas_label": preset["label"],
            "render_width": preset["width"],
            "render_height": preset["height"],
            "orientation": orientation,
            "fit_mode": render_options.get("fit_mode"),
            "background_style": render_options.get("background_style"),
            "background_color": render_options.get("background_color"),
            "crop_enabled": render_options.get("crop_enabled"),
            "video_position_x": render_options.get("video_position_x"),
            "video_position_y": render_options.get("video_position_y"),
            "overlay_text": render_options.get("overlay_text") or None,
            "text_position_x": render_options.get("text_position_x"),
            "text_position_y": render_options.get("text_position_y"),
            "has_image_overlay": bool(render_options.get("overlay_image_data")),
            "image_position_x": render_options.get("image_position_x"),
            "image_position_y": render_options.get("image_position_y"),
            "shorts_candidate": shorts_candidate,
        }
    )


def escape_drawtext_value(value: str) -> str:
    escaped = value.replace("\\", r"\\")
    for token in (":", "'", "%", "[", "]"):
        escaped = escaped.replace(token, "\\" + token)
    return escaped


def escape_ffmpeg_path(value: str) -> str:
    return value.replace("\\", "/").replace(":", r"\:")


def decode_overlay_image(render_options: dict, export_id: str) -> Path | None:
    image_data = str(render_options.get("overlay_image_data") or "").strip()
    if not image_data:
        return None
    if not image_data.startswith("data:image/") or "," not in image_data:
        raise ValueError("Overlay image must be a PNG, JPG, or WebP file.")

    header, encoded = image_data.split(",", 1)
    mime_type = header.split(";", 1)[0].split(":", 1)[1].strip().lower()
    extension = {
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "image/jpg": ".jpg",
        "image/webp": ".webp",
    }.get(mime_type)
    if not extension:
        raise ValueError("Overlay image must be PNG, JPG, or WebP.")

    try:
        raw = base64.b64decode(encoded, validate=True)
    except Exception as exc:
        raise ValueError("Overlay image data is invalid.") from exc
    if len(raw) > MAX_OVERLAY_IMAGE_BYTES:
        raise ValueError("Overlay image must stay under 2 MB.")

    overlay_dir = CACHE_DIR / "overlay_assets"
    overlay_dir.mkdir(parents=True, exist_ok=True)
    overlay_path = overlay_dir / f"{export_id}_{uuid.uuid4().hex}{extension}"
    overlay_path.write_bytes(raw)
    return overlay_path


def build_text_position_expression(position: str) -> str:
    if position == "top":
        return "h*0.08"
    if position == "center":
        return "(h-text_h)/2"
    return "h-text_h-h*0.08"


def build_overlay_position_expression(position: str) -> tuple[str, str]:
    mapping = {
        "top-left": ("40", "40"),
        "top-right": ("W-w-40", "40"),
        "bottom-left": ("40", "H-h-40"),
        "bottom-right": ("W-w-40", "H-h-40"),
        "center": ("(W-w)/2", "(H-h)/2"),
    }
    return mapping.get(position, ("W-w-40", "H-h-40"))


def build_center_overlay_expression(axis_size: str, overlay_size: str, unit_value: float) -> str:
    return (
        f"max(0,min({axis_size}-{overlay_size},"
        f"({axis_size}*{unit_value:.6f})-({overlay_size}/2)))"
    )


def build_cover_crop_expression(unit_value: float, source_size: str, output_size: str) -> str:
    return (
        f"max(0,min({source_size}-{output_size},"
        f"({source_size}-{output_size})*{unit_value:.6f}))"
    )


def build_advanced_video_filter(
    render_options: dict,
    quality_profile: dict,
    clip_length: float,
    overlay_path: Path | None,
) -> tuple[str, str]:
    preset = CANVAS_PRESETS[render_options["canvas_preset"]]
    steps: list[str] = []

    base_filters = ["setpts=PTS-STARTPTS"]
    if render_options.get("crop_enabled"):
        base_filters.append(
            "crop="
            f"w=iw*{render_options['crop_width']:.6f}:"
            f"h=ih*{render_options['crop_height']:.6f}:"
            f"x=iw*{render_options['crop_left']:.6f}:"
            f"y=ih*{render_options['crop_top']:.6f}"
        )
    if render_options.get("scale_percent") != 100:
        zoom = render_options["scale_percent"] / 100.0
        base_filters.append(
            "scale="
            f"w=trunc(iw*{zoom:.4f}/2)*2:"
            f"h=trunc(ih*{zoom:.4f}/2)*2"
        )
    steps.append(f"[0:v]{','.join(base_filters)}[prepped]")

    current_label = "canvas"
    if preset["width"] and preset["height"]:
        target_width = int(preset["width"])
        target_height = int(preset["height"])
        if render_options["fit_mode"] == "cover":
            crop_x_expr = build_cover_crop_expression(float(render_options.get("video_position_x", 0.5)), "in_w", "out_w")
            crop_y_expr = build_cover_crop_expression(float(render_options.get("video_position_y", 0.5)), "in_h", "out_h")
            steps.append(
                "[prepped]"
                f"scale=w={target_width}:h={target_height}:force_original_aspect_ratio=increase,"
                f"crop={target_width}:{target_height}:x='{crop_x_expr}':y='{crop_y_expr}'"
                f"[{current_label}]"
            )
        elif render_options["background_style"] == "blur":
            video_x_expr = build_center_overlay_expression("W", "w", float(render_options.get("video_position_x", 0.5)))
            video_y_expr = build_center_overlay_expression("H", "h", float(render_options.get("video_position_y", 0.5)))
            steps.append("[prepped]split=2[fgsrc][bgsrc]")
            steps.append(
                "[bgsrc]"
                f"scale=w={target_width}:h={target_height}:force_original_aspect_ratio=increase,"
                f"crop={target_width}:{target_height},boxblur=40:20"
                "[bg]"
            )
            steps.append(
                "[fgsrc]"
                f"scale=w={target_width}:h={target_height}:force_original_aspect_ratio=decrease:force_divisible_by=2"
                "[fg]"
            )
            steps.append(f"[bg][fg]overlay=x='{video_x_expr}':y='{video_y_expr}'[canvas]")
        else:
            video_x_expr = build_center_overlay_expression("W", "w", float(render_options.get("video_position_x", 0.5)))
            video_y_expr = build_center_overlay_expression("H", "h", float(render_options.get("video_position_y", 0.5)))
            color_value = "0x" + str(render_options["background_color"]).lstrip("#")
            steps.append(f"color=c={color_value}:s={target_width}x{target_height}:d={clip_length:.3f}[bg]")
            steps.append(
                "[prepped]"
                f"scale=w={target_width}:h={target_height}:force_original_aspect_ratio=decrease:force_divisible_by=2"
                "[fg]"
            )
            steps.append(f"[bg][fg]overlay=x='{video_x_expr}':y='{video_y_expr}'[canvas]")
    else:
        steps.append(
            "[prepped]"
            "scale="
            f"w=-2:h={quality_profile['max_height']}:"
            "force_original_aspect_ratio=decrease:"
            "force_divisible_by=2"
            f"[{current_label}]"
        )

    if overlay_path:
        image_scale = render_options["image_scale_percent"] / 100.0
        x_expr = build_center_overlay_expression("W", "w", float(render_options.get("image_position_x", 0.96)))
        y_expr = build_center_overlay_expression("H", "h", float(render_options.get("image_position_y", 0.96)))
        steps.append(
            "[1:v]"
            f"scale=w=trunc(iw*{image_scale:.4f}/2)*2:h=trunc(ih*{image_scale:.4f}/2)*2"
            "[overlayimg]"
        )
        steps.append(f"[{current_label}][overlayimg]overlay=x='{x_expr}':y='{y_expr}'[withimage]")
        current_label = "withimage"

    if render_options.get("overlay_text"):
        text_x_expr = build_center_overlay_expression("w", "text_w", float(render_options.get("text_position_x", 0.5)))
        text_y_expr = build_center_overlay_expression("h", "text_h", float(render_options.get("text_position_y", 0.92)))
        draw_parts = [
            f"text='{escape_drawtext_value(render_options['overlay_text'])}'",
            f"fontsize={int(render_options['text_size'])}",
            f"fontcolor={render_options['text_color']}",
            "box=1",
            "boxcolor=black@0.55",
            "boxborderw=18",
            f"x='{text_x_expr}'",
            f"y='{text_y_expr}'",
        ]
        if DRAWTEXT_FONT_FILE:
            draw_parts.insert(0, f"fontfile='{escape_ffmpeg_path(DRAWTEXT_FONT_FILE)}'")
        steps.append(f"[{current_label}]drawtext={':'.join(draw_parts)}[vout]")
        current_label = "vout"

    if current_label != "vout":
        steps.append(f"[{current_label}]null[vout]")

    return ";".join(steps), "vout"


def parse_remote_error(raw_payload: bytes) -> str:
    if not raw_payload:
        return "The remote service returned an unexpected error."

    try:
        payload = json.loads(raw_payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return raw_payload.decode("utf-8", errors="ignore").strip() or "The remote service returned an unexpected error."

    if isinstance(payload, dict):
        error = payload.get("error")
        if isinstance(error, dict):
            if error.get("message"):
                return str(error["message"])
            details = error.get("errors")
            if isinstance(details, list) and details:
                message = details[0].get("message")
                if message:
                    return str(message)
        if isinstance(error, str):
            return error
        if payload.get("error_description"):
            return str(payload["error_description"])

    return "The remote service returned an unexpected error."


def http_request(
    url: str,
    *,
    method: str = "GET",
    headers: dict | None = None,
    body: bytes | None = None,
    timeout: int = 60,
) -> tuple[int, dict, bytes]:
    request = Request(url, data=body, method=method, headers=headers or {})
    try:
        with urlopen(request, timeout=timeout) as response:
            return response.status, dict(response.headers.items()), response.read()
    except HTTPError as exc:
        raise RuntimeError(parse_remote_error(exc.read())) from exc
    except URLError as exc:
        reason = getattr(exc, "reason", exc)
        raise RuntimeError(str(reason) or "Could not reach the remote service.") from exc


def http_json(
    url: str,
    *,
    method: str = "GET",
    headers: dict | None = None,
    payload: dict | list | None = None,
    timeout: int = 60,
) -> tuple[int, dict, dict]:
    request_headers = {"Accept": "application/json"}
    if headers:
        request_headers.update(headers)

    body = None
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        request_headers["Content-Type"] = "application/json; charset=utf-8"

    status, response_headers, raw = http_request(
        url,
        method=method,
        headers=request_headers,
        body=body,
        timeout=timeout,
    )
    if not raw:
        return status, response_headers, {}

    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RuntimeError("The remote service returned invalid JSON.") from exc
    if not isinstance(data, dict):
        raise RuntimeError("The remote service returned an unexpected response.")
    return status, response_headers, data


def form_request(url: str, payload: dict, *, timeout: int = 60) -> tuple[int, dict, bytes]:
    return http_request(
        url,
        method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        body=urlencode(payload).encode("utf-8"),
        timeout=timeout,
    )


def get_google_oauth_settings() -> dict:
    settings = load_settings()
    return {
        "client_id": str(settings.get("google_oauth_client_id") or "").strip(),
        "client_secret": str(settings.get("google_oauth_client_secret") or "").strip(),
        "oauth": settings.get("google_oauth") or {},
    }


def refresh_google_access_token(force: bool = False) -> str:
    with SETTINGS_LOCK:
        settings = load_settings()
        oauth = settings.get("google_oauth") or {}
        access_token = str(oauth.get("access_token") or "").strip()
        expires_at = float(oauth.get("expires_at") or 0)
        refresh_token = str(oauth.get("refresh_token") or "").strip()
        client_id = str(settings.get("google_oauth_client_id") or "").strip()
        client_secret = str(settings.get("google_oauth_client_secret") or "").strip()

        if not force and access_token and expires_at - 60 > time.time():
            return access_token

        if not refresh_token:
            raise ValueError("Connect your Google account before using YouTube upload tools.")
        if not client_id:
            raise ValueError("Add a Google OAuth client ID before connecting YouTube.")

        form_payload = {
            "client_id": client_id,
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
        }
        if client_secret:
            form_payload["client_secret"] = client_secret

        _, _, raw = form_request("https://oauth2.googleapis.com/token", form_payload)
        try:
            token_data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise RuntimeError("Google returned an invalid token response.") from exc

        oauth["access_token"] = token_data.get("access_token", "")
        oauth["expires_at"] = time.time() + float(token_data.get("expires_in") or 0)
        oauth["token_type"] = token_data.get("token_type") or "Bearer"
        oauth["scope"] = token_data.get("scope") or oauth.get("scope") or ""
        settings["google_oauth"] = oauth
        save_settings(settings)
        return str(oauth["access_token"])


def youtube_api_request(
    path: str,
    *,
    method: str = "GET",
    params: dict | None = None,
    payload: dict | None = None,
    timeout: int = 60,
) -> dict:
    token = refresh_google_access_token()
    query = urlencode({key: value for key, value in (params or {}).items() if value not in {None, ""}})
    url = f"https://www.googleapis.com/youtube/v3/{path}"
    if query:
        url = f"{url}?{query}"

    _, _, data = http_json(
        url,
        method=method,
        headers={"Authorization": f"Bearer {token}"},
        payload=payload,
        timeout=timeout,
    )
    return data


def fetch_youtube_channel_summary() -> dict:
    payload = youtube_api_request(
        "channels",
        params={"part": "snippet,contentDetails", "mine": "true", "maxResults": "1"},
    )
    items = payload.get("items") or []
    if not items:
        raise RuntimeError("The connected Google account does not have a YouTube channel ready for uploads.")

    item = items[0]
    snippet = item.get("snippet") or {}
    content_details = item.get("contentDetails") or {}
    thumbnails = snippet.get("thumbnails") or {}
    best_thumbnail = ""
    for key in ("high", "medium", "default"):
        candidate = thumbnails.get(key) or {}
        if candidate.get("url"):
            best_thumbnail = str(candidate["url"])
            break

    summary = {
        "channel_id": item.get("id") or "",
        "channel_title": snippet.get("title") or "",
        "channel_thumbnail": best_thumbnail,
        "uploads_playlist_id": ((content_details.get("relatedPlaylists") or {}).get("uploads") or ""),
    }

    def apply(settings: dict) -> None:
        oauth = settings.get("google_oauth") or {}
        oauth.update(summary)
        settings["google_oauth"] = oauth

    update_settings(apply)
    return summary


def list_youtube_playlists() -> list[dict]:
    results: list[dict] = []
    page_token = ""
    for _ in range(5):
        params = {
            "part": "snippet,contentDetails,status",
            "mine": "true",
            "maxResults": "50",
        }
        if page_token:
            params["pageToken"] = page_token
        payload = youtube_api_request("playlists", params=params)
        for item in payload.get("items") or []:
            snippet = item.get("snippet") or {}
            content_details = item.get("contentDetails") or {}
            status = item.get("status") or {}
            results.append(
                {
                    "id": item.get("id") or "",
                    "title": snippet.get("title") or "Untitled playlist",
                    "video_count": int(content_details.get("itemCount") or 0),
                    "privacy_status": status.get("privacyStatus") or "private",
                }
            )
        page_token = payload.get("nextPageToken") or ""
        if not page_token:
            break
    return results


def begin_google_oauth_flow() -> dict:
    client_info = get_google_oauth_settings()
    client_id = client_info["client_id"]
    if not client_id:
        raise ValueError("Add a Google OAuth client ID first.")
    if SERVER_PORT is None:
        raise RuntimeError("The local app server is not ready yet.")

    state_token = secrets.token_urlsafe(24)
    code_verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(code_verifier.encode("utf-8")).digest()).decode("utf-8").rstrip("=")
    redirect_uri = f"http://127.0.0.1:{SERVER_PORT}/oauth/google/callback"
    with OAUTH_LOCK:
        PENDING_OAUTH[state_token] = {
            "code_verifier": code_verifier,
            "redirect_uri": redirect_uri,
            "created_at": time.time(),
        }

    params = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": " ".join(GOOGLE_AUTH_SCOPES),
        "access_type": "offline",
        "prompt": "consent",
        "include_granted_scopes": "true",
        "state": state_token,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    auth_url = "https://accounts.google.com/o/oauth2/v2/auth?" + urlencode(params)
    webbrowser.open(auth_url)
    return {"auth_url": auth_url, "state": state_token}


def complete_google_oauth_flow(code: str, state_token: str) -> dict:
    with OAUTH_LOCK:
        pending = PENDING_OAUTH.pop(state_token, None)
    if not pending:
        raise RuntimeError("This Google sign-in session is no longer valid. Start the connection again.")

    client_info = get_google_oauth_settings()
    client_id = client_info["client_id"]
    client_secret = client_info["client_secret"]
    if not client_id:
        raise RuntimeError("The Google OAuth client ID is missing.")

    token_payload = {
        "client_id": client_id,
        "code": code,
        "code_verifier": pending["code_verifier"],
        "grant_type": "authorization_code",
        "redirect_uri": pending["redirect_uri"],
    }
    if client_secret:
        token_payload["client_secret"] = client_secret

    _, _, raw = form_request("https://oauth2.googleapis.com/token", token_payload)
    try:
        token_data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RuntimeError("Google returned an invalid token response.") from exc

    def apply(settings: dict) -> None:
        oauth = settings.get("google_oauth") or {}
        oauth["access_token"] = token_data.get("access_token", "")
        oauth["refresh_token"] = token_data.get("refresh_token", oauth.get("refresh_token", ""))
        oauth["expires_at"] = time.time() + float(token_data.get("expires_in") or 0)
        oauth["scope"] = token_data.get("scope") or ""
        oauth["token_type"] = token_data.get("token_type") or "Bearer"
        settings["google_oauth"] = oauth

    update_settings(apply)
    channel = fetch_youtube_channel_summary()
    return channel


def clear_google_oauth() -> dict:
    with SETTINGS_LOCK:
        settings = load_settings()
        oauth = settings.get("google_oauth") or {}
        refresh_token = str(oauth.get("refresh_token") or "").strip()
        settings["google_oauth"] = default_settings()["google_oauth"]
        save_settings(settings)

    if refresh_token:
        try:
            form_request("https://oauth2.googleapis.com/revoke", {"token": refresh_token}, timeout=20)
        except RuntimeError:
            pass
    return serialize_settings()


def extract_gemini_text(response: dict) -> str:
    candidates = response.get("candidates") or []
    for candidate in candidates:
        content = candidate.get("content") or {}
        for part in content.get("parts") or []:
            text = part.get("text")
            if text:
                return str(text)
    raise RuntimeError("Gemini did not return any text.")


def parse_json_from_text(value: str) -> dict:
    candidate = value.strip()
    if candidate.startswith("```"):
        candidate = re.sub(r"^```(?:json)?\s*", "", candidate)
        candidate = re.sub(r"\s*```$", "", candidate)
    try:
        payload = json.loads(candidate)
    except json.JSONDecodeError as exc:
        raise RuntimeError("Gemini returned metadata in an unexpected format.") from exc
    if not isinstance(payload, dict):
        raise RuntimeError("Gemini returned metadata in an unexpected format.")
    return payload


def generate_gemini_metadata(export_item: dict, brief: str) -> dict:
    settings = load_settings()
    api_key = str(settings.get("gemini_api_key") or "").strip()
    model = str(settings.get("gemini_model") or DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
    if not api_key:
        raise ValueError("Add a Gemini API key in Credentials before generating titles and descriptions.")

    prompt = (
        "You are writing YouTube upload metadata for a short-form or clipped video.\n"
        "Return strict JSON only with keys: title, description, tags.\n"
        "Rules:\n"
        "- title: under 95 characters\n"
        "- description: useful, natural, and ready to publish\n"
        "- tags: array of 5 to 12 concise tags without #\n"
        f"- Source title: {export_item.get('source_title') or 'Unknown source'}\n"
        f"- Source channel: {export_item.get('source_uploader') or 'Unknown channel'}\n"
        f"- Clip start: {format_seconds_for_name(float(export_item.get('start') or 0)).replace('-', ':')}\n"
        f"- Clip end: {format_seconds_for_name(float(export_item.get('end') or 0)).replace('-', ':')}\n"
        f"- Clip length: {format_seconds_for_name(float(export_item.get('clip_length') or 0)).replace('-', ':')}\n"
        f"- User brief: {brief.strip()}\n"
    )

    payload = {
        "contents": [
            {
                "role": "user",
                "parts": [{"text": prompt}],
            }
        ]
    }
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    _, _, data = http_json(
        url,
        method="POST",
        headers={"x-goog-api-key": api_key},
        payload=payload,
        timeout=90,
    )
    parsed = parse_json_from_text(extract_gemini_text(data))
    title = str(parsed.get("title") or "").strip()[:95]
    description = str(parsed.get("description") or "").strip()[:5000]
    tags = parsed.get("tags") if isinstance(parsed.get("tags"), list) else []
    normalized_tags = [
        str(tag).strip()
        for tag in tags
        if str(tag).strip()
    ][:12]
    if not title or not description:
        raise RuntimeError("Gemini did not return a usable title and description.")
    return {
        "title": title,
        "description": description,
        "tags": normalized_tags,
        "model": model,
    }


def validate_upload_payload(payload: dict) -> dict:
    export_id = str(payload.get("export_id") or "").strip()
    if not export_id:
        raise ValueError("Choose an exported clip first.")

    title = str(payload.get("title") or "").strip()
    if not title:
        raise ValueError("A YouTube title is required.")
    if len(title) > 100:
        raise ValueError("YouTube titles must stay under 100 characters.")

    description = str(payload.get("description") or "").strip()
    if len(description) > 5000:
        raise ValueError("Descriptions must stay under 5000 characters.")

    privacy_status = str(payload.get("privacy_status") or "private").strip().lower()
    if privacy_status not in {"private", "public", "unlisted"}:
        raise ValueError("Privacy must be private, public, or unlisted.")

    category_id = str(payload.get("category_id") or "").strip()
    default_language = str(payload.get("default_language") or "").strip()
    playlist_id = str(payload.get("playlist_id") or "").strip()
    license_value = str(payload.get("license") or "youtube").strip()
    if license_value not in {"youtube", "creativeCommon"}:
        raise ValueError("License must be youtube or creativeCommon.")

    publish_at = str(payload.get("publish_at") or "").strip()
    if publish_at and privacy_status != "private":
        raise ValueError("Scheduled publishing requires the video privacy to stay private until publish time.")

    recording_date = str(payload.get("recording_date") or "").strip()
    tags_value = payload.get("tags") or []
    if isinstance(tags_value, str):
        tags = [part.strip() for part in tags_value.split(",") if part.strip()]
    elif isinstance(tags_value, list):
        tags = [str(part).strip() for part in tags_value if str(part).strip()]
    else:
        tags = []

    return {
        "export_id": export_id,
        "title": title,
        "description": description,
        "privacy_status": privacy_status,
        "category_id": category_id,
        "default_language": default_language,
        "playlist_id": playlist_id,
        "license": license_value,
        "publish_at": publish_at,
        "recording_date": recording_date,
        "notify_subscribers": bool(payload.get("notify_subscribers", True)),
        "embeddable": bool(payload.get("embeddable", True)),
        "public_stats_viewable": bool(payload.get("public_stats_viewable", True)),
        "made_for_kids": bool(payload.get("made_for_kids", False)),
        "contains_synthetic_media": bool(payload.get("contains_synthetic_media", False)),
        "tags": tags[:20],
    }


def start_youtube_resumable_upload(metadata: dict, file_path: Path, notify_subscribers: bool) -> str:
    token = refresh_google_access_token()
    params = {
        "uploadType": "resumable",
        "part": "snippet,status,recordingDetails",
        "notifySubscribers": "true" if notify_subscribers else "false",
    }
    mime_type = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
    _, headers, _ = http_request(
        "https://www.googleapis.com/upload/youtube/v3/videos?" + urlencode(params),
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json; charset=utf-8",
            "X-Upload-Content-Length": str(file_path.stat().st_size),
            "X-Upload-Content-Type": mime_type,
        },
        body=json.dumps(metadata).encode("utf-8"),
        timeout=90,
    )
    location = headers.get("Location") or headers.get("location")
    if not location:
        raise RuntimeError("YouTube did not provide an upload session URL.")
    return location


def upload_file_to_resumable_session(session_url: str, file_path: Path, job_id: str) -> dict:
    parsed = urlparse(session_url)
    if parsed.scheme != "https":
        raise RuntimeError("YouTube returned an unexpected upload session URL.")

    mime_type = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
    connection = http.client.HTTPSConnection(parsed.netloc, timeout=120)
    target = parsed.path + (f"?{parsed.query}" if parsed.query else "")
    total_size = file_path.stat().st_size
    sent = 0
    try:
        connection.putrequest("PUT", target)
        connection.putheader("Content-Length", str(total_size))
        connection.putheader("Content-Type", mime_type)
        connection.endheaders()

        with file_path.open("rb") as handle:
            while True:
                if APP_STOP_EVENT.is_set():
                    raise RuntimeError("The app is shutting down.")

                chunk = handle.read(512 * 1024)
                if not chunk:
                    break
                connection.send(chunk)
                sent += len(chunk)
                fraction = sent / total_size if total_size else 1
                update_job(
                    job_id,
                    stage_key="upload",
                    stage_label="Uploading to YouTube",
                    detail=f"Uploading clip to YouTube {fraction * 100:.0f}%",
                    progress=15 + (fraction * 77),
                )

        response = connection.getresponse()
        raw = response.read()
        if response.status not in {200, 201}:
            raise RuntimeError(parse_remote_error(raw))
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise RuntimeError("YouTube returned an invalid upload response.") from exc
        if not isinstance(payload, dict):
            raise RuntimeError("YouTube returned an invalid upload response.")
        return payload
    finally:
        connection.close()


def add_video_to_playlist(playlist_id: str, video_id: str) -> None:
    youtube_api_request(
        "playlistItems",
        method="POST",
        params={"part": "snippet"},
        payload={
            "snippet": {
                "playlistId": playlist_id,
                "resourceId": {
                    "kind": "youtube#video",
                    "videoId": video_id,
                },
            }
        },
    )


def process_youtube_upload_job(job_id: str) -> None:
    snapshot = get_job_snapshot(job_id)
    if not snapshot:
        return

    with JOBS_LOCK:
        payload = JOBS[job_id]["payload"]

    validated = validate_upload_payload(payload)
    export_manifest = load_export_manifest(validated["export_id"])
    file_path = get_export_media_path(export_manifest)
    if not export_manifest or not file_path:
        update_job(
            job_id,
            status="error",
            stage_key="prepare",
            stage_label="Upload failed",
            detail="The selected exported clip no longer exists.",
            error="The selected exported clip no longer exists.",
            progress=100,
        )
        return

    try:
        update_job(
            job_id,
            status="running",
            stage_key="prepare",
            stage_label="Preparing upload",
            detail="Checking your Google connection and local export file.",
            progress=6,
            error=None,
        )
        fetch_youtube_channel_summary()

        metadata = compact_dict(
            {
                "snippet": {
                    "title": validated["title"],
                    "description": validated["description"],
                    "tags": validated["tags"] or None,
                    "categoryId": validated["category_id"] or None,
                    "defaultLanguage": validated["default_language"] or None,
                    "defaultAudioLanguage": validated["default_language"] or None,
                },
                "status": {
                    "privacyStatus": validated["privacy_status"],
                    "license": validated["license"],
                    "embeddable": validated["embeddable"],
                    "publicStatsViewable": validated["public_stats_viewable"],
                    "selfDeclaredMadeForKids": validated["made_for_kids"],
                    "containsSyntheticMedia": validated["contains_synthetic_media"],
                    "publishAt": validated["publish_at"] or None,
                },
                "recordingDetails": {
                    "recordingDate": validated["recording_date"] or None,
                },
            }
        )

        update_job(
            job_id,
            stage_key="prepare",
            stage_label="Opening upload session",
            detail="Creating a YouTube upload session for this clip.",
            progress=12,
        )
        session_url = start_youtube_resumable_upload(metadata, file_path, validated["notify_subscribers"])
        response = upload_file_to_resumable_session(session_url, file_path, job_id)
        video_id = str(response.get("id") or "").strip()
        if not video_id:
            raise RuntimeError("YouTube did not return a video ID after upload.")

        if validated["playlist_id"]:
            update_job(
                job_id,
                stage_key="finalize",
                stage_label="Adding to playlist",
                detail="Adding the uploaded clip to the selected playlist.",
                progress=94,
            )
            add_video_to_playlist(validated["playlist_id"], video_id)

        upload_record = {
            "uploaded_at": time.time(),
            "video_id": video_id,
            "url": f"https://www.youtube.com/watch?v={video_id}",
            "title": validated["title"],
            "privacy_status": validated["privacy_status"],
            "playlist_id": validated["playlist_id"],
        }
        append_export_upload(validated["export_id"], upload_record)
        update_job(
            job_id,
            status="complete",
            stage_key="ready",
            stage_label="Uploaded",
            detail="The clip is now on YouTube.",
            progress=100,
            result=upload_record,
        )
    except (ValueError, RuntimeError, DownloadError) as exc:
        update_job(
            job_id,
            status="error",
            stage_key=get_job_stage_key(job_id),
            stage_label="Upload failed",
            detail=str(exc),
            error=str(exc),
            progress=100,
        )
    except Exception as exc:
        update_job(
            job_id,
            status="error",
            stage_key=get_job_stage_key(job_id),
            stage_label="Upload failed",
            detail=str(exc) or "Upload failed.",
            error=str(exc) or "Upload failed.",
            progress=100,
        )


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
    register_subprocess(process)

    try:
        if not process.stdout or not process.stderr:
            raise RuntimeError("ffmpeg did not start correctly.")

        safe_duration = max(duration_seconds, 1.0)
        for raw_line in process.stdout:
            if APP_STOP_EVENT.is_set():
                raise RuntimeError("The app is shutting down.")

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
    finally:
        unregister_subprocess(process)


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
    render_options: dict | None = None,
    export_id: str | None = None,
) -> None:
    render_config = render_options or normalize_render_options({}, export_format)
    command_prefix = [
        FFMPEG_BIN,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostats",
        "-progress",
        "pipe:1",
    ]
    input_args = [
        "-i",
        str(source_path),
    ]
    trim_args = [
        "-ss",
        f"{start_time:.3f}",
        "-t",
        f"{clip_length:.3f}",
    ]

    if export_format == "mp3":
        command = command_prefix + input_args + trim_args + [
            "-vn",
            "-c:a",
            "libmp3lame",
            "-b:a",
            quality_profile["audio_bitrate"],
            str(output_path),
        ]
        detail_prefix = "Encoding the MP3 clip."
    else:
        overlay_path = decode_overlay_image(render_config, export_id or uuid.uuid4().hex)
        try:
            if has_advanced_rendering(render_config, export_format):
                command = command_prefix + input_args
                if overlay_path:
                    command.extend(["-loop", "1", "-i", str(overlay_path)])
                command.extend(trim_args)
                filter_complex, final_label = build_advanced_video_filter(
                    render_config,
                    quality_profile,
                    clip_length,
                    overlay_path,
                )
                command.extend(
                    [
                        "-filter_complex",
                        filter_complex,
                        "-map",
                        f"[{final_label}]",
                        "-map",
                        "0:a?",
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
                        "-shortest",
                        str(output_path),
                    ]
                )
                detail_prefix = "Rendering the edited MP4 clip."
            else:
                command = command_prefix + input_args + trim_args + [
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
        finally:
            if overlay_path:
                overlay_path.unlink(missing_ok=True)
        return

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


def finalize_quick_mp4(
    source_path: Path,
    output_path: Path,
    clip_length: float,
    quality_profile: dict,
    job_id: str,
    render_options: dict | None = None,
    export_id: str | None = None,
) -> None:
    render_config = render_options or normalize_render_options({}, "mp4")
    update_job(
        job_id,
        stage_key="render",
        stage_label="Finalizing clip",
        detail="Preparing the MP4 download.",
        progress=78,
    )

    if has_advanced_rendering(render_config, "mp4"):
        run_ffmpeg(
            source_path,
            output_path,
            0,
            clip_length,
            "mp4",
            quality_profile,
            job_id,
            render_options=render_config,
            export_id=export_id,
        )
        return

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
        run_ffmpeg(
            source_path,
            output_path,
            0,
            clip_length,
            "mp4",
            quality_profile,
            job_id,
            render_options=render_config,
            export_id=export_id,
        )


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
    render_options = payload.get("render_options") or normalize_render_options({}, export_format)
    quality_profile = get_quality_profile(export_format, quality)
    export_id: str | None = None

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
        render_profile = build_render_profile(render_options, export_format, clip_length)

        update_job(
            job_id,
            stage_key="prepare",
            stage_label="Preparing quick cut",
            detail=f"Quick cut will download only {format_seconds_for_name(clip_length)} from the source video.",
            progress=10,
        )

        source_path = download_quick_source(url, start_time, end_time, export_format, quality_profile, job_id)

        export_id, output_path, output_filename = reserve_export_path(
            info["title"],
            start_time,
            end_time,
            quality_profile,
            export_format,
        )

        if export_format == "mp4":
            finalize_quick_mp4(
                source_path,
                output_path,
                clip_length,
                quality_profile,
                job_id,
                render_options=render_options,
                export_id=export_id,
            )
        else:
            run_ffmpeg(
                source_path,
                output_path,
                0,
                clip_length,
                export_format,
                quality_profile,
                job_id,
                render_options=render_options,
                export_id=export_id,
            )

        export_manifest = write_export_manifest(
            export_id,
            source_video_id=str(info["id"]),
            source_title=str(info["title"]),
            source_uploader=str(info["uploader"]),
            source_thumbnail=info.get("thumbnail"),
            source_url=str(info["webpage_url"]),
            mode="quick",
            start_time=start_time,
            end_time=end_time,
            export_format=export_format,
            quality_key=quality,
            quality_profile=quality_profile,
            file_name=output_filename,
            render_profile=render_profile,
        )
        export_item = serialize_export_item(export_manifest)

        update_job(
            job_id,
            status="complete",
            stage_key="ready",
            stage_label="Ready to download",
            detail="Quick cut finished successfully.",
            progress=100,
            file_name=output_filename,
            output_path=str(output_path),
            download_url=export_item["download_url"],
            result={"video_id": info["id"], "mode": "quick", "export": export_item},
        )
    except (ValueError, DownloadError) as exc:
        cleanup_export_dir(export_id)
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
        cleanup_export_dir(export_id)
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
    render_options = payload.get("render_options") or normalize_render_options({}, export_format)
    quality_profile = get_quality_profile(export_format, quality_key)
    export_id: str | None = None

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
        render_profile = build_render_profile(render_options, export_format, clip_length)

        update_job(
            job_id,
            stage_key="prepare",
            stage_label="Starting export",
            detail=f"Exporting {format_seconds_for_name(clip_length)} from the saved local source.",
            progress=20,
        )

        export_id, output_path, output_filename = reserve_export_path(
            str(manifest["title"]),
            start_time,
            end_time,
            quality_profile,
            export_format,
        )

        run_ffmpeg(
            source_path,
            output_path,
            start_time,
            clip_length,
            export_format,
            quality_profile,
            job_id,
            render_options=render_options,
            export_id=export_id,
        )

        export_manifest = write_export_manifest(
            export_id,
            source_video_id=str(manifest["video_id"]),
            source_title=str(manifest["title"]),
            source_uploader=str(manifest["uploader"]),
            source_thumbnail=manifest.get("thumbnail"),
            source_url=str(manifest["webpage_url"]),
            mode="offline",
            start_time=start_time,
            end_time=end_time,
            export_format=export_format,
            quality_key=quality_key,
            quality_profile=quality_profile,
            file_name=output_filename,
            render_profile=render_profile,
        )
        export_item = serialize_export_item(export_manifest)

        update_job(
            job_id,
            status="complete",
            stage_key="ready",
            stage_label="Ready to download",
            detail="Offline clip export finished successfully.",
            file_name=output_filename,
            output_path=str(output_path),
            download_url=export_item["download_url"],
            result={"video_id": video_id, "mode": "offline", "export": export_item},
            progress=100,
        )
    except (ValueError, DownloadError) as exc:
        cleanup_export_dir(export_id)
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
        cleanup_export_dir(export_id)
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

        if parsed.path.startswith("/api/exports/"):
            self.handle_export_delete(parsed.path)
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def do_GET(self) -> None:
        cleanup_runtime()
        parsed = urlparse(self.path)
        route = parsed.path

        if route in {"/", "/download"}:
            self.serve_file(STATIC_DIR / "index.html")
            return

        if route in {"/offline", "/library", "/editor"}:
            self.serve_file(STATIC_DIR / "offline.html")
            return

        if route in {"/manage", "/upload", "/credentials", "/settings"}:
            self.serve_file(STATIC_DIR / "manage.html")
            return

        if route == "/health":
            json_response(self, HTTPStatus.OK, {"status": "ok"})
            return

        if route == "/api/settings":
            self.handle_settings_get()
            return

        if route == "/api/oauth/google/status":
            self.handle_google_oauth_status()
            return

        if route == "/api/youtube/playlists":
            self.handle_youtube_playlists()
            return

        if route == "/api/library":
            self.handle_library_list()
            return

        if route == "/api/exports":
            self.handle_exports_list()
            return

        if route.startswith("/api/jobs/"):
            self.handle_job_get(route)
            return

        if route.startswith("/api/library/"):
            self.handle_library_get(route)
            return

        if route.startswith("/api/exports/"):
            self.handle_export_get(route)
            return

        if route == "/oauth/google/callback":
            self.handle_google_oauth_callback(parsed)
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

        if parsed.path == "/api/settings":
            self.handle_settings_update(payload)
            return

        if parsed.path == "/api/oauth/google/start":
            self.handle_google_oauth_start()
            return

        if parsed.path == "/api/oauth/google/disconnect":
            self.handle_google_oauth_disconnect()
            return

        if parsed.path == "/api/gemini/metadata":
            self.handle_gemini_metadata(payload)
            return

        if parsed.path == "/api/upload-jobs":
            self.handle_create_upload_job(payload)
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
            render_options = normalize_render_options(payload.get("render_options"), export_format)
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
                "render_options": render_options,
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
            render_options = normalize_render_options(payload.get("render_options"), export_format)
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
                "render_options": render_options,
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

        if len(parts) == 4 and parts[0] == "api" and parts[1] == "jobs" and parts[3] == "file":
            self.handle_job_file(parts[2])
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

    def handle_job_download(self, job_id: str):
        with JOBS_LOCK:
            job = JOBS.get(job_id)
            output_path = Path(job["output_path"]) if job and job.get("output_path") else None

        if not job or not output_path or not output_path.exists():
            json_response(self, HTTPStatus.NOT_FOUND, {"error": "Finished file not found."})
            return

        if job["status"] != "complete":
            json_response(self, HTTPStatus.CONFLICT, {"error": "The file is not ready yet."})
            return

        if has_native_save_dialog():
            # queue the save dialog request to the UI thread
            request_save_dialog(output_path)
            json_response(self, HTTPStatus.OK, {"status": "processing"})
            return

        json_response(
            self,
            HTTPStatus.OK,
            {
                "status": "ready",
                "download_url": f"/api/jobs/{job_id}/file",
                "file_name": output_path.name,
            },
        )

    def handle_job_file(self, job_id: str) -> None:
        with JOBS_LOCK:
            job = JOBS.get(job_id)
            output_path = Path(job["output_path"]) if job and job.get("output_path") else None

        if not job or not output_path or not output_path.exists():
            self.send_error(HTTPStatus.NOT_FOUND, "Finished file not found.")
            return

        if job["status"] != "complete":
            self.send_error(HTTPStatus.CONFLICT, "The file is not ready yet.")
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

    def handle_export_get(self, route: str) -> None:
        parts = [part for part in route.split("/") if part]
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "exports":
            self.handle_export_item(parts[2])
            return

        if len(parts) == 4 and parts[0] == "api" and parts[1] == "exports" and parts[3] == "download":
            self.handle_export_download(parts[2])
            return

        if len(parts) == 4 and parts[0] == "api" and parts[1] == "exports" and parts[3] == "file":
            self.handle_export_file(parts[2])
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def handle_export_delete(self, route: str) -> None:
        parts = [part for part in route.split("/") if part]
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "exports":
            self.handle_delete_export_item(parts[2])
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def handle_exports_list(self) -> None:
        json_response(self, HTTPStatus.OK, {"items": list_export_items()})

    def handle_export_item(self, export_id: str) -> None:
        manifest = load_export_manifest(export_id)
        media_path = get_export_media_path(manifest)
        if not manifest or not media_path:
            json_response(self, HTTPStatus.NOT_FOUND, {"error": "Export not found."})
            return

        json_response(self, HTTPStatus.OK, serialize_export_item(manifest))

    def handle_export_download(self, export_id: str) -> None:
        manifest = load_export_manifest(export_id)
        media_path = get_export_media_path(manifest)
        if not manifest or not media_path:
            json_response(self, HTTPStatus.NOT_FOUND, {"error": "Export not found."})
            return

        if has_native_save_dialog():
            request_save_dialog(media_path)
            json_response(self, HTTPStatus.OK, {"status": "processing"})
            return

        json_response(
            self,
            HTTPStatus.OK,
            {
                "status": "ready",
                "download_url": f"/api/exports/{export_id}/file",
                "file_name": media_path.name,
            },
        )

    def handle_export_file(self, export_id: str) -> None:
        manifest = load_export_manifest(export_id)
        media_path = get_export_media_path(manifest)
        if not manifest or not media_path:
            self.send_error(HTTPStatus.NOT_FOUND, "Export not found.")
            return

        self.stream_file(media_path, as_attachment=True, allow_range=False)

    def handle_delete_export_item(self, export_id: str) -> None:
        try:
            deleted = delete_export_item(export_id)
        except FileNotFoundError:
            json_response(self, HTTPStatus.NOT_FOUND, {"error": "Export not found."})
            return
        except OSError:
            json_response(self, HTTPStatus.CONFLICT, {"error": "The export file is busy right now."})
            return

        json_response(self, HTTPStatus.OK, {"deleted": deleted})

    def handle_settings_get(self) -> None:
        json_response(self, HTTPStatus.OK, serialize_settings())

    def handle_settings_update(self, payload: dict) -> None:
        string_keys = {
            "youtube_api_key",
            "gemini_api_key",
            "gemini_model",
            "google_oauth_client_id",
            "google_oauth_client_secret",
            "default_library_quality",
            "default_mp4_quality",
            "default_mp3_quality",
            "default_canvas_preset",
            "default_upload_privacy_status",
            "default_upload_language",
        }
        boolean_keys = {
            "auto_open_downloads",
            "continue_queue_on_error",
        }

        def apply(settings: dict) -> None:
            for key in string_keys:
                if key in payload:
                    settings[key] = str(payload.get(key) or "").strip()
            for key in boolean_keys:
                if key in payload:
                    settings[key] = coerce_bool(payload.get(key), bool(default_settings().get(key)))
            sanitize_settings_payload(settings)

        settings = update_settings(apply)
        json_response(self, HTTPStatus.OK, serialize_settings(settings))

    def handle_google_oauth_start(self) -> None:
        try:
            result = begin_google_oauth_flow()
        except (ValueError, RuntimeError) as exc:
            json_response(self, HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        json_response(self, HTTPStatus.OK, {"started": True, **result})

    def handle_google_oauth_status(self) -> None:
        settings = load_settings()
        oauth = settings.get("google_oauth") or {}
        connected = bool(oauth.get("refresh_token") or oauth.get("access_token"))
        payload = serialize_settings(settings)
        payload["google_connected"] = connected
        payload["google_channel"] = {
            "channel_id": oauth.get("channel_id", ""),
            "channel_title": oauth.get("channel_title", ""),
            "channel_thumbnail": oauth.get("channel_thumbnail", ""),
            "uploads_playlist_id": oauth.get("uploads_playlist_id", ""),
        }
        json_response(self, HTTPStatus.OK, payload)

    def handle_google_oauth_disconnect(self) -> None:
        json_response(self, HTTPStatus.OK, clear_google_oauth())

    def handle_google_oauth_callback(self, parsed) -> None:
        query = parse_qs(parsed.query)
        error = str((query.get("error") or [""])[0]).strip()
        if error:
            safe_error = html.escape(error)
            html_response(
                self,
                HTTPStatus.BAD_REQUEST,
                (
                    "<!doctype html><html><body style='font-family:Segoe UI,sans-serif;padding:24px;'>"
                    f"<h1>Google connection failed</h1><p>{safe_error}</p><p>You can close this tab and return to 7R Cutter.</p>"
                    "</body></html>"
                ),
            )
            return

        code = str((query.get("code") or [""])[0]).strip()
        state_token = str((query.get("state") or [""])[0]).strip()
        if not code or not state_token:
            html_response(
                self,
                HTTPStatus.BAD_REQUEST,
                (
                    "<!doctype html><html><body style='font-family:Segoe UI,sans-serif;padding:24px;'>"
                    "<h1>Missing Google response</h1><p>The authorization callback was incomplete.</p>"
                    "<p>You can close this tab and try again from the app.</p></body></html>"
                ),
            )
            return

        try:
            channel = complete_google_oauth_flow(code, state_token)
            channel_title = html.escape(channel.get("channel_title") or "Your channel")
            html_response(
                self,
                HTTPStatus.OK,
                (
                    "<!doctype html><html><body style='font-family:Segoe UI,sans-serif;padding:24px;'>"
                    f"<h1>{channel_title} is now connected</h1>"
                    "<p>You can close this tab and return to 7R Cutter.</p>"
                    "</body></html>"
                ),
            )
        except RuntimeError as exc:
            html_response(
                self,
                HTTPStatus.BAD_REQUEST,
                (
                    "<!doctype html><html><body style='font-family:Segoe UI,sans-serif;padding:24px;'>"
                    f"<h1>Google connection failed</h1><p>{html.escape(str(exc))}</p>"
                    "<p>You can close this tab and try again from the app.</p></body></html>"
                ),
            )

    def handle_youtube_playlists(self) -> None:
        try:
            channel = fetch_youtube_channel_summary()
            playlists = list_youtube_playlists()
        except (ValueError, RuntimeError) as exc:
            json_response(self, HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        json_response(self, HTTPStatus.OK, {"channel": channel, "items": playlists})

    def handle_gemini_metadata(self, payload: dict) -> None:
        export_id = str(payload.get("export_id") or "").strip()
        brief = str(payload.get("brief") or "").strip()
        if not export_id:
            json_response(self, HTTPStatus.BAD_REQUEST, {"error": "Choose an exported clip first."})
            return
        if not brief:
            json_response(self, HTTPStatus.BAD_REQUEST, {"error": "Tell Gemini what the clip is about first."})
            return

        manifest = load_export_manifest(export_id)
        media_path = get_export_media_path(manifest)
        if not manifest or not media_path:
            json_response(self, HTTPStatus.NOT_FOUND, {"error": "Export not found."})
            return

        try:
            metadata = generate_gemini_metadata(serialize_export_item(manifest), brief)
        except (ValueError, RuntimeError) as exc:
            json_response(self, HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        json_response(self, HTTPStatus.OK, metadata)

    def handle_create_upload_job(self, payload: dict) -> None:
        try:
            validated = validate_upload_payload(payload)
            manifest = load_export_manifest(validated["export_id"])
            if not manifest or not get_export_media_path(manifest):
                raise ValueError("The selected exported clip is missing.")
        except ValueError as exc:
            json_response(self, HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        job_id = uuid.uuid4().hex
        create_job(job_id, "youtube_upload", validated)
        worker = threading.Thread(target=process_youtube_upload_job, args=(job_id,), daemon=True)
        worker.start()
        snapshot = get_job_snapshot(job_id)
        json_response(self, HTTPStatus.ACCEPTED, snapshot or {"job_id": job_id})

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

class ManagedThreadingHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def create_server() -> ManagedThreadingHTTPServer:
    global SERVER_INSTANCE, SERVER_PORT

    server = ManagedThreadingHTTPServer(("127.0.0.1", 0), TrimmerHandler)
    SERVER_INSTANCE = server
    SERVER_PORT = int(server.server_address[1])
    return server


def start_server(server: ManagedThreadingHTTPServer) -> None:
    server.serve_forever(poll_interval=0.25)


def on_window_closed(*_args) -> None:
    shutdown_app()
    schedule_forced_exit()


def main():
    global WINDOW

    cleanup_runtime()
<<<<<<< HEAD
    server = create_server()
    server_thread = threading.Thread(target=start_server, args=(server,), daemon=True)
    server_thread.start()

    if webview is None:
        url = f"http://127.0.0.1:{SERVER_PORT}"
        print(f"{BRAND_NAME} is running in browser mode at {url}")
        print("Install `pywebview` to restore the desktop window and native save dialogs.")
        try:
            while server_thread.is_alive():
                server_thread.join(timeout=0.5)
        except KeyboardInterrupt:
            pass
        finally:
            shutdown_app()
            server_thread.join(timeout=2)
        return

    WINDOW = webview.create_window(
        "7R Cutter",
        f"http://127.0.0.1:{SERVER_PORT}",
        width=1280,
        height=860,
    )
    WINDOW.events.closed += on_window_closed

    save_dialog_thread = threading.Thread(target=process_save_dialogs, args=(APP_STOP_EVENT,), daemon=True)
    save_dialog_thread.start()

    try:
        webview.start()
    finally:
        shutdown_app()
        server_thread.join(timeout=2)
        save_dialog_thread.join(timeout=1)
=======
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer(("0.0.0.0", port), TrimmerHandler)
    print(f"YT Trimmer running on http://0.0.0.0:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.") 
>>>>>>> b1dc2d97105dc7de6f05f7be99d5b8aafb906370


if __name__ == "__main__":
    atexit.register(shutdown_app)
    main()
