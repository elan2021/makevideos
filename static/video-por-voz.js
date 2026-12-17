const spotOnly = location.pathname.replace(/\/$/, "") === "/spot-por-voz";
document.documentElement.dataset.studioMode = spotOnly ? "spot" : "video";

const chat = document.querySelector("#chat");
const answer = document.querySelector("#answer");
const input = document.querySelector("#input");
const reviewOffers = document.querySelector("#review-offers");
const review = document.querySelector("#review");
const script = document.querySelector("#script");
const regenerateScript = document.querySelector("#regenerate-script");
const scriptStatus = document.querySelector("#script-status");
const scriptPrice = new Intl.NumberFormat("pt-BR", {
  useGrouping: false, minimumFractionDigits: isChile ? 0 : 2, maximumFractionDigits: isChile ? 0 : 2,
});
let scriptRequest;
let scriptPronunciations = [];
const voice = document.querySelector("#voice");
const listen = document.querySelector("#listen");
const statusLine = document.querySelector("#status");
const login = document.querySelector("#login");
const products = document.querySelector("#products");
const record = document.querySelector("#record");
const segments = document.querySelector("#segments");
const segmentList = document.querySelector("#segment-list");
const soundtrack = document.querySelector("#soundtrack");
const makeSpot = document.querySelector("#make-spot");
const spot = document.querySelector("#spot");
const spotAudio = document.querySelector("#spot-audio");
const spotDownload = document.querySelector("#spot-download");
const spotMp3Download = document.querySelector("#spot-mp3-download");
const retrySpotMp3 = document.querySelector("#retry-spot-mp3");
const spotExportStatus = document.querySelector("#spot-export-status");
const newSpot = document.querySelector("#new-spot");
const mediaDialog = document.querySelector("#media-dialog");
const mediaTitle = document.querySelector("#media-title");
const mediaList = document.querySelector("#media-list");
const mediaStatus = document.querySelector("#media-status");
let selectedVoice;
let selectedTrack;
let parts = [];
let mixedSpot;
let spotCreditRequest;
let spotUrl;
let spotMp3Url;
const generate = document.querySelector("#generate");
const edit = document.querySelector("#edit");
const result = document.querySelector("#result");
const currency = new Intl.NumberFormat(appLocale, {style: "currency", currency: appCurrency, currencyDisplay:"narrowSymbol"});
const offerQuestion = isSpanish ? "¿Cuáles son las ofertas? Escribe un producto por línea, por ejemplo Arroz | 1990 | 5 kg." : "Quais são as ofertas? Você pode dizer várias de uma vez. Por exemplo: “Arroz por R$ 24,90, 5 kg, e Feijão por R$ 8,99, 1 kg”.";
let spoken = false;
let shop = "";
let spotBrief = "";
let offers = [];
const theme = document.querySelector("#theme");
const themeDialog = document.querySelector("#theme-dialog");
const themeStatus = document.querySelector("#theme-status");
const themeList = document.querySelector("#theme-list");
const themeSelection = document.querySelector("#theme-selection");
const themePreview = document.querySelector("#theme-preview");
const reloadThemes = document.querySelector("#reload-themes");
const offerImages = document.querySelector("#offer-images");
const findImages = document.querySelector("#find-images");
const savedPhotos = new Map();
const previewStage = document.querySelector("#preview-stage");
const retryPreview = document.querySelector("#retry-preview");
const confirmPreview = document.querySelector("#confirm-preview");
const offerBadgeUpload = document.querySelector("#offer-badge-upload");
const removeOfferBadge = document.querySelector("#remove-offer-badge");
const offerBadgeStatus = document.querySelector("#offer-badge-status");
let badgeData;
let badgeRequest;
let selectedTheme;
let previewAccepted = false;
let openEditorWhenReady = false;
let videoBusy = false;
let videoSubmission;
let videoJob;
const videoPreview = spotOnly ? null : createStudioPreview({
  host: document.querySelector("#studioMotionPreview"),
  still: themePreview,
  placeholder: document.querySelector("#preview-placeholder"),
  toggle: document.querySelector("#preview-play"),
  onStateChange({ready, editing, failed}) {
    confirmPreview.disabled = !ready || videoBusy;
    retryPreview.hidden = !failed;
    if (editing && previewAccepted) invalidatePreview();
    if (ready && openEditorWhenReady) {
      openEditorWhenReady = false;
      queueMicrotask(() => {
        if (!spot.hidden && !previewStage.hidden && !previewAccepted) videoPreview.setEditing(true);
      });
    }
  },
});
let themes;
let loadingThemes = false;
let pendingPhotos = 0;

function say(text) {
  if (!spoken) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = appLocale;
  window.speechSynthesis.speak(utterance);
}

