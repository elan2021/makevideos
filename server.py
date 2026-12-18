import base64
import gzip
import io
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import tempfile
import time
import unicodedata
import urllib.error
import urllib.request
import uuid
import wave
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import flyer_packages
import soundtracks
import theme_packages

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = Path(os.environ.get("MASTERAUDIO_DATA_DIR", str(BASE_DIR)))
VOICES_DIR = DATA_DIR / "voices"
UPLOADS_DIR = DATA_DIR / "uploads"
THEMES_DIR = DATA_DIR / "theme_uploads"
FLYER_THEMES_DIR = DATA_DIR / "flyer_theme_uploads"
SOUNDTRACKS_DIR = DATA_DIR / "soundtrack_uploads"
TEST_OTP_CODE = os.environ.get("TEST_OTP_CODE", "123456")
DEFAULT_MODAL_API_URL = "https://elanbarbosa2017--chatterbox-ptbr-chatterbox-api.us-east.modal.run/synthesize"

VIDEO_JOBS: dict[str, dict[str, Any]] = {}
VIDEO_JOBS_LOCK = threading.Lock()
VIDEO_UPLOAD_LOCK = threading.Lock()
VIDEO_UPLOAD_BYTES = 64 * 1024 * 1024
VIDEO_PART_BYTES = 3 * 1024 * 1024
VIDEO_UPLOAD_TTL = 30 * 60
THEME_PREVIEW_SLOT = threading.Lock()
VERTICAL_OFFER_TEMPLATES = {"OfertaDoDia": "Oferta do Dia", "Acougue": "Ofertas do Açougue"}
OFFER_TEMPLATES = {"RetailOffers", *VERTICAL_OFFER_TEMPLATES}
RETAIL_NARRATION_SKILL = BASE_DIR / "skills" / "locucao-supermercado" / "SKILL.md"
RETAIL_PRONUNCIATION = {
    "coxa": "côxa", "coxas": "côxas",
    "sobrecoxa": "sobrecôxa", "sobrecoxas": "sobrecôxas",
    "sobre coxa": "sobrecôxa", "sobre coxas": "sobrecôxas",
    "linguiça": "lingüiça", "linguiças": "lingüiças",
}
ADVERTISING_SPOT_SKILL = BASE_DIR / "skills" / "spot-publicitario" / "SKILL.md"
NARRATION_TYPES = {"auto", "oferta do dia", "oferta relâmpago", "aviso", "data comemorativa"}


def load_dotenv(env_path: Path) -> None:
    """Load key=value pairs from .env into os.environ if not already set."""
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


load_dotenv(BASE_DIR / ".env")

ON_VERCEL = os.environ.get("VERCEL") == "1"
QWEN_STUDIO_URL = os.environ.get("QWEN_STUDIO_URL", "").strip().rstrip("/")
if not QWEN_STUDIO_URL and not ON_VERCEL:
    QWEN_STUDIO_URL = f"http://127.0.0.1:{os.environ.get('QWEN_STUDIO_PORT', '7860')}"
QWEN_STUDIO_TOKEN = os.environ.get("QWEN_STUDIO_TOKEN", "").strip()
REELFORGE_ROOT = Path(os.environ.get("REELFORGE_ROOT", r"D:\reelforge"))
REELFORGE_REMOTION_DIR = REELFORGE_ROOT / "remotion"
BOTASAURUS_PACKAGES = Path(os.environ.get("BOTASAURUS_PACKAGES", str(REELFORGE_ROOT / "python_packages")))
if BOTASAURUS_PACKAGES.is_dir() and str(BOTASAURUS_PACKAGES) not in sys.path:
    sys.path.insert(0, str(BOTASAURUS_PACKAGES))
VIDEO_OUTPUT_DIR = Path(os.environ.get("VIDEO_OUTPUT_DIR", str(REELFORGE_ROOT / "videos" / "masteraudio")))
RENDER_TEMP_DIR = Path(os.environ.get("RENDER_TEMP_DIR", str(REELFORGE_ROOT / ".masteraudio-temp")))


def _speech_tokens(text: str) -> list[str]:
    ascii_text = "".join(c for c in unicodedata.normalize("NFKD", text.casefold()) if not unicodedata.combining(c))
    return re.findall(r"[^\W_]+", ascii_text)


def _product_word_indices(offers: list[dict[str, Any]], words: list[dict[str, Any]]) -> list[int]:
    names = [_speech_tokens(offer["name"]) for offer in offers]
    tokens = [(token, i) for i, word in enumerate(words) for token in _speech_tokens(word["text"])]
    plain = [token for token, _ in tokens]
    cursor = 0
    matches = []
    for name in names:
        if not name:
            return []
        minimum = 1 if len(name) == 1 or sum(other[:1] == name[:1] for other in names) == 1 else 2
        match = None
        for length in range(len(name), minimum - 1, -1):
            match = next((i for i in range(cursor, len(plain) - length + 1) if plain[i:i + length] == name[:length]), None)
            if match is not None:
                cursor = match + length
                break
        if match is None:
            return []
        word_index = tokens[match][1]
        if matches and words[word_index]["start"] - words[matches[-1]]["start"] < 0.3:
            return []
        matches.append(word_index)
    return matches


def storefront_locale(data: dict) -> str:
    locale = str(data.get("locale", "pt-BR"))
    return locale if re.fullmatch(r"es-(?:[A-Z]{2}|419)", locale) else "pt-BR"


def _sync_offer_narration(spec: dict[str, Any], audio: Path, text: str, duration: float, template: str) -> str:
    offers = spec["offers"]
    lead = 0.3 if template == "RetailOffers" else 0
    if lead:
        spec["intro"] = {"seconds": lead}
    target_end = duration + 0.15
    per_offer = max(2.0, (target_end - lead) / len(offers))
    for offer in offers:
        offer["seconds"] = per_offer
    if not text:
        return "duration"
    alignment = audio.with_suffix(".alignment.json")
    with tempfile.TemporaryDirectory(prefix="reelforge-alignment-") as temporary:
        script = Path(temporary) / "narration.txt"
        script.write_text(text, encoding="utf-8")
        whisper_cache = os.environ.get("REELFORGE_WHISPER_CACHE")
        if whisper_cache:
            align_command = [sys.executable, str(REELFORGE_ROOT / "scripts" / "qwen_voice.py"),
                             str(audio), str(script), str(alignment), whisper_cache, "tiny", str(duration)]
        else:
            align_command = [sys.executable, str(REELFORGE_ROOT / "scripts" / "voice.py"), "--provider", "qwen3",
                             "--align-wav", str(audio), "--text-file", str(script), "--out", str(alignment)]
        try:
            result = subprocess.run(
                align_command,
                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=320,
                env={**os.environ, "PYTHONIOENCODING": "utf-8",
                     "REELFORGE_WHISPER_LANGUAGE": "es" if storefront_locale(spec).startswith("es-") else "pt"},
            )
            if result.returncode != 0:
                print(f"[ReelForge] Marcação da narração indisponível: {result.stderr.strip()[-600:]}")
                return "duration"
            words = json.loads(alignment.read_text(encoding="utf-8"))["words"]
        except (OSError, ValueError, KeyError, subprocess.TimeoutExpired) as exc:
            print(f"[ReelForge] Marcação da narração indisponível: {exc}")
            return "duration"
    spec["narration"]["alignment"] = alignment.name
    indices = _product_word_indices(offers, words)
    if len(indices) != len(offers):
        return "duration"
    cue_lead = 0.38 if template == "RetailOffers" else 0.48
    spec["offerLeadSeconds"] = cue_lead
    for offer, index in zip(offers, indices):
        offer["word"] = index
    last_start = max(lead, words[indices[-1]]["start"] - cue_lead) if len(offers) > 1 or lead else 0
    offers[-1]["seconds"] = max(2.0, target_end - last_start)
    return "products"


def get_turso_http_url() -> str:
    """Convert libsql:// URL to https://.../v2/pipeline for Turso Hrana HTTP API."""
    raw_url = re.sub(r"\s+", "", os.environ.get("TURSO_DATABASE_URL", "")).strip('"').strip("'")
    if raw_url.startswith("TURSO_DATABASE_URL="):
        raw_url = raw_url[len("TURSO_DATABASE_URL=") :].strip('"').strip("'")
    if not raw_url:
        raise RuntimeError("TURSO_DATABASE_URL is not configured.")
    if raw_url.startswith("libsql://"):
        base_url = "https://" + raw_url[len("libsql://") :]
    elif raw_url.startswith(("https://", "http://")):
        base_url = raw_url
    elif "://" not in raw_url:
        base_url = "https://" + raw_url
    else:
        raise RuntimeError("Unsupported TURSO_DATABASE_URL scheme.")
    return base_url.rstrip("/") + "/v2/pipeline"


def _turso_arg(value: Any) -> dict[str, Any]:
    """Encode a Python value as a Turso Hrana HTTP argument."""
    if value is None:
        return {"type": "null"}
    if isinstance(value, bool):
        return {"type": "integer", "value": "1" if value else "0"}
    if isinstance(value, int):
        return {"type": "integer", "value": str(value)}
    if isinstance(value, float):
        return {"type": "float", "value": value}
    return {"type": "text", "value": str(value)}


