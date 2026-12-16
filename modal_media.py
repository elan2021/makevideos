"""Modal deployment for the Make Videos media API and ReelForge renderer."""

import hashlib
import hmac
import os
import re
import time
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

import modal


APP_ROOT = Path(__file__).resolve().parent
REELFORGE = Path(os.environ.get("REELFORGE_DEPLOY_SOURCE", "D:/reelforge"))
MEDIA_ROOT = "/makevideos-data"
VIDEO_ROOT = "/makevideos-videos"
media = modal.Volume.from_name("makevideos-media", create_if_missing=True)
videos = modal.Volume.from_name("makevideos-videos", create_if_missing=True)
jobs = modal.Dict.from_name("makevideos-video-jobs", create_if_missing=True)
credentials = modal.Secret.from_name("makevideos-media")
invite_credentials = modal.Secret.from_name("makevideos-invites")

app = modal.App("makevideos-media")
image = (
    modal.Image.from_registry("node:22-bookworm", add_python="3.12")
    .apt_install("chromium", "ffmpeg", "fonts-liberation", "fonts-noto-core", "libsndfile1")
    .pip_install_from_requirements(str(APP_ROOT / "requirements.txt"))
    .pip_install("botasaurus>=4.0.97", "rembg[cpu]==2.0.89", "faster-whisper", "soundfile")
    .run_commands('python -c "from faster_whisper.utils import download_model; download_model(\'tiny\', cache_dir=\'/opt/whisper\')"')
    .env({
        "MASTERAUDIO_DATA_DIR": MEDIA_ROOT,
        "REELFORGE_ROOT": "/opt/reelforge",
        "VIDEO_OUTPUT_DIR": VIDEO_ROOT,
        "RENDER_TEMP_DIR": "/tmp/makevideos",
        "REMOTION_BROWSER_EXECUTABLE": "/usr/bin/chromium",
        "REELFORGE_WHISPER_CACHE": "/opt/whisper",
    })
    .add_local_file(REELFORGE / "remotion/package.json", "/opt/reelforge/remotion/package.json", copy=True)
    .add_local_file(REELFORGE / "remotion/package-lock.json", "/opt/reelforge/remotion/package-lock.json", copy=True)
    .workdir("/opt/reelforge/remotion")
    .run_commands("npm ci")
    .env({
        "MASTERAUDIO_IMAGE_BROWSER": "/usr/bin/chromium",
        "U2NET_HOME": "/opt/cutout-model",
        "NUMBA_CACHE_DIR": "/opt/numba-cache",
        "NUMBA_CPU_NAME": "generic",
    })
    .run_commands(
        'python -c "from onnxruntime import SessionOptions; from rembg import new_session; '
        "options=SessionOptions(); options.intra_op_num_threads=4; options.inter_op_num_threads=1; "
        "new_session('birefnet-general-lite', sess_opts=options, providers=['CPUExecutionProvider'])\""
    )
    .add_local_dir(REELFORGE / "remotion/src", "/opt/reelforge/remotion/src", copy=True)
    .add_local_file(REELFORGE / "remotion/build-theme-editor.mjs", "/opt/reelforge/remotion/build-theme-editor.mjs", copy=True)
    .add_local_file(REELFORGE / "remotion/tsconfig.json", "/opt/reelforge/remotion/tsconfig.json", copy=True)
    .run_commands("node build-theme-editor.mjs > /opt/reelforge/remotion/theme-live.js")
    .add_local_file(REELFORGE / "remotion/remotion.config.ts", "/opt/reelforge/remotion/remotion.config.ts")
    .add_local_file(REELFORGE / "examples/example-retail/acougue/carne-bovina.png",
                    "/opt/reelforge/examples/example-retail/acougue/carne-bovina.png")
    .add_local_file(REELFORGE / "scripts/voice.py", "/opt/reelforge/scripts/voice.py")
    .add_local_file(REELFORGE / "scripts/qwen_voice.py", "/opt/reelforge/scripts/qwen_voice.py")
    .add_local_python_source("server", "video_delivery", "credits", "video_invites", "login_otp", "theme_packages", "l1_layers", "theme_palette", "theme_preview",
                             "flyer_packages", "soundtracks", "product_cutout", "product_image_search", "preview_delivery")
)

ALLOWED_ROUTES = re.compile(
    r"/(?:theme-live\.js|api/(?:themes|theme-categories|flyer-themes|soundtracks|video|products|voices)(?:/.*)?)"
)


@app.function(image=image, volumes={VIDEO_ROOT: videos}, cpu=4, memory=8192, timeout=2400)
def render_video(job_id, spec, template, video_format, invited=False):
    import server

    server.VIDEO_JOBS = jobs
    server.AppHandler._run_reelforge_job(job_id, spec, template, video_format, videos.commit)
    if invited:
        try:
            deliver_video.remote(job_id)
        except Exception:
            server.AppHandler._update_video_job(job_id, delivery="failed")


