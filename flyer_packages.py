"""Validate and install editable flyer packages without extracting ancillary files."""

import hashlib
import io
import json
import math
import re
import tempfile
import zipfile
from pathlib import Path, PurePosixPath
from threading import Lock

from PIL import Image

from theme_packages import MAX_UPLOAD, MAX_UNPACKED, MAX_ZIP_ENTRIES, THEME_ID, _image

_lock = Lock()
_fonts = {"Arial", "Bricolage Grotesque", "Instrument Sans", "Georgia", "Verdana", "Trebuchet MS"}
_fields = ("nome", "descricao", "preco", "unidade")


def _number(value, low, high):
    return type(value) in (int, float) and low <= value <= high and math.isfinite(value)


def _box(data, dimensions, label):
    if not isinstance(data, dict):
        raise ValueError(f"Defina a posição de {label}.")
    rect = {key: data.get(key) for key in ("x", "y", "largura", "altura")}
    x, y, w, h = rect.values()
    width, height = dimensions
    if (not _number(x, 0, width) or not _number(y, 0, height)
            or not _number(w, 1, width) or not _number(h, 1, height)
            or x + w > width + 0.05 or y + h > height + 0.05):
        raise ValueError(f"A área {label} precisa ficar dentro da arte.")
    return rect


def _text_box(data, dimensions, label):
    rect = _box(data, dimensions, label)
    style = data.get("estilo", {})
    if not isinstance(style, dict):
        raise ValueError(f"Estilo inválido em {label}.")
    font = style.get("fonte", "Bricolage Grotesque")
    color = style.get("cor", "#191913")
    size = style.get("tamanho", min(rect["altura"], 34))
    align = style.get("alinhamento", "esquerda")
    lines = style.get("linhas", 1)
    if (not isinstance(font, str) or font not in _fonts or not isinstance(color, str)
            or not re.fullmatch(r"#[0-9a-fA-F]{6}", color)
            or not _number(size, 4, 800) or align not in ("esquerda", "centro", "direita")
            or type(lines) is not int or not 1 <= lines <= 10):
        raise ValueError(f"Fonte, cor, tamanho ou alinhamento inválido em {label}.")
    return {**rect, "estilo": {"fonte": font, "cor": color, "tamanho": size, "alinhamento": align, "linhas": lines}}


def _manifest(data):
    if not isinstance(data, dict) or type(data.get("versao")) is not int or data["versao"] != 1 or data.get("tipo") != "encarte":
        raise ValueError("O encarte.json precisa declarar versao 1 e tipo encarte.")
    name = data.get("nome")
    if not isinstance(name, str) or not 2 <= len(name.strip()) <= 70 or not name.isprintable():
        raise ValueError("Informe um nome de modelo entre 2 e 70 caracteres.")
    page = data.get("pagina")
    if (not isinstance(page, dict) or page.get("formato") != "A4"
            or page.get("orientacao") != "retrato" or page.get("ajuste", "conter") != "conter"):
        raise ValueError("Use página A4, orientação retrato e ajuste conter.")
    art = data.get("arte")
    if not isinstance(art, dict):
        raise ValueError("Declare a largura, a altura e o fundo da arte.")
    dimensions = art.get("largura"), art.get("altura")
    if any(type(value) is not int or not 1 <= value <= 8000 for value in dimensions):
        raise ValueError("Declare a largura e a altura da arte em pixels inteiros.")
    width, height = dimensions
    seal = data.get("selo")
    if seal is not None and not isinstance(seal, dict):
        raise ValueError("Defina a área do selo.")
    slots = data.get("ofertas")
    if not isinstance(slots, list) or not 1 <= len(slots) <= 100:
        raise ValueError("Defina de 1 a 100 espaços de oferta no encarte.json.")
    result = {"nome": name.strip(), "arte": {"largura": width, "altura": height}, "ofertas": []}
    image_paths = {"fundo": art.get("fundo"), "miniatura": data.get("miniatura"), "selo": seal.get("arquivo") if seal else None}
    for key, source in image_paths.items():
        if (source is not None or key == "fundo") and (not isinstance(source, str) or not source):
            raise ValueError(f"Informe o caminho da imagem {key} dentro do ZIP.")
    if seal is not None:
        if seal.get("ajuste", "conter") != "conter":
            raise ValueError("Use ajuste conter para manter a proporção do selo.")
        result["selo"] = {"area": _box(seal.get("area"), dimensions, "selo")}
    for field in ("marca", "validade"):
        if data.get(field) is not None:
            result[field] = _text_box(data[field], dimensions, field)
    seen = set()
    for index, slot in enumerate(slots, 1):
        label = f"oferta {index}"
        key = slot.get("id") if isinstance(slot, dict) else None
        if not isinstance(key, str) or not re.fullmatch(r"[\w-]{1,45}", key) or key in seen:
            raise ValueError(f"Use um id único para a {label}.")
        seen.add(key)
        entry = {"id": key, "area": _box(slot.get("area"), dimensions, label),
                 "foto": _box(slot.get("foto"), dimensions, f"foto da {label}")}
        for field in _fields:
            if field in ("nome", "preco") or slot.get(field) is not None:
                entry[field] = _text_box(slot.get(field), dimensions, f"{field} da {label}")
        result["ofertas"].append(entry)
    return result, image_paths