const messageClock = new Intl.DateTimeFormat(appLocale, {
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function setMessageTime(element) {
  const now = new Date();
  element.dateTime = now.toISOString();
  element.textContent = messageClock.format(now);
}

function message(text, reply = false) {
  const row = document.createElement("p");
  const body = document.createElement("span");
  body.className = "message-text";
  body.textContent = reply ? text : t(text);
  const stamp = document.createElement("time");
  setMessageTime(stamp);
  row.append(body, stamp);
  if (reply) row.className = "reply";
  chat.append(row);
  row.scrollIntoView({block: "nearest"});
  if (!reply) say(body.textContent);
}

function audioTime(seconds) {
  const time = Number.isFinite(seconds) ? Math.floor(seconds) : 0;
  return Math.floor(time / 60) + ":" + String(time % 60).padStart(2, "0");
}

function audioPeaks(samples, count) {
  if (!samples?.length) return [];
  const block = Math.max(1, Math.floor(samples.length / count));
  return Array.from({length: count}, (_, index) => {
    let peak = 0;
    for (let i = index * block; i < Math.min(samples.length, (index + 1) * block); i += 4) {
      peak = Math.max(peak, Math.abs(samples[i]));
    }
    return peak;
  });
}

function createAudioBubble(audio, label) {
  const bubble = document.createElement("div");
  bubble.className = "audio-bubble";
  const play = document.createElement("button");
  play.type = "button";
  play.className = "audio-toggle";
  const track = document.createElement("div");
  track.className = "audio-track";
  const waveform = document.createElement("span");
  waveform.className = "audio-wave";
  waveform.setAttribute("aria-hidden", "true");
  const bars = Array.from({length: 46}, () => document.createElement("span"));
  waveform.append(...bars);
  const seek = document.createElement("input");
  seek.className = "audio-seek";
  seek.type = "range";
  seek.min = "0";
  seek.max = "1000";
  seek.value = "0";
  seek.setAttribute("aria-label", "Posição de reprodução — " + label);
  const details = document.createElement("div");
  details.className = "audio-details";
  const duration = document.createElement("span");
  const stamp = document.createElement("time");
  details.append(duration, stamp);
  track.append(waveform, seek, details);
  const avatar = document.createElement("span");
  avatar.className = "audio-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = "♫";
  bubble.append(play, track, avatar);
  audio.before(bubble);
  bubble.append(audio);
  audio.controls = false;
  audio.hidden = true;

  const clipDuration = () => Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
  function sync() {
    const total = clipDuration();
    const hasDuration = total > 0;
    const progress = hasDuration ? Math.min(1, audio.currentTime / total) : 0;
    const playing = !audio.paused && !audio.ended;
    play.textContent = playing ? "❚❚" : "▶";
    play.setAttribute("aria-label", (playing ? "Pausar " : "Reproduzir ") + label);
    seek.disabled = !hasDuration;
    seek.value = String(Math.round(progress * 1000));
    seek.setAttribute("aria-valuetext", audioTime(audio.currentTime));
    duration.textContent = audioTime(playing || (progress > 0 && progress < 1) ? audio.currentTime : total);
    for (const [index, bar] of bars.entries()) {
      bar.classList.toggle("played", (index + 1) / bars.length <= progress);
    }
  }

  play.addEventListener("click", () => {
    if (!audio.paused) {
      audio.pause();
      return;
    }
    void audio.play().catch(() => { statusLine.textContent = "Não foi possível reproduzir este áudio."; });
  });
  seek.addEventListener("input", () => {
    if (clipDuration()) audio.currentTime = Number(seek.value) / 1000 * clipDuration();
    sync();
  });
  audio.addEventListener("play", () => {
    for (const player of document.querySelectorAll("audio")) if (player !== audio) player.pause();
  });
  for (const event of ["loadedmetadata", "durationchange", "timeupdate", "play", "pause", "ended", "emptied"]) {
    audio.addEventListener(event, sync);
  }
  sync();
  return {
    update(samples, sampleScale = 1) {
      setMessageTime(stamp);
      for (const [index, peak] of audioPeaks(samples, bars.length).entries()) {
        bars[index].style.setProperty("--amplitude", String(Math.max(.14, Math.min(1, peak * sampleScale * 1.35))));
      }
      bubble.hidden = false;
      sync();
    },
  };
}

function showError(error) {
  login.hidden = error.status !== 401;
  statusLine.textContent = error.status === 401
    ? "Entre no Make Videos e volte para esta aba. Suas respostas ficam aqui."
    : error.message || "Tente novamente.";
}

function parseOffer(line) {
  if (isSpanish) return parseProductLine(line.replace(/\s+por\s+(?=\d)/i," $ "));
  const normalized = line
    .replace(/(?:R\$\s*)?\b(\d+)\s+rea(?:l|is)(?:\s+e\s+(\d{1,2})(?:\s+centavos)?)?/i,
      (_, reais, cents) => "R$ " + reais + "," + (cents || "0").padStart(2, "0"))
    .replace(/\s+por\s+(?:R\$\s*|(?=\d))/i, " R$ ")
    .replace(/(R\$\s*[\d.,]+)\s*[,;]\s+(?=\d|[a-z])/i, "$1 — ")
    .replace(/\s*\|\s*$/, "");
  const fields = normalized.match(/^(.+?),\s*(?:R\$\s*)?(\d+(?:,\d{1,2})?)\s*,\s*(.+)$/i);
  return parseProductLine(fields ? [fields[1], fields[2], fields[3]].join(" | ") : normalized);
}

function isReviewRequest(text) {
  const words = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\s]/gu, " ").replace(/\s+/g, " ").trim();
  if (isSpanish && /^(?:revisar(?: ofertas)?|listo|terminar|finalizar|son todas|eso es todo|no hay mas(?: ofertas)?)$/.test(words)) return true;
  return /^(?:(?:ok|pronto|beleza) )?(?:(?:pode )?(?:revisar|finalizar|gerar)(?: (?:o video|as ofertas))?|(?:sao |e )?so (?:essas|esses|isso)(?: mesmo)?|(?:ja )?terminei|acabou|por hoje e so|nao (?:tenho|tem) mais(?: ofertas)?|pronto)$/.test(words);
}

function splitOffers(text) {
  const chunks = text.split(/\r?\n+|\s*;\s*|[.!?]\s+(?=\p{L})/u);
  return chunks.flatMap(chunk => {
    const parts = [];
    let start = 0;
    const boundaries = /(?:,\s*(?:e\s+)?|\s+e\s+)(?=\p{L}[^,;\n.!?]*?(?:R\$|\bpor\s+(?:R\$|\d)|\d+\s+rea(?:l|is)\b))/giu;
    for (const boundary of chunk.matchAll(boundaries)) {
      const candidate = chunk.slice(start, boundary.index);
      if (!parseOffer(candidate)) continue;
      parts.push(candidate);
      start = boundary.index + boundary[0].length;
    }
    const tail = chunk.slice(start);
    const closing = tail.match(/,\s*([^,]+)$/);
    if (closing && isReviewRequest(closing[1])) {
      parts.push(tail.slice(0, closing.index), closing[1]);
    } else {
      parts.push(tail);
    }
    return parts.map(line => line.trim()).filter(Boolean);
  });
}

async function chooseMedia({title, path, current, select, allowNone = false}) {
  mediaTitle.textContent = title;
  mediaStatus.textContent = t("Carregando…");
  clearMediaChoices(mediaList);
  mediaDialog.showModal();
  try {
    const items = await readJson(path);
    if (!mediaDialog.open) return;
    mediaStatus.textContent = items.length ? "" : "Nenhuma opção disponível.";
    renderMediaChoices(mediaList, allowNone ? [{id: "", name: "Sem trilha"}, ...items] : items, {
      selectedId: current?.id ?? (allowNone ? "" : undefined),
      action: "Escolher",
      unavailable: "Prévia indisponível.",
      select(item) {
        select(item);
        mediaDialog.close();
      },
    });
  } catch (error) {
    if (!mediaDialog.open) return;
    mediaStatus.textContent = error.message;
    showError(error);
    if (error.status === 401) {
      const link = login.cloneNode(true);
      link.removeAttribute("id");
      mediaStatus.append(" ", link);
    }
  }
}

