"""Render a temporary snapshot using the same composition as imported-theme videos."""
import base64
import binascii
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from functools import cache
from threading import Lock

from PIL import Image, ImageOps


_editor_build_lock = Lock()


def _node_command(reelforge):
    bundled = reelforge / ".tools" / "node" / "node.exe"
    return str(bundled) if bundled.is_file() else shutil.which("node")


def sample_photo(reelforge):
    return reelforge / "examples" / "example-retail" / "acougue" / "carne-bovina.png"


def theme_editor_bundle(reelforge):
    with _editor_build_lock:
        return _build_theme_editor(reelforge)


@cache
def _build_theme_editor(reelforge):
    prebuilt = reelforge / "remotion" / "theme-live.js"
    if prebuilt.is_file():
        return prebuilt.read_bytes()
    node = _node_command(reelforge)
    build = reelforge / "remotion" / "build-theme-editor.mjs"
    if not node or not build.is_file():
        raise RuntimeError("O editor do ReelForge não está disponível.")
    result = subprocess.run(
        [node, str(build)], cwd=build.parent, capture_output=True, timeout=30,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if result.returncode or not result.stdout:
        print("[Ajustes] Falha ao compilar o editor:", result.stderr.decode("utf-8", errors="replace")[-1500:])
        raise RuntimeError("Não foi possível carregar o editor do ReelForge.")
    return result.stdout


def _preview_photo(photo):
    if not isinstance(photo, str) or not photo.startswith("data:image/") or "," not in photo:
        raise ValueError("Envie uma foto PNG, JPG ou WebP.")
    try:
        raw = base64.b64decode(photo.split(",", 1)[1], validate=True)
        if len(raw) > 6 * 1024 * 1024:
            raise ValueError("Envie uma foto de até 6 MB.")
        with Image.open(io.BytesIO(raw), formats=("PNG", "JPEG", "WEBP")) as source:
            if source.width * source.height > 16_000_000 or getattr(source, "is_animated", False):
                raise ValueError("Use uma foto estática de até 16 megapixels.")
            image = ImageOps.exif_transpose(source).convert("RGBA")
            image.thumbnail((1400, 1400), Image.Resampling.LANCZOS)
    except (binascii.Error, OSError, Image.DecompressionBombError) as exc:
        raise ValueError("Não foi possível abrir a foto de teste.") from exc
    return image


def render_theme_preview(reelforge, temp_dir, spec, assets, photo, use_sample):
    remotion = reelforge / "remotion"
    node = _node_command(reelforge)
    cli = remotion / "node_modules" / "@remotion" / "cli" / "remotion-cli.js"
    if not node or not cli.is_file():
        raise RuntimeError("O ReelForge não está disponível para renderizar a prévia.")

    image = _preview_photo(photo) if photo else None
    sample = sample_photo(reelforge)
    temp_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="theme-preview-", dir=temp_dir) as folder:
        workspace = Path(folder)
        public = workspace / "public"
        campaign = public / "ajustes"
        campaign.mkdir(parents=True)
        for filename, content in assets.items():
            (campaign / filename).write_bytes(content)
        photo_path = campaign / "product.png"
        if image is not None:
            image.save(photo_path)
        elif use_sample and sample.is_file():
            shutil.copyfile(sample, photo_path)
        if photo_path.is_file():
            spec["offers"][0]["image"] = photo_path.name
        spec["secondsPerOffer"] = 5
        spec["soundEffects"] = False
        (campaign / "offers.json").write_text(json.dumps(spec, ensure_ascii=False), encoding="utf-8")

        output = workspace / "preview.png"
        environ = {**os.environ, **dict.fromkeys(("TEMP", "TMP", "TMPDIR"), str(workspace))}
        browser = os.environ.get("REMOTION_BROWSER_EXECUTABLE")
        browser_args = ["--browser-executable", browser] if browser else []
        result = subprocess.run(
            [node, str(cli), "still", "src/index.ts", "Acougue", str(output),
             f"--public-dir={public}", '--props={"slug":"ajustes"}', "--frame=62", "--scale=0.5",
             "--concurrency=1", "--log=error", *browser_args],
            cwd=remotion, env=environ, capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=55, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if result.returncode or not output.is_file():
            print("[Ajustes] Falha na renderização da prévia:", (result.stderr or result.stdout)[-1500:])
            raise RuntimeError("Não foi possível renderizar a prévia no ReelForge.")
        return output.read_bytes()