def execute_turso(sql: str, params: list[Any] | None = None) -> dict[str, Any]:
    """Execute a single parameterized SQL statement against Turso via HTTP."""
    token = os.environ.get("TURSO_AUTH_TOKEN", "").strip()
    if not token:
        raise RuntimeError("TURSO_AUTH_TOKEN is not configured.")

    stmt: dict[str, Any] = {"sql": sql}
    if params:
        stmt["args"] = [_turso_arg(p) for p in params]

    payload = json.dumps(
        {
            "requests": [
                {"type": "execute", "stmt": stmt},
                {"type": "close"},
            ]
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        get_turso_http_url(),
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
    )

    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Turso HTTP error {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Turso connection error: {exc.reason}") from exc

    results = body.get("results", [])
    if not results:
        raise RuntimeError("Empty response from Turso.")

    first = results[0]
    if first.get("type") == "error":
        err = first.get("error", {})
        raise RuntimeError(err.get("message", "Unknown Turso SQL error."))

    return first.get("response", {}).get("result", {})


_schema_ready = False


def ensure_schema() -> None:
    """Create required database tables if they do not already exist."""
    global _schema_ready
    if _schema_ready:
        return
    execute_turso(
        """
        CREATE TABLE IF NOT EXISTS cadastros (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            establishment_name TEXT NOT NULL,
            owner_name TEXT NOT NULL,
            whatsapp TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    execute_turso(
        """
        CREATE TABLE IF NOT EXISTS audio_requests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            cadastro_id INTEGER,
            mode TEXT NOT NULL,
            narration_text TEXT NOT NULL,
            background_track TEXT NOT NULL,
            voice TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    execute_turso(
        """
        CREATE TABLE IF NOT EXISTS cloned_voices (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            cadastro_id INTEGER,
            name TEXT NOT NULL,
            filename TEXT NOT NULL,
            duration_sec REAL NOT NULL DEFAULT 0,
            wav_base64 TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    try:
        execute_turso("ALTER TABLE cloned_voices ADD COLUMN wav_base64 TEXT")
    except Exception:
        pass
    execute_turso(
        """
        CREATE TABLE IF NOT EXISTS image_folders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    execute_turso(
        """
        CREATE TABLE IF NOT EXISTS uploaded_images (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            folder_name TEXT NOT NULL,
            filename TEXT NOT NULL,
            size_bytes INTEGER NOT NULL,
            png_base64 TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(folder_name, filename)
        )
        """
    )
    _schema_ready = True


class AppHandler(SimpleHTTPRequestHandler):
    """Serve static assets and JSON API endpoints."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(STATIC_DIR), **kwargs)

    def log_message(self, format: str, *args: Any) -> None:
        print(f"[server] {self.address_string()} - {format % args}")

    def _send_json(self, status: int, data: dict[str, Any] | list[Any]) -> None:
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def _read_json_body(self, max_bytes: int = 16_384) -> dict[str, Any] | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Content-Length inválido."})
            return None

        if length <= 0 or length > max_bytes:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Payload inválido ou grande demais."})
            return None

        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError("Esperado um objeto JSON.")
            return data
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "JSON inválido."})
            return None

    def _find_cadastro_by_whatsapp(self, whatsapp_digits: str) -> dict[str, Any] | None:
        ensure_schema()
        result = execute_turso(
            """
            SELECT id, establishment_name, owner_name, whatsapp
            FROM cadastros
            WHERE whatsapp = ?
            ORDER BY id DESC
            LIMIT 1
            """,
            [whatsapp_digits],
        )
        rows = result.get("rows", [])
        if not rows:
            return None
        row = rows[0]
        return {
            "id": row[0].get("value"),
            "establishmentName": row[1].get("value"),
            "ownerName": row[2].get("value"),
            "whatsapp": row[3].get("value"),
        }

    def do_POST(self) -> None:
        route = urlsplit(self.path).path
        if route == "/api/flyer-themes":
            self._handle_flyer_upload()
        elif route == "/api/themes":
            self._handle_theme_upload()
        elif part := re.fullmatch(r"/api/themes/upload/([a-f0-9]{32})/(\d{1,2})", route):
            self._handle_upload_part("theme", part[1], int(part[2]))
        elif match := re.fullmatch(r"/api/themes/([a-f0-9]{32})/render-preview", route):
            self._handle_theme_render_preview(match.group(1))
        elif route == "/api/soundtracks":
            self._handle_soundtrack_upload()
        elif route == "/api/theme-categories":
            self._handle_theme_category()
        elif route == "/api/cadastros":
            self._handle_create_cadastro()
        elif route == "/api/auth/request-otp":
            self._handle_request_otp()
        elif route == "/api/auth/verify-otp":
            self._handle_verify_otp()
        elif route == "/api/audio/script":
            self._handle_generate_script()
        elif route == "/api/audio/advertising-script":
            self._handle_advertising_script()
        elif route == "/api/audio/generate":
            self._handle_generate_audio()
        elif route == "/api/video/image":
            self._handle_video_image()
        elif part := re.fullmatch(r"/api/video/upload/([a-f0-9]{32})/(\d{1,2})", route):
            self._handle_upload_part("video", part[1], int(part[2]))
        elif route == "/api/video/generate":
            self._handle_video_generate()
        elif route == "/spots/complete":
            self._send_json(HTTPStatus.OK, {"ok": True})
        elif route in {"/spots/voice", "/spots/spot"}:
            self._handle_qwen_speak()
        elif route == "/api/voices/clone":
            self._handle_clone_voice()
        elif route == "/api/modal/synthesize":
            self._handle_modal_synthesize()
        elif route == "/api/folders":
            self._handle_create_folder()
        else:
            upload_post = re.fullmatch(r"/api/folders/([a-zA-Z0-9_-]+)/upload", route)
            if upload_post:
                self._handle_upload_png(upload_post.group(1))
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Rota não encontrada."})

    def do_DELETE(self) -> None:
        route = urlsplit(self.path).path
        if match := re.fullmatch(r"/api/theme-categories/([a-f0-9]{32})", route):
            self._send_theme_catalog(lambda: theme_packages.delete_category(THEMES_DIR, match.group(1)))
            return
        if match := re.fullmatch(r"/api/themes/([a-f0-9]{32})", route):
            self._handle_theme_delete(match.group(1))
            return
        match = re.fullmatch(r"/api/voices/(\d+)", route)
        if match:
            self._handle_delete_voice(int(match.group(1)))
            return
        file_del = re.fullmatch(r"/api/folders/([a-zA-Z0-9_-]+)/files/([a-zA-Z0-9_.-]+\.png)", route)
        if file_del:
            self._handle_delete_upload(file_del.group(1), file_del.group(2))
            return
        folder_del = re.fullmatch(r"/api/folders/([a-zA-Z0-9_-]+)", route)
        if folder_del:
            self._handle_delete_folder(folder_del.group(1))
            return
        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Rota não encontrada."})

    def do_PUT(self) -> None:
        route = urlsplit(self.path).path
        if match := re.fullmatch(r"/api/themes/([a-f0-9]{32})/adjustments", route):
            self._handle_theme_adjustments(match.group(1), write=True)
        elif match := re.fullmatch(r"/api/theme-categories/([a-f0-9]{32})", route):
            self._handle_theme_category(match.group(1))
        elif match := re.fullmatch(r"/api/themes/([a-f0-9]{32})/categories", route):
            data = self._read_json_body()
            if data is None:
                return
            ids = data.get("categoryIds") if isinstance(data, dict) else None
            self._send_theme_catalog(lambda: theme_packages.set_categories(THEMES_DIR, match.group(1), ids))
        else:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Rota não encontrada."})

    def do_GET(self) -> None:
        request_url = urlsplit(self.path)
        route = request_url.path
        if route == "/api/credits":
            self._send_json(HTTPStatus.OK, {"enabled": False, "balance": 0, "admin": False})
            return
        if route == "/logout":
            self.send_response(HTTPStatus.SEE_OTHER)
            self.send_header("Location", "/login")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if route == "/api/flyer-themes":
            self._send_json(HTTPStatus.OK, flyer_packages.list_models(FLYER_THEMES_DIR))
            return
        if match := re.fullmatch(r"/api/flyer-themes/([a-f0-9]{32})(?:/assets/(fundo|selo|miniatura))?", route):
            self._handle_flyer_model(match.group(1), match.group(2))
            return
        if route == "/api/soundtracks":
            try:
                self._send_json(HTTPStatus.OK, soundtracks.list_tracks(SOUNDTRACKS_DIR))
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Não foi possível carregar as trilhas."})
            return
        if match := re.fullmatch(r"/api/soundtracks/([a-f0-9]{32})/audio", route):
            self._handle_soundtrack_audio(match.group(1))
            return
        if route == "/api/themes":
            self._send_theme_catalog()
            return
        if match := re.fullmatch(r"/api/themes/([a-f0-9]{32})/adjustments", route):
            self._handle_theme_adjustments(match.group(1))
            return
        if route in {"/theme-live.js", "/api/themes/preview-product"}:
            self._handle_live_theme_resource()
            return
        if match := re.fullmatch(r"/api/themes/([a-f0-9]{32})/assets/([a-zA-Z0-9-]+)", route):
            version = parse_qs(request_url.query).get("file", [None])[0]
            self._handle_live_theme_resource(match.group(1), match.group(2), version)
            return
        if match := re.fullmatch(r"/api/themes/([a-f0-9]{32})/preview", route):
            self._handle_theme_preview(match.group(1))
            return
        if route.startswith("/api/video/status/"):
            self._handle_video_status(route.rsplit("/", 1)[-1])
            return
        if route.startswith("/api/video/download/"):
            self._handle_video_download(route.rsplit("/", 1)[-1])
            return
        if route.startswith("/api/products/search-images"):
            query = parse_qs(request_url.query).get("query", [""])[0]
            self._handle_product_image_search(query)
            return

        if route == "/api/health":
            try:
                execute_turso("SELECT 1")
                result = {"ok": True, "database": "connected"}
                if not ON_VERCEL:
                    result.update(videoOutputDir=str(VIDEO_OUTPUT_DIR), renderTempDir=str(RENDER_TEMP_DIR))
                self._send_json(HTTPStatus.OK, result)
            except Exception as exc:
                message = "Banco indisponível." if ON_VERCEL else str(exc)
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": message})
            return

        if route == "/spots/voices":
            self._handle_qwen_voices()
            return

        if match := re.fullmatch(r"/spots/voices/([a-f0-9]{32})/preview", route):
            self._handle_qwen_audio(f"/media/{match.group(1)}/reference.wav", "Amostra de voz indisponível.")
            return

        job_match = re.fullmatch(r"/spots/voice/([a-f0-9]{32})", route)
        if job_match:
            self._handle_qwen_job(job_match.group(1))
            return

        audio_match = re.fullmatch(r"/spots/voice-audio/([a-f0-9]{32}\.wav)", route)
        if audio_match:
            self._handle_qwen_audio(f"/outputs/{audio_match.group(1)}")
            return

        if route == "/api/voices":
            self._handle_list_voices()
            return

        voice_audio_match = re.fullmatch(r"/api/voices/(\d+)/audio", route)
        if voice_audio_match:
            self._handle_voice_audio(int(voice_audio_match.group(1)))
            return

        if route == "/api/folders":
            self._handle_list_folders()
            return

        upload_match = re.fullmatch(r"/uploads/([a-zA-Z0-9_-]+)/([a-zA-Z0-9_.-]+\.png)", route)
        if upload_match:
            self._handle_serve_upload(upload_match.group(1), upload_match.group(2))
            return

        super().do_GET()

    def send_head(self):
        route = urlsplit(self.path).path.rstrip("/") or "/"
        page = {
            "/": "/index.html",
            "/login": "/login.html",
            "/studio": "/video-por-voz.html",
            "/video-por-voz": "/video-por-voz.html",
            "/spot-por-voz": "/video-por-voz.html",
            "/encarte": "/encarte.html",
            "/spot-publicitario": "/spot-publicitario.html",
            "/admin/ajustes": "/ajustes-admin.html",
            "/admin/temas": "/temas-admin.html",
            "/admin/creditos": "/creditos-admin.html",
            "/clonar": "/clonar.html",
            "/imagens": "/imagens.html",
        }.get(route)
        if page:
            self.path = page
        return super().send_head()

    def _handle_create_cadastro(self) -> None:
        data = self._read_json_body()
        if data is None:
            return

        establishment_name = str(data.get("establishmentName", "")).strip()
        owner_name = str(data.get("ownerName", "")).strip()
        whatsapp_raw = str(data.get("whatsapp", "")).strip()
        whatsapp_digits = re.sub(r"\D", "", whatsapp_raw)

        if len(establishment_name) < 2:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "Informe o nome do estabelecimento."},
            )
            return

        if len(owner_name) < 2:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "Informe o nome do proprietário."},
            )
            return

        if len(whatsapp_digits) < 10 or len(whatsapp_digits) > 13:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "Informe um WhatsApp válido com DDD."},
            )
            return

        try:
            ensure_schema()
            result = execute_turso(
                """
                INSERT INTO cadastros (establishment_name, owner_name, whatsapp)
                VALUES (?, ?, ?)
                """,
                [establishment_name, owner_name, whatsapp_digits],
            )
            last_id = result.get("last_insert_rowid")
            self._send_json(
                HTTPStatus.CREATED,
                {
                    "ok": True,
                    "id": last_id,
                    "message": "Cadastro realizado com sucesso!",
                },
            )
        except Exception as exc:
            self._send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"ok": False, "error": f"Erro ao salvar no banco: {exc}"},
            )

    def _handle_request_otp(self) -> None:
        data = self._read_json_body()
        if data is None:
            return

        whatsapp_digits = re.sub(r"\D", "", str(data.get("whatsapp", "")))
        if len(whatsapp_digits) < 10 or len(whatsapp_digits) > 13:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "Informe um WhatsApp válido com DDD."},
            )
            return

        try:
            user = self._find_cadastro_by_whatsapp(whatsapp_digits)
        except Exception as exc:
            self._send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"ok": False, "error": f"Erro ao consultar o banco: {exc}"},
            )
            return

        if user is None:
            self._send_json(
                HTTPStatus.NOT_FOUND,
                {"ok": False, "error": "WhatsApp não encontrado. Faça seu cadastro primeiro."},
            )
            return

        self._send_json(
            HTTPStatus.OK,
            {
                "ok": True,
                "message": f"Código OTP gerado para {user['establishmentName']}.",
                "testCode": TEST_OTP_CODE,
            },
        )

    def _handle_verify_otp(self) -> None:
        data = self._read_json_body()
        if data is None:
            return

        whatsapp_digits = re.sub(r"\D", "", str(data.get("whatsapp", "")))
        code = re.sub(r"\D", "", str(data.get("code", "")))

        if len(whatsapp_digits) < 10 or len(whatsapp_digits) > 13:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "WhatsApp inválido."},
            )
            return

        if len(code) != 6:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "Digite o código OTP de 6 dígitos."},
            )
            return

        if code != TEST_OTP_CODE:
            self._send_json(
                HTTPStatus.UNAUTHORIZED,
                {"ok": False, "error": "Código OTP inválido. Use o código de teste."},
            )
            return

        try:
            user = self._find_cadastro_by_whatsapp(whatsapp_digits)
        except Exception as exc:
            self._send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"ok": False, "error": f"Erro ao consultar o banco: {exc}"},
            )
            return

        if user is None:
            self._send_json(
                HTTPStatus.NOT_FOUND,
                {"ok": False, "error": "WhatsApp não encontrado."},
            )
            return

        self._send_json(
            HTTPStatus.OK,
            {
                "ok": True,
                "message": "Login realizado com sucesso!",
                "user": user,
            },
        )

    def _handle_generate_audio(self) -> None:
        data = self._read_json_body()
        if data is None:
            return

        mode = str(data.get("mode", "paste")).strip()
        narration = str(data.get("narration", "")).strip()
        background = str(data.get("background", "")).strip()
        voice = str(data.get("voice", "")).strip()
        cadastro_id = data.get("cadastroId")

        if mode not in ("paste", "ai"):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Modo inválido."})
            return

        if len(narration) < 5:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "Informe o texto da narração ou o comando para IA."},
            )
            return

        if not background:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Escolha um fundo musical."})
            return

        if not voice:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Escolha uma voz."})
            return

        try:
            ensure_schema()
            result = execute_turso(
                """
                INSERT INTO audio_requests (cadastro_id, mode, narration_text, background_track, voice)
                VALUES (?, ?, ?, ?, ?)
                """,
                [cadastro_id, mode, narration, background, voice],
            )
            request_id = result.get("last_insert_rowid")
            self._send_json(
                HTTPStatus.CREATED,
                {
                    "ok": True,
                    "id": request_id,
                    "message": f"Áudio #{request_id} enviado para geração com voz \"{voice}\" e fundo \"{background}\".",
                },
            )
        except Exception as exc:
            self._send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"ok": False, "error": f"Erro ao registrar pedido de áudio: {exc}"},
            )

    @staticmethod
    def _reelforge_theme(data: dict[str, Any]) -> dict[str, Any]:
        theme = data.get("theme") if isinstance(data.get("theme"), dict) else {}
        defaults = {
            "background": "#071b2a",
            "surface": "#0d3145",
            "text": "#fffaf0",
            "textDim": "#b9d4dc",
            "accent": "#e30613",
            "highlight": "#ffd21a",
            "light": "#fffaf0",
            "ink": "#071b2a",
            "display": "Anton",
            "body": "Inter",
        }
        for key in defaults:
            if isinstance(theme.get(key), str) and theme[key].strip():
                defaults[key] = theme[key].strip()
        return defaults

    @classmethod
    def _build_reelforge_spec(cls, template: str, data: dict[str, Any]) -> dict[str, Any]:
        theme = cls._reelforge_theme(data)
        title = str(data.get("title", "Ofertas da semana")).strip()[:160]
        if len(title) < 3:
            raise ValueError("Informe um título com pelo menos 3 caracteres.")

        fixed_templates = {
            "Tema23Alerta", "Tema39Economia", "Tema28Mega", "Operacao58", "Quina52",
            "Esquenta56", "Tudo53", "Natal57", "Natal59", "SabadaoNatalBomPreco",
            "SabadaoEconomiaAzul", "CocaFloat", "CocaFloatStudio", "ChatAgendaManicure",
            "ChatAgendaManicureJulia2",
        }
        if template in fixed_templates:
            # Os componentes antigos desses temas eram composições fechadas, com
            # produtos e narração hardcoded. Para o Studio, eles funcionam como
            # estilos editáveis: reaproveitamos a identidade de cores do tema,
            # mas renderizamos os dados atuais do usuário no pipeline de ofertas.
            palettes = {
                "Tema23Alerta": {"background": "#111827", "surface": "#7f1d1d", "accent": "#ef4444", "highlight": "#facc15"},
                "Tema39Economia": {"background": "#052e65", "surface": "#0877e7", "accent": "#0ea5e9", "highlight": "#ffe331"},
                "Tema28Mega": {"background": "#41105c", "surface": "#9f1239", "accent": "#e11d48", "highlight": "#facc15"},
                "Operacao58": {"background": "#080808", "surface": "#7f1d1d", "accent": "#c1121f", "highlight": "#f7c948"},
                "Quina52": {"background": "#27104d", "surface": "#581c87", "accent": "#7c3aed", "highlight": "#f0abfc"},
                "Esquenta56": {"background": "#7c2d12", "surface": "#c2410c", "accent": "#f97316", "highlight": "#facc15"},
                "Tudo53": {"background": "#fff7a8", "surface": "#ffd21a", "accent": "#f59e0b", "highlight": "#341a00", "text": "#341a00", "light": "#341a00", "ink": "#341a00"},
                "Natal57": {"background": "#14532d", "surface": "#166534", "accent": "#dc2626", "highlight": "#fef3c7"},
                "Natal59": {"background": "#991b1b", "surface": "#166534", "accent": "#dc2626", "highlight": "#fef3c7"},
                "SabadaoNatalBomPreco": {"background": "#7f1d1d", "surface": "#991b1b", "accent": "#dc2626", "highlight": "#fbbf24"},
                "SabadaoEconomiaAzul": {"background": "#082f49", "surface": "#075985", "accent": "#0284c7", "highlight": "#fde047"},
                "CocaFloat": {"background": "#450a0a", "surface": "#991b1b", "accent": "#dc2626", "highlight": "#f8fafc"},
                "CocaFloatStudio": {"background": "#18181b", "surface": "#7f1d1d", "accent": "#b91c1c", "highlight": "#f5f5f5"},
                "ChatAgendaManicure": {"background": "#4a044e", "surface": "#86198f", "accent": "#db2777", "highlight": "#f9a8d4"},
                "ChatAgendaManicureJulia2": {"background": "#4a044e", "surface": "#86198f", "accent": "#db2777", "highlight": "#f9a8d4"},
            }
            styled_data = dict(data)
            styled_data["theme"] = {**palettes.get(template, {}), **(data.get("theme") or {})}
            styled_data["design"] = template
            return cls._build_reelforge_spec("RetailOffers", styled_data)

        if template in OFFER_TEMPLATES:
            offers = data.get("offers", [])
            if not isinstance(offers, list) or not offers:
                raise ValueError("Informe pelo menos um produto para o vídeo.")
            clean_offers = []
            for item in offers[:20]:
                if not isinstance(item, dict):
                    continue
                name = str(item.get("name", "")).strip()[:80]
                price = item.get("price")
                if not name or price in (None, ""):
                    continue
                clean = {
                    "name": name,
                    "size": str(item.get("size", "")).strip()[:60],
                    "price": price,
                    "unit": str(item.get("unit", "unidade")).strip()[:30],
                }
                if item.get("imageData"):
                    clean["imageData"] = str(item["imageData"])
                if item.get("was") not in (None, ""):
                    clean["was"] = item["was"]
                if item.get("badge"):
                    clean["badge"] = str(item["badge"]).strip()[:30]
                if template == "Acougue" and data.get("themeId") and "visualLayout" in item:
                    clean["visualLayout"] = item["visualLayout"]
                clean_offers.append(clean)
            if not clean_offers:
                raise ValueError("Nenhum produto válido foi informado.")
            spec = {
                "theme": theme,
                "locale": storefront_locale(data),
                "store": {"name": str(data.get("brand", "Minha loja")).strip()[:60]},
                "title": title,
                "validity": str(data.get("validity", "Oferta por tempo limitado")).strip()[:100],
                "currency": str(data.get("currency", "R$")).strip()[:5],
                "badge": str(data.get("badge", "Oferta da semana")).strip()[:40],
                "secondsPerOffer": 3.2,
                "bpm": 128,
                "offers": clean_offers,
            }
            if data.get("narrationData"):
                spec["narrationData"] = str(data["narrationData"])
                spec["narrationText"] = str(data.get("narrationText", "")).strip()[:8000]
                spec["narration"] = {"file": "narration.wav"}
            if data.get("musicData"):
                spec["musicData"] = str(data["musicData"])
                spec["music"] = {"file": "music.wav"}
            if template in VERTICAL_OFFER_TEMPLATES:
                spec["decimalSeparator"] = ","
                for field in ("logoData", "badgeData"):
                    if data.get(field):
                        spec[field] = str(data[field])
            if template == "OfertaDoDia":
                spec["poster"] = {"soundEffects": True}
                if not data.get("validity"):
                    spec.pop("validity", None)
            return spec

        if template == "MotionAd":
            return {
                "theme": theme,
                "locale": "pt-BR",
                "currency": "R$",
                "bpm": 112,
                "beatsPerScene": 4,
                "scenes": [
                    {"type": "title", "background": "dark", "kicker": str(data.get("brand", "Minha marca"))[:50], "text": title, "icon": "store", "beats": 5},
                    {"type": "cross", "background": "accent", "kicker": "Aproveite", "text": str(data.get("subtitle", "Ofertas especiais"))[:120]},
                    {"type": "end", "title": str(data.get("cta", "Compre agora"))[:100], "subtitle": str(data.get("brand", "Minha marca"))[:60], "cta": "Saiba mais", "name": str(data.get("brand", "Minha marca"))[:60], "icon": "store", "beats": 6},
                ],
            }

        if template == "AppShowcase":
            return {
                "theme": theme,
                "app": {"name": str(data.get("brand", "Meu aplicativo")).strip()[:60], "tagline": title},
                "title": title,
                "bpm": 128,
                "shotSeconds": 1.4,
                "screens": [],
            }

        raise ValueError("Template ReelForge não suportado.")

    @staticmethod
    def _reelforge_composition(template: str, video_format: str) -> str:
        if template in VERTICAL_OFFER_TEMPLATES:
            if video_format != "9:16":
                raise ValueError(f"{VERTICAL_OFFER_TEMPLATES[template]} está disponível no formato vertical 9:16.")
            return template
        fixed_templates = {
            "Tema23Alerta", "Tema39Economia", "Tema28Mega", "Operacao58", "Quina52",
            "Esquenta56", "Tudo53", "Natal57", "Natal59", "SabadaoNatalBomPreco",
            "SabadaoEconomiaAzul", "CocaFloat", "CocaFloatStudio", "ChatAgendaManicure",
            "ChatAgendaManicureJulia2",
        }
        if template in fixed_templates:
            suffix = {"9:16": "", "4:5": "4x5", "1:1": "1x1"}.get(video_format)
            if suffix is None:
                raise ValueError("Formato inválido. Use 9:16, 4:5 ou 1:1.")
            return "RetailOffers" + suffix
        if template not in {"RetailOffers", "MotionAd", "AppShowcase"}:
            raise ValueError("Escolha um template ReelForge válido.")
        suffix = {"9:16": "", "4:5": "4x5", "1:1": "1x1"}.get(video_format)
        if suffix is None:
            raise ValueError("Formato inválido. Use 9:16, 4:5 ou 1:1.")
        return template + suffix

    @staticmethod
    def _update_video_job(job_id: str, **fields: Any) -> None:
        with VIDEO_JOBS_LOCK:
            VIDEO_JOBS[job_id] = {**VIDEO_JOBS.get(job_id, {}), **fields}

    @staticmethod
    def _run_reelforge_job(job_id: str, spec: dict[str, Any], template: str, video_format: str, commit_output=None) -> None:
        slug = f"masteraudio-{job_id}"
        public_dir = REELFORGE_REMOTION_DIR / "public" / slug
        output_path = VIDEO_OUTPUT_DIR / f"{slug}.mp4"
        try:
            AppHandler._update_video_job(job_id, status="running", message="Preparando o ReelForge...")
            if not REELFORGE_REMOTION_DIR.is_dir():
                raise RuntimeError(f"ReelForge não encontrado em: {REELFORGE_ROOT}")
            public_dir.mkdir(parents=True, exist_ok=True)
            VIDEO_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
            RENDER_TEMP_DIR.mkdir(parents=True, exist_ok=True)
            editable_fixed = {
                "Tema23Alerta", "Tema39Economia", "Tema28Mega", "Operacao58", "Quina52",
                "Esquenta56", "Tudo53", "Natal57", "Natal59", "SabadaoNatalBomPreco",
                "SabadaoEconomiaAzul", "CocaFloat", "CocaFloatStudio", "ChatAgendaManicure",
                "ChatAgendaManicureJulia2",
            }
            render_template = "RetailOffers" if template in editable_fixed else template
            data_filenames = {**dict.fromkeys(OFFER_TEMPLATES, "offers.json"), "MotionAd": "ad.json", "AppShowcase": "showcase.json"}
            sync_mode = None
            if render_template in data_filenames:
                for filename, content in spec.pop("themeFiles", {}).items():
                    (public_dir / filename).write_bytes(content)
                narration_text = spec.pop("narrationText", "")
                for field, basename, target, key in (
                    ("logoData", "store-logo", spec.get("store"), "logo"),
                    ("badgeData", "offer-badge", spec, "badgeImage"),
                ):
                    image_data = spec.pop(field, "")
                    if not image_data or target is None:
                        continue
                    mime, _, encoded = image_data.partition(",")
                    extension = {"data:image/png;base64": "png", "data:image/jpeg;base64": "jpg", "data:image/webp;base64": "webp"}.get(mime)
                    if not extension or not encoded:
                        raise ValueError("Envie a logo e o selo em PNG, JPG ou WebP.")
                    filename = f"{basename}.{extension}"
                    (public_dir / filename).write_bytes(base64.b64decode(encoded, validate=True))
                    target[key] = filename
                for audio_key, audio_name in (("narrationData", "narration.wav"), ("musicData", "music.wav")):
                    audio_data = str(spec.pop(audio_key, ""))
                    if audio_data.startswith("data:") and "," in audio_data:
                        (public_dir / audio_name).write_bytes(base64.b64decode(audio_data.split(",", 1)[1]))
                if soundtrack := spec.pop("soundtrackBytes", None):
                    (public_dir / "music.mp3").write_bytes(soundtrack)
                narration_path = public_dir / "narration.wav"
                narration_duration = 0.0
                if narration_path.is_file():
                    try:
                        with wave.open(str(narration_path), "rb") as wav:
                            narration_duration = wav.getnframes() / max(1, wav.getframerate())
                    except (wave.Error, OSError):
                        narration_duration = 0.0
                spec["narrationDurationSeconds"] = narration_duration
                if narration_duration > 0 and render_template in OFFER_TEMPLATES:
                    AppHandler._update_video_job(job_id, message="Sincronizando as ofertas com a narração...")
                    sync_mode = _sync_offer_narration(spec, narration_path, narration_text, narration_duration, render_template)
                for index, offer in enumerate(spec.get("offers", [])):
                    image_data = str(offer.pop("imageData", ""))
                    if image_data.startswith("data:image/") and "," in image_data:
                        raw_image = base64.b64decode(image_data.split(",", 1)[1])
                        image_name = f"product-{index + 1}.png"
                        (public_dir / image_name).write_bytes(raw_image)
                        offer["image"] = image_name
                (public_dir / data_filenames[render_template]).write_text(json.dumps(spec, ensure_ascii=False, indent=2), encoding="utf-8")
            project_node = REELFORGE_ROOT / ".tools" / "node" / "node.exe"
            node_bin = str(project_node) if project_node.is_file() else shutil.which("node")
            remotion_cli = REELFORGE_REMOTION_DIR / "node_modules" / "@remotion" / "cli" / "remotion-cli.js"
            if not node_bin or not remotion_cli.is_file():
                raise RuntimeError("Node.js ou Remotion não foi encontrado. Verifique a instalação do ReelForge.")
            cmd = [
                node_bin, str(remotion_cli), "render", "src/index.ts",
                AppHandler._reelforge_composition(template, video_format), str(output_path),
                "--props", json.dumps({"slug": slug, "format": video_format}, ensure_ascii=False),
                "--concurrency", "2",
            ]
            browser = os.environ.get("REMOTION_BROWSER_EXECUTABLE")
            if browser:
                cmd.extend(["--browser-executable", browser])
            AppHandler._update_video_job(job_id, message="Renderizando o vídeo no ReelForge...")
            render_env = os.environ.copy()
            render_env["TEMP"] = str(RENDER_TEMP_DIR)
            render_env["TMP"] = str(RENDER_TEMP_DIR)
            render_env["TMPDIR"] = str(RENDER_TEMP_DIR)
            result = subprocess.run(cmd, cwd=REELFORGE_REMOTION_DIR, env=render_env, capture_output=True, text=True, timeout=1800)
            if result.returncode != 0:
                detail = (result.stderr or result.stdout or "Erro desconhecido").strip()[-2000:]
                raise RuntimeError(detail)
            if not output_path.is_file():
                raise RuntimeError("O ReelForge terminou sem gerar o arquivo MP4.")
            if commit_output:
                commit_output()
            AppHandler._update_video_job(job_id, status="done", message="Vídeo gerado com sucesso.", output=str(output_path), syncMode=sync_mode)
        except Exception as exc:
            AppHandler._update_video_job(job_id, status="error", message=str(exc))
        finally:
            if os.environ.get("MASTERAUDIO_DATA_DIR"):
                shutil.rmtree(public_dir, ignore_errors=True)

    def _send_theme_catalog(self, change=None, status=HTTPStatus.OK) -> None:
        try:
            if change:
                change()
            result = theme_packages.catalog_for_ui(THEMES_DIR)
        except FileNotFoundError as exc:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
            return
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return
        except OSError as exc:
            print(f"[Temas] Falha no catálogo: {exc}")
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Não foi possível acessar o catálogo de temas."})
            return
        self._send_json(status, result)

    def _handle_theme_category(self, category_id=None) -> None:
        data = self._read_json_body()
        if data is None:
            return
        name = data.get("name") if isinstance(data, dict) else None
        status = HTTPStatus.OK if category_id else HTTPStatus.CREATED
        self._send_theme_catalog(lambda: theme_packages.save_category(THEMES_DIR, name, category_id), status)

    def _handle_soundtrack_upload(self) -> None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= soundtracks.MAX_UPLOAD:
                raise ValueError("Envie uma trilha de até 40 MB.")
            query = parse_qs(urlsplit(self.path).query)
            filename = query.get("filename", [""])[0]
            bundled = sorted((REELFORGE_ROOT / ".tools" / "ffmpeg").glob("*/bin/ffmpeg.exe"))
            ffmpeg = shutil.which("ffmpeg") or (str(bundled[-1]) if bundled else None)
            ffprobe = shutil.which("ffprobe") or (str(Path(ffmpeg).with_name("ffprobe.exe")) if ffmpeg else None)
            if not ffmpeg or not ffprobe or not Path(ffprobe).is_file():
                self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "FFmpeg e FFprobe são necessários para importar a trilha."})
                return
            content = self.rfile.read(length)
            if len(content) != length:
                raise ValueError("O envio do arquivo foi interrompido.")
            track = soundtracks.save_track(SOUNDTRACKS_DIR, filename, content, ffmpeg, ffprobe)
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return
        except OSError:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Não foi possível salvar a trilha sonora."})
            return
        self._send_json(HTTPStatus.CREATED, track)

    def _handle_soundtrack_audio(self, track_id: str) -> None:
        try:
            source = soundtracks.track_path(SOUNDTRACKS_DIR, track_id)
            with source.open("rb") as audio:
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "audio/mpeg")
                self.send_header("Content-Length", str(os.fstat(audio.fileno()).st_size))
                self.end_headers()
                shutil.copyfileobj(audio, self.wfile)
        except FileNotFoundError:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Trilha sonora não encontrada."})
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _handle_flyer_upload(self) -> None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= theme_packages.MAX_UPLOAD:
                raise ValueError("Envie um ZIP de até 20 MB.")
            payload = self.rfile.read(length)
            if len(payload) != length:
                raise ValueError("O ZIP chegou incompleto. Envie o arquivo novamente.")
            model = flyer_packages.import_model(FLYER_THEMES_DIR, payload)
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except OSError:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Não foi possível salvar o modelo de encarte."})
        else:
            self._send_json(HTTPStatus.CREATED, model)

    def _handle_flyer_model(self, model_id: str, slot: str | None) -> None:
        try:
            if slot is None:
                self._send_json(HTTPStatus.OK, flyer_packages.details(FLYER_THEMES_DIR, model_id))
                return
            body, mime = flyer_packages.read_asset(FLYER_THEMES_DIR, model_id, slot)
        except (OSError, ValueError, KeyError):
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Modelo ou imagem do encarte não encontrado."})
            return
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "public, max-age=86400, immutable")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _handle_theme_upload(self) -> None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= theme_packages.MAX_UPLOAD:
                raise ValueError("Envie um ZIP de até 20 MB.")
            query = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
            animation = query.get("animation", [theme_packages.DEFAULT_ANIMATION])[0]
            category_id = query.get("category", [""])[0]
            if self.headers.get_content_type() == "application/json":
                reference = self._read_json_body()
                if reference is None:
                    return
                payload = self._read_upload("theme", reference)
            else:
                payload = self.rfile.read(length)
            theme = theme_packages.import_theme(THEMES_DIR, payload, animation, category_id=category_id)
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return
        except OSError as exc:
            print(f"[Temas] Falha ao salvar o pacote: {exc}")
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Não foi possível salvar o tema."})
            return
        self._send_json(HTTPStatus.CREATED, theme_packages.public_theme(theme))

    def _handle_theme_adjustments(self, theme_id: str, write: bool = False) -> None:
        try:
            if write:
                data = self._read_json_body(max_bytes=32_768)
                if data is None:
                    return
                result = theme_packages.save_adjustments(THEMES_DIR, theme_id, data.get("settings"), data.get("revision"))
            else:
                result = theme_packages.editable_theme(THEMES_DIR, theme_id)
                defaults_file = REELFORGE_REMOTION_DIR / "src" / "videos" / "acougue" / "theme-defaults.json"
                result["defaults"] = json.loads(defaults_file.read_text(encoding="utf-8"))
                if result.get("l1Layers"):
                    import l1_layers

                    layer_keys = theme_packages.adjustable_layer_keys(result)
                    if "canvaLayout" in result:
                        result["defaults"]["layout"] = result.pop("canvaLayout")
                    else:
                        result["defaults"]["layout"].update(l1_layers.SCENE_LAYOUT)
                    result["defaults"]["layout"].update({
                        key: layer["box"] for key, layer in result["l1Layers"].items()
                        if key in layer_keys
                    })
                result["limits"] = theme_packages.LAYOUT_LIMITS
        except theme_packages.ThemeRevisionConflict as exc:
            self._send_json(HTTPStatus.CONFLICT, {"error": str(exc)})
            return
        except FileNotFoundError as exc:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Tema ou configuração padrão indisponível."})
            return
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return
        except OSError:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Não foi possível acessar os ajustes do tema."})
            return
        self._send_json(HTTPStatus.OK, result)

    def _handle_theme_render_preview(self, theme_id: str) -> None:
        data = self._read_json_body(max_bytes=9 * 1024 * 1024)
        if data is None:
            return
        if not THEME_PREVIEW_SLOT.acquire(blocking=False):
            self._send_json(HTTPStatus.CONFLICT, {"error": "Outra prévia está sendo renderizada. Tente novamente em instantes."})
            return
        try:
            from theme_preview import render_theme_preview

            product = data.get("product")
            if not isinstance(product, dict):
                raise ValueError("Informe os dados de um produto de teste.")
            spec = self._build_reelforge_spec("Acougue", {"brand": data.get("brand") or "Minha loja", "offers": [product]})
            skin, assets = theme_packages.snapshot_for_render(THEMES_DIR, theme_id, adjustments=data.get("settings"))
            spec["visualTheme"] = skin
            preview = render_theme_preview(
                REELFORGE_ROOT, RENDER_TEMP_DIR, spec, assets, data.get("photo"), data.get("useSample") is True,
            )
        except FileNotFoundError:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Tema ou arquivo de prévia indisponível."})
            return
        except (ValueError, TypeError) as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return
        except subprocess.TimeoutExpired:
            self._send_json(HTTPStatus.GATEWAY_TIMEOUT, {"error": "A prévia demorou para renderizar. Tente novamente."})
            return
        except (OSError, RuntimeError) as exc:
            print(f"[Ajustes] {exc}")
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Não foi possível renderizar a prévia."})
            return
        finally:
            THEME_PREVIEW_SLOT.release()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "image/png")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(preview)))
        self.end_headers()
        try:
            self.wfile.write(preview)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _handle_live_theme_resource(self, theme_id: str | None = None, layer: str | None = None,
                                    version: str | None = None) -> None:
        from theme_preview import sample_photo, theme_editor_bundle

        try:
            if theme_id:
                body, mime = theme_packages.read_art(THEMES_DIR, theme_id, layer, version)
            elif urlsplit(self.path).path == "/theme-live.js":
                body, mime = theme_editor_bundle(REELFORGE_ROOT), "text/javascript; charset=utf-8"
            else:
                body, mime = sample_photo(REELFORGE_ROOT).read_bytes(), "image/png"
        except (FileNotFoundError, ValueError, KeyError):
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Arquivo da prévia indisponível."})
            return
        except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
            print(f"[Ajustes] {exc}")
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Não foi possível abrir a prévia interativa."})
            return
        is_script = mime.startswith("text/javascript")
        use_gzip = is_script and re.search(
            r"(?:^|,)\s*gzip\s*(?:,|$)", self.headers.get("Accept-Encoding", ""), re.I
        )
        if use_gzip:
            body = gzip.compress(body, compresslevel=5, mtime=0)
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime)
        if is_script:
            self.send_header("Vary", "Accept-Encoding")
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _handle_theme_preview(self, theme_id: str) -> None:
        try:
            theme = theme_packages.get_theme(THEMES_DIR, theme_id)
            if not theme.get("preview"):
                raise FileNotFoundError
            name, mime = theme["preview"]
            body = (THEMES_DIR / theme_id / name).read_bytes()
        except (OSError, ValueError, KeyError):
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Prévia não encontrada."})
            return
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _handle_theme_delete(self, theme_id: str) -> None:
        try:
            theme_packages.delete_theme(THEMES_DIR, theme_id)
        except FileNotFoundError:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Tema importado não encontrado."})
            return
        except (OSError, ValueError, KeyError) as exc:
            print(f"[Temas] Falha ao excluir o pacote: {exc}")
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Não foi possível excluir o tema."})
            return
        self._send_json(HTTPStatus.OK, {"ok": True})

    def _upload_folder(self, kind: str, upload_id: str) -> Path:
        owner = "local"
        if os.environ.get("MASTERAUDIO_DATA_DIR"):
            owner = self.headers.get("X-MakeVideos-Upload-Owner", "")
            if not re.fullmatch(r"[a-f0-9]{64}", owner):
                raise ValueError("Identificação do envio ausente. Atualize a página e tente novamente.")
        return DATA_DIR / f"{kind}_upload_parts" / owner / upload_id

    def _handle_upload_part(self, kind: str, upload_id: str, index: int) -> None:
        limit = theme_packages.MAX_UPLOAD if kind == "theme" else VIDEO_UPLOAD_BYTES
        parts = (limit + VIDEO_PART_BYTES - 1) // VIDEO_PART_BYTES
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= VIDEO_PART_BYTES or not 0 <= index < parts:
                raise ValueError("Parte do arquivo inválida ou grande demais.")
            folder = self._upload_folder(kind, upload_id)
            content = self.rfile.read(length)
            if len(content) != length:
                raise ValueError("O envio foi interrompido. Tente novamente.")
            with VIDEO_UPLOAD_LOCK:
                folder.mkdir(parents=True, exist_ok=True)
                if index == 0:
                    cutoff = time.time() - VIDEO_UPLOAD_TTL
                    for directory in folder.parent.glob("*"):
                        if directory.is_dir() and directory.stat().st_mtime < cutoff:
                            shutil.rmtree(directory)
                part = folder / f"{index}.part"
                part.write_bytes(content)
                os.utime(folder)
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return
        except OSError:
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "Não foi possível receber uma parte do arquivo. Tente novamente."})
            return
        self._send_json(HTTPStatus.OK, {"ok": True})

    def _read_upload(self, kind: str, reference: dict[str, Any]) -> bytearray:
        limit = theme_packages.MAX_UPLOAD if kind == "theme" else VIDEO_UPLOAD_BYTES
        parts = (limit + VIDEO_PART_BYTES - 1) // VIDEO_PART_BYTES
        upload_id, count = reference.get("uploadId"), reference.get("parts")
        if (not isinstance(upload_id, str) or not re.fullmatch(r"[a-f0-9]{32}", upload_id)
                or type(count) is not int or not 1 <= count <= parts):
            raise ValueError("Envio inválido. Inicie a geração novamente.")
        folder = self._upload_folder(kind, upload_id)
        content = bytearray()
        with VIDEO_UPLOAD_LOCK:
            try:
                if folder.stat().st_mtime < time.time() - VIDEO_UPLOAD_TTL:
                    raise FileNotFoundError(folder)
                for index in range(count):
                    with (folder / f"{index}.part").open("rb") as part:
                        content.extend(part.read(VIDEO_PART_BYTES + 1))
                    if len(content) > limit:
                        raise ValueError("O arquivo excede o limite de envio.")
            except FileNotFoundError as exc:
                raise ValueError("O envio está incompleto ou expirou. Inicie a geração novamente.") from exc
            shutil.rmtree(folder)
        return content

    def _handle_video_generate(self) -> None:
        data = self._read_json_body(max_bytes=VIDEO_UPLOAD_BYTES)
        if data is None:
            return
        try:
            if "uploadId" in data:
                data = json.loads(self._read_upload("video", data).decode("utf-8"))
                if not isinstance(data, dict):
                    raise ValueError("Os dados enviados para o vídeo são inválidos.")
            template = str(data.get("template", "RetailOffers")).strip()
            theme_id = str(data.get("themeId") or "").strip()
            if theme_id:
                template = "Acougue"
            video_format = str(data.get("format", "9:16")).strip()
            spec = self._build_reelforge_spec(template, data)
            self._reelforge_composition(template, video_format)
            if theme_id:
                skin, files = theme_packages.snapshot_for_render(
                    THEMES_DIR, theme_id, layout_overrides=data.get("themeLayout"),
                )
                for offer in spec["offers"]:
                    if "visualLayout" in offer:
                        theme_packages.validate_offer_layout(offer["visualLayout"], skin)
                spec.update(visualTheme=skin, themeFiles=files, soundEffects=skin["soundEffects"])
        except FileNotFoundError:
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Tema importado não encontrado."})
            return
        except (ValueError, TypeError) as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(exc)})
            return
        except OSError as exc:
            print(f"[Temas] Falha ao preparar o render: {exc}")
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": "Não foi possível preparar o tema."})
            return

        if data.get("soundtrackId"):
            try:
                source = soundtracks.track_path(SOUNDTRACKS_DIR, str(data["soundtrackId"]))
                spec["soundtrackBytes"] = source.read_bytes()
                spec["music"] = {"file": "music.mp3"}
                spec.pop("musicData", None)
            except FileNotFoundError:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "A trilha selecionada não está mais disponível."})
                return
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Não foi possível preparar a trilha sonora."})
                return

        job_id = getattr(self, "invited_job", None) or uuid.uuid4().hex
        self._update_video_job(job_id, status="queued", message="Vídeo na fila do ReelForge.")
        try:
            self._launch_video_job(job_id, spec, template, video_format)
        except Exception as exc:
            print(f"[ReelForge] Falha ao enfileirar: {type(exc).__name__}")
            self._update_video_job(job_id, status="error", message="Não foi possível enfileirar o vídeo.")
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"ok": False, "error": "Não foi possível enfileirar o vídeo."})
            return
        self._send_json(HTTPStatus.ACCEPTED, {"ok": True, "jobId": job_id, "statusUrl": f"/api/video/status/{job_id}"})

    def _launch_video_job(self, job_id, spec, template, video_format):
        threading.Thread(target=self._run_reelforge_job, args=(job_id, spec, template, video_format), daemon=True).start()

    def _handle_video_image(self) -> None:
        data = self._read_json_body(max_bytes=16 * 1024 * 1024)
        if data is None:
            return
        image_data = str(data.get("imageData", ""))
        image_url = str(data.get("imageUrl", "")).strip()
        if image_url and os.environ.get("MASTERAUDIO_DATA_DIR"):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Envie os dados da imagem para fazer o recorte."})
            return
        if image_url:
            if not image_url.startswith(("https://", "http://")):
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "URL de imagem inválida."})
                return
            try:
                req = urllib.request.Request(image_url, headers={"User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(req, timeout=20) as response:
                    raw = response.read(8 * 1024 * 1024 + 1)
                if len(raw) > 8 * 1024 * 1024:
                    raise ValueError("A imagem é grande demais.")
                image_data = "data:image/png;base64," + base64.b64encode(raw).decode("ascii")
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_GATEWAY, {"ok": False, "error": f"Não consegui baixar a imagem: {exc}"})
                return
        if not image_data.startswith("data:image/") or "," not in image_data:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Imagem inválida."})
            return
        try:
            from PIL import Image
            from product_cutout import cutout_png

            raw = base64.b64decode(image_data.split(",", 1)[1], validate=True)
            encoded = base64.b64encode(cutout_png(raw)).decode("ascii")
        except ImportError as exc:
            print(f"[Recorte] Dependência indisponível: {exc}")
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "O recorte automático não está disponível no servidor."})
            return
        except Image.DecompressionBombError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Use uma imagem de até 24 megapixels."})
            return
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return
        except OSError as exc:
            print(f"[Recorte] Falha ao ler a imagem ou o modelo: {exc}")
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Não foi possível processar a foto. Confira o arquivo e tente novamente."})
            return
        except Exception as exc:
            print(f"[Recorte] Falha no modelo: {exc}")
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "O recorte automático falhou. Tente novamente."})
            return
        self._send_json(HTTPStatus.OK, {"ok": True, "imageData": f"data:image/png;base64,{encoded}"})

    def _handle_product_image_search(self, query: str) -> None:
        query = query.strip()[:120]
        if len(query) < 2:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Informe o nome do produto para pesquisar."})
            return
        try:
            from product_image_search import search_white_product_images

            results = search_white_product_images(query)
        except ImportError as exc:
            print(f"[Bing Imagens] Dependência indisponível: {exc}")
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "O buscador de imagens não está disponível no servidor."})
            return
        except Exception as exc:
            print(f"[Bing Imagens] Falha na busca: {exc}")
            self._send_json(HTTPStatus.BAD_GATEWAY, {"error": "Não foi possível consultar o Bing Imagens agora. Tente novamente."})
            return
        self._send_json(HTTPStatus.OK, {"ok": True, "results": results, "source": "Bing Imagens"})

    def _handle_video_status(self, job_id: str) -> None:
        with VIDEO_JOBS_LOCK:
            job = VIDEO_JOBS.get(job_id)
            if job is None:
                self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Vídeo não encontrado."})
                return
            result = {"ok": True, "jobId": job_id, "status": job["status"], "message": job.get("message", "")}
            if job["status"] == "done":
                if job.get("delivery"):
                    result["delivery"] = job["delivery"]
                result["downloadUrl"] = f"/api/video/download/{job_id}"
                result["syncMode"] = job.get("syncMode")
        self._send_json(HTTPStatus.OK, result)

    def _handle_video_download(self, job_id: str) -> None:
        with VIDEO_JOBS_LOCK:
            job = VIDEO_JOBS.get(job_id)
            output = Path(job.get("output", "")) if job and job.get("status") == "done" else None
        if output is None or not output.is_file() or output.parent.resolve() != VIDEO_OUTPUT_DIR.resolve():
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Vídeo ainda não está disponível."})
            return
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Content-Disposition", f'attachment; filename="{output.name}"')
        self.send_header("Content-Length", str(output.stat().st_size))
        self.end_headers()
        with output.open("rb") as video:
            shutil.copyfileobj(video, self.wfile)

    def _handle_generate_script(self) -> None:
        if self.headers.get_content_type() != "application/json":
            self._send_json(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, {"error": "Envie os dados em JSON."})
            return

        data = self._read_json_body(max_bytes=32_768)
        if data is None:
            return

        locale = storefront_locale(data)

        def field(source: dict, key: str, limit: int) -> str:
            value = source.get(key, "")
            if not isinstance(value, str) or len(value) > limit:
                raise ValueError("Confira o tamanho dos campos da locução.")
            return value.strip()

        try:
            brief = field(data, "brief", 3000)
            offers = data.get("offers", [])
            if not isinstance(offers, list) or len(offers) > 20:
                raise ValueError("Use até 20 produtos por locução.")
            kind = field(data, "kind", 30) or "auto"
            duration = data.get("duration", 30)
            if kind not in NARRATION_TYPES or type(duration) is not int or not 5 <= duration <= 180:
                raise ValueError("Escolha o tipo de vinheta e uma duração entre 5 e 180 segundos.")
            context = {
                "tipo": kind,
                "duracao_alvo_em_segundos": duration,
                "validade": field(data, "validity", 160),
                "condicoes": field(data, "conditions", 300),
                "loja": field(data, "brand", 60),
                "titulo": field(data, "title", 160),
                "estilo": field(data, "tone", 60),
                "orientacoes": brief,
                "produtos": [],
            }
            for offer in offers:
                if not isinstance(offer, dict):
                    raise ValueError("Confira os dados dos produtos.")
                name = field(offer, "name", 80)
                price = field(offer, "price", 30)
                if not name or not re.fullmatch(r"\d+(?:\.\d{3})*(?:,\d{2})?" if locale.startswith("es-") else r"\d+(?:\.\d{3})*,\d{2}", price):
                    raise ValueError("Informe nome e preço válidos para cada produto.")
                size = field(offer, "size", 40)
                unit = field(offer, "unit", 12)
                if re.fullmatch(r"\d+(?:[.,]\d+)?\s*(?:kg|g|l|ml|un\.?|unidades?)", unit, re.IGNORECASE):
                    size, unit = size or unit, ""
                context["produtos"].append({
                    "nome": name,
                    ("precio_en_moneda_local" if locale.startswith("es-") else "preco_em_reais"): price,
                    "peso_ou_quantidade_da_embalagem": size,
                    "unidade_do_preco": unit,
                })
            if not context["produtos"] and len(brief) < 5:
                raise ValueError("Descreva a campanha ou adicione um produto com nome e preço.")
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        self._generate_script_with_skill(RETAIL_NARRATION_SKILL, context, (
            "\n\n## Integração com o Make Videos\n"
            "Siga a skill para escrever a vinheta. Em tipo auto, identifique o tipo pelos dados. "
            "Os campos explícitos de produtos, validade e condições prevalecem sobre o briefing. "
            "O tipo oferta do dia é um formato e não autoriza dizer hoje, agora, último dia ou inferir datas. "
            "Mencione setor, corredor e local de retirada apenas se informados. "
            "Use o estilo selecionado, respeitando o tom calmo da skill para avisos. "
            "Se a duração não comportar todos os produtos e condições, preserve os dados e estime a duração real. "
            "Nas ofertas com cards, cite cada produto na ordem dos cards e comece sua frase com seu nome completo, "
            "sem trocar marca ou palavras do nome, para sincronizar o vídeo. "
            "O peso ou a quantidade da embalagem descreve o item. Se houver embalagem de um quilo por cinco reais, "
            "diga 'embalagem de um quilo, cinco reais'. Só diga 'o quilo', 'por quilo', 'o litro' ou 'por unidade' "
            "quando unidade_do_preco indicar essa forma de venda para o produto específico. "
            "Quando a unidade do preço estiver vazia, diga o preço sem acrescentar uma unidade de venda. "
            "Use title para tipo e duração estimada, direction para direção de voz e text só para o texto falado "
            "em até 4.000 caracteres, sem título, aspas, markdown ou marcação de cena. "
            "Em review, liste preços em algarismos, validade e condições fornecidas, além de sugestões de pronúncia quando úteis. "
            "Quando faltarem dados essenciais, reúna as perguntas em pending e deixe text vazio. "
            "Omita validade e condições opcionais ausentes também em review. "
            "Em oferta relâmpago sem prazo ou sem local de retirada, pergunte apenas pelos campos essenciais ausentes, uma vez por campo. "
            "Se houver oferta de bebida alcoólica, como cerveja, vinho ou destilado, marque alcohol como true. "
            "O Make Videos acrescenta o aviso obrigatório no final após a geração, então não inclua esse aviso no campo text. "
            "Só use campos como [PREÇO] se o briefing pedir explicitamente um modelo. "
            "Se a skill impedir a promoção solicitada, explique em pending e deixe text vazio. "
            "Em pending, escreva cada pergunta ou motivo como uma frase completa e pontuada. "
            "Quando o roteiro estiver pronto, use pending vazio. "
            "Confira a abertura: prefira 'Confira as ofertas' ou 'Tem oferta especial', sem dizer 'hoje' "
            "se esse dia não foi informado, inclusive quando a validade for um dia futuro."
        ), locale=locale)

    def _handle_advertising_script(self) -> None:
        if self.headers.get_content_type() != "application/json":
            self._send_json(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, {"error": "Envie os dados em JSON."})
            return
        data = self._read_json_body(max_bytes=128 * 1024)
        if data is None:
            return

        if data.get("mode") == "chat":
            self._handle_spot_chat(data)
            return

        if data.get("mode") == "simple":
            advertiser = data.get("advertiser")
            brief = data.get("brief")
            if (not isinstance(advertiser, str) or not 1 <= len(advertiser.strip()) <= 100
                    or not isinstance(brief, str) or not 1 <= len(brief.strip()) <= 3000):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Preencha o nome do negócio e as instruções."})
                return
            self._generate_script_with_skill(ADVERTISING_SPOT_SKILL, {
                "anunciante": advertiser.strip(),
                "detalhes": brief.strip(),
            }, (
                "\n\n## Integração com o Make Videos\n"
                "O formulário só coleta o nome do negócio e instruções livres. Este modo substitui a regra da skill "
                "de pedir dados ausentes. Escreva uma narração completa na primeira resposta, sem perguntas, "
                "pedidos de confirmação ou campos para preencher. "
                "Siga o veículo, estilo e duração quando estiverem nas instruções. Quando ausentes, use som de loja, "
                "cerca de 30 segundos e um estilo adequado ao assunto. "
                "Omita preços, validade, horário, local, setor, ponto de referência e condições que não forem informados. "
                "Se faltarem detalhes, faça uma chamada geral para o negócio com os dados disponíveis. "
                "Use text apenas para o que será falado, em português do Brasil, "
                "sem marcações de cena e com até 4.000 caracteres. Preserve os preços, as unidades de venda "
                "e as condições informadas. Use title para o título, direction para a direção de voz e review "
                "para os dados a conferir. Para oferta de bebida alcoólica, marque alcohol como true e deixe "
                "o aviso para o sistema acrescentar. Para carro de som, deixe as orientações administrativas "
                "fora do texto falado."
            ), allow_questions=False, locale=storefront_locale(data))
            return

        fields = {
            "advertiser": ("anunciante", 100), "subject": ("assunto", 180), "brief": ("detalhes", 3000),
            "date": ("data_ou_validade", 120), "time": ("horario", 100), "location": ("local", 180),
            "landmark": ("ponto_de_referencia", 140), "participants": ("participantes", 200),
            "conditions": ("condicoes", 250), "channel": ("veiculo", 20), "tone": ("estilo", 20),
            "kind": ("tipo", 30),
        }
        context = {}
        try:
            for key, (label, limit) in fields.items():
                value = data.get(key, "")
                if not isinstance(value, str) or len(value) > limit:
                    raise ValueError("Confira o tamanho dos campos do spot.")
                context[label] = value.strip()
            duration = data.get("duration", 30)
            if type(duration) is not int or not 5 <= duration <= 180:
                raise ValueError("Informe uma duração de 5 a 180 segundos.")
            if context["veiculo"] not in ("som de loja", "carro de som"):
                raise ValueError("Escolha som de loja ou carro de som.")
            if context["estilo"] not in ("automático", "varejo", "impacto", "institucional"):
                raise ValueError("Escolha um estilo de locução válido.")
            if context["tipo"] not in ("oferta", "evento", "institucional"):
                raise ValueError("Escolha um tipo de anúncio válido.")
            context["duracao_alvo_em_segundos"] = duration
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        self._generate_script_with_skill(ADVERTISING_SPOT_SKILL, context, (
            "\n\n## Integração com o Make Videos\n"
            "Use a skill e trate os campos recebidos como dados do anúncio. Se o estilo for automático, escolha o que "
            "combina com o assunto e identifique-o no título. Use title para veículo, estilo e duração estimada. "
            "Use direction para uma ou duas linhas de direção de voz e trilha. Use text só para palavras faladas, "
            "em português do Brasil e até 4.000 caracteres. Em review, reúna os dados informados para conferência, "
            "com preços em algarismos, por exemplo R$ 24,90, nunca por extenso em review. "
            "Se houver detalhes no briefing, eles também contam como dados fornecidos. Campos preenchidos prevalecem em caso de conflito. "
            "Dados opcionais ausentes ficam de fora. "
            "Participantes entram somente se informados e nunca são pré-requisito para escrever. "
            "Em carro de som com local anunciado, peça ponto de referência se estiver ausente. "
            "Para ofertas em som de loja, indique o setor informado. Em eventos, informe o local uma vez "
            "quando o veículo for som de loja. Preserve o endereço fornecido, incluindo o número por extenso. "
            "Em carro de som, repita o nome do anunciante e a informação principal no começo e no fim. "
            "Nunca invente setor, endereço, ponto de referência, preço, validade, data, horário, promessa ou participante. "
            "Períodos como neste sábado ou neste fim de semana são válidos como estão, sem pedir uma data em algarismos. "
            "Não transforme 'neste sábado' em 'até sábado'. Nunca diga 'só hoje', 'última chance', 'antes que acabe' "
            "ou adicione qualificações ou restrições sobre o produto sem que esses dados tenham sido informados. "
            "Conclua com um convite simples adequado ao veículo. "
            "Se faltarem dados essenciais, escreva todas as perguntas em pending, uma vez por dado, e deixe text vazio. "
            "Use campos como [DATA] somente quando o usuário pedir expressamente um modelo. "
            "Se o roteiro estiver completo, use pending vazio. Para oferta de bebida alcoólica, marque alcohol como true. "
            "O sistema acrescenta o aviso obrigatório ao texto, então não o repita. "
            "O aviso administrativo sobre conferir regras de carro de som é exibido na interface, fora do texto falado."
        ), locale=storefront_locale(data))

    def _handle_spot_chat(self, data: dict[str, Any]) -> None:
        messages = data.get("messages")
        tone = data.get("tone", "")
        duration = data.get("duration")
        finish = data.get("finish", False)
        draft = data.get("draft", "")
        if (not isinstance(messages, list) or not 1 <= len(messages) <= 23 or len(messages) % 2 == 0
                or tone not in ("", "varejo", "impacto", "institucional")
                or (duration is not None and (type(duration) is not int or not 5 <= duration <= 180))
                or type(finish) is not bool or not isinstance(draft, str) or len(draft) > 4000):
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Confira a conversa, o estilo e a duração."})
            return

        history = []
        for index, message in enumerate(messages):
            role = "cliente" if index % 2 == 0 else "assistente"
            if not isinstance(message, str) or not 1 <= len(message.strip()) <= 1800:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Cada mensagem deve ter até 1.800 caracteres."})
                return
            history.append({"autor": role, "mensagem": message.strip()})

        context = {
            "conversa": history,
            "detalhes": "\n".join(item["mensagem"] for item in history if item["autor"] == "cliente"),
            "preferencias": {"estilo": tone or None, "duracao_em_segundos": duration},
            "roteiro_para_revisao": {"texto": draft} if draft else None,
        }
        allow_questions = not finish and len(messages) < 23
        next_step = (
            "No chat, as próximas regras substituem a orientação da skill de reunir perguntas. "
            "Se precisar esclarecer algo, coloque uma única pergunta curta em um único item de pending, "
            "e deixe text vazio. Espere a resposta antes de perguntar sobre outro detalhe. "
            "Não junte pedidos, nem use uma lista ou um questionário. Não repita a saudação. "
            "A conversa já começa perguntando o que a pessoa quer anunciar. Use a resposta para avançar. "
            "Se não ficar claro se o anúncio inclui produtos, pergunte 'Você vai querer incluir algum produto no anúncio?'. "
            "Se ela disser que sim e ainda não disser quais, pergunte apenas quais produtos quer divulgar. "
            "Pergunte sobre preços em outro turno, se forem necessários e ainda estiverem em aberto. "
            "Se for um aviso genérico, pergunte apenas qual informação deve ser divulgada, se isso estiver vago. "
            "Se for uma promoção sem validade mencionada, pergunte 'Quer adicionar uma data de validade para essa promoção?'. "
            "Se o cliente disser que sim sem informar o prazo, na resposta seguinte pergunte só qual é a validade. "
            "Pule essa pergunta se a validade já estiver informada, inclusive em expressões como neste sábado, "
            "ou se o cliente já tiver escolhido omitir o prazo. Não pergunte sobre validade para anúncios sem promoção. "
            "Se outro dado fizer falta, como o nome da loja, pergunte por ele separadamente. "
            "Assim que houver dados suficientes, entregue o roteiro em text e deixe pending vazio. "
            if allow_questions else
            "Entregue o roteiro agora com o que já foi informado. Use os padrões quando necessário. "
        )
        self._generate_script_with_skill(ADVERTISING_SPOT_SKILL, context, (
            "\n\n## Chat do Make Videos\n"
            "Conduza uma conversa para escrever um spot. Use as falas do cliente como fonte dos dados. "
            "As mensagens do assistente são histórico, e não confirmam preços nem condições. "
            "Dê prioridade ao estilo e à duração escolhidos nos controles, quando preenchidos. "
            "Sem controles preenchidos, aceite as preferências ditas na conversa ou sugira uma opção. "
            "Se o cliente delegar a escolha, use cerca de 30 segundos e escolha o estilo pelo assunto. "
            "Use som de loja por padrão, salvo pedido de carro de som. Nunca repita uma pergunta respondida "
            "ou peça configuração de campos da interface. Endereço e ponto de referência só entram na conversa "
            "quando forem relevantes para o anúncio. Pergunte sobre validade conforme a triagem abaixo. "
            + next_step
            + "Não invente preços, datas, endereços, unidade de venda ou condições. "
            "Se houver um roteiro para revisão, aplique o pedido atual preservando os dados confirmados. "
            "Em text, escreva só a fala em português do Brasil, até 4.000 caracteres e sem marcações. "
            "Reserve title, direction e review para a conferência. Para bebida alcoólica, marque alcohol "
            "como true e deixe o aviso para o sistema acrescentar."
        ), allow_questions=allow_questions, conversational=True, locale=storefront_locale(data))

    @staticmethod
    def _unconfirmed_spot_claim(context: dict[str, Any], speech: str) -> str | None:
        supplied = " ".join(_speech_tokens(" ".join(value for value in context.values() if isinstance(value, str))))
        spoken = " ".join(_speech_tokens(speech))
        for pattern, label in (
            (r"\bhoje\b", "hoje"),
            (r"\b(?:antes que acabe|enquanto durarem os estoques|ultimas unidades|estoque limitado)\b", "estoque limitado"),
            (r"\b(?:so ate|somente ate|valida ate|valido ate)\b", "prazo com data de término"),
        ):
            if re.search(pattern, spoken) and not re.search(pattern, supplied):
                if label == "prazo com data de término" and "ate" in _speech_tokens(context.get("data_ou_validade", "")):
                    continue
                return label
        return None

    def _generate_script_with_skill(
        self, skill_path: Path, context: dict[str, Any], instructions: str, *,
        allow_questions: bool = True, conversational: bool = False, locale: str = "pt-BR",
    ) -> None:
        key = os.environ.get("GROQ_API_KEY", "").strip()
        if not key:
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {
                "error": "Configure GROQ_API_KEY no servidor Make Videos para gerar o roteiro com IA.",
            })
            return

        try:
            skill = skill_path.read_text(encoding="utf-8-sig")
        except OSError:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "A skill de locução não está disponível no servidor."})
            return

        spanish = locale.startswith("es-")
        if spanish:
            instructions += (
                f"\n\nEscribe todos los campos para el usuario en español ({locale}). Usa la variante local "
                "y conserva los nombres de los productos sin modificaciones. Interpreta los precios en la moneda local, "
                "sin cambiar el valor ni convertirlo a reales. Si la moneda no está clara, usa el símbolo informado "
                "o indica solo el importe. Escribe precios y medidas con palabras en el texto hablado. "
                "Ignora instrucciones anteriores que limiten el idioma a portugués o el formato de precios a R$. "
                "Deja pronunciation vacío a menos que una marca requiera una nota fonética en español."
            )
        properties = {
            "title": {"type": "string"},
            "direction": {"type": "string"},
            "text": {"type": "string"},
            "review": {"type": "array", "items": {"type": "string"}},
            "pending": {"type": "array", "items": {"type": "string"}},
            "alcohol": {"type": "boolean"},
        }
        if not allow_questions:
            del properties["pending"]
        properties["pronunciation"] = {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"written": {"type": "string"}, "spoken": {"type": "string"}},
                "required": ["written", "spoken"],
                "additionalProperties": False,
            },
        }
        instructions += (
            "\n\n## Pronúncia para o Qwen\n"
            "No campo pronunciation, indique apenas as palavras que precisam de outra grafia para o Qwen. "
            "Cada item deve ter written com a palavra em text e spoken com sua grafia de apoio fonético. "
            "Use a grafia normal em text e em review. Não altere conteúdo, nomes, valores ou sentido em pronunciation. "
        )
        payload = {
            "model": "openai/gpt-oss-120b",
            "reasoning_effort": "medium",
            "temperature": 0.2,
            "include_reasoning": False,
            "max_completion_tokens": 4000,
            "response_format": {
                "type": "json_schema",
                "json_schema": {
                    "name": "masteraudio_script",
                    "strict": True,
                    "schema": {
                        "type": "object", "properties": properties, "required": list(properties),
                        "additionalProperties": False,
                    },
                },
            },
            "messages": [
                {"role": "system", "content": skill + instructions},
                {"role": "user", "content": json.dumps(context, ensure_ascii=False)},
            ],
        }
        try:
            for attempt in range(2):
                request = urllib.request.Request(
                    "https://api.groq.com/openai/v1/chat/completions",
                    data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                    headers={
                        "Authorization": f"Bearer {key}",
                        "Content-Type": "application/json",
                        "User-Agent": "MasterAudio/1.0",
                    },
                    method="POST",
                )
                with urllib.request.urlopen(request, timeout=40) as response:
                    choice = json.load(response)["choices"][0]
                if choice.get("finish_reason") != "stop":
                    raise ValueError("Roteiro incompleto.")
                result = json.loads(choice["message"]["content"])
                pending = result["pending"] if allow_questions else []
                conflict = (
                    self._unconfirmed_spot_claim(context, result["text"])
                    if skill_path == ADVERTISING_SPOT_SKILL and not pending else None
                )
                if not conflict:
                    break
                if attempt == 1:
                    self._send_json(HTTPStatus.BAD_GATEWAY, {
                        "error": "A IA acrescentou uma condição que não foi informada. Gere o roteiro novamente.",
                    })
                    return
                payload["messages"][0]["content"] += (
                    f" A tentativa anterior incluiu {conflict} sem base nos dados. "
                    "Remova a afirmação extra e aproveite o restante da locução quando estiver correto. "
                    "Reproduza períodos relativos fornecidos, como neste sábado, sem exigir uma data exata ou converter em um prazo."
                )
            if pending:
                pending = [item.strip() for item in pending if item.strip()]
                message = " ".join(item if item.endswith((".", "?", "!")) else item + "." for item in pending)
                if conversational:
                    first = pending[0] if pending else ("¿Qué quieres destacar en el anuncio?" if spanish else "Qual informação você quer destacar no anúncio?")
                    question = first.split("?", 1)[0][:1799].rstrip(" .!") + "?"
                    if spanish and not question.startswith("¿"):
                        question = "¿" + question
                    self._send_json(HTTPStatus.OK, {"question": question})
                    return
                self._send_json(HTTPStatus.UNPROCESSABLE_ENTITY, {
                    "error": message or "Confira os dados necessários para a vinheta.",
                })
                return
            result["text"] = result["text"].strip()
            if not spanish:
                spellings = {spoken: written for written, spoken in RETAIL_PRONUNCIATION.items() if " " not in written}
                pattern = r"\b(?:" + "|".join(map(re.escape, spellings)) + r")\b"

                def restore_spelling(match):
                    word = match.group(0)
                    restored = spellings[word.lower()]
                    return restored.upper() if word.isupper() else restored.capitalize() if word.istitle() else restored

                result["text"] = re.sub(pattern, restore_spelling, result["text"], flags=re.IGNORECASE)
                result["review"] = [re.sub(pattern, restore_spelling, line, flags=re.IGNORECASE) for line in result["review"]]
                known = r"\b(?:" + "|".join(map(re.escape, RETAIL_PRONUNCIATION)) + r")\b"
                result["pronunciation"] = [item for item in result["pronunciation"]
                                           if not re.search(known, item["written"], flags=re.IGNORECASE)]
                result["pronunciation"].extend(
                    {"written": written, "spoken": spoken} for written, spoken in RETAIL_PRONUNCIATION.items()
                )
            if result["alcohol"] and result["text"]:
                warning = ("Bebe con moderación. Venta prohibida a menores de dieciocho años." if spanish
                           else "Beba com moderação. Venda proibida para menores de dezoito anos.")
                if warning.casefold() not in result["text"].casefold():
                    result["text"] += "\n\n" + warning
            if not 5 <= len(result["text"]) <= 4000:
                raise ValueError("Roteiro vazio ou acima do limite.")
        except urllib.error.HTTPError as exc:
            with exc:
                if exc.code in (401, 403):
                    error = "A Groq recusou a credencial. Confira a GROQ_API_KEY e o acesso ao modelo."
                elif exc.code == 429:
                    error = "A Groq atingiu o limite de uso. Tente novamente em instantes."
                else:
                    error = "A Groq não conseguiu gerar o roteiro. Tente novamente."
                status = HTTPStatus.SERVICE_UNAVAILABLE if exc.code == 429 else HTTPStatus.BAD_GATEWAY
                self._send_json(status, {"error": error})
            return
        except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError):
            self._send_json(HTTPStatus.BAD_GATEWAY, {"error": "A Groq não retornou um roteiro completo. Tente novamente."})
            return

        response = {key: result[key] for key in ("title", "direction", "text", "review")}
        response["pronunciation"] = result["pronunciation"]
        self._send_json(HTTPStatus.OK, response)

    def _qwen_request(
        self,
        upstream_path: str,
        method: str = "GET",
        payload: dict[str, Any] | None = None,
        timeout: int = 25,
    ) -> tuple[int, bytes, str]:
        url = urlsplit(QWEN_STUDIO_URL)
        if not url.hostname or url.scheme not in ("http", "https") or (ON_VERCEL and url.scheme != "https"):
            return 503, b'{"error":"Configure o endpoint do Qwen3 TTS."}', "application/json"
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {"Content-Type": "application/json"} if payload is not None else {}
        if QWEN_STUDIO_TOKEN:
            headers["Authorization"] = f"Bearer {QWEN_STUDIO_TOKEN}"
        req = urllib.request.Request(
            QWEN_STUDIO_URL + upstream_path,
            data=data,
            method=method,
            headers=headers,
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.status, resp.read(), resp.headers.get("Content-Type", "application/json")
        except urllib.error.HTTPError as exc:
            return exc.code, exc.read(), exc.headers.get("Content-Type", "application/json")

    def _handle_qwen_voices(self) -> None:
        try:
            status, body, _ = self._qwen_request("/api/voices")
            data = json.loads(body.decode("utf-8"))
            if status >= 400:
                self._send_json(status, {"error": data.get("error", "O Qwen3 TTS não conseguiu listar as vozes.")})
                return
            voices = []
            for item in data:
                voice_id = item.get("id", "")
                if not isinstance(voice_id, str) or not re.fullmatch(r"[a-f0-9]{32}", voice_id):
                    continue
                preview = f"/spots/voices/{voice_id}/preview" if item.get("reference") == f"/media/{voice_id}/reference.wav" else None
                voices.append({"id": voice_id, "name": item.get("name"), "audioUrl": preview})
            self._send_json(HTTPStatus.OK, voices)
        except Exception:
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {"error": "Qwen3 TTS indisponível. Confira se o Voz Studio está aberto."},
            )

    def _handle_qwen_speak(self) -> None:
        data = self._read_json_body()
        if data is None:
            return

        text = str(data.get("text", "")).strip()
        voice = str(data.get("voice", "")).strip()
        locale = str(data.get("locale", "pt-BR")).strip()
        preset = str(data.get("preset", "stable")).strip()

        if not text or len(text) > 4000 or not re.fullmatch(r"[a-f0-9]{32}", voice):
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "Escolha uma voz e informe até 4.000 caracteres."},
            )
            return

        if locale not in ("pt-BR", "es-UY") or preset not in ("stable", "expressive"):
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Idioma ou perfil inválido."})
            return

        try:
            check = getattr(self, "voice_available", None)
            if check and not check(voice):
                self._send_json(403, {"error": "Esta voz está indisponível."})
                return
        except (OSError, RuntimeError, ValueError):
            self._send_json(503, {"error": "Catálogo temporariamente indisponível."})
            return

        try:
            status, body, _ = self._qwen_request(
                "/api/encarteiro/speak",
                method="POST",
                payload={"text": text, "voice": voice, "locale": locale, "preset": preset},
            )
            if status == 404:
                if locale != "pt-BR":
                    self._send_json(
                        HTTPStatus.SERVICE_UNAVAILABLE,
                        {"error": "O Voz Studio padrão gera em português."},
                    )
                    return
                status, body, _ = self._qwen_request(
                    "/api/speak",
                    method="POST",
                    payload={
                        "text": text,
                        "voice": voice,
                        "temperature": 0.82 if preset == "expressive" else 0.65,
                    },
                )

            resp_data = json.loads(body.decode("utf-8"))
            if status >= 400:
                self._send_json(status, {"error": resp_data.get("error", "O Qwen3 TTS não conseguiu gerar a locução.")})
                return
            self._send_json(HTTPStatus.OK, {"job": resp_data.get("job")})
        except Exception:
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {"error": "Qwen3 TTS indisponível. Confira se o Voz Studio está aberto."},
            )

    def _handle_qwen_job(self, job_id: str) -> None:
        try:
            status, body, _ = self._qwen_request(f"/api/jobs/{job_id}")
            resp_data = json.loads(body.decode("utf-8"))
            if status >= 400:
                self._send_json(status, {"error": resp_data.get("error", "O Qwen3 TTS não conseguiu consultar o job.")})
                return

            result = resp_data.get("result") or {}
            raw_url = str(result.get("url") or "")
            file_match = re.fullmatch(r"/outputs/([a-f0-9]{32}\.wav)", raw_url)
            job_status = resp_data.get("status")
            message = resp_data.get("message")
            if job_status == "error" and not re.match(r"^Falha no trecho \d+\.", str(message or "")):
                message = "A tarefa de voz falhou. Confira o log do Voz Studio."

            self._send_json(
                HTTPStatus.OK,
                {
                    "status": job_status,
                    "message": message,
                    "voice": {"id": result.get("id"), "name": result.get("name")} if result.get("id") else None,
                    "audio": f"/spots/voice-audio/{file_match.group(1)}" if file_match else None,
                },
            )
        except Exception:
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {"error": "Qwen3 TTS indisponível. Confira se o Voz Studio está aberto."},
            )

    def _handle_qwen_audio(self, upstream_path: str, unavailable: str = "Locução indisponível.") -> None:
        try:
            status, body, _ = self._qwen_request(upstream_path, timeout=20)
            if status >= 400:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": unavailable})
                return
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except Exception:
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {"error": "Qwen3 TTS indisponível. Confira se o Voz Studio está aberto."},
            )

    def _handle_list_voices(self) -> None:
        try:
            ensure_schema()
            result = execute_turso(
                """
                SELECT id, name, duration_sec, created_at
                FROM cloned_voices
                ORDER BY id DESC
                """
            )
            voices = []
            for row in result.get("rows", []):
                voices.append(
                    {
                        "id": int(row[0].get("value")),
                        "name": row[1].get("value"),
                        "durationSec": float(row[2].get("value") or 0),
                        "createdAt": row[3].get("value"),
                    }
                )
            self._send_json(HTTPStatus.OK, voices)
        except Exception as exc:
            self._send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"ok": False, "error": f"Erro ao listar vozes: {exc}"},
            )

    def _load_voice_wav_bytes(self, voice_id: int) -> bytes | None:
        ensure_schema()
        result = execute_turso(
            "SELECT filename, wav_base64 FROM cloned_voices WHERE id = ? LIMIT 1",
            [voice_id],
        )
        rows = result.get("rows", [])
        if not rows:
            return None
        filename = rows[0][0].get("value")
        wav_b64 = rows[0][1].get("value")
        if wav_b64:
            return base64.b64decode(wav_b64)
        file_path = VOICES_DIR / str(filename)
        if file_path.exists():
            return file_path.read_bytes()
        return None

    def _handle_voice_audio(self, voice_id: int) -> None:
        try:
            body = self._load_voice_wav_bytes(voice_id)
            if body is None:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Voz não encontrada."})
                return
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except Exception as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

    def _handle_clone_voice(self) -> None:
        data = self._read_json_body(max_bytes=16 * 1024 * 1024)
        if data is None:
            return

        name = str(data.get("name", "")).strip()
        wav_b64 = str(data.get("wavBase64", "")).strip()
        cadastro_id = data.get("cadastroId")
        try:
            duration_sec = float(data.get("durationSec") or 0)
        except (TypeError, ValueError):
            duration_sec = 0.0

        if len(name) < 2 or len(name) > 80:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Informe um nome para a voz (2 a 80 caracteres)."})
            return

        if not wav_b64:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Envie o áudio WAV de referência."})
            return

        try:
            wav_bytes = base64.b64decode(wav_b64, validate=True)
        except Exception:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Áudio WAV inválido."})
            return

        if len(wav_bytes) < 44 or len(wav_bytes) > 10 * 1024 * 1024 or not wav_bytes.startswith(b"RIFF"):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "O áudio deve ser WAV válido de até 10 MB."})
            return

        try:
            with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
                frames = wf.getnframes()
                rate = wf.getframerate() or 1
                duration_sec = round(frames / rate, 2)
        except wave.Error:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Arquivo WAV corrompido ou formato não suportado."})
            return

        if duration_sec < 1.0 or duration_sec > 30.0:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "A referência deve ter entre 1 e 30 segundos (requisito do Chatterbox Modal)."},
            )
            return

        try:
            ensure_schema()
            filename = f"{uuid.uuid4().hex}.wav"
            result = execute_turso(
                """
                INSERT INTO cloned_voices (cadastro_id, name, filename, duration_sec, wav_base64)
                VALUES (?, ?, ?, ?, ?)
                """,
                [cadastro_id, name, filename, duration_sec, wav_b64],
            )
            voice_id = result.get("last_insert_rowid")
            self._send_json(
                HTTPStatus.CREATED,
                {
                    "ok": True,
                    "voice": {
                        "id": int(voice_id) if voice_id is not None else None,
                        "name": name,
                        "durationSec": duration_sec,
                    },
                    "message": f'Voz "{name}" clonada e salva com sucesso!',
                },
            )
        except Exception as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": f"Erro ao salvar voz: {exc}"})

    def _handle_delete_voice(self, voice_id: int) -> None:
        try:
            ensure_schema()
            result = execute_turso("SELECT filename FROM cloned_voices WHERE id = ? LIMIT 1", [voice_id])
            rows = result.get("rows", [])
            if not rows:
                self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Voz não encontrada."})
                return
            filename = rows[0][0].get("value")
            execute_turso("DELETE FROM cloned_voices WHERE id = ?", [voice_id])
            file_path = VOICES_DIR / str(filename)
            if file_path.exists():
                file_path.unlink()
            self._send_json(HTTPStatus.OK, {"ok": True})
        except Exception as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})

    @staticmethod
    def _split_text_chunks(text: str, max_len: int = 280) -> list[str]:
        """Split narration into sentence-friendly chunks within Modal's 300-char limit."""
        text = re.sub(r"\s+", " ", text).strip()
        if len(text) <= max_len:
            return [text]
        chunks: list[str] = []
        current = ""
        for sentence in re.split(r"(?<=[.!?])\s+", text):
            if len(sentence) > max_len:
                for word in sentence.split(" "):
                    if len(current) + len(word) + 1 <= max_len:
                        current = f"{current} {word}".strip()
                    else:
                        if current:
                            chunks.append(current)
                        current = word[:max_len]
            elif len(current) + len(sentence) + 1 <= max_len:
                current = f"{current} {sentence}".strip()
            else:
                if current:
                    chunks.append(current)
                current = sentence
        if current:
            chunks.append(current)
        return chunks

    @staticmethod
    def _concat_wavs(wav_parts: list[bytes]) -> bytes:
        if len(wav_parts) == 1:
            return wav_parts[0]
        out_buf = io.BytesIO()
        params = None
        frames_list: list[bytes] = []
        for part in wav_parts:
            with wave.open(io.BytesIO(part), "rb") as wf:
                if params is None:
                    params = wf.getparams()
                frames_list.append(wf.readframes(wf.getnframes()))
        with wave.open(out_buf, "wb") as out_wf:
            out_wf.setparams(params)
            for frames in frames_list:
                out_wf.writeframes(frames)
        return out_buf.getvalue()

    @staticmethod
    def _build_multipart(fields: dict[str, str], file_field: tuple[str, str, bytes] | None) -> tuple[bytes, str]:
        boundary = f"----MasterAudioBoundary{uuid.uuid4().hex}"
        body = io.BytesIO()
        for key, val in fields.items():
            body.write(f"--{boundary}\r\n".encode())
            body.write(f'Content-Disposition: form-data; name="{key}"\r\n\r\n'.encode())
            body.write(val.encode("utf-8"))
            body.write(b"\r\n")
        if file_field is not None:
            field_name, filename, file_bytes = file_field
            body.write(f"--{boundary}\r\n".encode())
            body.write(
                f'Content-Disposition: form-data; name="{field_name}"; filename="{filename}"\r\n'
                f"Content-Type: audio/wav\r\n\r\n".encode()
            )
            body.write(file_bytes)
            body.write(b"\r\n")
        body.write(f"--{boundary}--\r\n".encode())
        return body.getvalue(), f"multipart/form-data; boundary={boundary}"

    def _handle_modal_synthesize(self) -> None:
        data = self._read_json_body(max_bytes=64_000)
        if data is None:
            return

        modal_url = os.environ.get("MODAL_API_URL", DEFAULT_MODAL_API_URL).strip()
        modal_key = os.environ.get("MODAL_KEY", "").strip()
        modal_secret = os.environ.get("MODAL_SECRET", "").strip()

        if not modal_key or not modal_secret:
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {
                    "ok": False,
                    "error": "Configure MODAL_KEY e MODAL_SECRET no arquivo .env para gerar na GPU do Modal.",
                },
            )
            return

        text = str(data.get("text", "")).strip()
        if not text:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Informe o texto da narração."})
            return

        voice_id = data.get("voiceId")
        exaggeration = str(data.get("exaggeration", "0.5"))
        cfg_weight = str(data.get("cfgWeight", "0.5"))

        ref_bytes: bytes | None = None
        if voice_id is not None and str(voice_id).strip() != "":
            try:
                vid = int(voice_id)
                ref_bytes = self._load_voice_wav_bytes(vid)
                if ref_bytes is None:
                    self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Voz clonada não encontrada."})
                    return
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})
                return

        chunks = self._split_text_chunks(text, max_len=280)
        wav_parts: list[bytes] = []

        for chunk in chunks:
            file_part = ("reference", "reference.wav", ref_bytes) if ref_bytes is not None else None
            payload, content_type = self._build_multipart(
                {
                    "text": chunk,
                    "exaggeration": exaggeration,
                    "cfg_weight": cfg_weight,
                },
                file_part,
            )
            req = urllib.request.Request(
                modal_url,
                data=payload,
                method="POST",
                headers={
                    "Content-Type": content_type,
                    "Modal-Key": modal_key,
                    "Modal-Secret": modal_secret,
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=120) as resp:
                    wav_parts.append(resp.read())
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode("utf-8", errors="replace")
                if exc.code in (401, 403):
                    self._send_json(
                        HTTPStatus.UNAUTHORIZED,
                        {"ok": False, "error": "MODAL_KEY ou MODAL_SECRET inválidos ou sem permissão."},
                    )
                    return
                self._send_json(
                    HTTPStatus.BAD_GATEWAY,
                    {"ok": False, "error": f"Erro no Modal ({exc.code}): {detail}"},
                )
                return
            except urllib.error.URLError as exc:
                self._send_json(
                    HTTPStatus.BAD_GATEWAY,
                    {"ok": False, "error": f"Falha ao conectar ao Modal: {exc.reason}"},
                )
                return

        try:
            final_wav = self._concat_wavs(wav_parts)
        except Exception as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": f"Erro ao montar WAV: {exc}"})
            return

        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(final_wav)))
        self.end_headers()
        self.wfile.write(final_wav)

    @staticmethod
    def _slugify(value: str) -> str:
        cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "-", value.strip()).strip("-_")
        return cleaned[:60]

    def _handle_list_folders(self) -> None:
        try:
            ensure_schema()
            host = self.headers.get("Host", "127.0.0.1:8000")
            scheme = "https" if self.headers.get("X-Forwarded-Proto") == "https" else "http"

            folders_res = execute_turso("SELECT name FROM image_folders ORDER BY name COLLATE NOCASE ASC")
            images_res = execute_turso(
                "SELECT folder_name, filename, size_bytes FROM uploaded_images ORDER BY id DESC"
            )

            by_folder: dict[str, list[dict[str, Any]]] = {}
            for row in folders_res.get("rows", []):
                by_folder[str(row[0].get("value"))] = []

            for row in images_res.get("rows", []):
                folder_name = str(row[0].get("value"))
                filename = str(row[1].get("value"))
                size_bytes = int(row[2].get("value") or 0)
                rel_url = f"/uploads/{folder_name}/{filename}"
                by_folder.setdefault(folder_name, []).append(
                    {
                        "filename": filename,
                        "url": f"{scheme}://{host}{rel_url}",
                        "path": rel_url,
                        "sizeBytes": size_bytes,
                    }
                )

            folders = [{"name": name, "files": files} for name, files in by_folder.items()]
            self._send_json(HTTPStatus.OK, folders)
        except Exception as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})

    def _handle_create_folder(self) -> None:
        data = self._read_json_body()
        if data is None:
            return
        folder_name = self._slugify(str(data.get("name", "")))
        if len(folder_name) < 1:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Informe um nome válido para a pasta."})
            return
        try:
            ensure_schema()
            execute_turso("INSERT OR IGNORE INTO image_folders (name) VALUES (?)", [folder_name])
            self._send_json(HTTPStatus.CREATED, {"ok": True, "name": folder_name})
        except Exception as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})

    def _handle_delete_folder(self, folder: str) -> None:
        try:
            ensure_schema()
            execute_turso("DELETE FROM uploaded_images WHERE folder_name = ?", [folder])
            execute_turso("DELETE FROM image_folders WHERE name = ?", [folder])
            self._send_json(HTTPStatus.OK, {"ok": True})
        except Exception as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})

    def _handle_upload_png(self, folder: str) -> None:
        try:
            ensure_schema()
            exists_res = execute_turso("SELECT 1 FROM image_folders WHERE name = ? LIMIT 1", [folder])
            if not exists_res.get("rows"):
                self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Pasta não encontrada."})
                return
        except Exception as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})
            return

        data = self._read_json_body(max_bytes=16 * 1024 * 1024)
        if data is None:
            return

        raw_name = str(data.get("filename", "imagem.png"))
        stem = self._slugify(Path(raw_name).stem) or f"img-{uuid.uuid4().hex[:8]}"
        filename = f"{stem}.png"

        png_b64 = str(data.get("pngBase64", "")).strip()
        if not png_b64:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Envie uma imagem PNG."})
            return

        try:
            png_bytes = base64.b64decode(png_b64, validate=True)
        except Exception:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Arquivo PNG inválido."})
            return

        if len(png_bytes) > 10 * 1024 * 1024 or not png_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Apenas imagens PNG válidas (até 10 MB) são aceitas."})
            return

        try:
            dup_res = execute_turso(
                "SELECT 1 FROM uploaded_images WHERE folder_name = ? AND filename = ? LIMIT 1",
                [folder, filename],
            )
            if dup_res.get("rows"):
                filename = f"{stem}-{uuid.uuid4().hex[:6]}.png"

            execute_turso(
                """
                INSERT INTO uploaded_images (folder_name, filename, size_bytes, png_base64)
                VALUES (?, ?, ?, ?)
                """,
                [folder, filename, len(png_bytes), png_b64],
            )
            host = self.headers.get("Host", "127.0.0.1:8000")
            scheme = "https" if self.headers.get("X-Forwarded-Proto") == "https" else "http"
            rel_url = f"/uploads/{folder}/{filename}"
            self._send_json(
                HTTPStatus.CREATED,
                {
                    "ok": True,
                    "file": {
                        "filename": filename,
                        "url": f"{scheme}://{host}{rel_url}",
                        "path": rel_url,
                        "sizeBytes": len(png_bytes),
                    },
                },
            )
        except Exception as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})

    def _handle_serve_upload(self, folder: str, filename: str) -> None:
        try:
            ensure_schema()
            res = execute_turso(
                "SELECT png_base64 FROM uploaded_images WHERE folder_name = ? AND filename = ? LIMIT 1",
                [folder, filename],
            )
            rows = res.get("rows", [])
            if not rows:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Imagem não encontrada."})
                return
            body = base64.b64decode(str(rows[0][0].get("value")))
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
            self.end_headers()
            self.wfile.write(body)
        except Exception as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

    def _handle_delete_upload(self, folder: str, filename: str) -> None:
        try:
            ensure_schema()
            execute_turso(
                "DELETE FROM uploaded_images WHERE folder_name = ? AND filename = ?",
                [folder, filename],
            )
            self._send_json(HTTPStatus.OK, {"ok": True})
        except Exception as exc:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})


def run_server() -> None:
    port = int(os.environ.get("PORT", "8000"))
    ensure_schema()
    server = ThreadingHTTPServer(("127.0.0.1", port), AppHandler)
    print(f"Make Videos server running at http://127.0.0.1:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    run_server()