mediaDialog.addEventListener("close", () => clearMediaChoices(mediaList));
voice.addEventListener("click", () => chooseMedia({
  title: t("Escolher locutor"), path: "/spots/voices", current: selectedVoice,
  select(item) {
    selectedVoice = item;
    voice.textContent = item.name + " · Trocar locutor";
    resetSegments();
  },
}));
soundtrack.addEventListener("click", () => chooseMedia({
  title: t("Escolher trilha"), path: "/api/soundtracks", current: selectedTrack, allowNone: true,
  select(item) {
    selectedTrack = item.id ? item : undefined;
    soundtrack.textContent = selectedTrack ? item.name + " · Trocar trilha" : "Escolher trilha";
    resetSpot();
  },
}));

function numberWords(value) {
  const small = ["zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "doze", "treze", "quatorze", "quinze", "dezesseis", "dezessete", "dezoito", "dezenove"];
  const tens = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"];
  const hundreds = ["", "cento", "duzentos", "trezentos", "quatrocentos", "quinhentos", "seiscentos", "setecentos", "oitocentos", "novecentos"];
  if (value < 20) return small[value];
  if (value < 100) return tens[Math.floor(value / 10)] + (value % 10 ? " e " + small[value % 10] : "");
  if (value === 100) return "cem";
  if (value < 1000) return hundreds[Math.floor(value / 100)] + (value % 100 ? " e " + numberWords(value % 100) : "");
  if (value > 999999999999) return String(value).split("").map(digit => small[Number(digit)]).join(" ");
  const scale = value < 1e6 ? 1000 : value < 1e9 ? 1e6 : 1e9;
  const whole = Math.floor(value / scale);
  const rest = value % scale;
  const prefix = scale === 1000 ? (whole === 1 ? "mil" : numberWords(whole) + " mil")
    : numberWords(whole) + (scale === 1e6 ? (whole === 1 ? " milhão" : " milhões") : (whole === 1 ? " bilhão" : " bilhões"));
  return prefix + (rest ? (rest < 100 || rest % 100 === 0 ? " e " : " ") + numberWords(rest) : "");
}

function speechPrice(price) {
  const total = Math.round(price * 100);
  const whole = Math.floor(total / 100);
  const cents = total % 100;
  return [
    whole ? numberWords(whole) + (whole === 1 ? " real" : " reais") : "",
    cents ? numberWords(cents) + (cents === 1 ? " centavo" : " centavos") : "",
  ].filter(Boolean).join(" e ") || "zero reais";
}

function spokenLine(text) {
  if (isSpanish) return text;
  const units = {kg: ["quilo", "quilos"], g: ["grama", "gramas"], mg: ["miligrama", "miligramas"],
    l: ["litro", "litros"], ml: ["mililitro", "mililitros"], un: ["unidade", "unidades"], und: ["unidade", "unidades"]};
  return text.replace(/R\$\s*([\d.]+(?:,\d{1,2})?)/gi, (_, price) => speechPrice(parsePrice(price)))
    .replace(/\b(\d+)(?:[,.](\d+))?\s*(kg|mg|g|ml|l|und|un)\b\.?/gi, (_, whole, fraction, unit) => {
      const words = numberWords(Number(whole)) + (fraction ? " vírgula " + [...fraction].map(digit => numberWords(Number(digit))).join(" ") : "");
      return words + " " + units[unit.toLowerCase()][Number(whole) === 1 && !Number(fraction) ? 0 : 1];
    })
    .replace(/\b\d+\b/g, value => numberWords(Number(value)));
}

function updatePreviewOffers() {
  videoPreview.update(offers.map(offer => ({...offer, editorKey: offer})), shop, "9:16");
}

function invalidatePreview() {
  previewAccepted = false;
  videoSubmission = videoJob = undefined;
  generate.textContent = t("Gerar MP4");
  confirmPreview.textContent = t("Confirmar prévia");
  generate.disabled = true;
  result.hidden = true;
}

function showThemePreview() {
  if (!selectedTheme) return;
  invalidatePreview();
  previewStage.hidden = false;
  openEditorWhenReady = false;
  void videoPreview.select(selectedTheme.id, selectedTheme.name, selectedTheme.previewUrl, {});
  openEditorWhenReady = true;
  updatePreviewOffers();
  videoPreview.setVisible(true);
}

function selectTheme(item) {
  selectedTheme = item;
  theme.textContent = t("Trocar tema");
  themeSelection.textContent = "Em uso: " + item.name;
  themeDialog.close();
  showThemePreview();
}

retryPreview.addEventListener("click", showThemePreview);
themePreview.addEventListener("error", () => videoPreview.stillFailed());
function badgeStatus(text) {
  offerBadgeStatus.textContent = text;
  offerBadgeStatus.hidden = !text;
}

offerBadgeUpload.addEventListener("change", async () => {
  const file = offerBadgeUpload.files[0];
  offerBadgeUpload.value = "";
  if (!file || videoBusy) return;
  const extension = file.name.split(".").at(-1).toLowerCase();
  const formats = {png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp"};
  const type = Object.values(formats).includes(file.type) ? file.type : formats[extension];
  if (!type) {
    badgeStatus("Escolha uma imagem PNG, JPG ou WebP.");
    return;
  }
  const request = badgeRequest = Symbol();
  const asset = file.type === type ? file : new Blob([file], {type});
  badgeStatus("Carregando o selo…");
  try {
    const encoded = await readDataUrl(asset);
    await new Promise((resolve, reject) => {
      const preview = new Image();
      preview.onload = resolve;
      preview.onerror = reject;
      preview.src = encoded;
    });
    if (badgeRequest !== request) return;
    badgeData = encoded;
    videoPreview.setAsset("badge", asset);
    removeOfferBadge.hidden = false;
    invalidatePreview();
    badgeStatus("Selo aplicado: " + file.name);
  } catch {
    if (badgeRequest === request) badgeStatus("Não foi possível abrir a imagem do selo.");
  } finally {
    if (badgeRequest === request) badgeRequest = undefined;
  }
});

removeOfferBadge.addEventListener("click", () => {
  badgeRequest = badgeData = undefined;
  videoPreview.setAsset("badge");
  removeOfferBadge.hidden = true;
  invalidatePreview();
  badgeStatus("Selo do tema restaurado.");
});

confirmPreview.addEventListener("click", () => {
  if (pendingPhotos || badgeRequest || videoBusy) {
    statusLine.textContent = t("Aguarde a preparação das imagens.");
    return;
  }
  openEditorWhenReady = false;
  videoPreview.setEditing(false);
  previewAccepted = true;
  confirmPreview.textContent = t("Prévia confirmada");
  generate.disabled = false;
  statusLine.textContent = "";
});

let stopThemeAnimations = () => {};
const galleryThemeDetails = new Map();
const galleryDemoOffer = isSpanish ? {name:"Arroz",size:"1 kg",price:isChile ? 1990 : 29.90,unit:"kg"} : {name: "Carne bovina", size: "Corte bovino", price: 29.90, unit: "kg"};

function animateVisibleThemeCards(cards) {
  if (!cards.length || !window.IntersectionObserver) return;
  const visible = new Set();
  const playing = new Map();
  const unavailable = new Set();

  function stop(card) {
    const state = playing.get(card);
    if (!state) return;
    playing.delete(card);
    state.request.abort();
    state.player?.dispose();
    state.host.remove();
  }

  async function play(card) {
    const {themeId} = card.dataset;
    const request = new AbortController();
    const host = document.createElement("span");
    host.className = "theme-thumb-motion";
    host.inert = true;
    host.setAttribute("aria-hidden", "true");
    card.querySelector(".theme-thumb").append(host);
    const state = {request, host};
    playing.set(card, state);

    const fail = () => {
      if (playing.get(card) !== state) return;
      unavailable.add(card);
      stop(card);
      refresh();
    };

    try {
      const [, details] = await Promise.all([
        loadStudioPreviewPlayer(),
        galleryThemeDetails.get(themeId) ||
          themeRequestJson("/api/themes/" + encodeURIComponent(themeId) + "/adjustments", request.signal),
      ]);
      if (playing.get(card) !== state) return;
      galleryThemeDetails.set(themeId, details);
      const {settings, art, l1Layers, transitionPalette} = details;
      state.player = window.mountStudioPreview(host);
      state.player.draw({
        theme: {...settings, themeId, l1Layers, transitionPalette},
        art,
        offers: [galleryDemoOffer],
        photos: ["/api/themes/preview-product"],
        brand: t("Minha loja"),
        locale: appLocale, currency: currencySymbol,
        format: "9:16",
        playing: true,
      }, () => {
        if (playing.get(card) === state) host.classList.add("is-playing");
      }, fail);
    } catch (error) {
      if (error.name !== "AbortError") fail();
    }
  }

  function refresh() {
    const targets = themeDialog.open && !document.hidden
      ? new Set(cards.filter(card => visible.has(card) && !unavailable.has(card)).slice(0, 6))
      : new Set();
    for (const card of playing.keys()) {
      if (!targets.has(card)) stop(card);
    }
    for (const card of targets) {
      if (!playing.has(card)) void play(card);
    }
  }

  const observer = new IntersectionObserver(entries => {
    for (const {target, isIntersecting, intersectionRatio} of entries) {
      if (isIntersecting && intersectionRatio >= 0.18) visible.add(target);
      else visible.delete(target);
    }
    refresh();
  }, {root: themeDialog, threshold: 0.18});
  for (const card of cards) observer.observe(card);
  document.addEventListener("visibilitychange", refresh);
  stopThemeAnimations = () => {
    observer.disconnect();
    document.removeEventListener("visibilitychange", refresh);
    for (const card of playing.keys()) stop(card);
    stopThemeAnimations = () => {};
  };
}

themeDialog.addEventListener("close", () => stopThemeAnimations());

function renderThemeChoices() {
  stopThemeAnimations();
  const cards = (themes || []).map(item => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "theme-option";
    card.dataset.themeId = item.id;
    card.setAttribute("aria-pressed", String(item.id === selectedTheme?.id));
    const preview = document.createElement("span");
    preview.className = "theme-thumb";
    preview.textContent = "9:16";
    if (item.previewUrl) {
      const image = document.createElement("img");
      image.alt = "";
      image.loading = "lazy";
      image.addEventListener("error", () => { preview.textContent = "Prévia indisponível"; }, {once: true});
      image.src = item.previewUrl;
      preview.replaceChildren(image);
    }
    const label = document.createElement("span");
    label.textContent = item.name;
    card.append(preview, label);
    card.addEventListener("click", () => selectTheme(item));
    return card;
  });
  themeList.replaceChildren(...cards);
  animateVisibleThemeCards(cards);
}

async function loadThemes() {
  if (loadingThemes) return;
  loadingThemes = true;
  reloadThemes.hidden = true;
  themeStatus.textContent = "Carregando temas…";
  try {
    const catalog = await readJson("/api/themes");
    const available = catalog.themes || [];
    const localized = isSpanish ? available.filter(item => String(item.locale || "").startsWith("es-")) : [];
    themes = localized.length ? localized : available.filter(item => (item.locale || "pt-BR") === "pt-BR");
    themeStatus.textContent = themes.length ? "" : "Nenhum tema adicional disponível.";
    if (themeDialog.open) renderThemeChoices();
  } catch (error) {
    themeStatus.textContent = error.message || "Não foi possível carregar os temas.";
    reloadThemes.hidden = false;
    if (error.status === 401) showError(error);
  } finally {
    loadingThemes = false;
  }
}

theme.addEventListener("click", () => {
  themeDialog.showModal();
  renderThemeChoices();
  if (!themes) void loadThemes();
});
reloadThemes.addEventListener("click", loadThemes);

function readDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function photoButton(label, click) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", click);
  return button;
}

