"""Administration of customer plans and the published voice catalogue."""
from functools import cache
import json
import posixpath
import re
from urllib.parse import unquote, urlsplit

import admin_access
import credits
from public_copy import voice_name
import login_otp
import lead_admin
from server import ensure_schema, execute_turso

PAGES = {
    "/admin": "/admin/temas", "/admin/clientes": "/clientes-admin.html",
    "/admin/vozes": "/vozes-admin.html",
    "/admin/leads": "/leads-admin.html",
}
ADMIN_FILES = {"/temas-admin.html", "/ajustes-admin.html", "/creditos-admin.html",
               "/clientes-admin.html", "/vozes-admin.html", "/leads-admin.html", "/clonar.html", "/clonar", "/index.html"}
VOICE_ROUTE = re.compile(r"/api/admin/vozes/([a-f0-9]{32})(/preview)?")
MEDIA_WRITE = re.compile(r"/api/(?:themes|theme-categories|flyer-themes|soundtracks|voices)(?:/.*)?")


def dispatch(h, route):
    route = posixpath.normpath("/" + unquote(route).replace(chr(92), "/").lstrip("/")).casefold()
    reading = h.command in {"GET", "HEAD"}
    if reading and route in {"/admin/login", "/admin-login.html", "/account-access.js"}:
        h.path = "/account-access.js" if route == "/account-access.js" else "/admin-login.html"
        return True
    protected_page = route in ADMIN_FILES or route == "/admin" or route.startswith("/admin/")
    protected_api = (route.startswith("/api/admin/") or route == "/api/cadastros"
                     or (not reading and MEDIA_WRITE.fullmatch(route)))
    if not (protected_page or protected_api):
        return None
    config = admin_access.credentials()
    if not reading:
        origin = urlsplit(h.headers.get("Origin", ""))
        if origin.scheme != "https" or origin.netloc != h.headers.get("Host"):
            h._send_json(403, {"error": "Abra o painel no domínio do Make Videos."})
            return False
    if route == "/api/admin/login" and h.command == "POST":
        admin_access.login(h, config, True)
        return False
    if not admin_access.authenticated(h.headers, config, True):
        if reading and protected_page:
            h.send_response(303)
            h.send_header("Location", "/admin/login")
            h.send_header("Content-Length", "0")
            h.end_headers()
        else:
            h._send_json(403, {"error": "Entre como administrador para continuar."})
        return False
    h.admin_session = True
    lead_result = lead_admin.dispatch(h, route)
    if lead_result is not None:
        return lead_result
    if reading and route in PAGES:
        h.path = PAGES[route]
        return True
    if route == "/admin/logout" and h.command == "POST":
        h.send_response(204)
        h.send_header("Set-Cookie", admin_access.cookie_header("", True, 0))
        h.end_headers()
        return False
    if route in {"/api/cadastros", "/api/admin/clientes"}:
        if h.command == "POST":
            register_client(h)
        elif reading and route == "/api/admin/clientes":
            list_clients(h)
        else:
            h._send_json(405, {"error": "Método não permitido."})
        return False
    if route == "/api/admin/vozes" and reading:
        send_voices(h, admin=True)
        return False
    match = VOICE_ROUTE.fullmatch(route)
    if match:
        voice, preview = match.groups()
        if preview and reading:
            h._handle_qwen_audio(f"/media/{voice}/reference.wav", "Amostra indisponível.")
        elif not preview and h.command == "PUT":
            update_voice(h, voice)
        else:
            h._send_json(405, {"error": "Método não permitido."})
        return False
    return None


def register_client(h):
    data = h._read_json_body(max_bytes=4096)
    if data is None:
        return
    name = data.get("ownerName") if isinstance(data, dict) else None
    business = data.get("establishmentName") if isinstance(data, dict) else None
    phone = login_otp.normalize_phone(data.get("whatsapp")) if isinstance(data, dict) else None
    if not (isinstance(name, str) and 2 <= len(name.strip()) <= 100
            and isinstance(business, str) and 2 <= len(business.strip()) <= 120 and phone):
        h._send_json(400, {"error": "Informe o cliente, o estabelecimento e um WhatsApp válido."})
        return
    try:
        ensure_schema()
        credits.ensure_client_plan()
        created = credits.rows("""INSERT INTO cadastros (owner_name,establishment_name,whatsapp,credit_plan)
                                   SELECT ?,?,?,1 WHERE NOT EXISTS
                                   (SELECT 1 FROM cadastros WHERE whatsapp IN (?,?)) RETURNING id""",
                               [name.strip(), business.strip(), phone, phone,
                                phone[2:] if phone.startswith("55") else phone])
    except (OSError, RuntimeError, ValueError):
        h._send_json(503, {"error": "Cadastro indisponível. Tente novamente."})
        return
    if not created:
        h._send_json(409, {"error": "Já existe uma conta com esse WhatsApp."})
        return
    h._send_json(201, {"ok": True, "message": "Cliente cadastrado. Ele já pode entrar pelo WhatsApp.",
                      "balances": {"video": 12, "spot": 12}})


