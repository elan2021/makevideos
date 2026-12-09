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
import login_otp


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
        otp_config = login_otp.delivery_config()
        if self.command in {"GET", "HEAD"} and route in LOGIN_ASSETS:
            return True
        if self.command in {"GET", "HEAD"} and route in {"/", "/login", "/login.html"}:
            self.path = "/login-hosted.html"
            return True
        if self.command == "GET" and route == "/api/auth/method":
            self._send_json(HTTPStatus.OK, {"method": "whatsapp" if otp_config else "password"})
            return False
        if self.command == "POST" and route in {"/api/auth/request-otp", "/api/auth/verify-otp"}:
            self.handle_login_otp(route, password, otp_config)
            return False
        if self.command == "POST" and route == "/api/auth/sign-in":
            if otp_config:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Entre usando o código do WhatsApp."})
            else:
                self.sign_in(password)
            return False
        if self.command == "GET" and route == "/logout":
            self.send_response(HTTPStatus.SEE_OTHER)
            self.send_header("Set-Cookie", self.session_header("", 0))
            self.send_header("Location", "/login?sair=1")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return False
        identity = self.session_identity(password)
        if not identity:
            if self.command in {"GET", "HEAD"} and not route.startswith(("/api/", "/spots/")):
                self.send_response(HTTPStatus.SEE_OTHER)
                self.send_header("Location", "/login")
                self.send_header("Content-Length", "0")
                self.end_headers()
            else:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Entre no Make Videos para continuar."})
            return False
        if self.command == "GET" and route == "/api/auth/session":
            try:
                user = HOSTED_USER if identity == "preview" else login_otp.account_for_session(int(identity))
            except (OSError, RuntimeError):
                self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "Não foi possível consultar a conta."})
                return False
            if user:
                self._send_json(HTTPStatus.OK, {"user": user})
            else:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Conta indisponível."})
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

    def session_identity(self, password):
        if not password:
            return None
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", "")).get(SESSION_NAME)
            token, separator, signature = (cookie.value if cookie else "").rpartition(".")
            fields = token.split(".")
            if not separator or len(fields) not in (2, 3) or not fields[-1] or int(fields[0]) <= time.time():
                return None
            if not hmac.compare_digest(signature.encode(), self.session_signature(password, token).encode()):
                return None
            identity = fields[1] if len(fields) == 3 else "preview"
            return identity if identity == "preview" or identity.isdecimal() else None
        except (CookieError, ValueError):
            return None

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
        self.set_session(password, "preview")

    def set_session(self, password, identity):
        token = f"{int(time.time()) + SESSION_LIFETIME}.{identity}.{secrets.token_hex(16)}"
        cookie = self.session_header(token + "." + self.session_signature(password, token), SESSION_LIFETIME)
        self.send_response(HTTPStatus.NO_CONTENT)
        self.send_header("Set-Cookie", cookie)
        self.end_headers()

    def handle_login_otp(self, route, password, config):
        if not password or not config:
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "O login por WhatsApp ainda não foi ativado."})
            return
        data = self._read_json_body(max_bytes=2048)
        if data is None:
            return
        phone = login_otp.normalize_phone(data.get("whatsapp"))
        if not phone:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Informe um WhatsApp com DDD."})
            return
        try:
            if route == "/api/auth/request-otp":
                account_id = login_otp.account_for_phone(phone)
                if account_id is not None:
                    code = login_otp.reserve_code(password, phone, account_id)
                    if code:
                        login_otp.deliver(config, phone, code)
                self._send_json(HTTPStatus.ACCEPTED, {"ok": True})
                return
            code = data.get("code")
            if not isinstance(code, str) or not re.fullmatch(r"[0-9]{6}", code):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Informe o código de seis dígitos."})
                return
            account_id = login_otp.verify_code(password, phone, code)
            if account_id:
                self.set_session(password, account_id)
                return
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Código inválido ou expirado. Confira ou solicite outro."})
        except (OSError, RuntimeError, ValueError):
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "Não foi possível concluir o login pelo WhatsApp. Tente novamente em instantes."})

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
                    value = response.headers.get(name)
                    if name == "Location" and value and re.fullmatch(r"/download/[a-f0-9]{32}/\d{1,12}/[a-f0-9]{64}", value):
                        value = url + value
                    if value:
                        self.send_header(name, value)
                self.send_header("Content-Length", response.headers.get("Content-Length", "0") if self.command == "HEAD" else str(len(body)))
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(body)
        except (OSError, ValueError):
            self._send_json(HTTPStatus.BAD_GATEWAY, {"error": "O serviço de mídia não respondeu."})