function photoCard(offer, index) {
  const card = document.createElement("article");
  const heading = document.createElement("h3");
  heading.textContent = [offer.name, currency.format(offer.price), offer.size].filter(Boolean).join(" · ");
  const preview = document.createElement("img");
  preview.className = "offer-photo";
  preview.alt = "Foto selecionada para " + offer.name;
  const note = document.createElement("p");
  note.setAttribute("role", "status");
  const choices = document.createElement("div");
  choices.className = "photo-choices";
  let photoOptions = [];
  let selectedSource;
  function markPhoto(source) {
    for (const {button, imageData} of photoOptions) {
      button.setAttribute("aria-pressed", String(imageData === source));
    }
  }
  function updatePhoto() {
    preview.hidden = !offer.imageData;
    remove.hidden = !offer.imageData;
    if (offer.imageData) preview.src = offer.imageData;
    else preview.removeAttribute("src");
  }
  async function applyImage(image, source) {
    if (card.inert) return;
    markPhoto(source);
    pendingPhotos++;
    card.inert = true;
    note.textContent = t("Preparando a foto…");
    try {
      const imageData = image instanceof File ? await readDataUrl(image) : image;
      const processed = await readJson("/api/video/image", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({imageData}),
      });
      offer.imageData = processed.imageData;
      savedPhotos.set(offer.name, offer.imageData);
      selectedSource = source;
      updatePhoto();
      if (offers.includes(offer)) { invalidatePreview(); updatePreviewOffers(); }
      note.textContent = t("Foto adicionada.");
    } catch (error) {
      note.textContent = error.message;
      if (error.status === 401) showError(error);
    } finally {
      markPhoto(selectedSource);
      pendingPhotos--;
      card.inert = false;
    }
  }
  async function search() {
    if (searchButton.disabled) return;
    searchButton.disabled = true;
    choices.replaceChildren();
    photoOptions = [];
    note.textContent = "Buscando fotos de " + offer.name + "…";
    try {
      const data = await readJson("/api/products/search-images?query=" + encodeURIComponent(offer.name));
      note.textContent = data.results.length ? "Escolha uma das fotos." : "Nenhuma foto encontrada. Você pode enviar uma imagem.";
      for (const [resultIndex, item] of data.results.entries()) {
        if (!item.imageData || photoOptions.some(option => option.imageData === item.imageData)) continue;
        const button = photoButton("", () => void applyImage(item.imageData, item.imageData));
        const image = document.createElement("img");
        image.alt = item.title || "Opção " + (resultIndex + 1) + " para " + offer.name;
        image.src = item.imageData;
        button.append(image);
        photoOptions.push({button, imageData: item.imageData});
        choices.append(button);
      }
      markPhoto(selectedSource);
    } catch (error) {
      note.textContent = error.message;
      if (error.status === 401) showError(error);
    } finally {
      searchButton.disabled = false;
    }
  }
  const searchButton = photoButton("Buscar fotos", search);
  const remove = photoButton("Remover foto", () => {
    delete offer.imageData;
    savedPhotos.delete(offer.name);
    selectedSource = undefined;
    markPhoto(selectedSource);
    updatePhoto();
    if (offers.includes(offer)) { invalidatePreview(); updatePreviewOffers(); }
    note.textContent = t("Foto removida.");
  });
  const upload = document.createElement("input");
  upload.type = "file";
  upload.accept = "image/png,image/jpeg,image/webp";
  upload.id = "offer-photo-" + index;
  const label = document.createElement("label");
  label.htmlFor = upload.id;
  label.textContent = "Enviar foto de " + offer.name;
  upload.addEventListener("change", () => {
    const file = upload.files[0];
    upload.value = "";
    if (file) void applyImage(file);
  });
  card.append(heading, preview, searchButton, remove, label, upload, note, choices);
  updatePhoto();
  return {card, search, offer};
}

