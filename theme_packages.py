"""Import data-only visual themes for the editable offer renderer."""

import hashlib
import io
import json
import math
from pathlib import Path, PurePosixPath
import re
import tempfile
from threading import Lock
import uuid
import zipfile

import l1_layers
from theme_palette import artwork_palette

MAX_UPLOAD = 20 * 1024 * 1024
MAX_UNPACKED = 48 * 1024 * 1024
MAX_IMAGE = 9 * 1024 * 1024
MAX_ZIP_ENTRIES = 1024
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}
IMAGE_TYPES = {
    "PNG": (".png", "image/png"),
    "JPEG": (".jpg", "image/jpeg"),
    "WEBP": (".webp", "image/webp"),
}
ART = {"paper", "header", "footer", "cleaver", "headline", "pricePlate", "priceUnderline", "logoBorder", "brandLogo", "badge"}
TEXT = {"name", "description", "currency", "price", "cents", "unit", "brand"}
BOXES = (ART - {"brandLogo"}) | TEXT | {"product", "logo"}
LAYOUT_LIMITS = {"x": (-941, 1882), "y": (-1672, 3344), "width": (1, 1882), "height": (1, 3344), "fontSize": (8, 450)}
ADJUSTABLE = ("name", "layout", "colors", "soundEffects", "animation")
COLORS = {"ink", "price", "unit"}
HEX = re.compile(r"#[0-9a-fA-F]{6}\Z")
THEME_ID = re.compile(r"[a-f0-9]{32}\Z")
_theme_files = Lock()
DEFAULT_ANIMATION = "impacto"
ANIMATIONS = {
    "impacto": {"name": "Impacto", "description": "Entradas fortes, preço com faíscas e corte diagonal."},
    "vitrine": {"name": "Vitrine", "description": "Movimento suave, brilho difuso e transição luminosa."},
    "ritmo": {"name": "Ritmo", "description": "Entradas curtas, preço em batidas e transição em faixas."},
}


def animation_options():
    return [{"id": key, **details} for key, details in ANIMATIONS.items()]


def _validate_layout(layout, extra_layout=(), removable=()):
    if not isinstance(layout, dict) or layout.keys() - (BOXES | set(extra_layout)):
        raise ValueError("O layout contém um elemento desconhecido.")
    fields = LAYOUT_LIMITS
    for key, box in layout.items():
        allowed = set(fields) if key in TEXT else set(fields) - {"fontSize"}
        if key in removable:
            allowed.add("hidden")
        if key == "product":
            allowed.add("zIndex")
        if not isinstance(box, dict) or box.keys() - allowed:
            raise ValueError(f"Posição inválida para {key}.")
        for field, value in box.items():
            if field == "hidden":
                if type(value) is not bool:
                    raise ValueError(f"Visibilidade inválida para {key}.")
                continue
            if field == "zIndex":
                if type(value) is not int or value not in (-1, 0):
                    raise ValueError("Use -1 ou 0 em product.zIndex.")
                continue
            low, high = fields[field]
            if type(value) not in (int, float) or not low <= value <= high or not math.isfinite(value):
                raise ValueError(f"Valor inválido em {key}.{field}.")

def _manifest(data, extra_layout=(), removable=()):
    if not isinstance(data, dict) or type(data.get("version")) is not int or data["version"] != 1:
        raise ValueError("O theme.json precisa declarar a versão 1.")
    unknown = data.keys() - {"version", "name", "preview", "art", "layout", "colors", "soundEffects"}
    if unknown:
        raise ValueError("Campo desconhecido no theme.json: " + ", ".join(sorted(unknown)))
    name = data.get("name")
    if not isinstance(name, str) or not 2 <= len(name.strip()) <= 60 or any(ord(c) < 32 for c in name):
        raise ValueError("O nome do tema precisa ter de 2 a 60 caracteres.")

    art = data.get("art", {})
    if not isinstance(art, dict) or art.keys() - ART or any(value is not None and not isinstance(value, str) for value in art.values()):
        raise ValueError("As camadas de art devem usar os nomes do modelo e apontar para uma imagem ou null.")
    preview = data.get("preview")
    if preview is not None and not isinstance(preview, str):
        raise ValueError("A prévia do tema deve apontar para uma imagem.")

    colors = data.get("colors", {})
    if not isinstance(colors, dict) or colors.keys() - COLORS or any(not isinstance(v, str) or not HEX.fullmatch(v) for v in colors.values()):
        raise ValueError("Use cores no formato #RRGGBB para ink, price e unit.")

    layout = data.get("layout", {})
    _validate_layout(layout, extra_layout, removable)

    sound = data.get("soundEffects", True)
    if not isinstance(sound, bool):
        raise ValueError("soundEffects deve ser true ou false.")
    if not any((art, layout, colors)):
        raise ValueError("Personalize pelo menos uma camada, posição ou cor.")
    return {"name": name.strip(), "art": art, "layout": layout, "colors": colors, "soundEffects": sound, "preview": preview}


