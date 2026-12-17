const SAMPLE_RATE = 44100;
const MUSIC_ATTACK = 1.5;
const MUSIC_RELEASE = 0.65;
const OUTRO_HOLD = 1.5;
const OUTRO_FADE = 0.65;

let cachedNarration = null;

const decodedFileCache = new WeakMap();

/* ---------- Web Audio Mixing & Ducking (padrão 5.6s e 12 dB) ---------- */

function suggestEntry(music) {
  const rate = music.sampleRate;
  const signal = music.getChannelData(0);
  const hop = Math.round(rate * 0.025);
  const until = Math.min(10, music.duration * 0.58);
  if (until < 1.3) return Math.max(0, Math.round(until * 10) / 10);

  const energies = [];
  for (let at = 0; at < Math.min(signal.length, (until + 0.5) * rate); at += hop) {
    let sum = 0;
    for (let i = at; i < Math.min(at + hop, signal.length); i += 8) sum += signal[i] ** 2;
    energies.push(Math.sqrt(sum / (hop / 8)));
  }

  const peak = Math.max(...energies, 0.0001);
  let best = Math.min(5.6, until);
  let score = -Infinity;
  for (let i = 38; i < Math.min(energies.length - 8, until / 0.025); i++) {
    const point = i * 0.025;
    const rise = Math.max(0, energies[i] - energies[i - 2]) / peak;
    const prior = (energies[i - 3] + energies[i - 4] + energies[i - 5]) / (3 * peak);
    const candidate = rise * 2 - prior * 0.16 - Math.abs(point - 5.6) * 0.045;
    if (candidate > score) {
      best = point;
      score = candidate;
    }
  }
  return Math.round(best * 10) / 10;
}

function musicEnvelope(time, start, end, total, duck) {
  const attack = Math.max(0, start - MUSIC_ATTACK);
  const release = end + MUSIC_RELEASE;
  let gain = 1;

  if (time >= attack && time < start) {
    const progress = (time - attack) / (start - attack);
    const eased = progress * progress * (3 - 2 * progress);
    gain = duck ** eased;
  } else if (time >= start && time <= end) {
    gain = duck;
  } else if (time > end && time < release) {
    gain = duck + ((1 - duck) * (time - end)) / MUSIC_RELEASE;
  }

  return gain * Math.min(1, time / 0.08, Math.max(0, (total - time) / OUTRO_FADE));
}

function peakOf(buffer) {
  let peak = 0.0001;
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    for (const sample of buffer.getChannelData(channel)) {
      peak = Math.max(peak, Math.abs(sample));
    }
  }
  return peak;
}

function spokenLength(voice, peak) {
  const channels = Array.from({ length: voice.numberOfChannels }, (_, index) => voice.getChannelData(index));
  const frame = Math.round(SAMPLE_RATE * 0.02);
  const floor = Math.max(0.0003, peak * 0.006);

  for (let end = voice.length; end > 0; end -= frame) {
    const start = Math.max(0, end - frame);
    const audible = channels.some((channel) => {
      let energy = 0;
      for (let i = start; i < end; i++) energy += channel[i] ** 2;
      return Math.sqrt(energy / (end - start)) >= floor;
    });
    if (audible) return Math.min(voice.length, end + Math.round(SAMPLE_RATE * 0.12));
  }
  throw new Error("A locução está sem áudio audível.");
}

function renderSpot(music, voice, start, reductionDb) {
  const voicePeak = peakOf(voice);
  const voiceLength = spokenLength(voice, voicePeak);
  const end = start + voiceLength / SAMPLE_RATE;
  const total = end + MUSIC_RELEASE + OUTRO_HOLD + OUTRO_FADE;
  const length = Math.ceil(total * SAMPLE_RATE);
  const voiceOffset = Math.round(start * SAMPLE_RATE);

  const mix = [new Float32Array(length), new Float32Array(length)];
  const duck = 10 ** (-reductionDb / 20);
  const musicGain = Math.min(3, 0.75 / peakOf(music));
  const voiceGain = Math.min(6, 0.84 / voicePeak);
  const overlap = Math.min(Math.round(0.11 * SAMPLE_RATE), Math.floor(music.length / 4));
  const loopLength = music.length - overlap;

  let peak = 0.0001;
  for (let channel = 0; channel < 2; channel++) {
    const bed = music.getChannelData(Math.min(channel, music.numberOfChannels - 1));
    const spoken = voice.getChannelData(Math.min(channel, voice.numberOfChannels - 1));

    for (let i = 0; i < length; i++) {
      const phase = i % loopLength;
      let backing = bed[phase];
      if (i >= loopLength && phase < overlap) {
        const position = phase / overlap;
        backing = bed[loopLength + phase] * (1 - position) + backing * position;
      }

      const voiceIndex = i - voiceOffset;
      const speech =
        voiceIndex >= 0 && voiceIndex < voiceLength
          ? spoken[voiceIndex] * voiceGain * Math.min(1, voiceIndex / 220, (voiceLength - voiceIndex) / 220)
          : 0;

      const value = backing * musicGain * musicEnvelope(i / SAMPLE_RATE, start, end, total, duck) + speech;
      mix[channel][i] = value;
      peak = Math.max(peak, Math.abs(value));
    }
  }

  const wav = new ArrayBuffer(44 + length * 4);
  const header = new DataView(wav);
  for (const [offset, value] of [
    [0, "RIFF"],
    [8, "WAVE"],
    [12, "fmt "],
    [36, "data"],
  ]) {
    for (let i = 0; i < value.length; i++) header.setUint8(offset + i, value.charCodeAt(i));
  }
  header.setUint32(4, wav.byteLength - 8, true);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 2, true);
  header.setUint32(24, SAMPLE_RATE, true);
  header.setUint32(28, SAMPLE_RATE * 4, true);
  header.setUint16(32, 4, true);
  header.setUint16(34, 16, true);
  header.setUint32(40, length * 4, true);

  const scale = Math.min(1, 0.96 / peak) * 32767;
  for (let i = 0; i < length; i++) {
    header.setInt16(44 + i * 4, Math.round(mix[0][i] * scale), true);
    header.setInt16(46 + i * 4, Math.round(mix[1][i] * scale), true);
  }
  return wav;
}