let photoCards = [];
findImages.addEventListener("click", async () => {
  findImages.disabled = true;
  try {
    for (const entry of photoCards) {
      if (products.hidden || !photoCards.includes(entry)) break;
      if (!entry.offer.imageData) await entry.search();
    }
  } finally {
    findImages.disabled = false;
  }
});

function renderOfferPhotos() {
  for (const offer of offers) {
    if (savedPhotos.has(offer.name)) offer.imageData = savedPhotos.get(offer.name);
  }
  photoCards = offers.map((offer, index) => photoCards.find(entry => entry.offer === offer) || photoCard(offer, index));
  offerImages.replaceChildren(...photoCards.map(entry => entry.card));
  products.hidden = !offers.length;
}

function scriptPayload(previous) {
  const brief = [
    "Escreva um roteiro de varejo animado e natural, com uma abertura e um convite final específicos para estas ofertas. " +
      "Use um trecho curto por produto, com nomes na ordem informada. Escreva preços e medidas por extenso para gravação.",
    previous ? "Crie uma nova abordagem. Use a versão anterior abaixo apenas para evitar repetir a abertura e o encerramento:\n" +
      previous.slice(0, 500) + "\n[…]\n" + previous.slice(-280) : "",
  ].filter(Boolean).join("\n\n");
  return {
    brief,
    locale: appLocale,
    kind: "auto",
    duration: Math.max(20, 10 + offers.length * 6),
    brand: shop.slice(0, 60),
    tone: "Locução de varejo animada e natural",
    offers: offers.map(({name, price, size}) => {
      const saleUnit = size.trim().match(/^(?:(?:por|o)\s+|\/\s*)?(kg|quilo|l|litro|un\.?|unidade)$/i);
      return {
        name: name.slice(0, 80),
        price: scriptPrice.format(price),
        size: saleUnit ? "" : size.slice(0, 40),
        unit: saleUnit?.[1] || "",
      };
    }),
  };
}

