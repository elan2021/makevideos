import hmac
import os
import re
import secrets
import sys
import time
import urllib.error
import urllib.request
from http import HTTPStatus
from http.cookies import CookieError, SimpleCookie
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
SESSION_NAME = "__Host-makevideos-session"
SESSION_LIFETIME = 8 * 60 * 60
LOGIN_ASSETS = {"/styles.css", "/make-videos-logo.png", "/login-hosted.js"}
HOSTED_USER = {"ownerName": "Make Videos", "establishmentName": "Make Videos"}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


worker_opener = urllib.request.build_opener(NoRedirect)


class handler(AppHandler):
    """Vercel Python serverless entrypoint."""

    def parse_request(self):
        if not super().parse_request():
            return False
        self.restore_routed_path()
        route = urlsplit(self.path).path
        password = os.environ.get("MASTERAUDIO_PREVIEW_PASSWORD", "")
        if self.command in {"GET", "HEAD"} and route in LOGIN_ASSETS:
            return True
        if self.command in {"GET", "HEAD"} and route in {"/", "/login", "/login.html"}:
            self.path = "/login-hosted.html"
            return True
        if self.command == "POST" and route == "/api/auth/sign-in":
            self.sign_in(password)
            return False
        if self.command == "GET" and route == "/logout":
            self.send_response(HTTPStatus.SEE_OTHER)
            self.send_header("Set-Cookie", self.session_header("", 0))
            self.send_header("Location", "/login?sair=1")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return False
        if not self.has_session(password):
            if self.command in {"GET", "HEAD"} and not route.startswith(("/api/", "/spots/")):
                self.send_response(HTTPStatus.SEE_OTHER)
                self.send_header("Location", "/login")
                self.send_header("Content-Length", "0")
                self.end_headers()
            else:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Entre no Make Videos para continuar."})
            return False
        if self.command == "GET" and route == "/api/auth/session":
            self._send_json(HTTPStatus.OK, {"user": HOSTED_USER})
            return False
        if route in {"/api/auth/request-otp", "/api/auth/verify-otp"}:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Use a tela de login do Make Videos."})
            return False
        if WORKER_ROUTES.fullmatch(route):
            self.proxy_worker()
            return False
        return True

    @staticmethod
    def session_header(value, max_age):
        return f"{SESSION_NAME}={value}; Path=/; Max-Age={max_age}; HttpOnly; Secure; SameSite=Lax"

    @staticmethod
    def session_signature(password, value):
        return hmac.new(password.encode(), value.encode(), "sha256").hexdigest()

    def has_session(self, password):
        if not password:
            return False
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", "")).get(SESSION_NAME)
            token, separator, signature = (cookie.value if cookie else "").rpartition(".")
            expires, _, nonce = token.partition(".")
            return bool(separator and nonce and int(expires) > time.time()
                        and hmac.compare_digest(signature.encode(), self.session_signature(password, token).encode()))
        except (CookieError, ValueError):
            return False

    def sign_in(self, password):
        if not password:
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "O acesso ainda não está configurado."})
            return
        data = self._read_json_body(max_bytes=2048)
        if data is None:
            return
        supplied = data.get("password")
        if not isinstance(supplied, str) or not hmac.compare_digest(supplied.encode(), password.encode()):
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Senha incorreta."})
            return
        token = f"{int(time.time()) + SESSION_LIFETIME}.{secrets.token_hex(16)}"
        cookie = self.session_header(token + "." + self.session_signature(password, token), SESSION_LIFETIME)
        self.send_response(HTTPStatus.NO_CONTENT)
        self.send_header("Set-Cookie", cookie)
        self.end_headers()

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
