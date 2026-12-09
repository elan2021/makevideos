"""Bing product photos screened for a white background."""
import base64
from concurrent.futures import ThreadPoolExecutor
import io
import os
import re
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from PIL import Image, ImageOps, UnidentifiedImageError

MAX_CANDIDATES = 30
MAX_RESULTS = 8
MAX_IMAGE_BYTES = 1024 * 1024


def _is_bing_thumbnail(url):
    parsed = urlsplit(url)
    return (
        parsed.scheme == "https" and parsed.path == "/th"
        and parsed.username is None and parsed.password is None and parsed.port in (None, 443)
        and (parsed.hostname == "th.bing.com" or re.fullmatch(r"tse?\d+\.mm\.bing\.net", parsed.hostname or ""))
    )


class _ThumbnailRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if _is_bing_thumbnail(newurl):
            return super().redirect_request(req, fp, code, msg, headers, newurl)
        return None


def _has_white_background(image):
    sample = image.copy().convert("RGBA")
    sample.thumbnail((100, 100), Image.Resampling.BILINEAR)
    width, height = sample.size
    edge = max(2, round(min(width, height) * 0.05))
    corner = edge * 2
    white = Image.new("L", (width, height))
    white.putdata([255 if a >= 250 and min(r, g, b) >= 240 and max(r, g, b) - min(r, g, b) <= 12 else 0
                   for r, g, b, a in sample.getdata()])

    def white_ratio(box):
        crop = white.crop(box)
        return crop.histogram()[255] / (crop.width * crop.height)

    borders = ((0, 0, width, edge), (0, height - edge, width, height),
               (0, 0, edge, height), (width - edge, 0, width, height))
    corners = ((0, 0, corner, corner), (width - corner, 0, width, corner),
               (0, height - corner, corner, height), (width - corner, height - corner, width, height))
    return (
        all(white_ratio(box) >= 0.8 for box in borders)
        and all(white_ratio(box) >= 0.9 for box in corners)
        and 0.22 <= white_ratio((0, 0, width, height)) <= 0.97
    )


def _white_thumbnail(candidate):
    try:
        url = candidate["thumbnail"]
        if not _is_bing_thumbnail(url):
            return None
        opener = build_opener(_ThumbnailRedirects())
        with opener.open(Request(url), timeout=5) as response:
            content = response.read(MAX_IMAGE_BYTES + 1)
        if len(content) > MAX_IMAGE_BYTES:
            return None
        with Image.open(io.BytesIO(content)) as source:
            if min(source.size) < 110 or source.width * source.height > 4_000_000:
                return None
            picture = ImageOps.exif_transpose(source)
        if not _has_white_background(picture):
            return None
        picture.thumbnail((640, 640), Image.Resampling.LANCZOS)
        output = io.BytesIO()
        picture.convert("RGB").save(output, "JPEG", quality=91)
        return {
            "title": str(candidate.get("title", ""))[:160],
            "imageData": "data:image/jpeg;base64," + base64.b64encode(output.getvalue()).decode("ascii"),
        }
    except (OSError, ValueError, KeyError, UnidentifiedImageError, Image.DecompressionBombError):
        return None


def search_white_product_images(query):
    from botasaurus.browser import browser

    executable = os.environ.get("MASTERAUDIO_IMAGE_BROWSER")
    browser_options = {
        "chrome_executable_path": executable,
        "add_arguments": ["--no-sandbox", "--disable-dev-shm-usage"],
    } if executable else {}

    @browser(headless=True, output=None, close_on_crash=True, raise_exception=True,
             create_error_logs=False, **browser_options)
    def search(driver, name):
        params = urlencode({"q": f"{name} produto fundo branco", "setlang": "pt-br"})
        driver.get("https://www.bing.com/images/search?" + params)
        driver.select("a.iusc[m]", wait=4)
        return driver.run_js("""
            return {
              path: location.pathname,
              candidates: Array.from(document.querySelectorAll("a.iusc[m]"))
                .flatMap(card => {
                  try {
                    const data = JSON.parse(card.getAttribute("m"));
                    return data.turl ? [{thumbnail: data.turl, title: data.t || card.querySelector("img")?.alt || ""}] : [];
                  } catch {
                    return [];
                  }
                })
            };
        """, timeout=6)

    page = search(query)
    if not page or page["path"] != "/images/search":
        raise RuntimeError("O Bing não abriu a página de resultados.")
    candidates = {item["thumbnail"]: item for item in page["candidates"]}
    with ThreadPoolExecutor(max_workers=6) as pool:
        checked = pool.map(_white_thumbnail, list(candidates.values())[:MAX_CANDIDATES])
        return [item for item in checked if item is not None][:MAX_RESULTS]