def _record(root, key):
    if not THEME_ID.fullmatch(key):
        raise FileNotFoundError
    return json.loads((root / key / "encarte.json").read_text(encoding="utf-8"))


def _public(record):
    return {"id": record["id"], "name": record["nome"], "perPage": len(record["ofertas"])}


def list_models(root):
    if not root.is_dir():
        return []
    models = []
    for path in root.iterdir():
        if not path.is_dir() or not THEME_ID.fullmatch(path.name):
            continue
        try:
            models.append(_public(_record(root, path.name)))
        except (OSError, ValueError, KeyError):
            continue
    return sorted(models, key=lambda item: item["name"].casefold())


def import_model(root, payload):
    if not 0 < len(payload) <= MAX_UPLOAD:
        raise ValueError("Envie um ZIP de até 20 MB.")
    key = hashlib.sha256(payload).hexdigest()[:32]
    destination = root / key
    if destination.is_dir():
        return _public(_record(root, key))
    try:
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            items = archive.infolist()
            if len(items) > MAX_ZIP_ENTRIES:
                raise ValueError("O ZIP tem arquivos demais. Retire os materiais de apoio que não serão usados.")
            entries = {}
            for item in items:
                if item.is_dir():
                    continue
                path = PurePosixPath(item.filename)
                if (path.as_posix() != item.filename or path.is_absolute() or ".." in path.parts
                        or "\\" in item.filename or ":" in item.filename or item.flag_bits & 1):
                    raise ValueError("O ZIP contém um caminho inválido ou arquivo protegido por senha.")
                if item.filename in entries:
                    raise ValueError("O ZIP contém arquivos com nomes duplicados.")
                entries[item.filename] = item
            source = entries.get("encarte.json")
            if source is None or source.file_size > 256 * 1024:
                raise ValueError("Inclua na raiz do ZIP um encarte.json de até 256 KB.")
            record, images = _manifest(json.loads(archive.read(source).decode("utf-8-sig")))
            if sum(entries[name].file_size for name in images.values() if name in entries) > MAX_UNPACKED:
                raise ValueError("As imagens usadas pelo encarte excedem 48 MB descompactadas.")
            root.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix=".flyer-", dir=root) as scratch:
                stage = Path(scratch) / "modelo"
                stage.mkdir()
                prepared = {item: _image(archive, entries, path, item, stage) for item, path in images.items() if path}
                with Image.open(stage / prepared["fundo"][0]) as background:
                    if background.size != (record["arte"]["largura"], record["arte"]["altura"]):
                        raise ValueError("A largura e a altura de arte precisam corresponder à imagem de fundo.")
                record.update(id=key, arquivos=prepared)
                (stage / "encarte.json").write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
                with _lock:
                    if not destination.is_dir():
                        stage.rename(destination)
                return _public(_record(root, key))
    except (zipfile.BadZipFile, NotImplementedError, RuntimeError, UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError("Não foi possível ler o ZIP ou o encarte.json. Confira o pacote de exemplo.") from exc


def details(root, key):
    record = _record(root, key)
    files = record.pop("arquivos")
    record["imagens"] = {slot: f"/api/flyer-themes/{key}/assets/{slot}" for slot in files}
    return record


def read_asset(root, key, slot):
    item = _record(root, key)["arquivos"].get(slot)
    if not item:
        raise FileNotFoundError
    name, mime = item
    return (root / key / name).read_bytes(), mime
