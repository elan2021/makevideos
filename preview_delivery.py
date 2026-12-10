"""Short-lived links for authenticated theme preview resources."""
import hashlib
import hmac
import re
import time
from urllib.parse import parse_qs, urlencode, urlsplit

_RESOURCE = re.compile(
    r"/(?:theme-live[.]js|api/themes/(?:preview-product|[a-f0-9]{32}/(?:preview|assets/[a-zA-Z0-9-]+)))"
)
_LINK = re.compile(r"/preview-resource/([0-9]{1,12})/([a-f0-9]{64})(/.*)")
_LINK_LIFETIME_SECONDS = 300


def _resource(url):
    if not url.startswith("/") or url.startswith("//"):
        return None
    parts = urlsplit(url)
    if not _RESOURCE.fullmatch(parts.path):
        return None
    version = parse_qs(parts.query).get("file", [])
    if version and "/assets/" in parts.path:
        return parts.path + "?" + urlencode({"file": version[0]})
    return parts.path


def _signature(secret, expiry, resource):
    payload = f"preview-resource:{expiry}:{resource}".encode()
    return hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest()


def signed_preview_path(secret, url):
    resource = _resource(url)
    if resource is None:
        return None
    expiry = int(time.time()) + _LINK_LIFETIME_SECONDS
    signature = _signature(secret, expiry, resource)
    return f"/preview-resource/{expiry}/{signature}{resource}"


def resolve_preview_path(secret, url):
    match = _LINK.fullmatch(url)
    if not match:
        return None
    expiry, signature, target = match.groups()
    resource = _resource(target)
    if resource and int(expiry) >= time.time() and hmac.compare_digest(
        signature, _signature(secret, expiry, resource)
    ):
        return resource
    return None
