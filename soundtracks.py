"""Storage for background tracks shared by the MasterAudio Studio."""
import json
import math
from pathlib import Path
import re
import subprocess
import tempfile
import uuid

MAX_UPLOAD = 40 * 1024 * 1024
MAX_SECONDS = 600
TRACK_ID = re.compile(r"[a-f0-9]{32}")
AUDIO_FORMATS = {".mp3": "mp3", ".wav": "wav", ".m4a": "mov"}


def track_path(root, track_id):
    if not TRACK_ID.fullmatch(track_id):
        raise FileNotFoundError("Trilha sonora não encontrada.")
    path = root / track_id / "track.mp3"
    if not path.is_file():
        raise FileNotFoundError("Trilha sonora não encontrada.")
    return path


def list_tracks(root):
    tracks = []
    if not root.is_dir():
        return tracks
    for entry in root.iterdir():
        if not TRACK_ID.fullmatch(entry.name) or not entry.is_dir():
            continue
        try:
            track_path(root, entry.name)
            name = json.loads((entry / "track.json").read_text(encoding="utf-8"))["name"]
        except (FileNotFoundError, ValueError, KeyError):
            continue
        if not isinstance(name, str):
            continue
        tracks.append({
            "id": entry.name,
            "name": name,
            "audioUrl": f"/api/soundtracks/{entry.name}/audio",
        })
    return sorted(tracks, key=lambda track: track["name"].casefold())


def save_track(root, filename, content, ffmpeg, ffprobe):
    extension = Path(filename).suffix.lower()
    name = Path(filename).stem.strip()
    if extension not in AUDIO_FORMATS:
        raise ValueError("Envie a trilha em MP3, WAV ou M4A.")
    if not name or len(name) > 120 or any(ord(char) < 32 for char in name):
        raise ValueError("Use um nome de arquivo com até 120 caracteres.")
    if not 0 < len(content) <= MAX_UPLOAD:
        raise ValueError("Envie uma trilha de até 40 MB.")

    root.mkdir(parents=True, exist_ok=True)
    track_id = uuid.uuid4().hex
    with tempfile.TemporaryDirectory(prefix=".track-", dir=root) as temporary:
        workspace = Path(temporary)
        source = workspace / ("source" + extension)
        target = workspace / "track"
        target.mkdir()
        source.write_bytes(content)
        try:
            options = {"capture_output": True, "check": True,
                       "creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)}
            probe = subprocess.run(
                [ffprobe, "-v", "error", "-protocol_whitelist", "file,pipe", "-f", AUDIO_FORMATS[extension],
                 "-select_streams", "a:0", "-show_entries", "stream=duration:format=duration", "-of", "json", str(source)],
                timeout=20, **options,
            )
            metadata = json.loads(probe.stdout)
            audio = metadata["streams"][0]
            stream_duration = audio.get("duration")
            duration = float(stream_duration if stream_duration not in (None, "N/A") else metadata["format"]["duration"])
        except (subprocess.SubprocessError, KeyError, IndexError, TypeError, ValueError) as exc:
            raise ValueError("Não foi possível ler o áudio. Confira se o arquivo abre normalmente.") from exc
        if not math.isfinite(duration) or not 0.15 <= duration <= MAX_SECONDS:
            raise ValueError("Use uma trilha entre 0,15 segundo e 10 minutos.")
        try:
            subprocess.run(
                [ffmpeg, "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe",
                 "-f", AUDIO_FORMATS[extension], "-i", str(source), "-map", "0:a:0", "-vn", "-sn", "-dn",
                 "-map_metadata", "-1", "-t", str(MAX_SECONDS), "-ar", "44100", "-ac", "2", "-b:a", "128k",
                 "-c:a", "libmp3lame", str(target / "track.mp3")],
                timeout=60, **options,
            )
        except subprocess.SubprocessError as exc:
            raise ValueError("Não foi possível converter a trilha sonora.") from exc
        (target / "track.json").write_text(json.dumps({"name": name}, ensure_ascii=False), encoding="utf-8")
        target.rename(root / track_id)

    return {"id": track_id, "name": name, "audioUrl": f"/api/soundtracks/{track_id}/audio"}