async function generateAiScript(previous = "") {
  if (scriptRequest || audioBusy || videoBusy || !(spotOnly ? spotBrief : offers.length)) return;
  const request = new AbortController();
  scriptRequest = request;
  script.readOnly = true;
  regenerateScript.disabled = record.disabled = generate.disabled = true;
  scriptStatus.hidden = false;
  scriptStatus.textContent = t("Gerando roteiro com IA…");
  try {
    const payload = spotOnly ? {
      mode: "simple", advertiser: shop, locale: appLocale,
      brief: [
        spotBrief,
        "Use preços e medidas por extenso no texto falado.",
        previous && "Crie outra abertura e outro fechamento em relação a este roteiro: " + previous.slice(0, 350),
      ].filter(Boolean).join("\n\n"),
    } : scriptPayload(previous);
    const result = await readJson(spotOnly ? "/api/audio/advertising-script" : "/api/audio/script", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(payload),
      signal: request.signal,
    });
    if (scriptRequest !== request) return;
    const text = typeof result.text === "string" ? result.text.trim() : "";
    if (text.length < 5 || /\[[^\]\n]+\]/.test(text)) {
      throw new Error("A IA não retornou um roteiro completo. Tente gerar novamente.");
    }
    resetSegments();
    script.value = text;
    scriptPronunciations = Array.isArray(result.pronunciation) ? result.pronunciation : [];
    regenerateScript.textContent = t("Gerar outra versão");
    scriptStatus.hidden = true;
    message("O roteiro está pronto. Confira o texto e escolha o locutor para gravar os trechos.");
  } catch (error) {
    if (scriptRequest !== request) return;
    scriptStatus.textContent = error.message || "Não foi possível gerar o roteiro. Tente novamente.";
    if (error.status === 401) showError(error);
  } finally {
    if (scriptRequest === request) {
      scriptRequest = undefined;
      script.readOnly = false;
      regenerateScript.disabled = record.disabled = false;
      generate.disabled = !previewAccepted;
    }
  }
}

regenerateScript.addEventListener("click", () => generateAiScript(script.value.trim()));

function showReview() {
  answer.hidden = true;
  review.hidden = false;
  script.value = "";
  scriptPronunciations = [];
  regenerateScript.textContent = t("Gerar roteiro com IA");
  void generateAiScript();
}

reviewOffers.addEventListener("click", showReview);

input.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (input.value.trim()) answer.requestSubmit();
});

answer.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  message(text, true);
  input.value = "";
  if (!shop) {
    shop = text.slice(0, 80);
    message(spotOnly
      ? "O que você quer anunciar? Conte as ofertas ou descreva a campanha, incluindo validade e condições se houver."
      : offerQuestion);
    return;
  }
  if (spotOnly) {
    spotBrief = text;
    showReview();
    return;
  }
  const lines = splitOffers(text);
  const shouldReview = lines.length > 0 && isReviewRequest(lines.at(-1));
  if (shouldReview) lines.pop();
  if (!lines.length) {
    if (shouldReview && offers.length) showReview();
    else message(offerQuestion);
    return;
  }
  const items = lines.map(parseOffer);
  if (items.some(item => !item || item.price <= 0)) {
    input.value = text;
    message(isSpanish ? "Escribe el nombre y el precio de cada oferta. Ejemplo: Arroz | 1990 | 5 kg." : "Preciso do nome e do preço de cada oferta. Se for digitar, use “Arroz | 24,90 | 5 kg”.");
    return;
  }
  if (offers.length + items.length > 10) {
    input.value = text;
    message("Este vídeo aceita até dez ofertas. Envie menos linhas ou diga “revisar”.");
    return;
  }
  offers.push(...items);
  renderOfferPhotos();
  reviewOffers.hidden = false;
  if (shouldReview) {
    showReview();
    return;
  }
  message(isSpanish && offers.length < 10
    ? offers.length + (offers.length === 1 ? " oferta registrada." : " ofertas registradas.") + " Agrega otra oferta o escribe «revisar»."
    : offers.length === 10 ? "Dez ofertas registradas. Diga “revisar” para conferir."
    : offers.length + (offers.length === 1 ? " oferta registrada." : " ofertas registradas.") +
      " Envie outra oferta ou diga “são só essas” para revisar.");
});

edit.addEventListener("click", () => {
  scriptRequest?.abort();
  scriptRequest = undefined;
  script.readOnly = false;
  regenerateScript.disabled = record.disabled = false;
  scriptStatus.hidden = true;
  review.hidden = true;
  answer.hidden = false;
  result.hidden = true;
  input.value = spotOnly ? spotBrief : offers.map(({name, price, size}) => [name, currency.format(price), size].filter(Boolean).join(" | ")).join("\n");
  offers = [];
  renderOfferPhotos();
  resetSegments();
  reviewOffers.hidden = true;
  message(spotOnly ? "Edite as instruções do spot e envie para gerar um novo roteiro." : "Edite a lista, envie e diga “revisar” novamente.");
  input.focus();
});

listen.disabled = !window.speechSynthesis;
listen.addEventListener("click", () => {
  spoken = !spoken;
  listen.textContent = spoken ? t("Silenciar guia") : t("Ativar guia falado");
  listen.setAttribute("aria-pressed", String(spoken));
  const latest = [...chat.querySelectorAll("p:not(.reply) .message-text")].at(-1);
  if (spoken && latest) say(latest.textContent);
  else window.speechSynthesis.cancel();
});

function resetSpot() {
  if (spotUrl) URL.revokeObjectURL(spotUrl);
  if (spotMp3Url) URL.revokeObjectURL(spotMp3Url);
  spotUrl = spotMp3Url = undefined;
  spotAudio.removeAttribute("src");
  spotDownload.removeAttribute("href");
  spotMp3Download.removeAttribute("href");
  spotMp3Download.hidden = retrySpotMp3.hidden = spotExportStatus.hidden = true;
  if (spotOnly && !audioBusy) makeSpot.disabled = false;
  mixedSpot = undefined;
  spotCreditRequest = undefined;
  spot.hidden = true;
  openEditorWhenReady = false;
  previewStage.hidden = true;
  invalidatePreview();
  videoPreview?.setVisible(false);
}

function resetSegments() {
  resetSpot();
  for (const part of parts) {
    if (part.url) URL.revokeObjectURL(part.url);
  }
  parts = [];
  segmentList.replaceChildren();
  segments.hidden = true;
}

let audioBusy = false;
async function audioTask(task) {
  if (audioBusy || scriptRequest || videoBusy) return;
  audioBusy = true;
  login.hidden = true;
  for (const element of [voice, script, record, edit, soundtrack, makeSpot]) element.disabled = true;
  segmentList.inert = true;
  generate.disabled = true;
  try {
    await task();
  } catch (error) {
    showError(error);
  } finally {
    audioBusy = false;
    for (const element of [voice, script, record, edit, soundtrack]) element.disabled = false;
    makeSpot.disabled = Boolean(spotOnly && spotUrl);
    segmentList.inert = false;
    generate.disabled = !previewAccepted;
  }
}

