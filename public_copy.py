"""Customer-facing status descriptions for the media and voice services."""
import re

TOOLS = re.compile(
    r"pocket[\s-]*tts|qwen(?:3)?(?:[\s-]*tts)?|reel[l]?forge|remotion|groq(?:_api_key)?|"
    r"voz studio|bing(?: imagens)?|ffmpeg|ffprobe|botasaurus|elevenlabs|whatsmeow",
    re.IGNORECASE,
)


def voice_name(name):
    if isinstance(name, str) and re.fullmatch(r"Cirilo\s*·\s*Pocket TTS\s*\(teste\)", name, re.I):
        return "Cirilo"
    return name


def clean_payload(payload, route):
    if not isinstance(payload, dict):
        return payload
    result = dict(payload)
    state = result.get("status")
    if isinstance(result.get("voice"), dict):
        result["voice"] = {**result["voice"], "name": voice_name(result["voice"].get("name"))}
    is_video = route.startswith("/api/video/")
    is_voice = route.startswith("/spots/")
    for field in ("message", "error", "detail"):
        value = result.get(field)
        if not isinstance(value, str):
            continue
        if state == "error" and is_video:
            result[field] = "Não foi possível gerar o vídeo. Tente novamente."
        elif TOOLS.search(value):
            if field == "error" or state == "error":
                if is_video:
                    result[field] = "Não foi possível gerar o vídeo. Tente novamente."
                elif is_voice:
                    result[field] = "Não foi possível gerar a locução. Tente novamente."
                elif route.startswith("/api/products/"):
                    result[field] = "Não foi possível buscar as imagens. Tente novamente."
                elif route.startswith("/api/audio/"):
                    result[field] = "Não foi possível gerar o roteiro. Tente novamente."
                else:
                    result[field] = "Não foi possível concluir a operação. Tente novamente."
            elif is_video:
                result[field] = "Vídeo na fila." if state == "queued" else "Renderizando o vídeo…"
            elif is_voice:
                segment = re.search(r"trecho\s+(\d+)(?:\s*(?:de|/)\s*(\d+))?", value, re.I)
                result[field] = ("Gerando trecho " + segment[1] +
                                 (" de " + segment[2] if segment[2] else "") + "…" if segment
                                 else "Gerando locução…")
            else:
                result[field] = "Processando…"
    if isinstance(result.get("source"), str) and TOOLS.search(result["source"]):
        result["source"] = "Busca de imagens"
    return result