def _image(archive, entries, source, key, folder):
    from PIL import Image, UnidentifiedImageError

    entry = entries.get(source)
    if entry is None:
        raise ValueError(f"O theme.json aponta para uma imagem que não está no ZIP: {source}.")
    if entry.file_size > MAX_IMAGE:
        raise ValueError(f"A imagem {source} excede o limite de 9 MB.")
    if PurePosixPath(source).suffix.lower() not in IMAGE_EXTENSIONS:
        raise ValueError(f"Use PNG, JPG ou WebP para a imagem {source}.")
    content = archive.read(entry)
    try:
        with Image.open(io.BytesIO(content)) as im:
            extension, mime = IMAGE_TYPES.get(im.format, ("", ""))
            if not extension or im.width * im.height > 12_000_000 or getattr(im, "n_frames", 1) != 1:
                raise ValueError(f"Use uma imagem PNG, JPG ou WebP estática com até 12 megapixels: {source}.")
            im.verify()
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, SyntaxError) as exc:
        raise ValueError(f"Imagem inválida: {source}.") from exc
    filename = key + extension
    (folder / filename).write_bytes(content)
    return filename, mime


def public_theme(theme):
    return {
        "id": theme["id"],
        "name": theme["name"],
        "animation": theme.get("animation", DEFAULT_ANIMATION),
        "previewUrl": f"/api/themes/{theme['id']}/preview" if theme.get("preview") else None,
    }


def get_theme(root, theme_id):
    if not THEME_ID.fullmatch(theme_id):
        raise FileNotFoundError("Tema não encontrado.")
    manifest = json.loads((root / theme_id / "theme.json").read_text(encoding="utf-8"))
    if manifest["id"] != theme_id:
        raise ValueError("Cadastro de tema inválido.")
    return manifest


def list_themes(root):
    if not root.is_dir():
        return []
    themes = []
    for folder in root.iterdir():
        if not THEME_ID.fullmatch(folder.name) or not folder.is_dir():
            continue
        try:
            themes.append(public_theme(get_theme(root, folder.name)))
        except (OSError, ValueError, KeyError):
            continue
    return sorted(themes, key=lambda item: item["name"].casefold())


