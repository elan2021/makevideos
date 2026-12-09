import base64
import hmac
import os
import re
import sys
import urllib.error
import urllib.request
from http import HTTPStatus
from pathlib import Path
from urllib.parse import parse_qsl, quote, urlencode, urlsplit

ROOT = str(Path(__file__).resolve().parent.parent)
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from server import AppHandler


WORKER_ROUTES = re.compile(
    r"/(?:theme-live\.js|api/(?:themes|theme-categories|flyer-themes|soundtracks|video|products|voices)(?:/.*)?)"
)
MAX_PROXY_BODY = 4_500_000
ROUTE_PARAM = "__make_videos_path"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


worker_opener = urllib.request.build_opener(NoRedirect)


class handler(AppHandler):
    """Vercel Python serverless entrypoint."""

    def parse_request(self):
        if not super().parse_request():
            return False
        password = os.environ.get("MASTERAUDIO_PREVIEW_PASSWORD", "")
        if not password:
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "Prévia privada ainda não configurada."})
            return False
        scheme, _, supplied = self.headers.get("Authorization", "").partition(" ")
        expected = base64.b64encode(f"masteraudio:{password}".encode())
        if scheme.lower() != "basic" or not hmac.compare_digest(supplied.encode(), expected):
            self.send_response(HTTPStatus.UNAUTHORIZED)
            self.send_header("WWW-Authenticate", 'Basic realm="Make Videos", charset="UTF-8"')
            self.send_header("Content-Length", "0")
            self.end_headers()
            return False
        self.restore_routed_path()
        if WORKER_ROUTES.fullmatch(urlsplit(self.path).path):
            self.proxy_worker()
            return False
        return True

    def restore_routed_path(self):
        url = urlsplit(self.path)
        query = parse_qsl(url.query, keep_blank_values=True)
        captured = [value for key, value in query if key == ROUTE_PARAM]
        path = url.path
        if path in ("/api/index", "/api/index.py"):
            path = quote("/" + (captured[-1] if captured else "").lstrip("/"), safe="/")
        if captured or path != url.path:
            remaining = urlencode([(key, value) for key, value in query if key != ROUTE_PARAM])
            self.path = path + ("?" + remaining if remaining else "")

    def end_headers(self):
        self.send_header("Cache-Control", "private, no-store")
        super().end_headers()

    def proxy_worker(self):
        url = os.environ.get("MASTERAUDIO_WORKER_URL", "").strip().rstrip("/")
        token = os.environ.get("MASTERAUDIO_WORKER_TOKEN", "").strip()
        endpoint = urlsplit(url)
        if endpoint.scheme != "https" or not endpoint.hostname or not token:
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "O serviço de mídia do Make Videos ainda não está conectado."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Tamanho de requisição inválido."})
            return
        if not 0 <= length <= MAX_PROXY_BODY:
            self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "Arquivo grande demais para envio pela API."})
            return

        headers = {"Authorization": f"Bearer {token}"}
        for name in ("Content-Type", "Range", "If-None-Match", "If-Modified-Since"):
            if self.headers.get(name):
                headers[name] = self.headers[name]
        request = urllib.request.Request(
            url + self.path, data=self.rfile.read(length) if length else None, headers=headers, method=self.command,
        )
        try:
            try:
                response = worker_opener.open(request, timeout=50)
            except urllib.error.HTTPError as exc:
                response = exc
            with response:
                body = response.read(MAX_PROXY_BODY + 1)
                if len(body) > MAX_PROXY_BODY:
                    self._send_json(HTTPStatus.BAD_GATEWAY, {"error": "O serviço de mídia precisa fornecer um link direto para este arquivo."})
                    return
                self.send_response(response.code)
                for name in ("Content-Type", "Content-Disposition", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified", "Location"):
                    if response.headers.get(name):
                        self.send_header(name, response.headers[name])
                self.send_header("Content-Length", response.headers.get("Content-Length", "0") if self.command == "HEAD" else str(len(body)))
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(body)
        except (OSError, ValueError):
            self._send_json(HTTPStatus.BAD_GATEWAY, {"error": "O serviço de mídia não respondeu."})
