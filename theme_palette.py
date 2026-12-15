"""Sample the installed artwork for the video transition colors."""

from colorsys import hls_to_rgb, rgb_to_hls
from functools import lru_cache

from PIL import Image


def _sample(path):
    if path is None:
        return []
    try:
        with Image.open(path) as source:
            source.thumbnail((54, 96), Image.Resampling.BOX)
            return [rgb_to_hls(r / 255, g / 255, b / 255)
                    for r, g, b, alpha in source.convert("RGBA").getdata() if alpha >= 192]
    except OSError:
        return []


def _representative(samples, *, away_from=None):
    groups = [[] for _ in range(24)]
    for hue, light, saturation in samples:
        if saturation < .33 or light < .13 or light > .87:
            continue
        if away_from is not None and abs((hue - away_from + .5) % 1 - .5) < .07:
            continue
        groups[round(hue * len(groups)) % len(groups)].append((light, saturation))
    index = max(range(len(groups)), key=lambda i: sum(
        sum(saturation for _, saturation in groups[(i + offset) % len(groups)]) * weight
        for offset, weight in ((-1, .5), (0, 1), (1, .5))
    ))
    nearby = [sample for offset in (-1, 0, 1) for sample in groups[(index + offset) % len(groups)]]
    if len(nearby) < max(2, len(samples) * .025):
        return None
    nearby.sort()
    light, saturation = nearby[len(nearby) // 2]
    return index / len(groups), light, saturation


def _hex(hsl):
    return "#" + "".join(f"{round(channel * 255):02x}" for channel in hls_to_rgb(*hsl))


@lru_cache(maxsize=128)
def _extract(art_files):
    paper = _sample(art_files[0][0])
    ornaments = []
    for path, _modified in art_files[1:]:
        sample = _sample(path)
        ornaments.extend(sample[::max(1, len(sample) // 1200)])
    primary = _representative(paper) or _representative(ornaments)
    if primary is None:
        tones = paper or ornaments
        if not tones:
            return None
        tones.sort(key=lambda tone: tone[1])
        hue, light, saturation = tones[len(tones) // 2]
        return _hex((hue, min(light, .32), saturation)), _hex((hue, min(.91, max(.62, light + .24)), saturation))
    hue, light, saturation = primary
    dark_paper = sum(l < .22 and s < .34 for _, l, s in paper) > len(paper) * .5
    deep = (hue, .115, saturation * .28) if dark_paper else (hue, min(.43, max(.23, light * .77)), saturation)
    accent = _representative(ornaments, away_from=hue) or _representative(paper, away_from=hue)
    accent_hue, accent_light, accent_saturation = accent or primary
    return _hex(deep), _hex((accent_hue, min(.78, max(.58, accent_light + .16)), accent_saturation))


def artwork_palette(folder, theme):
    art = theme["art"]
    layers = theme.get("l1Layers", {})
    names = (
        layers.get("l1-fundo", {}).get("file") or art.get("paper"),
        layers.get("l1-base-cabecalho", {}).get("file") or art.get("headline"),
        layers.get("l1-placa-preco", {}).get("file") or art.get("pricePlate"),
    )
    canva = {key: layer for key, layer in layers.items() if key.startswith("pdf-")}
    if canva:
        def largest(role):
            layers_for_role = [layer for key, layer in canva.items() if key.endswith(f"-{role}")]
            layer = max(layers_for_role, key=lambda item: item["box"]["width"] * item["box"]["height"], default={})
            return layer.get("file")
        names = (theme.get("preview", (None,))[0] if theme.get("preview") else names[0],
                 largest("headline"), largest("priceplate") or largest("price"))
    files = []
    for name in names:
        try:
            path = folder / name if name else None
            files.append((path, path.stat().st_mtime_ns if path else None))
        except OSError:
            files.append((None, None))
    palette = _extract(tuple(files))
    colors = theme.get("colors", {})
    if palette is None and "ink" in colors and "price" in colors:
        return colors["ink"], colors["price"]
    return palette
