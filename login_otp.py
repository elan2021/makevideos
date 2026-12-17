"""Persistent limits and delivery for the hosted WhatsApp login."""

from functools import cache
import hmac
from http.client import HTTPSConnection
import json
import os
import re
import secrets
import time
from urllib.parse import urlsplit

from server import execute_turso


def delivery_config():
    url = urlsplit(os.environ.get("MASTERAUDIO_OTP_URL", "").strip())
    token = os.environ.get("MASTERAUDIO_OTP_TOKEN", "").strip()
    if url.scheme == "https" and url.hostname and not url.username and not url.query and not url.fragment and token:
        return url, token
    return None


def normalize_phone(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9+(). -]{10,24}", value.strip()):
        return None
    number = re.sub(r"\D", "", value)
    if value.strip().startswith("+"):
        return number if re.fullmatch(r"[1-9][0-9]{7,14}", number) else None
    if len(number) in (10, 11):
        number = "55" + number
    return number if re.fullmatch(r"55[1-9][0-9]{9,10}", number) else None


def account_for_phone(phone):
    rows = execute_turso(
        "SELECT id FROM cadastros WHERE whatsapp IN (?, ?) ORDER BY id DESC LIMIT 1",
        [phone, phone[2:] if phone.startswith("55") else phone],
    ).get("rows", [])
    return int(rows[0][0]["value"]) if rows else None


def account_for_session(account_id):
    rows = execute_turso("SELECT id, establishment_name, owner_name FROM cadastros WHERE id = ?", [account_id]).get("rows", [])
    if not rows:
        return None
    return dict(zip(("id", "establishmentName", "ownerName"), (column["value"] for column in rows[0])))


@cache
def ensure_otp_table():
    execute_turso("""
        CREATE TABLE IF NOT EXISTS hosted_login_otp (
            phone TEXT PRIMARY KEY, account_id INTEGER NOT NULL, digest TEXT NOT NULL,
            expires_at INTEGER NOT NULL, resend_at INTEGER NOT NULL,
            hour_started INTEGER NOT NULL, send_count INTEGER NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0, consumed INTEGER NOT NULL DEFAULT 0
        )
    """)


def otp_digest(secret, phone, code):
    return hmac.new(secret.encode(), f"whatsapp-otp:{phone}:{code}".encode(), "sha256").hexdigest()


def reserve_code(secret, phone, account_id):
    ensure_otp_table()
    now = int(time.time())
    code = f"{secrets.randbelow(1_000_000):06d}"
    digest = otp_digest(secret, phone, code)
    rows = execute_turso("""
        INSERT INTO hosted_login_otp (phone, account_id, digest, expires_at, resend_at, hour_started, send_count)
        VALUES (?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT(phone) DO UPDATE SET
            account_id=excluded.account_id, digest=excluded.digest, expires_at=excluded.expires_at,
            resend_at=excluded.resend_at, attempts=0, consumed=0,
            send_count=CASE WHEN hosted_login_otp.hour_started <= ? THEN 1 ELSE hosted_login_otp.send_count+1 END,
            hour_started=CASE WHEN hosted_login_otp.hour_started <= ? THEN excluded.hour_started ELSE hosted_login_otp.hour_started END
        WHERE hosted_login_otp.resend_at <= ?
          AND (hosted_login_otp.hour_started <= ? OR hosted_login_otp.send_count < 5)
        RETURNING phone
    """, [phone, account_id, digest, now+300, now+60, now, now-3600, now-3600, now, now-3600]).get("rows", [])
    return code if rows else None


def verify_code(secret, phone, code):
    ensure_otp_table()
    digest = otp_digest(secret, phone, code)
    rows = execute_turso("""
        UPDATE hosted_login_otp
        SET attempts=attempts+1, consumed=CASE WHEN digest=? THEN 1 ELSE 0 END
        WHERE phone=? AND consumed=0 AND attempts<5 AND expires_at>?
        RETURNING CASE WHEN consumed=1 THEN account_id ELSE NULL END
    """, [digest, phone, int(time.time())]).get("rows", [])
    return int(rows[0][0]["value"]) if rows and rows[0][0].get("value") else None


def deliver(config, phone, code):
    url, token = config
    connection = HTTPSConnection(url.hostname, port=url.port, timeout=25)
    try:
        connection.request(
            "POST", url.path.rstrip("/") + "/v1/otp/send", body=json.dumps({"phone": "+" + phone, "code": code}),
            headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
        )
        with connection.getresponse() as response:
            if response.status != 200:
                raise OSError("O WhatsApp não confirmou o envio do código.")
    finally:
        connection.close()
