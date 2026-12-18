"""Per-account credit ledger for the hosted video and spot workflows."""

import os
import time
from functools import cache

from server import execute_turso


RESERVATION_SECONDS = 7200


def administrators():
    return {
        int(value.strip()) for value in os.environ.get("MASTERAUDIO_CREDIT_ADMIN_IDS", "").split(",")
        if value.strip().isascii() and value.strip().isdigit()
    }


def invite_administrators():
    return {
        int(value.strip()) for value in os.environ.get("MASTERAUDIO_INVITE_ADMIN_IDS", "").split(",")
        if value.strip().isascii() and value.strip().isdigit()
    }


def enabled():
    return bool(administrators())


@cache
def ensure_ledger():
    execute_turso("""
        CREATE TABLE IF NOT EXISTS generation_credits (
            request_id TEXT PRIMARY KEY, account_id INTEGER NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN ('grant', 'video', 'spot')),
            amount INTEGER NOT NULL,
            state TEXT NOT NULL CHECK(state IN ('reserved', 'charged', 'released')),
            job_id TEXT UNIQUE, actor_id INTEGER, created_at INTEGER NOT NULL
        )
    """)
    execute_turso("CREATE INDEX IF NOT EXISTS generation_credits_account ON generation_credits(account_id, state)")


def rows(sql, params):
    ensure_ledger()
    return [[column.get("value") for column in row]
            for row in execute_turso(sql, params).get("rows", [])]


def expire(account):
    rows("""UPDATE generation_credits SET state = 'released'
            WHERE account_id = ? AND state = 'reserved' AND request_id NOT LIKE 'invite:%' AND created_at <= ?""",
         [account, int(time.time()) - RESERVATION_SECONDS])


@cache
def ensure_client_plan():
    if not any(row[1] == "credit_plan" for row in rows("PRAGMA table_info(cadastros)", [])):
        try:
            execute_turso("ALTER TABLE cadastros ADD COLUMN credit_plan INTEGER NOT NULL DEFAULT 0")
        except RuntimeError:
            if not any(row[1] == "credit_plan" for row in rows("PRAGMA table_info(cadastros)", [])):
                raise


def has_client_plan(account):
    ensure_client_plan()
    return bool(rows("SELECT 1 FROM cadastros WHERE id=? AND credit_plan=1", [account]))


def balances(account):
    if not has_client_plan(account):
        return None
    expire(account)
    found = rows("""SELECT kind, SUM(amount) FROM generation_credits
                    WHERE account_id=? AND state IN ('reserved','charged')
                    GROUP BY kind""", [account])
    changes = {kind: int(amount) for kind, amount in found}
    return {kind: 12 + changes.get(kind, 0) for kind in ("video", "spot")}


def balance(account):
    expire(account)
    return int(rows("""SELECT COALESCE(SUM(amount), 0) FROM generation_credits
                       WHERE account_id = ? AND state IN ('reserved', 'charged')""", [account])[0][0])


def reserve(account, kind, request_id, separate=False):
    expire(account)
    made = rows("""
        INSERT INTO generation_credits (request_id, account_id, kind, amount, state, created_at)
        SELECT ?, ?, ?, -1, 'reserved', ?
        WHERE EXISTS (SELECT 1 FROM cadastros WHERE id = ?)
          AND CASE WHEN ? THEN 12 + (SELECT COALESCE(SUM(amount), 0) FROM generation_credits
                                      WHERE account_id = ? AND kind = ? AND state IN ('reserved', 'charged'))
                    ELSE (SELECT COALESCE(SUM(amount), 0) FROM generation_credits
                          WHERE account_id = ? AND state IN ('reserved', 'charged')) END >= 1
        ON CONFLICT(request_id) DO NOTHING RETURNING request_id
    """, [request_id, account, kind, int(time.time()), account, separate, account, kind, account])
    if made:
        return "new", None
    existing = rows("""SELECT state, job_id FROM generation_credits
                       WHERE request_id = ? AND account_id = ? AND kind = ?""", [request_id, account, kind])
    return tuple(existing[0]) if existing else ("unavailable", None)


def complete_spot(account, request_id, separate=False):
    """Charge one completed spot, with the same result on a retry."""
    expire(account)
    made = rows("""
        INSERT INTO generation_credits (request_id, account_id, kind, amount, state, created_at)
        SELECT ?, ?, 'spot', -1, 'charged', ?
        WHERE EXISTS (SELECT 1 FROM cadastros WHERE id = ?)
          AND CASE WHEN ? THEN 12 + (SELECT COALESCE(SUM(amount), 0) FROM generation_credits
                                      WHERE account_id = ? AND kind = ? AND state IN ('reserved', 'charged'))
                    ELSE (SELECT COALESCE(SUM(amount), 0) FROM generation_credits
                          WHERE account_id = ? AND state IN ('reserved', 'charged')) END >= 1
        ON CONFLICT(request_id) DO NOTHING RETURNING request_id
    """, [request_id, account, int(time.time()), account, separate, account, "spot", account])
    return bool(made or rows("""
        SELECT 1 FROM generation_credits WHERE request_id = ? AND account_id = ?
          AND kind = 'spot' AND state = 'charged' AND job_id IS NULL
    """, [request_id, account]))


def link(request_id, job_id):
    return bool(rows("""UPDATE generation_credits SET job_id = ?
                        WHERE request_id = ? AND state = 'reserved' AND job_id IS NULL
                        RETURNING request_id""", [job_id, request_id]))


def lookup(kind, job_id):
    found = rows("SELECT account_id, request_id, state FROM generation_credits WHERE kind = ? AND job_id = ?",
                 [kind, job_id])
    return (int(found[0][0]), *found[0][1:]) if found else None


def settle(request_id, state):
    rows("""UPDATE generation_credits SET state = ?
            WHERE request_id = ? AND kind IN ('video', 'spot') AND state = 'reserved'""", [state, request_id])


def grant(account, actor, amount, request_id):
    made = rows("""
        INSERT INTO generation_credits (request_id, account_id, kind, amount, state, actor_id, created_at)
        SELECT ?, ?, 'grant', ?, 'charged', ?, ?
        WHERE EXISTS (SELECT 1 FROM cadastros WHERE id = ?)
        ON CONFLICT(request_id) DO NOTHING RETURNING request_id
    """, [request_id, account, amount, actor, int(time.time()), account])
    if not made and not rows("""SELECT 1 FROM generation_credits WHERE request_id = ?
                                AND account_id = ? AND actor_id = ? AND amount = ? AND kind = 'grant'""",
                             [request_id, account, actor, amount]):
        raise ValueError("Não foi possível registrar a concessão de créditos.")
    return balance(account)


def grant_separate(account, actor, kind, amount, request_id):
    key = "topup:" + request_id
    rows("""INSERT INTO generation_credits (request_id,account_id,kind,amount,state,actor_id,created_at)
            VALUES (?,?,?,?,'charged',?,?) ON CONFLICT(request_id) DO NOTHING""",
         [key, account, kind, amount, actor, int(time.time())])
    if not rows("""SELECT 1 FROM generation_credits WHERE request_id=? AND account_id=? AND kind=?
                   AND amount=? AND actor_id=?""", [key, account, kind, amount, actor]):
        raise ValueError("Crédito já processado com outros dados.")
