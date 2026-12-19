import hmac
import json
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
import credits
import hosted_admin
from public_copy import clean_payload
import admin_access
import login_otp
import video_invites as invites
from preview_delivery import signed_preview_path


WORKER_ROUTES = re.compile(
    r"/(?:theme-live\.js|api/(?:themes|theme-categories|flyer-themes|soundtracks|video|products|voices)(?:/.*)?)"
)
SPANISH_COUNTRIES = {
    "AR": "ARS", "BO": "BOB", "CL": "CLP", "CO": "COP", "CR": "CRC", "CU": "CUP",
    "DO": "DOP", "EC": "USD", "ES": "EUR", "GQ": "XAF", "GT": "GTQ", "HN": "HNL",
    "MX": "MXN", "NI": "NIO", "PA": "USD", "PE": "PEN", "PR": "USD", "PY": "PYG",
    "SV": "USD", "UY": "UYU", "VE": "VES",
}


def storefront_market(country):
    currency = SPANISH_COUNTRIES.get(country)
    return {"locale": "es-" + country, "currency": currency} if currency else {
        "locale": "pt-BR", "currency": "BRL"}


MAX_PROXY_BODY = 4_500_000
ROUTE_PARAM = "__make_videos_path"
SESSION_NAME = "__Host-makevideos-session"
SESSION_LIFETIME = 8 * 60 * 60
LOGIN_ASSETS = {"/styles.css", "/make-videos-logo.png", "/login-hosted.js"}
PUBLIC_VOICE_PAGE = {
    "/storefront-locale.js",
    "/video-por-voz", "/video-por-voz/", "/video-por-voz.html",
    "/video-por-voz.css", "/video-por-voz-bg.png", "/video-por-voz.js",
    "/artwork-bounds.js", "/studio-layout-editor.js", "/studio-preview.js", "/credits.js",
    "/spot-audio.js", "/product-list.js", "/video-upload.js",
}
HOSTED_USER = {"ownerName": "Make Videos", "establishmentName": "Make Videos"}
REQUEST_ID = re.compile(r"[a-f0-9]{32}")
GENERATION_STATUS = re.compile(r"/(?:api/video/status/|spots/voice/)([a-f0-9]{32})")
GENERATION_DOWNLOAD = re.compile(r"/(?:api/video/download/|spots/voice-audio/)([a-f0-9]{32})(?:\.wav)?")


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
        self.credit_status = self.credit_reservation = None
        self.invite_voice = self.invite_job = self.invite_cookie = None
        self.invite_account = self.invite_status_job = None
        self.admin_session = admin_access.authenticated(self.headers, admin_access.credentials(), True)
        if self.command in {"GET", "HEAD"} and route == "/tutorial-video.mp4":
            config = login_otp.delivery_config()
            if not config:
                self._send_json(503, {"error": "Vídeo explicativo indisponível."})
                return False
            url, _ = config
            self.send_response(302)
            self.send_header("Location", f"{url.scheme}://{url.netloc}{url.path.rstrip('/')}/tutorial/video-por-voz.mp4")
            self.send_header("Cache-Control", "public, max-age=300")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return False
        handled = hosted_admin.dispatch(self, route)
        if handled is not None:
            return handled
        if self.command in ("GET", "HEAD") and route == "/storefront-geo.js":
            market = storefront_market(self.headers.get("X-Vercel-IP-Country", "").upper())
            body = ("window.makeVideosMarket = " + json.dumps(market) + ";").encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/javascript; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.command == "GET":
                self.wfile.write(body)
            return False
        if route == "/api/integrations/video-gifts":
            self.integration_gift()
            return False
        if self.command == "GET" and route in ("/convite", "/convite/"):
            self.path = "/video-por-voz.html"
            return True
        token = self.headers.get("X-Video-Invite")
        download = re.fullmatch(r"/api/video/download/[a-f0-9]{32}", route)
        asset = invites.ASSET.fullmatch(route) and not self.session_identity(
            os.environ.get("MASTERAUDIO_PREVIEW_PASSWORD", ""))
        if token is None and self.command in {"GET", "HEAD"} and (download or asset):
            try:
                name = "mv-" + route.split("/")[-1] if route.startswith("/api/video/") else "mv-assets"
                cookie = SimpleCookie(self.headers.get("Cookie", "")).get(name)
                if cookie:
                    token = cookie.value
            except CookieError:
                pass
        if token is not None:
            try:
                return self.invite_access(route, token)
            except (OSError, RuntimeError, ValueError):
                self._send_json(503, {"error": "Não foi possível consultar o convite. Tente novamente."})
                return False
        password = os.environ.get("MASTERAUDIO_PREVIEW_PASSWORD", "")
        otp_config = login_otp.delivery_config()
        if self.command in {"GET", "HEAD"} and route in (LOGIN_ASSETS | PUBLIC_VOICE_PAGE):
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
            self.send_header("Set-Cookie", admin_access.cookie_header("", True, 0))
            self.send_header("Location", "/login?sair=1")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return False
        identity = "admin" if self.admin_session else self.session_identity(password)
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
                user = HOSTED_USER if identity in ("preview", "admin") else login_otp.account_for_session(int(identity))
            except (OSError, RuntimeError):
                self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "Não foi possível consultar a conta."})
                return False
            if user:
                self._send_json(HTTPStatus.OK, {"user": user})
            else:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Conta indisponível."})
            return False
        if not self.handle_credits(route, identity):
            return False
        if WORKER_ROUTES.fullmatch(route):
            self.proxy_worker(identity)
            return False
        return True

    def integration_gift(self):
        if self.command != "POST":
            self._send_json(405, {"error": "Use POST."})
            return
        secret = os.environ.get("MAKEVIDEOS_GIFT_API_KEY", "").strip()
        header = self.headers.get("Authorization", "")
        if not secret or not hmac.compare_digest(header.encode(), ("Bearer " + secret).encode()):
            self._send_json(401, {"error": "Credencial inválida."})
            return
        data = self._read_json_body(max_bytes=2048)
        if data is None:
            return
        phone = login_otp.normalize_phone(data.get("whatsapp")) if isinstance(data, dict) else None
        reference = data.get("reference") if isinstance(data, dict) else None
        if not phone or not isinstance(reference, str) or not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,160}", reference):
            self._send_json(400, {"error": "Informe o WhatsApp com DDD e a referência da fila."})
            return
        try:
            token = hmac.digest(os.environ["MASTERAUDIO_PREVIEW_PASSWORD"].encode(),
                                f"video-gift-v1:{phone}:{reference}".encode(), "sha256").hex()
            invites.ensure()
            credits.rows("INSERT INTO video_invites(digest,account_id,phone,created_at) VALUES(?,?,?,?) "
                         "ON CONFLICT(digest) DO NOTHING", [invites.key(token), invites.GIFT_ACCOUNT, phone, int(time.time())])
            self._send_json(200, {"url": "https://makevideos.shop/convite#" + token})
        except (KeyError, OSError, RuntimeError):
            self._send_json(503, {"error": "Brinde indisponível. Tente novamente."})

    def invite_access(self, route, token):
        entry = invites.find(token)
        if not entry:
            self._send_json(403, {"error": "Convite inválido."})
            return False
        digest, account, phone, state, job = entry
        used = state in ("reserved", "charged")
        read = self.command in ("GET", "HEAD")
        if read and route == "/api/credits":
            self.invite_cookie = ("mv-assets", token)
            self._send_json(200, {"enabled": True, "balance": int(not used and (account == invites.GIFT_ACCOUNT or credits.balance(account) > 0)),
                                  "phoneEnd": phone[-4:], "jobId": job if used else None})
            return False
        if read and used and route == f"/api/video/status/{job}":
            self.invite_cookie = ("mv-" + job, token)
            if state == "reserved":
                self.invite_status_job = job
        elif read and state == "charged" and route == f"/api/video/download/{job}":
            pass
        elif used:
            self._send_json(409, {"error": "Este convite já foi utilizado. Reabra o link para acompanhar o vídeo."})
            return False
        elif read and invites.can_read(digest, route):
            if invites.VOICE.fullmatch(route):
                self.invite_voice = digest
        elif self.command == "POST" and invites.WRITE.fullmatch(route):
            if route == "/spots/voice":
                self.invite_voice = digest
            elif route == "/api/video/generate":
                self.invite_account = account
        else:
            self._send_json(403, {"error": "Ação indisponível neste convite."})
            return False
        if WORKER_ROUTES.fullmatch(route):
            self.proxy_worker(digest)
            return False
        return True

    def handle_credits(self, route, identity):
        self.credit_reservation = None
        self.credit_status = None
        active = credits.enabled()
        account = int(identity) if identity.isdecimal() else None
        admin = getattr(self, "admin_session", False) or account in (credits.administrators() | credits.invite_administrators())
        try:
            separate = bool(account and route in {"/api/credits", "/api/video/generate", "/spots/spot", "/spots/complete"} and credits.has_client_plan(account))
            active = active or separate
            if route == "/api/credits" and self.command == "GET":
                individual = credits.balances(account) if separate else None
                self._send_json(200, {"enabled": active, "balance": sum(individual.values()) if individual else credits.balance(account) if active and account else 0,
                                      "balances": individual, "admin": admin})
                return False
            if route in {"/api/admin/credits", "/admin/creditos", "/creditos-admin.html"}:
                if not admin:
                    self._send_json(403, {"error": "Acesso restrito ao administrador de créditos."})
                    return False
                if route == "/api/admin/credits":
                    self.manage_credits(account or 0)
                    return False

            if active and self.command == "POST" and route == "/spots/complete":
                key = self.headers.get("X-Generation-Id", "")
                if not account:
                    self._send_json(403, {"error": "Entre com seu WhatsApp para usar créditos."})
                elif not REQUEST_ID.fullmatch(key):
                    self._send_json(400, {"error": "Identificador de geração inválido."})
                elif credits.complete_spot(account, key, separate=separate):
                    self._send_json(200, {"ok": True})
                else:
                    self._send_json(402, {"error": "Você precisa de 1 crédito para gerar. Solicite créditos ao administrador."})
                return False

            generation = {"/api/video/generate": "video", "/spots/spot": "spot"}.get(route)
            if active and self.command == "POST" and generation:
                if not account:
                    self._send_json(403, {"error": "Entre com seu WhatsApp para usar créditos."})
                    return False
                key = self.headers.get("X-Generation-Id", "")
                if not REQUEST_ID.fullmatch(key):
                    self._send_json(400, {"error": "Identificador de geração inválido. Atualize a página e tente novamente."})
                    return False
                state, job = credits.reserve(account, generation, key, separate=separate)
                if state != "new":
                    if job and state in {"reserved", "charged"}:
                        payload = {"job": job} if generation == "spot" else {
                            "ok": True, "jobId": job, "statusUrl": f"/api/video/status/{job}"}
                        self._send_json(202, payload)
                    elif state == "unavailable":
                        self._send_json(402, {"error": "Você precisa de 1 crédito para gerar. Solicite créditos ao administrador."})
                    else:
                        self._send_json(409, {"error": "Essa solicitação já foi registrada. Aguarde ou inicie uma nova geração."})
                    return False
                self.credit_reservation = (key, generation)

            if self.command in {"GET", "HEAD"}:
                status = GENERATION_STATUS.fullmatch(route)
                download = GENERATION_DOWNLOAD.fullmatch(route)
                if match := status or download:
                    kind = "video" if route.startswith("/api/video/") else "spot"
                    operation = credits.lookup(kind, match.group(1))
                    if operation:
                        owner, key, state = operation
                        if account != owner:
                            self._send_json(404, {"error": "Geração não encontrada."})
                            return False
                        if state == "released" or (download and state != "charged"):
                            self._send_json(409, {"error": "Essa geração ainda está pendente ou foi encerrada."})
                            return False
                        if status and state == "reserved":
                            self.credit_status = key
        except (OSError, RuntimeError, ValueError):
            self._send_json(503, {"error": "O saldo de créditos está temporariamente indisponível."})
            return False
        return True

    def _handle_qwen_voices(self):
        hosted_admin.send_voices(self)

    def voice_available(self, voice):
        return hosted_admin.voice_available(voice)

    def manage_credits(self, administrator):
        if self.command != "POST":
            self._send_json(405, {"error": "Método não permitido."})
            return
        data = self._read_json_body(max_bytes=4096)
        if data is None:
            return
        if not isinstance(data, dict):
            self._send_json(400, {"error": "Informe os dados da consulta de créditos."})
            return
        phone = login_otp.normalize_phone(data.get("whatsapp"))
        if not phone:
            self._send_json(400, {"error": "Informe um WhatsApp válido com DDD."})
            return
        if data.get("invite") is True:
            self._send_json(201, {"path": invites.issue(invites.GIFT_ACCOUNT, phone)})
            return
        account = login_otp.account_for_phone(phone)
        if account is None:
            self._send_json(404, {"error": "Nenhuma conta cadastrada com esse número."})
            return
        if "amount" in data:
            amount, key = data["amount"], data.get("requestId")
            if type(amount) is not int or not 1 <= amount <= 10000 or not isinstance(key, str) or not REQUEST_ID.fullmatch(key):
                self._send_json(400, {"error": "Informe uma quantidade inteira de 1 a 10.000 créditos."})
                return
            if credits.has_client_plan(account):
                kind = data.get("kind")
                if kind not in ("video", "spot"):
                    self._send_json(400, {"error": "Escolha o tipo de crédito."})
                    return
                credits.grant_separate(account, administrator, kind, amount, key)
            else:
                credits.grant(account, administrator, amount, key)
        individual = credits.balances(account)
        balance = sum(individual.values()) if individual else credits.balance(account)
        user = login_otp.account_for_session(account)
        self._send_json(200, {"establishment": user["establishmentName"], "balance": balance, "balances": individual})

    def apply_credit_result(self, status, payload):
        if reservation := getattr(self, "credit_reservation", None):
            self.credit_reservation = None
            key, kind = reservation
            job = payload.get("jobId" if kind == "video" else "job")
            if status < 300 and isinstance(job, str) and REQUEST_ID.fullmatch(job):
                try:
                    linked = credits.link(key, job)
                except RuntimeError:
                    credits.settle(key, "released")
                    raise
                if not linked:
                    raise RuntimeError("A reserva de créditos não está ativa.")
            else:
                credits.settle(key, "released")
                if status < 300:
                    raise RuntimeError("Identificador da geração indisponível.")
        if (key := getattr(self, "credit_status", None)) and status < 300:
            state = payload.get("status")
            if state in {"done", "error"}:
                credits.settle(key, "charged" if state == "done" else "released")

    def _send_json(self, status, payload):
        try:
            if getattr(self, "invite_voice", None) and status == 200:
                invites.remember_voice(self.invite_voice, payload)
            self.apply_credit_result(status, payload if isinstance(payload, dict) else {})
        except (OSError, RuntimeError, ValueError):
            status, payload = 503, {"error": "Não foi possível registrar a geração. Tente novamente."}
        super()._send_json(status, clean_payload(payload, urlsplit(getattr(self, "path", "")).path))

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
        if getattr(self, "invite_cookie", None):
            name, value = self.invite_cookie
            self.send_header("Set-Cookie", f"{name}={value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=28800")
        self.send_header("Cache-Control", "private, no-store")
        super().end_headers()

    def proxy_worker(self, identity):
        url = os.environ.get("MASTERAUDIO_WORKER_URL", "").strip().rstrip("/")
        token = os.environ.get("MASTERAUDIO_WORKER_TOKEN", "").strip()
        endpoint = urlsplit(url)
        if endpoint.scheme != "https" or not endpoint.hostname or not token:
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "O serviço de mídia do Make Videos ainda não está conectado."})
            return
        if self.command == "GET" and (preview_path := signed_preview_path(token, self.path)):
            self.send_response(HTTPStatus.TEMPORARY_REDIRECT)
            self.send_header("Location", url + preview_path)
            self.send_header("Content-Length", "0")
            self.end_headers()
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
        if self.command == "POST" and (urlsplit(self.path).path.startswith(("/api/video/", "/api/themes/upload/"))
                                           or urlsplit(self.path).path == "/api/themes"):
            headers["X-MakeVideos-Upload-Owner"] = hmac.digest(
                token.encode(), f"video-upload:{identity}".encode(), "sha256"
            ).hex()
        for name in ("Content-Type", "Range", "If-None-Match", "If-Modified-Since"):
            if self.headers.get(name):
                headers[name] = self.headers[name]
        body = self.rfile.read(length) if length else None
        if getattr(self, "invite_account", None) is not None:
            self.invite_job = invites.claim(identity, self.invite_account)
            if not self.invite_job:
                self._send_json(409, {"error": "Convite já utilizado ou sem saldo disponível."})
                return
            headers["X-Invite-Job"] = self.invite_job
        request = urllib.request.Request(
            url + self.path, data=body, headers=headers, method=self.command,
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
                if self.invite_job and (400 <= response.code < 500 or response.headers.get("X-Invite-Rejected") == "1"):
                    invites.finish(self.invite_job, False)
                if self.invite_status_job and response.code == 404:
                    invites.release_missing(self.invite_status_job)
                if self.invite_status_job and response.code == 200:
                    status = json.loads(body).get("status")
                    if status in ("done", "error"):
                        invites.finish(self.invite_status_job, status == "done")
                if self.credit_reservation or self.credit_status:
                    try:
                        result = json.loads(body) if body else {}
                        self.apply_credit_result(response.code, result if isinstance(result, dict) else {})
                    except (OSError, RuntimeError, ValueError):
                        self._send_json(503, {"error": "Não foi possível registrar a geração. Tente novamente."})
                        return
                if self.command != "HEAD" and "application/json" in response.headers.get("Content-Type", "") and not response.headers.get("Content-Encoding"):
                    try:
                        original = json.loads(body)
                        cleaned = clean_payload(original, urlsplit(self.path).path)
                        if cleaned != original:
                            body = json.dumps(cleaned, ensure_ascii=False).encode("utf-8")
                    except (ValueError, UnicodeError):
                        pass
                self.send_response(response.code)
                for name in ("Content-Type", "Content-Encoding", "Vary", "Content-Disposition", "Content-Range",
                             "Accept-Ranges", "ETag", "Last-Modified", "Location"):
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