@app.function(image=image, volumes={VIDEO_ROOT: videos}, secrets=[invite_credentials], timeout=360)
def deliver_video(job_id):
    import video_delivery
    videos.reload()
    video_delivery.deliver(job_id, jobs)


@app.function(image=image, volumes={MEDIA_ROOT: media, VIDEO_ROOT: videos}, secrets=[credentials, invite_credentials],
              cpu=4, memory=4096, max_containers=1)
@modal.web_server(8000, startup_timeout=60)
def media_api():
    from threading import Lock

    import server
    from preview_delivery import resolve_preview_path

    secret = os.environ["MASTERAUDIO_WORKER_TOKEN"]
    if len(secret) < 32 or not secret.isascii():
        raise RuntimeError("MASTERAUDIO_WORKER_TOKEN precisa ter pelo menos 32 caracteres ASCII.")
    server.VIDEO_JOBS = jobs
    catalog_lock = Lock()
    video_lock = Lock()

    def signature(job_id, expiry):
        return hmac.new(secret.encode(), f"download:{job_id}:{expiry}".encode(), hashlib.sha256).hexdigest()

    class MediaHandler(server.AppHandler):
        def parse_request(self):
            if not super().parse_request():
                return False
            path = urlsplit(self.path).path
            if self.command == "GET" and path.startswith("/preview-resource/"):
                resource = resolve_preview_path(secret, self.path)
                if resource:
                    self.path = resource
                    self._serving_preview = True
                    return True
                self._send_json(403, {"error": "Link da prévia inválido ou expirado."})
                return False
            if self.command == "GET" and re.fullmatch(r"/download/[a-f0-9]{32}/\d{1,12}/[a-f0-9]{64}", path):
                _, _, job_id, expiry, signed = path.split("/")
                if int(expiry) >= time.time() and hmac.compare_digest(signed, signature(job_id, expiry)):
                    with video_lock:
                        videos.reload()
                        self._handle_video_download(job_id)
                    return False
            header = self.headers.get("Authorization", "")
            if not hmac.compare_digest(header.encode(), f"Bearer {secret}".encode()):
                self._send_json(401, {"error": "Acesso ao serviço de mídia negado."})
                return False
            self.invited_job = None
            if path == "/api/video/generate" and self.headers.get("X-Invite-Job"):
                import login_otp
                import credits
                job = self.headers["X-Invite-Job"]
                if not login_otp.delivery_config() or not all(os.getenv(k) for k in ("TURSO_AUTH_TOKEN", "TURSO_DATABASE_URL")):
                    self._send_json(422, {"error": "Configure o envio pelo WhatsApp no serviço de mídia."})
                    return False
                record = credits.lookup("video", job)
                if not record or not record[1].startswith("invite:") or record[2] != "reserved":
                    self._send_json(409, {"error": "Reserva inválida."})
                    return False
                self.invited_job = job
            if path == "/health" and self.command == "GET":
                self._send_json(200, {"ok": True})
                return False
            if not ALLOWED_ROUTES.fullmatch(path):
                self._send_json(404, {"error": "Rota de mídia não encontrada."})
                return False
            return True

        def _launch_video_job(self, job_id, spec, template, video_format):
            if self.invited_job:
                self._update_video_job(job_id, delivery="pending")
            try:
                render_video.spawn(job_id, spec, template, video_format, bool(self.invited_job))
            except Exception:
                self.invite_rejected = bool(self.invited_job)
                raise

        def do_GET(self):
            if match := re.fullmatch(r"/api/video/download/([a-f0-9]{32})", urlsplit(self.path).path):
                job_id = match.group(1)
                if jobs.get(job_id, {}).get("status") != "done":
                    self._send_json(404, {"error": "Vídeo ainda não está disponível."})
                    return
                expiry = int(time.time()) + 900
                self.send_response(303)
                self.send_header("Location", f"/download/{job_id}/{expiry}/{signature(job_id, expiry)}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            super().do_GET()

        def end_headers(self):
            if getattr(self, "invite_rejected", False):
                self.send_header("X-Invite-Rejected", "1")
            if getattr(self, "_serving_preview", False):
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Referrer-Policy", "no-referrer")
            if getattr(self, "_committing_catalog", False):
                media.commit()
                self._committing_catalog = False
            super().end_headers()

        def _mutate_catalog(self, action):
            path = urlsplit(self.path).path
            if re.match(r"/api/(?:themes|theme-categories|flyer-themes|soundtracks)(?:/|$)", path):
                with catalog_lock:
                    self._committing_catalog = True
                    action()
            else:
                action()

        def do_POST(self):
            self._mutate_catalog(super().do_POST)

        def do_PUT(self):
            self._mutate_catalog(super().do_PUT)

        def do_DELETE(self):
            self._mutate_catalog(super().do_DELETE)

    httpd = ThreadingHTTPServer(("0.0.0.0", 8000), MediaHandler)
    Thread(target=httpd.serve_forever, daemon=True).start()
