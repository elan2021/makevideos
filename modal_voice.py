"""Qwen3-TTS API with CPU polling and on-demand GPU synthesis."""

import hmac
import json
import os
import uuid
from pathlib import Path
from time import perf_counter

import modal


QWEN_SOURCE = Path(os.environ.get("QWEN_DEPLOY_SOURCE", "D:/Qwen3-TTS/app"))
VOICE_ROOT = Path("/makevideos-voices")
references = modal.Volume.from_name("makevideos-voice-references", create_if_missing=True)
audio = modal.Volume.from_name("makevideos-voice-audio", create_if_missing=True)
jobs = modal.Dict.from_name("makevideos-voice-jobs", create_if_missing=True)
credentials = modal.Secret.from_name("makevideos-voice")
app = modal.App("makevideos-voice")

web_image = modal.Image.debian_slim(python_version="3.12").pip_install("fastapi")
gpu_image = (
    modal.Image.from_registry("nvidia/cuda:12.8.1-cudnn-devel-ubuntu24.04", add_python="3.12")
    .apt_install("build-essential", "cmake", "git", "libsndfile1")
    .pip_install("gguf==0.19.0", "numpy", "scipy", "soundfile", "tokenizers", "onnxruntime-gpu", "huggingface_hub")
    .run_commands(
        "git clone --depth 1 --branch b10621 https://github.com/ggml-org/llama.cpp.git /tmp/llama",
        "cmake -S /tmp/llama -B /tmp/llama/build -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=89 "
        "-DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_TOOLS=OFF",
        "cmake --build /tmp/llama/build --target llama ggml-cuda --parallel 6",
        "mkdir -p /opt/qwen/qwen3_tts_gguf/inference/bin && cp -a /tmp/llama/build/bin/*.so* /opt/qwen/qwen3_tts_gguf/inference/bin/",
    )
    .run_commands(
        'python -c "from huggingface_hub import snapshot_download; '
        "snapshot_download('Solidaxel/Qwen3-TTS-GGUF', revision='9225eef0babc8dbd2a01ceb7347714385e9f2897', "
        "local_dir='/opt/qwen/model-base', allow_patterns=['embeddings/*', '*.fp16.onnx', "
        "'*.q5_k.gguf', '*.q8_0.gguf', 'tokenizer.json'])\""
    )
    # PyPI switched the default GPU wheel to CUDA 13 in 1.27.
    .pip_install("onnxruntime-gpu==1.26.0")
    .env({
        "PYTHONPATH": "/opt/qwen",
        "LD_LIBRARY_PATH": "/opt/qwen/qwen3_tts_gguf/inference/bin:/usr/local/cuda/lib64:/usr/local/nvidia/lib64",
    })
    .add_local_dir(QWEN_SOURCE / "qwen3_tts_gguf", "/tmp/qwen-src",
                   ignore=["**/bin/**", "**/__pycache__/**", "**/*.pyc"], copy=True)
    .run_commands("cp -a /tmp/qwen-src/. /opt/qwen/qwen3_tts_gguf/ && rm -rf /tmp/qwen-src")
)


def speech_chunks(text, limit=200):
    chunks = []
    current = ""
    for word in text.split():
        if len(word) > limit:
            raise ValueError("Separe palavras muito longas com espaços.")
        if current and len(current) + len(word) + 1 > limit:
            chunks.append(current)
            current = ""
        current = f"{current} {word}".strip()
        if current.endswith((".", "!", "?", ";")):
            chunks.append(current)
            current = ""
    if current:
        chunks.append(current)
    return chunks


@app.cls(image=gpu_image, gpu="L4", cpu=4, memory=8192, timeout=1200,
         volumes={str(VOICE_ROOT): references, "/makevideos-audio": audio})
class Synthesizer:
    @modal.enter()
    def setup(self):
        from qwen3_tts_gguf.inference import TTSEngine

        self.engine = TTSEngine(model_dir="/opt/qwen/model-base", onnx_provider="CUDA", subprocess_decoder=False)

    @modal.method()
    def synthesize(self, job_id, voice, chunks, language, temperature, seed):
        import numpy as np
        import soundfile as sf
        from qwen3_tts_gguf.inference import TTSConfig

        try:
            if not self.engine.ready:
                raise RuntimeError("O modelo Qwen3-TTS não carregou.")
            references.reload()
            stream = self.engine.create_stream(n_ctx=2048)
            if not stream or not stream.set_voice(str(VOICE_ROOT / voice / "anchor.json")):
                raise RuntimeError("Falha ao carregar a voz.")
            started = perf_counter()
            samples = []
            for index, chunk in enumerate(chunks):
                jobs[job_id] = {"status": "running", "message": f"Gerando trecho {index + 1} de {len(chunks)}…"}
                result = stream.clone(chunk, language=language, config=TTSConfig(
                    streaming=False, temperature=temperature, sub_temperature=0.8,
                    seed=seed + index, sub_seed=seed + index, max_steps=750,
                ))
                if result is None or result.audio is None or (result.codes is not None and len(result.codes) >= 750):
                    raise RuntimeError(f"Falha no trecho {index + 1}.")
                if samples:
                    samples.append(np.zeros(6000, dtype=np.float32))
                samples.append(np.asarray(result.audio).reshape(-1))
            waveform = np.concatenate(samples)
            peak = float(np.max(np.abs(waveform)))
            if peak > 0.98:
                waveform *= 0.98 / peak
            sf.write(f"/makevideos-audio/{job_id}.wav", waveform, 24000, subtype="PCM_16")
            audio.commit()
            jobs[job_id] = {"status": "done", "message": "Concluído", "result": {
                "url": f"/outputs/{job_id}.wav", "duration": round(len(waveform) / 24000, 2),
                "elapsed": round(perf_counter() - started, 1),
            }}
        except Exception as exc:
            print(f"Falha de síntese: {exc}")
            message = str(exc) if str(exc).startswith("Falha no trecho ") else "A tarefa de voz falhou."
            jobs[job_id] = {"status": "error", "message": message}


