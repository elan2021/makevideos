"""Private outreach inbox. WhatsApp media is stored in the existing delivery service."""
from functools import cache
from http.client import HTTPSConnection
import hmac
import json
import os
import re
import time
from urllib.parse import parse_qs, urlencode, urlsplit

import credits
import login_otp
import video_invites as invites
from server import execute_turso

PREFIX = "/api/admin/leads"
RELAY = "/v1/leads"
CHUNK_LIMIT = 2 * 1024 * 1024


@cache
def ensure():
    execute_turso("""CREATE TABLE IF NOT EXISTS outreach_leads (
        phone TEXT PRIMARY KEY, name TEXT NOT NULL, handle TEXT NOT NULL, profile TEXT NOT NULL
    )""")


def leads():
    ensure()
    return [dict(phone=phone, name=name, handle=handle, profile=profile)
            for phone, name, handle, profile in credits.rows("SELECT phone,name,handle,profile FROM outreach_leads ORDER BY name COLLATE NOCASE", [])]


def known_phone(value):
    phone = login_otp.normalize_phone(value)
    if not phone:
        return None
    ensure()
    return phone if credits.rows("SELECT 1 FROM outreach_leads WHERE phone=?", [phone]) else None


def relay(method, path, body=None, content_type="application/json"):
    config = login_otp.delivery_config()
    if not config:
        raise RuntimeError("O serviço de WhatsApp não está configurado.")
    url, token = config
    connection = HTTPSConnection(url.hostname, url.port or 443, timeout=54)
    headers = {"Authorization": "Bearer " + token, "Content-Type": content_type}
    if isinstance(body, dict):
        body = json.dumps(body, ensure_ascii=False).encode()
    try:
        connection.request(method, url.path.rstrip("/") + RELAY + path, body=body, headers=headers)
        response = connection.getresponse()
        raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise RuntimeError("Resposta do WhatsApp excedeu o limite.")
        try:
            result = json.loads(raw)
        except (ValueError, UnicodeError):
            result = {"error": raw.decode("utf-8", "replace").strip()[:200] or "WhatsApp indisponível."}
        return response.status, result
    finally:
        connection.close()


def issue_gift(phone):
    # Clicking again for the same lead retrieves its existing single-credit gift.
    secret = os.environ.get("MASTERAUDIO_PREVIEW_PASSWORD", "").strip()
    if not secret:
        raise RuntimeError("Brinde indisponível.")
    reference = "admin-lead:" + phone
    token = hmac.digest(secret.encode(), f"video-gift-v1:{phone}:{reference}".encode(), "sha256").hex()
    invites.ensure()
    credits.rows("INSERT INTO video_invites(digest,account_id,phone,created_at) VALUES(?,?,?,?) ON CONFLICT(digest) DO NOTHING",
                 [invites.key(token), invites.GIFT_ACCOUNT, phone, int(time.time())])
    return "https://makevideos.shop/convite#" + token


def dispatch(h, route):
    if not (route == PREFIX or route.startswith(PREFIX + "/")):
        return None
    method = h.command
    try:
        if route == PREFIX and method == "GET":
            items = leads()
            try:
                status, activity = relay("POST", "/register", {"phones": ["+" + lead["phone"] for lead in items]})
                ready = status == 200 and activity.get("ready", False)
                summaries = activity.get("summaries", {}) if status == 200 else {}
            except (OSError, RuntimeError, ValueError):
                ready, summaries = False, {}
            for lead in items:
                lead.update(summaries.get("+" + lead["phone"], {}))
            h._send_json(200, {"leads": items, "ready": ready})
        elif route == PREFIX + "/messages" and method == "GET":
            phone = known_phone(parse_qs(urlsplit(h.path).query).get("phone", [""])[0])
            if not phone:
                h._send_json(404, {"error": "Lead não localizado."})
            else:
                h._send_json(*relay("GET", "/messages?" + urlencode({"phone": "+" + phone})))
        elif route in {PREFIX + "/send", PREFIX + "/gift", PREFIX + "/example/send"} and method == "POST":
            data = h._read_json_body(max_bytes=24_000)
            if data is None:
                return False
            phone = known_phone(data.get("phone")) if isinstance(data, dict) else None
            if not phone:
                h._send_json(404, {"error": "Lead não localizado."})
            elif route.endswith("/gift"):
                h._send_json(200, {"url": issue_gift(phone)})
            elif route.endswith("/example/send"):
                h._send_json(*relay("POST", "/example/send", {"phone": "+" + phone}))
            else:
                text = data.get("text")
                if not isinstance(text, str) or not 1 <= len(text.strip()) <= 4000:
                    h._send_json(400, {"error": "Digite uma mensagem de até 4.000 caracteres."})
                else:
                    h._send_json(*relay("POST", "/send", {"phone": "+" + phone, "text": text.strip()}))
        elif route == PREFIX + "/example" and method == "GET":
            h._send_json(*relay("GET", "/example"))
        elif route == PREFIX + "/example" and method == "POST":
            data = h._read_json_body(max_bytes=4096)
            if data is not None:
                h._send_json(*relay("POST", "/example", data))
        elif (part := re.fullmatch(PREFIX + r"/example/parts/([a-f0-9]{32})/(\d{1,2})", route)) and method == "PUT":
            try:
                size = int(h.headers.get("Content-Length", "0"))
            except ValueError:
                size = 0
            if not 0 < size <= CHUNK_LIMIT or int(part[2]) >= 32:
                h._send_json(400, {"error": "Parte de vídeo inválida."})
            else:
                data = h.rfile.read(size)
                if len(data) != size:
                    h._send_json(400, {"error": "Parte de vídeo incompleta."})
                else:
                    h._send_json(*relay("PUT", "/example/parts/" + part[1] + "/" + part[2], data, "application/octet-stream"))
        else:
            h._send_json(405, {"error": "Ação indisponível."})
    except (OSError, RuntimeError, ValueError):
        h._send_json(503, {"error": "Serviço de atendimento indisponível. Tente novamente."})
    return False
