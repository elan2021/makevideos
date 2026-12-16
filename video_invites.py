"""One-use Studio links. Only a digest of the capability is kept in Turso."""
from functools import cache
import hashlib
import re
import secrets
import time

import credits

# Reserved account ID for gifts issued independently of customer accounts.
GIFT_ACCOUNT = 0

ASSET = re.compile(
    r"/(?:theme-live\.js|api/themes/(?:preview-product|[a-f0-9]{32}/(?:preview|assets/[\w-]+))"
    r"|api/soundtracks/[a-f0-9]{32}/audio|spots/voices/[a-f0-9]{32}/preview)"
)
READ = re.compile(r"/(?:api/(?:themes(?:/[a-f0-9]{32}/adjustments)?|products/search-images|soundtracks)|spots/voices)")
WRITE = re.compile(r"/(?:api/(?:audio/script|video/(?:generate|image|upload/[a-f0-9]{32}/\d{1,2}))|spots/voice)")
VOICE = re.compile(r"/spots/(?:voice/[a-f0-9]{32}|voice-audio/[a-f0-9]{32}\.wav)")


@cache
def ensure():
    credits.rows("""CREATE TABLE IF NOT EXISTS video_invites (
        digest TEXT PRIMARY KEY, account_id INTEGER NOT NULL, phone TEXT NOT NULL,
        created_at INTEGER NOT NULL)""", [])
    credits.rows("""CREATE TABLE IF NOT EXISTS video_invite_voice (
        digest TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY(digest,path))""", [])


def key(token):
    return "invite:" + hashlib.sha256(token.encode()).hexdigest()


def issue(account, phone):
    ensure()
    token = secrets.token_hex(32)
    credits.rows("INSERT INTO video_invites VALUES (?,?,?,?)",
                 [key(token), account, phone, int(time.time())])
    return "/convite#" + token


def find(token):
    if not re.fullmatch("[a-f0-9]{64}", token):
        return None
    ensure()
    digest = key(token)
    values = credits.rows("""SELECT i.account_id,i.phone,c.state,c.job_id
        FROM video_invites i LEFT JOIN generation_credits c ON c.request_id=i.digest
        WHERE i.digest=?""", [digest])
    if values:
        account, phone, state, job = values[0]
        return digest, int(account), phone, state, job


def claim(digest, account):
    job = secrets.token_hex(16)
    if account == GIFT_ACCOUNT:
        made = credits.rows("""INSERT INTO generation_credits
            (request_id,account_id,kind,amount,state,job_id,created_at)
            SELECT digest,account_id,'video',0,'reserved',?,? FROM video_invites
            WHERE digest=? AND account_id=?
            ON CONFLICT(request_id) DO UPDATE SET state='reserved',job_id=excluded.job_id,
                created_at=excluded.created_at WHERE generation_credits.state='released'
            RETURNING job_id""", [job, int(time.time()), digest, GIFT_ACCOUNT])
        return job if made else None
    credits.expire(account)
    made = credits.rows("""INSERT INTO generation_credits
        (request_id,account_id,kind,amount,state,job_id,created_at)
        SELECT digest,account_id,'video',-1,'reserved',?,? FROM video_invites
        WHERE digest=? AND account_id=?
        AND EXISTS (SELECT 1 FROM cadastros WHERE id=? AND whatsapp IN (video_invites.phone,substr(video_invites.phone,3)))
        AND (SELECT COALESCE(SUM(amount),0) FROM generation_credits
             WHERE account_id=? AND state IN ('reserved','charged')) >= 1
        ON CONFLICT(request_id) DO UPDATE SET state='reserved',job_id=excluded.job_id,
            created_at=excluded.created_at WHERE generation_credits.state='released'
        RETURNING job_id""", [job, int(time.time()), digest, account, account, account])
    return job if made else None


def finish(job, success):
    # A late callback from a failed attempt must never settle its replacement.
    credits.rows("""UPDATE generation_credits SET state=? WHERE job_id=? AND state='reserved'
                    AND request_id LIKE 'invite:%'""", ["charged" if success else "released", job])


def release_missing(job):
    # Reconcile a lost enqueue request only after the worker confirms no job exists.
    credits.rows("""UPDATE generation_credits SET state='released' WHERE job_id=? AND state='reserved'
                    AND request_id LIKE 'invite:%' AND created_at <= ?""", [job, int(time.time()) - 300])


def remember_voice(digest, payload):
    path = "/spots/voice/" + str(payload["job"]) if payload.get("job") else payload.get("audio")
    if isinstance(path, str) and VOICE.fullmatch(path):
        credits.rows("INSERT OR IGNORE INTO video_invite_voice VALUES (?,?)", [digest, path])


def can_read(digest, route):
    return READ.fullmatch(route) or ASSET.fullmatch(route) or (
        VOICE.fullmatch(route) and credits.rows(
            "SELECT 1 FROM video_invite_voice WHERE digest=? AND path=?", [digest, route]))