function clearMediaChoices(list) {
  for (const audio of list.querySelectorAll("audio")) audio.pause();
  list.replaceChildren();
}

function renderMediaChoices(list, items, { selectedId, action, unavailable, select }) {
  clearMediaChoices(list);
  list.append(...items.map((item) => {
    const row = document.createElement("li");
    row.className = "media-choice";
    const label = item.name || item.id;
    const name = document.createElement("strong");
    name.textContent = label;
    const fallback = document.createElement("small");
    fallback.className = "field-hint";
    fallback.textContent = unavailable;
    if (item.audioUrl) {
      const preview = document.createElement("audio");
      preview.src = item.audioUrl;
      preview.controls = true;
      preview.preload = "none";
      preview.setAttribute("aria-label", `Prévia de ${label}`);
      preview.addEventListener("play", () => {
        for (const audio of list.querySelectorAll("audio")) {
          if (audio !== preview) audio.pause();
        }
      });
      preview.addEventListener("error", () => preview.replaceWith(fallback), { once: true });
      row.append(name, preview);
    } else {
      row.append(name, fallback);
    }
    const use = document.createElement("button");
    use.type = "button";
    use.className = "inline-btn";
    use.disabled = item.id === selectedId;
    use.textContent = use.disabled ? "Em uso" : action;
    use.setAttribute("aria-label", use.disabled ? `${label} em uso` : `${action} ${label}`);
    use.addEventListener("click", () => select(item));
    row.append(use);
    return row;
  }));
}

async function decodeSelectedMusic(source) {
  if (source instanceof File) return decodeMusicFile(source);
  const response = await (window.studioFetch || fetch)(source.audioUrl);
  if (!response.ok) throw new Error("A trilha selecionada não está mais disponível.");
  return decodeMusicFile(new File([await response.blob()], source.name + ".mp3", { type: "audio/mpeg" }));
}

async function decodeMusicFile(file) {
  if (!file || file.size > 40 * 1024 * 1024) {
    throw new Error("Selecione um áudio de fundo de até 40 MB.");
  }
  if (!decodedFileCache.has(file)) {
    const context = new OfflineAudioContext(2, 1, SAMPLE_RATE);
    const audio = await context.decodeAudioData(await file.arrayBuffer());
    if (audio.duration < 0.15 || audio.duration > 600) {
      throw new Error("Use um áudio de fundo entre 0,15 segundo e 10 minutos.");
    }
    decodedFileCache.set(file, audio);
  }
  return decodedFileCache.get(file);
}

/* ---------- Vozes + Qwen3 TTS local ---------- */

async function readJson(url, options) {
  const response = await (window.studioFetch || fetch)(url, options);
  if (response.ok) return response.json();
  const data = await response.json().catch(() => null);
  const fallback = response.status === 413 ? "O envio excedeu o limite da nuvem."
    : `A requisição falhou (HTTP ${response.status}).`;
  const error = new Error(data?.error || fallback);
  error.status = response.status;
  throw error;
}

