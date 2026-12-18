"""Administrator authentication for the hosted Make Videos panel."""

from functools import cache
import hashlib
import hmac
from http.cookies import CookieError, SimpleCookie
import ipaddress
import os
import posixpath
import re
import secrets
import time
from urllib.parse import unquote, urlsplit

ROUNDS = 600_000
SESSION_SECONDS = 8 * 3600
ADMIN_ID = 0
ADMIN_PAGES = {"/temas-admin.html", "/ajustes-admin.html", "/creditos-admin.html", "/clientes-admin.html", "/vozes-admin.html", "/clonar", "/clonar.html"}
PUBLIC_PAGES = {"/admin/login": "/admin-login.html"}
PUBLIC_ASSETS = {"/admin-login.html", "/account-access.js"}
MEDIA_ADMIN = re.compile(r"/api/(?:themes|theme-categories|flyer-themes|soundtracks|voices)(?:/.*)?")
EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")
PASSWORD_HASH = re.compile(r"([a-f0-9]{32}):([a-f0-9]{64})")


def credentials():
    email = os.environ.get("MASTERAUDIO_ADMIN_EMAIL", "").strip().casefold()
    match = PASSWORD_HASH.fullmatch(os.environ.get("MASTERAUDIO_ADMIN_PASSWORD_HASH", "").strip())
    secret = os.environ.get("MASTERAUDIO_ADMIN_SESSION_SECRET", "").strip()
    if email and EMAIL.fullmatch(email) and match and len(secret) >= 32:
        return email, bytes.fromhex(match[1]), bytes.fromhex(match[2]), secret.encode()
    return None


def password_digest(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ROUNDS)


def signature(config, token):
    email, salt, digest, secret = config
    return hmac.new(secret, b"admin-session:" + salt + digest + email.encode() + b":" + token.encode(), "sha256").hexdigest()


def cookie_name(hosted):
    return "__Host-makevideos-admin" if hosted else "makevideos-local-admin"


def cookie_header(value, hosted, max_age):
    secure = "; Secure" if hosted else ""
    return f"{cookie_name(hosted)}={value}; Path=/; Max-Age={max_age}; HttpOnly; SameSite=Strict{secure}"


def authenticated(headers, config, hosted):
    if config is None:
        return False
    try:
        cookie = SimpleCookie(headers.get("Cookie", "")).get(cookie_name(hosted))
        if not cookie:
            return False
        expiry, nonce, key = cookie.value.split(".")
        if not re.fullmatch(r"[0-9]{1,12}", expiry) or not re.fullmatch(r"[a-f0-9]{32}", nonce):
            return False
        return int(expiry) > time.time() and hmac.compare_digest(
            key.encode(), signature(config, f"{expiry}.{nonce}").encode()
        )
    except (CookieError, ValueError):
        return False


@cache
def ensure_rate_table():
    from server import execute_turso
    execute_turso("""CREATE TABLE IF NOT EXISTS account_access_limits (
        bucket TEXT PRIMARY KEY, started_at INTEGER NOT NULL, attempts INTEGER NOT NULL
    )""")


def allow_attempt(handler, hosted, action, maximum):
    from server import execute_turso
    ensure_rate_table()
    address = handler.headers.get("X-Vercel-Forwarded-For", "") if hosted else handler.client_address[0]
    try:
        address = str(ipaddress.ip_address(address.strip()))
    except ValueError:
        address = "unknown"
    bucket = f"{action}:" + hashlib.sha256(address.encode()).hexdigest()
    now = int(time.time())
    rows = execute_turso("""
        INSERT INTO account_access_limits (bucket, started_at, attempts) VALUES (?, ?, 1)
        ON CONFLICT(bucket) DO UPDATE SET
            started_at = CASE WHEN started_at <= ? THEN excluded.started_at ELSE started_at END,
            attempts = CASE WHEN started_at <= ? THEN 1 ELSE attempts + 1 END
        WHERE started_at <= ? OR attempts < ?
        RETURNING attempts
    """, [bucket, now, now - 300, now - 300, now - 300, maximum]).get("rows", [])
    return bool(rows)


def login(handler, config, hosted):
    if config is None:
        handler._send_json(503, {"error": "O login administrativo ainda não está configurado."})
        return
    if handler.headers.get_content_type() != "application/json":
        handler._send_json(415, {"error": "Envie os dados do formulário em JSON."})
        return
    data = handler._read_json_body(max_bytes=4096)
    if data is None:
        return
    email, password = (data.get("email"), data.get("password")) if isinstance(data, dict) else (None, None)
    if not isinstance(email, str) or len(email) > 254 or not isinstance(password, str) or not 1 <= len(password) <= 256:
        handler._send_json(401, {"error": "E-mail ou senha incorretos."})
        return
    try:
        if not allow_attempt(handler, hosted, "admin", 8):
            handler._send_json(429, {"error": "Muitas tentativas. Aguarde alguns minutos para tentar novamente."})
            return
    except (OSError, RuntimeError, ValueError):
        handler._send_json(503, {"error": "O login está temporariamente indisponível."})
        return
    expected_email, salt, digest, _ = config
    valid_password = hmac.compare_digest(password_digest(password, salt), digest)
    valid_email = hmac.compare_digest(email.strip().casefold().encode(), expected_email.encode())
    if not (valid_email and valid_password):
        handler._send_json(401, {"error": "E-mail ou senha incorretos."})
        return
    token = f"{int(time.time()) + SESSION_SECONDS}.{secrets.token_hex(16)}"
    handler.send_response(204)
    handler.send_header("Set-Cookie", cookie_header(f"{token}.{signature(config, token)}", hosted, SESSION_SECONDS))
    handler.end_headers()