def _load_catalog(root):
    try:
        return json.loads((root / "catalog.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"categories": {}, "assignments": {}}


def _save_catalog(root, catalog):
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".catalog-", dir=root) as temporary:
        pending = Path(temporary) / "catalog.json"
        pending.write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")
        pending.replace(root / "catalog.json")


def catalog_for_ui(root):
    with _theme_files:
        catalog = _load_catalog(root)
        themes = list_themes(root)
        categories = [{"id": key, "name": name} for key, name in catalog["categories"].items()]
        for theme in themes:
            theme["categoryIds"] = catalog["assignments"].get(theme["id"], [])
    return {"themes": themes, "categories": sorted(categories, key=lambda item: item["name"].casefold()),
            "animations": animation_options()}


def save_category(root, name, category_id=None):
    if not isinstance(name, str) or not 2 <= len(name.strip()) <= 60 or any(ord(c) < 32 for c in name):
        raise ValueError("O nome da categoria precisa ter de 2 a 60 caracteres.")
    name = name.strip()
    with _theme_files:
        catalog = _load_catalog(root)
        categories = catalog["categories"]
        if category_id and category_id not in categories:
            raise FileNotFoundError("Categoria não encontrada.")
        if any(key != category_id and current.casefold() == name.casefold() for key, current in categories.items()):
            raise ValueError("Já existe uma categoria com esse nome.")
        categories[category_id or uuid.uuid4().hex] = name
        _save_catalog(root, catalog)


def delete_category(root, category_id):
    with _theme_files:
        catalog = _load_catalog(root)
        if category_id not in catalog["categories"]:
            raise FileNotFoundError("Categoria não encontrada.")
        del catalog["categories"][category_id]
        for theme_id, ids in list(catalog["assignments"].items()):
            remaining = [item for item in ids if item != category_id]
            if remaining:
                catalog["assignments"][theme_id] = remaining
            else:
                del catalog["assignments"][theme_id]
        _save_catalog(root, catalog)


def set_categories(root, theme_id, category_ids):
    if not isinstance(category_ids, list) or any(not isinstance(key, str) for key in category_ids):
        raise ValueError("Informe uma lista de categorias.")
    with _theme_files:
        get_theme(root, theme_id)
        catalog = _load_catalog(root)
        if any(key not in catalog["categories"] for key in category_ids):
            raise ValueError("Uma das categorias não está mais disponível.")
        if category_ids:
            catalog["assignments"][theme_id] = list(dict.fromkeys(category_ids))
        else:
            catalog["assignments"].pop(theme_id, None)
        _save_catalog(root, catalog)


def _add_import_category(root, theme_id, category_id):
    if not category_id:
        return
    catalog = _load_catalog(root)
    if category_id not in catalog["categories"]:
        raise ValueError("A categoria selecionada não está mais disponível.")
    category_ids = catalog["assignments"].setdefault(theme_id, [])
    if category_id not in category_ids:
        category_ids.append(category_id)
        _save_catalog(root, catalog)


def import_theme(root, payload, animation=DEFAULT_ANIMATION, *, category_id=""):
    if animation not in ANIMATIONS:
        raise ValueError("Escolha Impacto, Vitrine ou Ritmo para o tema.")
    if not 0 < len(payload) <= MAX_UPLOAD:
        raise ValueError("Envie um ZIP de até 20 MB.")
    theme_id = hashlib.sha256(animation.encode("ascii") + b"\0" + payload).hexdigest()[:32]
    root.mkdir(parents=True, exist_ok=True)
    destination = root / theme_id
    with _theme_files:
        existing_id = theme_id
        if animation == DEFAULT_ANIMATION:
            legacy_id = hashlib.sha256(payload).hexdigest()[:32]
            if (root / legacy_id).is_dir():
                existing_id = legacy_id
        if (root / existing_id).is_dir():
            theme = get_theme(root, existing_id)
            if theme.get("l1Layers") or theme["name"] != l1_layers.NAME:
                _add_import_category(root, existing_id, category_id)
                return theme
    try:
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            items = archive.infolist()
            if len(items) > MAX_ZIP_ENTRIES:
                raise ValueError(f"O ZIP tem mais de {MAX_ZIP_ENTRIES} itens. Remova do pacote os arquivos de apoio desnecessários.")
            entries = {}
            for item in items:
                if item.is_dir():
                    continue
                path = PurePosixPath(item.filename)
                if (item.filename != path.as_posix() or path.is_absolute() or ".." in path.parts
                        or "\\" in item.filename or ":" in item.filename or item.flag_bits & 1):
                    raise ValueError("O ZIP contém um caminho inválido ou um arquivo protegido por senha.")
                if item.filename in entries:
                    raise ValueError("O ZIP contém arquivos com nomes duplicados.")
                entries[item.filename] = item
            if "theme.json" not in entries or entries["theme.json"].file_size > 64 * 1024:
                raise ValueError("Inclua theme.json na raiz do ZIP, com até 64 KB.")
            data = _manifest(json.loads(archive.read(entries["theme.json"]).decode("utf-8-sig")))
            # Only the assets named by the manifest are decompressed and copied.
            sources = [*data["art"].values(), data["preview"]]
            images_size = sum(entries[source].file_size for source in sources if source in entries)
            if images_size > MAX_UNPACKED:
                raise ValueError("As imagens usadas pelo tema excedem 48 MB descompactadas. Reduza o tamanho das imagens do theme.json.")

            with tempfile.TemporaryDirectory(prefix=".import-", dir=root) as temporary:
                stage = Path(temporary) / "theme"
                stage.mkdir()
                art = {
                    key: None if source is None else _image(archive, entries, source, key, stage)[0]
                    for key, source in data["art"].items()
                }
                preview = _image(archive, entries, data["preview"], "preview", stage) if data["preview"] else None
                record = {**data, "art": art, "preview": preview, "id": theme_id, "animation": animation}
                if "canva-layers.json" in entries:
                    record["l1Layers"] = l1_layers.read_canva_layers(
                        archive, entries, _image, stage, MAX_UNPACKED - images_size,
                    )
                    record["sourceLayout"] = data["layout"]
                elif data["name"] == l1_layers.NAME:
                    layers = l1_layers.read_layers(archive, entries, _image, stage, MAX_UNPACKED - images_size)
                    if layers:
                        record["l1Layers"] = layers
                        record["layout"] = {**data["layout"], **l1_layers.SCENE_LAYOUT}
                (stage / "theme.json").write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
                with _theme_files:
                    existing = root / existing_id
                    if existing.is_dir():
                        theme = get_theme(root, existing_id)
                        if record.get("l1Layers") and not theme.get("l1Layers"):
                            layers = record["l1Layers"]
                            for layer in layers.values():
                                filename = layer["file"]
                                (stage / filename).replace(existing / filename)
                            theme["l1Layers"] = layers
                            for key, defaults in l1_layers.SCENE_LAYOUT.items():
                                current = theme["layout"].get(key, {})
                                previous = data["layout"].get(key, {})
                                overrides = {field: value for field, value in current.items() if previous.get(field) != value}
                                theme["layout"][key] = {**defaults, **overrides}
                            pending = stage / "theme.json"
                            pending.write_text(json.dumps(theme, ensure_ascii=False), encoding="utf-8")
                            pending.replace(existing / "theme.json")
                        _add_import_category(root, existing_id, category_id)
                        return theme
                    stage.rename(destination)
                    try:
                        _add_import_category(root, theme_id, category_id)
                    except (OSError, ValueError):
                        destination.rename(stage)
                        raise
                    return record
    except (zipfile.BadZipFile, NotImplementedError, RuntimeError, UnicodeError) as exc:
        raise ValueError("O arquivo não é um ZIP de tema válido.") from exc


def delete_theme(root, theme_id):
    base = root.resolve()
    with _theme_files:
        get_theme(base, theme_id)
        source = base / theme_id
        if source.is_symlink() or source.resolve().parent != base:
            raise ValueError("Pasta de tema inválida.")
        catalog = _load_catalog(base)
        temporary = tempfile.TemporaryDirectory(prefix=".delete-", dir=base, ignore_cleanup_errors=True)
        moved = Path(temporary.name) / "theme"
        try:
            source.rename(moved)
            if catalog["assignments"].pop(theme_id, None) is not None:
                _save_catalog(base, catalog)
        except OSError:
            if moved.is_dir():
                moved.rename(source)
            temporary.cleanup()
            raise
    temporary.cleanup()


class ThemeRevisionConflict(ValueError):
    pass


def _editable_theme(theme):
    settings = {key: theme[key] for key in ADJUSTABLE if key != "animation"}
    settings["animation"] = theme.get("animation", DEFAULT_ANIMATION)
    revision_data = {"settings": settings, "art": theme["art"]}
    if theme.get("l1Layers"):
        revision_data["l1Layers"] = theme["l1Layers"]
    revision = hashlib.sha256(json.dumps(revision_data, sort_keys=True).encode("utf-8")).hexdigest()
    return {**public_theme(theme), "settings": settings, "revision": revision}


def _canva_layout(theme):
    groups = {}
    for key, layer in theme.get("l1Layers", {}).items():
        if key.startswith("pdf-"):
            role = key.split("-", 2)[2]
            role = "pricePlate" if role == "priceplate" else role
            if role in BOXES and role != "paper":
                groups.setdefault(role, []).append(layer["box"])
    layout = {}
    for role, boxes in groups.items():
        x = min(box["x"] for box in boxes)
        y = min(box["y"] for box in boxes)
        width = max(box["x"] + box["width"] for box in boxes) - x
        height = max(box["y"] + box["height"] for box in boxes) - y
        box = {"x": x, "y": y, "width": width, "height": height}
        if role in TEXT:
            box["fontSize"] = max(8, min(450, round(height * 1.16, 2)))
        layout[role] = {axis: round(value, 3) for axis, value in box.items()}
    return {**layout, **theme.get("sourceLayout", {})}


def editable_theme(root, theme_id):
    with _theme_files:
        theme = get_theme(root, theme_id)
        art = {key: f"/api/themes/{theme_id}/assets/{key}?file={name}" if name else None
               for key, name in theme["art"].items()}
        layers = {key: {"src": f"/api/themes/{theme_id}/assets/{key}?file={item['file']}",
                        "name": item["name"], "box": item["box"], **({"color": item["color"]} if "color" in item else {})}
                  for key, item in theme.get("l1Layers", {}).items()}
        result = {**_editable_theme(theme), "art": art, "transitionPalette": artwork_palette(root / theme_id, theme)}
        if layers:
            result["l1Layers"] = layers
            if any(key.startswith("pdf-") for key in layers):
                result["canvaLayout"] = _canva_layout(theme)
        return result


def read_art(root, theme_id, layer, version=None):
    with _theme_files:
        theme = get_theme(root, theme_id)
        extra = theme.get("l1Layers", {}).get(layer)
        current = extra["file"] if extra else theme["art"].get(layer)
        if layer not in ART and not extra:
            raise FileNotFoundError
        name = current if version is None else version
        if not name:
            raise FileNotFoundError
        if name != current and not re.fullmatch(re.escape(layer) + r"(?:-[a-zA-Z0-9-]+)?\.(?:png|jpg|webp)", name):
            raise FileNotFoundError
        mime = next((mime for ext, mime in IMAGE_TYPES.values() if name.endswith(ext)), None)
        if not mime:
            raise FileNotFoundError
        return (root / theme_id / name).read_bytes(), mime


def adjustable_layer_keys(theme):
    layers = theme.get("l1Layers", {})
    if any(key.startswith("pdf-") for key in layers):
        return {key for key in layers if key.endswith("-decor")}
    return l1_layers.ADJUSTABLE if layers else ()


def _removable_canva_layers(theme):
    layers = theme.get("l1Layers", {})
    if not any(key.startswith("pdf-") for key in layers):
        return ()
    return _canva_layout(theme).keys() | set(adjustable_layer_keys(theme))


def _with_adjustments(theme, settings):
    if not isinstance(settings, dict) or settings.keys() != set(ADJUSTABLE):
        raise ValueError("Informe os ajustes do tema.")
    animation = settings["animation"]
    if not isinstance(animation, str) or animation not in ANIMATIONS:
        raise ValueError("Escolha uma animação disponível.")
    validation = _manifest({
        "version": 1, "art": theme["art"], **{key: settings[key] for key in ADJUSTABLE if key != "animation"},
    }, adjustable_layer_keys(theme), _removable_canva_layers(theme))
    return {**theme, **{key: validation[key] for key in validation if key in ADJUSTABLE}, "animation": animation}


def save_adjustments(root, theme_id, settings, revision):
    with _theme_files:
        theme = get_theme(root, theme_id)
        if revision != _editable_theme(theme)["revision"]:
            raise ThemeRevisionConflict("O tema foi alterado em outra sessão. Reabra o tema para carregar a versão atual.")
        changed = _with_adjustments(theme, settings)
        folder = root / theme_id
        with tempfile.TemporaryDirectory(prefix=".edit-", dir=folder) as temporary:
            pending = Path(temporary) / "theme.json"
            pending.write_text(json.dumps(changed, ensure_ascii=False, indent=2), encoding="utf-8")
            pending.replace(folder / "theme.json")
        return _editable_theme(changed)


def validate_offer_layout(layout, skin):
    _validate_layout(layout, adjustable_layer_keys(skin))


def snapshot_for_render(root, theme_id, *, adjustments=None, layout_overrides=None):
    with _theme_files:
        theme = get_theme(root, theme_id)
        if adjustments is not None:
            theme = _with_adjustments(theme, adjustments)
        if layout_overrides is not None:
            if not isinstance(layout_overrides, dict) or len(layout_overrides) > 64 or any(
                not isinstance(box, dict) for box in layout_overrides.values()
            ):
                raise ValueError("Os ajustes da prévia são inválidos.")
            layout = dict(theme["layout"])
            for layer, box in layout_overrides.items():
                layout[layer] = {**layout.get(layer, {}), **box}
            settings = _editable_theme(theme)["settings"]
            theme = _with_adjustments(theme, {**settings, "layout": layout})
        art = {key: "theme-" + filename if filename else None for key, filename in theme["art"].items()}
        files = {art[key]: (root / theme_id / filename).read_bytes()
                 for key, filename in theme["art"].items() if filename}
        layers = {}
        for key, entry in theme.get("l1Layers", {}).items():
            filename = entry["file"]
            name = "theme-" + filename
            files[name] = (root / theme_id / filename).read_bytes()
            layers[key] = {**{key: value for key, value in entry.items() if key != "file"}, "src": name}
        transition_palette = artwork_palette(root / theme_id, theme)
    layout = _canva_layout(theme)
    for key, box in theme["layout"].items():
        layout[key] = {**layout.get(key, {}), **box}
    skin = {**{key: theme[key] for key in ("colors", "soundEffects")}, "layout": layout, "art": art, "themeId": theme_id,
            "animation": theme.get("animation", DEFAULT_ANIMATION), "transitionPalette": transition_palette}
    if layers:
        skin["l1Layers"] = layers
    return skin, files