async function recordPart(part) {
  const spoken = applyAiPronunciation(spokenLine(part.text.trim()), scriptPronunciations);
  if (!spoken) throw new Error("Digite o texto do trecho antes de gravar.");
  const text = part.text;
  part.note.textContent = t("Gravando…");
  try {
    const narration = await generateVoiceWav(selectedVoice.id, spoken, detail => {
      part.note.textContent = detail;
    }, {reuse: false});
    if (part.url) URL.revokeObjectURL(part.url);
    part.audio = narration;
    part.generatedText = text;
    part.url = URL.createObjectURL(new Blob([narration.arrayBuffer], {type: "audio/wav"}));
    part.player.src = part.url;
    part.bubble.update(narration.buffer.getChannelData(0));
    part.note.textContent = t("Trecho gravado.");
  } catch (error) {
    part.note.textContent = error.message;
    if (error.status === 401) showError(error);
  }
}

function segmentCard(text, index) {
  const row = document.createElement("article");
  const field = document.createElement("textarea");
  field.id = "segment-" + index;
  field.rows = 2;
  field.maxLength = 1000;
  field.value = text;
  const label = document.createElement("label");
  label.htmlFor = field.id;
  label.textContent = "Trecho " + (index + 1);
  const player = document.createElement("audio");
  player.controls = true;
  player.hidden = true;
  const note = document.createElement("p");
  note.setAttribute("role", "status");
  const part = {text, player, note};
  field.addEventListener("input", () => {
    part.text = field.value;
    resetSpot();
    note.textContent = part.text === part.generatedText ? "" : "Regrave para aplicar esta edição.";
  });
  const redo = photoButton("Regravar trecho", () => audioTask(async () => {
    await recordPart(part);
    if (part.text === part.generatedText) resetSpot();
  }));
  row.append(label, field, player, redo, note);
  part.bubble = createAudioBubble(player, "trecho " + (index + 1));
  player.parentElement.hidden = true;
  segmentList.append(row);
  return part;
}

script.addEventListener("input", resetSegments);
review.addEventListener("submit", event => {event.preventDefault(); record.click();});
record.addEventListener("click", () => audioTask(async () => {
  if (!selectedVoice) throw new Error("Escolha um locutor para gravar os trechos.");
  const lines = script.value.trim().split(/\n+/).flatMap(line =>
    [...new Intl.Segmenter(appLocale, {granularity: "sentence"}).segment(line)]
      .map(({segment}) => spokenLine(segment.trim())).filter(Boolean));
  if (!lines.length) throw new Error("Informe ao menos um trecho.");
  resetSegments();
  segments.hidden = false;
  parts = lines.map(segmentCard);
  for (const [index, part] of parts.entries()) {
    statusLine.textContent = "Gravando trecho " + (index + 1) + " de " + parts.length + "…";
    await recordPart(part);
  }
  statusLine.textContent = parts.every(part => part.audio)
    ? "Ouça e revise os trechos antes de gerar o spot."
    : "Regrave os trechos que ficaram sem áudio antes de gerar o spot.";
}));

async function prepareSpotMp3() {
  const source = mixedSpot;
  if (!spotOnly || !source || spotMp3Url) return;
  retrySpotMp3.hidden = true;
  spotExportStatus.hidden = false;
  spotExportStatus.textContent = t("Preparando MP3…");
  try {
    const context = new OfflineAudioContext(2, 1, SAMPLE_RATE);
    const buffer = await context.decodeAudioData(source.wav.slice(0));
    if (mixedSpot !== source) return;
    const mp3 = await encodeSpotMp3(buffer);
    if (mixedSpot !== source) return;
    spotMp3Url = URL.createObjectURL(mp3);
    spotMp3Download.href = spotMp3Url;
    spotMp3Download.hidden = false;
    spotExportStatus.hidden = true;
  } catch {
    if (mixedSpot !== source) return;
    spotExportStatus.textContent = "Não foi possível preparar o MP3. O WAV está disponível.";
    retrySpotMp3.hidden = false;
  }
}

retrySpotMp3.addEventListener("click", prepareSpotMp3);
newSpot.addEventListener("click", () => {
  if (!spotOnly || audioBusy || scriptRequest) return;
  resetSegments();
  chat.replaceChildren();
  shop = spotBrief = script.value = input.value = "";
  scriptPronunciations = [];
  scriptStatus.hidden = true;
  regenerateScript.textContent = t("Gerar roteiro com IA");
  selectedVoice = selectedTrack = undefined;
  voice.textContent = t("Escolher locutor");
  soundtrack.textContent = t("Escolher trilha");
  review.hidden = true;
  answer.hidden = false;
  statusLine.textContent = "";
  login.hidden = true;
  message("Qual é o nome do negócio?");
  input.focus();
});

makeSpot.addEventListener("click", () => audioTask(async () => {
  if (spotOnly && spotUrl) return;
  if (!parts.length) throw new Error("Grave os trechos primeiro.");
  const narration = combineReviewedSpeech({parts});
  if (narration.buffer.duration > 180) throw new Error("Use uma locução de até três minutos.");
  statusLine.textContent = t("Montando o spot…");
  let wav = narration.arrayBuffer;
  if (selectedTrack) {
    const music = await decodeSelectedMusic(selectedTrack);
    wav = renderSpot(music, narration.buffer, 0.5, 18);
  }
  const audioBlob = new Blob([wav], {type: "audio/wav"});
  if (spotOnly) {
    statusLine.textContent = t("Finalizando o spot…");
    spotCreditRequest ??= generationCredits.requestId();
    await readJson("/spots/complete", {
      method: "POST",
      headers: {"X-Generation-Id": spotCreditRequest},
    });
    generationCredits.update();
  }
  resetSpot();
  mixedSpot = {wav, text: parts.map(part => spokenLine(part.text)).join(" ")};
  spotUrl = URL.createObjectURL(audioBlob);
  spotAudio.src = spotDownload.href = spotUrl;
  spotBubble.update(new Int16Array(wav, 44), 1 / 32768);
  spot.hidden = false;
  statusLine.textContent = "";
  if (spotOnly) {
    message("O spot está pronto. Você pode ouvir e baixar o áudio.");
    void prepareSpotMp3();
    return;
  }
  message("O spot está pronto. Ouça o resultado e escolha o tema para gerar o vídeo.");
  if (selectedTheme) showThemePreview();
  if (!themes) void loadThemes();
}));