async function waitForQwenJob(jobId, onStatus) {
  const startedAt = Date.now();
  const timeoutMs = 10 * 60 * 1000;
  let consecutiveFailures = 0;

  while (Date.now() - startedAt < timeoutMs) {
    let data;
    try {
      data = await readJson(`/spots/voice/${encodeURIComponent(jobId)}`, { cache: "no-store" });
      consecutiveFailures = 0;
    } catch (error) {
      const recoverable = [502, 503, 504].includes(error.status) || error instanceof TypeError;
      if (!recoverable || ++consecutiveFailures > 4) throw error;
      onStatus("Aguardando a resposta do Qwen3 TTS…");
      await new Promise((resolve) => setTimeout(resolve, consecutiveFailures * 2000));
      continue;
    }
    if (data.status === "done" && data.audio) {
      const response = await (window.studioFetch || fetch)(data.audio);
      if (!response.ok) throw new Error("A locução foi concluída, mas o áudio não está disponível.");
      const arrayBuffer = await response.arrayBuffer();
      const buffer = await new OfflineAudioContext(2, 1, SAMPLE_RATE).decodeAudioData(arrayBuffer.slice(0));
      return { buffer, arrayBuffer };
    }
    if (data.status === "error") {
      throw new Error(data.message || "O Qwen3 TTS não conseguiu gerar a locução.");
    }

    onStatus(data.message || "Gerando locução no Qwen3 TTS local...");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  throw new Error("O Qwen3 TTS demorou mais que o esperado para gerar a locução.");
}

function applyAiPronunciation(text, pronunciations) {
  const replacements = new Map();
  for (const { written, spoken } of pronunciations) {
    const term = written.trim().normalize("NFC");
    const reading = spoken.trim().normalize("NFC");
    if (!/^[\p{L}\p{N}][\p{L}\p{N} .'-]{0,79}$/u.test(term) || !/^[\p{L}][\p{L} .'-]{0,79}$/u.test(reading)) continue;
    replacements.set(term.toLocaleLowerCase("pt-BR"), reading);
  }
  if (!replacements.size) return text;
  const terms = [...replacements.keys()].sort((a, b) => b.length - a.length)
    .map((term) => term.replaceAll(".", "\\."));
  const matcher = new RegExp(`(?<![\\p{L}\\p{N}])(?:${terms.join("|")})(?![\\p{L}\\p{N}])`, "giu");
  return text.normalize("NFC").replace(matcher, (term) => {
    const reading = replacements.get(term.toLocaleLowerCase("pt-BR"));
    if (!reading) return term;
    return /^\p{Lu}/u.test(term) ? reading[0].toLocaleUpperCase("pt-BR") + reading.slice(1) : reading;
  });
}

async function generateVoiceWav(voiceId, text, onStatus, { spot = false, reuse = true } = {}) {
  const sig = JSON.stringify([voiceId, text]);
  if (reuse && !spot && cachedNarration?.sig === sig) return cachedNarration;

  onStatus("Gerando locução no Qwen3 TTS local...");
  const response = await (window.studioFetch || fetch)(spot ? "/spots/spot" : "/spots/voice", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(spot && { "X-Generation-Id": generationCredits.requestId() }) },
    body: JSON.stringify({
      text,
      voice: voiceId,
      locale: typeof isSpanish !== "undefined" && isSpanish ? "es-UY" : "pt-BR",
      preset: "stable",
    }),
  });

  if (!response.ok) {
    let errMsg = "Falha ao gerar áudio no Qwen3 TTS local.";
    try {
      const errData = await response.json();
      if (errData.error) errMsg = errData.error;
    } catch {
      // ignore non-JSON body
    }
    throw new Error(errMsg);
  }

  const data = await response.json();
  if (!data.job) throw new Error("O Qwen3 TTS não retornou uma tarefa válida.");
  const narration = await waitForQwenJob(data.job, onStatus);
  cachedNarration = { sig, ...narration };
  return cachedNarration;
}

function combineReviewedSpeech(review) {
  if (review.parts.some(part => part.text !== part.generatedText || !part.audio)) {
    throw new Error("Refaça as frases editadas antes de gerar o vídeo ou baixar a locução.");
  }
  const length = review.parts.reduce((total, part) => total + part.audio.buffer.length, 0);
  const context = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const buffer = context.createBuffer(1, length, SAMPLE_RATE);
  const arrayBuffer = new ArrayBuffer(44 + length * 2);
  const header = new DataView(arrayBuffer);
  for (const [offset, value] of [[0, "RIFF"], [8, "WAVEfmt "], [36, "data"]]) {
    new Uint8Array(arrayBuffer, offset, value.length).set(new TextEncoder().encode(value));
  }
  header.setUint32(4, 36 + length * 2, true);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, SAMPLE_RATE, true);
  header.setUint32(28, SAMPLE_RATE * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  header.setUint32(40, length * 2, true);
  let offset = 0;
  for (const part of review.parts) {
    const samples = part.audio.buffer.getChannelData(0);
    buffer.copyToChannel(samples, 0, offset);
    for (const sample of samples) {
      header.setInt16(44 + offset * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
      offset++;
    }
  }
  return {buffer, arrayBuffer, text: review.parts.map(part => part.text).join(" ")};
}

function encodeSpotMp3(buffer) {
  const left = buffer.getChannelData(0).slice();
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1).slice() : null;
  const transfers = right ? [left.buffer, right.buffer] : [left.buffer];
  return new Promise((resolve, reject) => {
    const worker = new Worker("/spot-mp3-worker.js?v=1", { type: "module" });
    const fail = () => {
      worker.terminate();
      reject(new Error("Não foi possível preparar o MP3."));
    };
    worker.addEventListener("error", fail, { once: true });
    worker.addEventListener("messageerror", fail, { once: true });
    worker.addEventListener("message", ({ data }) => {
      worker.terminate();
      resolve(data);
    }, { once: true });
    worker.postMessage({ left, right, sampleRate: buffer.sampleRate }, transfers);
  });
}
