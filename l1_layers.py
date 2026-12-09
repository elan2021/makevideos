"""Read the decorative layers of the Carrinho Cheio package."""

import json

NAME = "Preço Baixo Carrinho Cheio - L1"
LAYERS = {
    "fundo": "Fundo", "textura-e-arcos": "Textura e arcos",
    "moeda-superior": "Moeda superior", "moeda-esquerda": "Moeda esquerda", "moeda-direita": "Moeda direita",
    "base-cabecalho": "Base do selo", "texto-cheio": "Cheio", "carrinho": "Carrinho", "preco-baixo": "Preço baixo",
    "placa-nome": "Placa do nome", "placa-preco": "Placa do preço", "circulo-moeda": "Círculo do preço",
    "icone-parcela": "Ícone da etiqueta", "divisor-1": "Divisor esquerdo", "divisor-2": "Divisor direito",
    "telefone-icone": "Ícone de telefone", "localizacao-icone": "Ícone de localização",
    "placa-logo": "Placa da logo", "coracao": "Coração", "enviar": "Enviar", "comentario": "Comentário", "salvar": "Salvar",
}
ADJUSTABLE = {f"l1-{key}" for key in LAYERS} - {
    "l1-fundo", "l1-base-cabecalho", "l1-texto-cheio", "l1-carrinho", "l1-preco-baixo", "l1-placa-preco",
}
SCENE_LAYOUT = {
    "headline": {"x": 159, "y": 142, "width": 651, "height": 595},
    "product": {"x": 43, "y": 713, "width": 455, "height": 670},
    "name": {"x": 516, "y": 898, "width": 371, "height": 78, "fontSize": 57},
    "description": {"x": 516, "y": 984, "width": 371, "height": 44, "fontSize": 34},
    "pricePlate": {"x": 485, "y": 1065, "width": 430, "height": 222},
    "currency": {"x": 516, "y": 1134, "width": 91, "height": 62, "fontSize": 61},
    "price": {"x": 610, "y": 1093, "width": 148, "height": 140, "fontSize": 138},
    "cents": {"x": 756, "y": 1116, "width": 135, "height": 92, "fontSize": 83},
    "unit": {"x": 772, "y": 1218, "width": 120, "height": 50, "fontSize": 41},
    "logo": {"x": 688, "y": 1476, "width": 195, "height": 65},
    "brand": {"x": 683, "y": 1476, "width": 204, "height": 65, "fontSize": 28},
}


def read_layers(archive, entries, image_writer, folder, image_budget):
    manifest = entries.get("layers.json")
    if not manifest or manifest.file_size > 64 * 1024:
        return {}
    description = json.loads(archive.read(manifest).decode("utf-8-sig"))
    if not isinstance(description, dict) or (description.get("width"), description.get("height")) != (1080, 1920):
        raise ValueError("O layers.json do L1 deve usar uma arte de 1080 × 1920.")
    layers = description.get("layers")
    if not isinstance(layers, list):
        raise ValueError("O layers.json do L1 precisa declarar uma lista de camadas.")
    chosen = {}
    budget = 0
    for item in layers:
        if not isinstance(item, dict) or not isinstance(key := item.get("id"), str) or key not in LAYERS:
            continue
        source = item.get("src")
        entry = entries.get(source) if isinstance(source, str) else None
        bounds = [item.get(axis) for axis in ("x", "y", "width", "height")]
        if (key in chosen or entry is None or any(type(n) is not int for n in bounds)
                or not -1080 <= bounds[0] <= 2160 or not -1920 <= bounds[1] <= 3840
                or not 1 <= bounds[2] <= 2160 or not 1 <= bounds[3] <= 3840):
            raise ValueError(f"Camada inválida no layers.json do L1: {key}.")
        budget += entry.file_size
        chosen[key] = source, bounds
    if chosen.keys() != LAYERS.keys() or budget > image_budget:
        raise ValueError("O pacote do L1 está incompleto ou suas camadas usadas excedem o limite descompactado.")
    return {
        f"l1-{key}": {
            "file": image_writer(archive, entries, source, f"l1-{key}", folder)[0],
            "name": LAYERS[key],
            "box": {axis: round(value * scale, 2)
                    for axis, value, scale in zip(("x", "y", "width", "height"), bounds,
                                                   (941/1080, 1672/1920, 941/1080, 1672/1920))},
        }
        for key, (source, bounds) in chosen.items()
    }