def list_clients(h):
    try:
        ensure_schema()
        credits.ensure_client_plan()
        clients = credits.rows("""
            SELECT c.owner_name,c.establishment_name,c.whatsapp,c.credit_plan,
                   12+COALESCE(SUM(CASE WHEN g.kind='video' THEN g.amount ELSE 0 END),0),
                   12+COALESCE(SUM(CASE WHEN g.kind='spot' THEN g.amount ELSE 0 END),0)
            FROM cadastros c LEFT JOIN generation_credits g ON g.account_id=c.id
            AND (g.state='charged' OR (g.state='reserved' AND g.created_at>unixepoch()-7200))
            GROUP BY c.id ORDER BY c.id DESC LIMIT 100
        """, [])
        h._send_json(200, [dict(owner=owner, business=business, phone=phone,
                                balances={"video": int(video), "spot": int(spot)} if int(plan) else None)
                           for owner, business, phone, plan, video, spot in clients])
    except (OSError, RuntimeError, ValueError):
        h._send_json(503, {"error": "Não foi possível carregar os clientes."})


@cache
def ensure_voice_table():
    execute_turso("""CREATE TABLE IF NOT EXISTS hosted_voice_catalog (
        voice TEXT PRIMARY KEY, display_name TEXT NOT NULL, tag TEXT NOT NULL, enabled INTEGER NOT NULL
    )""")


def voice_preferences():
    ensure_voice_table()
    return {voice: (name, tag, bool(int(enabled)))
            for voice, name, tag, enabled in credits.rows("SELECT * FROM hosted_voice_catalog", [])}


def voice_available(voice):
    ensure_voice_table()
    return not credits.rows("SELECT 1 FROM hosted_voice_catalog WHERE voice=? AND enabled=0", [voice])


def upstream_voices(h):
    status, body, _ = h._qwen_request("/api/voices")
    data = json.loads(body)
    if status != 200 or not isinstance(data, list):
        raise RuntimeError("Catálogo indisponível")
    return [item for item in data if isinstance(item, dict)
            and re.fullmatch(r"[a-f0-9]{32}", str(item.get("id", "")))]


def send_voices(h, *, admin=False):
    try:
        preferences = voice_preferences()
        voices = []
        for item in upstream_voices(h):
            voice = item["id"]
            name, tag, enabled = preferences.get(voice, ("", item.get("tag") or "", True))
            if not admin and not enabled:
                continue
            prefix = "/api/admin/vozes" if admin else "/spots/voices"
            preview = f"{prefix}/{voice}/preview" if item.get("reference") == f"/media/{voice}/reference.wav" else None
            voices.append(dict(id=voice, name=voice_name(name or item.get("name") or voice), audioUrl=preview,
                               tag=tag, enabled=enabled))
        h._send_json(200, voices)
    except (OSError, RuntimeError, ValueError):
        h._send_json(503, {"error": "Não foi possível consultar o catálogo de vozes."})


def update_voice(h, voice):
    data = h._read_json_body(max_bytes=4096)
    if data is None:
        return
    name, tag, enabled = (data.get(k) for k in ("name", "tag", "enabled")) if isinstance(data, dict) else (None, None, None)
    if not (isinstance(name, str) and 1 <= len(name.strip()) <= 100
            and tag in ("", "varejo", "impacto") and type(enabled) is bool):
        h._send_json(400, {"error": "Confira o nome, a categoria e a disponibilidade da voz."})
        return
    try:
        if not any(item["id"] == voice for item in upstream_voices(h)):
            h._send_json(404, {"error": "Voz não encontrada."})
            return
        ensure_voice_table()
        execute_turso("""INSERT INTO hosted_voice_catalog VALUES(?,?,?,?) ON CONFLICT(voice) DO UPDATE
                       SET display_name=excluded.display_name,tag=excluded.tag,enabled=excluded.enabled""",
                      [voice, name.strip(), tag, enabled])
        h._send_json(200, {"ok": True})
    except (OSError, RuntimeError, ValueError):
        h._send_json(503, {"error": "Não foi possível salvar a voz."})