async function waitForVideo(statusUrl) {
  const deadline = Date.now() + (invitedStudio ? 48 : 30) * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1500));
    const job = await readVideoJson(statusUrl, {cache: "no-store"},
      "A conexão caiu ao consultar o vídeo. Toque em Tentar novamente para acompanhar o mesmo render.", 5);
    if (job.status === "error") {
      videoSubmission = videoJob = undefined;
      throw new Error(job.message || "Não foi possível renderizar.");
    }
    if (job.status === "done" && job.downloadUrl) {
      if (invitedStudio && job.delivery === "pending") {
        if (result.hidden) {
          document.querySelector("#video").src = document.querySelector("#download").href = job.downloadUrl;
          result.hidden = false;
        }
        statusLine.textContent = t("Vídeo pronto. Enviando pelo WhatsApp…");
        continue;
      }
      if (invitedStudio) {
        statusLine.textContent = job.delivery === "sent"
          ? t("Vídeo enviado pelo WhatsApp. Seu convite foi utilizado.")
          : t("Não foi possível confirmar o envio pelo WhatsApp. Baixe o vídeo aqui. Seu convite foi utilizado.");
      }
      return job.downloadUrl;
    }
    statusLine.textContent = job.message || "Renderizando o vídeo…";
  }
  throw new Error("A renderização excedeu o tempo de espera.");
}

generate.addEventListener("click", async () => {
  if (!mixedSpot || !previewAccepted || !selectedTheme || scriptRequest || audioBusy || videoBusy) return;
  if (pendingPhotos || badgeRequest) {
    statusLine.textContent = t("Aguarde a preparação das imagens.");
    return;
  }
  videoBusy = true;
  generate.disabled = edit.disabled = true;
  const fieldsets = [products, ...review.querySelectorAll("fieldset")];
  record.disabled = voice.disabled = script.disabled = true;
  for (const group of fieldsets) group.disabled = true;
  const themeId = selectedTheme.id;
  result.hidden = true;
  login.hidden = true;
  try {
    if (!videoJob) {
      if (!videoSubmission) {
        await generationCredits.check("video");
        const {wav, text} = mixedSpot;
        const narrationData = await readDataUrl(new Blob([wav], {type: "audio/wav"}));
        const videoOffers = offers.map(offer => {
          const visualLayout = videoPreview.getOfferLayout(offer);
          return Object.keys(visualLayout).length ? {...offer, visualLayout} : offer;
        });
        videoSubmission = createVideoSubmission({
          template: "RetailOffers", format: "9:16", locale: appLocale, currency: currencySymbol, themeId,
          brand: shop, title: t("Ofertas da semana"), validity:t("Oferta por tempo limitado"), badge:t("Oferta da semana"), offers: videoOffers, badgeData, narrationData, narrationText: text,
        });
      }
      try {
        const job = await sendVideoSubmission(videoSubmission, detail => { statusLine.textContent = detail; });
        videoJob = job.statusUrl || (job.jobId && "/api/video/status/" + encodeURIComponent(job.jobId));
        if (!videoJob) throw new Error("O renderizador não retornou o identificador do vídeo.");
      } catch (error) {
        if ([400, 404, 413].includes(error.status)) videoSubmission = undefined;
        throw error;
      }
    }
    statusLine.textContent = t("Acompanhando a renderização…");
    const url = await waitForVideo(videoJob);
    document.querySelector("#video").src = url;
    document.querySelector("#download").href = url;
    result.hidden = false;
    videoJob = videoSubmission = undefined;
    generate.textContent = t("Gerar MP4");
    if (invitedStudio) {
      finishInvitation();
      return;
    }
    statusLine.textContent = "";
    message("Seu vídeo está pronto. Você pode assistir ou baixar o MP4.");
  } catch (error) {
    showError(error);
  } finally {
    videoBusy = false;
    generate.textContent = videoJob || videoSubmission ? "Tentar novamente" : "Gerar MP4";
    generate.disabled = !previewAccepted;
    edit.disabled = false;
    record.disabled = voice.disabled = script.disabled = false;
    for (const group of fieldsets) group.disabled = false;
  }
});

const spotBubble = createAudioBubble(spotAudio, "spot completo");
if (spotOnly) {
  document.title = "Spot por voz";
  document.querySelector("#studio-title").textContent = t("Spot por voz");
  const sibling = document.querySelector(".studio-sibling");
  sibling.href = "/studio";
  sibling.textContent = t("Criar vídeo");
  edit.textContent = "Editar anúncio";
  spotDownload.textContent = "Baixar spot WAV";
}
function finishInvitation() {
  products.hidden = review.hidden = answer.hidden = true;
  chat.replaceChildren();
  message("Seu vídeo está pronto. Você pode assistir ou baixar o MP4.");
  result.scrollIntoView({block: "nearest"});
}

async function openInvitation() {
  document.querySelector(".studio-sibling").hidden = true;
  answer.hidden = true;
  statusLine.textContent = t("Verificando convite…");
  try {
    const data = await readJson("/api/credits", {cache: "no-store"});
    if (data.jobId) {
      statusLine.textContent = t("Acompanhando seu vídeo…");
      const url = await waitForVideo("/api/video/status/" + data.jobId);
      document.querySelector("#video").src = document.querySelector("#download").href = url;
      result.hidden = false;
      finishInvitation();
      return;
    }
    if (!data.balance) throw new Error("Este convite está sem saldo. Fale com quem enviou o link.");
    statusLine.textContent = "";
    answer.hidden = false;
    message((isSpanish ? "Puedes generar 1 video. Enviaremos el MP4 al WhatsApp que termina en " : "Você pode gerar 1 vídeo. Vamos enviar o MP4 ao WhatsApp com final ") + data.phoneEnd + ".");
    message("Qual é o nome da sua loja?");
  } catch (error) {
    statusLine.textContent = t(error.message);
  }
}

if (invitedStudio) void openInvitation();
else message(spotOnly ? "Qual é o nome do negócio?" : "Qual é o nome da sua loja?");