@app.function(image=web_image, secrets=[credentials], volumes={str(VOICE_ROOT): references, "/makevideos-audio": audio},
              max_containers=1)
@modal.asgi_app()
def voice_api():
    from fastapi import Depends, FastAPI, Header, HTTPException
    from fastapi.responses import FileResponse

    token = os.environ["QWEN_STUDIO_TOKEN"]
    if len(token) < 32 or not token.isascii():
        raise RuntimeError("QWEN_STUDIO_TOKEN precisa ter pelo menos 32 caracteres ASCII.")

    def authenticate(authorization: str = Header(default="")):
        if not hmac.compare_digest(authorization.encode(), f"Bearer {token}".encode()):
            raise HTTPException(401, "Acesso ao serviço de voz negado.")

    api = FastAPI(dependencies=[Depends(authenticate)], docs_url=None, redoc_url=None, openapi_url=None)

    def voice_folder(voice):
        try:
            normalized = uuid.UUID(voice).hex
        except ValueError:
            raise HTTPException(404, "Voz não encontrada.") from None
        path = VOICE_ROOT / normalized
        if normalized != voice or not (path / "meta.json").is_file():
            raise HTTPException(404, "Voz não encontrada.")
        return path

    @api.get("/health")
    def health():
        return {"ok": True}

    @api.get("/api/voices")
    def voices():
        references.reload()
        return [json.loads(path.read_text(encoding="utf-8")) for path in
                sorted(VOICE_ROOT.glob("*/meta.json"), key=lambda path: path.stat().st_mtime, reverse=True)]

    @api.get("/media/{voice}/reference.wav")
    def preview(voice: str):
        path = voice_folder(voice) / "reference.wav"
        if not path.is_file():
            raise HTTPException(404, "Amostra indisponível.")
        return FileResponse(path, media_type="audio/wav")

    @api.post("/api/encarteiro/speak")
    @api.post("/api/speak")
    def submit(data: dict):
        voice = str(data.get("voice", ""))
        if not (voice_folder(voice) / "anchor.json").is_file():
            raise HTTPException(404, "Referência da voz indisponível.")
        text = str(data.get("text", "")).strip()
        locale = data.get("locale", "pt-BR")
        language = {"pt-BR": "portuguese", "es-UY": "spanish"}.get(locale)
        try:
            temperature = float(data.get("temperature", 0.82 if data.get("preset") == "expressive" else 0.65))
            seed = int(data.get("seed", 42))
            if not 1 <= len(text) <= 8000 or not language or not 0.3 <= temperature <= 1.2 or not 0 <= seed <= 2147483647:
                raise ValueError
            chunks = speech_chunks(text)
        except (TypeError, ValueError):
            raise HTTPException(400, "Texto ou parâmetros de voz inválidos.") from None
        job_id = uuid.uuid4().hex
        jobs[job_id] = {"status": "running", "message": "Preparando o modelo…"}
        try:
            call = Synthesizer().synthesize.spawn(job_id, voice, chunks, language, temperature, seed)
        except Exception:
            jobs[job_id] = {"status": "error", "message": "Não foi possível iniciar a locução."}
            raise HTTPException(503, "Não foi possível iniciar a locução.") from None
        jobs[f"call:{job_id}"] = call.object_id
        return {"job": job_id}

    @api.get("/api/jobs/{job_id}")
    def status(job_id: str):
        state = jobs.get(job_id)
        if not state or not isinstance(state, dict):
            raise HTTPException(404, "Tarefa não encontrada.")
        if state.get("status") == "running" and (call_id := jobs.get(f"call:{job_id}")):
            try:
                modal.FunctionCall.from_id(call_id).get(timeout=0)
            except TimeoutError:
                return state
            except Exception:
                return {"status": "error", "message": "A tarefa de voz falhou."}
            return jobs.get(job_id, state)
        return state

    @api.get("/outputs/{name}")
    def output(name: str):
        job_id = name.removesuffix(".wav")
        if name != f"{job_id}.wav" or jobs.get(job_id, {}).get("status") != "done":
            raise HTTPException(404, "Áudio indisponível.")
        path = Path("/makevideos-audio") / name
        if not path.is_file():
            audio.reload()
        if not path.is_file():
            raise HTTPException(404, "Áudio indisponível.")
        return FileResponse(path, media_type="audio/wav")

    return api
