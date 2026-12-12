const VERTICAL_OFFER_TEMPLATES = new Set(["OfertaDoDia", "Acougue"]);

const tabPaste = document.getElementById("tabPaste");
const tabAi = document.getElementById("tabAi");
const panelPaste = document.getElementById("panelPaste");
const panelAi = document.getElementById("panelAi");

const audioForm = document.getElementById("audioForm");
const narrationText = document.getElementById("narrationText");
const aiPrompt = document.getElementById("aiPrompt");
const aiTone = document.getElementById("aiTone");
const aiKind = document.getElementById("aiKind");
const aiDuration = document.getElementById("aiDuration");
const aiValidity = document.getElementById("aiValidity");
const aiConditions = document.getElementById("aiConditions");
const aiScriptDetails = document.getElementById("aiScriptDetails");
const aiScriptTitle = document.getElementById("aiScriptTitle");
const aiScriptDirection = document.getElementById("aiScriptDirection");
const aiScriptReview = document.getElementById("aiScriptReview");
const aiScript = document.getElementById("aiScript");
const generateScriptBtn = document.getElementById("generateScriptBtn");
const musicFileInput = document.getElementById("musicFile");
const openSoundtracks = document.getElementById("openSoundtracks");
const uploadMusicFile = document.getElementById("uploadMusicFile");
const clearSoundtrack = document.getElementById("clearSoundtrack");
const selectedSoundtrackName = document.getElementById("selectedSoundtrackName");
const soundtrackDialog = document.getElementById("soundtrackDialog");
const soundtrackDialogStatus = document.getElementById("soundtrackDialogStatus");
const soundtrackDialogList = document.getElementById("soundtrackDialogList");
const openVoices = document.getElementById("openVoices");
const selectedVoiceName = document.getElementById("selectedVoiceName");
const voiceDialog = document.getElementById("voiceDialog");
const voiceDialogList = document.getElementById("voiceDialogList");
const voiceDialogStatus = document.getElementById("voiceDialogStatus");
const voiceSearch = document.getElementById("voiceSearch");
const entrySecondsInput = document.getElementById("entrySeconds");
const duckDbInput = document.getElementById("duckDb");
const suggestEntryBtn = document.getElementById("suggestEntryBtn");

const studioFeedback = document.getElementById("studioFeedback");
const generateAudioBtn = document.getElementById("generateAudioBtn");
const spotOutput = document.getElementById("spotOutput");
const spotPreview = document.getElementById("spotPreview");
const spotDownload = document.getElementById("spotDownload");
const videoTemplate = document.getElementById("videoTemplate");
const themeGallery = document.getElementById("themeGallery");
const themeGalleryEmpty = document.getElementById("themeGalleryEmpty");
const themeGalleryEmptyMessage = document.getElementById("themeGalleryEmptyMessage");
const themeGalleryFeedback = document.getElementById("themeGalleryFeedback");
const studioThemeFilterControl = document.getElementById("studioThemeFilterControl");
const studioThemeFilter = document.getElementById("studioThemeCategoryFilter");
const videoFormat = document.getElementById("videoFormat");
const videoBrand = document.getElementById("videoBrand");
const videoTitle = document.getElementById("videoTitle");
const acougueLogoGroup = document.getElementById("acougueLogoGroup");
const acougueLogo = document.getElementById("acougueLogo");
const offerBadge = document.getElementById("offerBadge");
const videoOffers = document.getElementById("videoOffers");
const videoOffersGroup = document.getElementById("videoOffersGroup");
const videoFeedback = document.getElementById("videoFeedback");
const generateVideoBtn = document.getElementById("generateVideoBtn");
const videoOutput = document.getElementById("videoOutput");
const videoDownload = document.getElementById("videoDownload");
const addProductBtn = document.getElementById("addProductBtn");
const importProductsBtn = document.getElementById("importProductsBtn");
const productCards = document.getElementById("productCards");

const studioUserLabel = document.getElementById("studioUserLabel");
const studioLogoutBtn = document.getElementById("studioLogoutBtn");

let activeMode = "paste";
let currentUser = null;
let scriptContext = null;
let scriptPronunciations = [];
let scriptRequest = null;
let outputUrl = null;
let products = [];
let selectedThemeId = null;
let themeCatalog;
let videoGenerating = false;
let voiceSelection;
let voiceRequest;
let voices = [];
let soundtrackSelection;
let soundtrackRequest;
let suggestingEntry = false;

const outputProducts = document.getElementById("outputProducts");
const outputVoice = document.getElementById("outputVoice");
const monitorImage = document.getElementById("monitorImage");
const monitorPlaceholder = document.getElementById("monitorPlaceholder");
const monitorVideo = document.getElementById("monitorVideo");
const themeMonitor = document.getElementById("themeMonitor");
const studioPreview = createStudioPreview({
  host: document.getElementById("studioMotionPreview"), still: monitorImage, placeholder: monitorPlaceholder,
  toggle: document.getElementById("studioMotionToggle"),
});
const videoProgress = document.getElementById("videoProgress");
const switchMonitorView = document.getElementById("switchMonitorView");
const themePrevious = document.getElementById("themePrevious");
const themeNext = document.getElementById("themeNext");
const productFeedback = document.getElementById("productFeedback");
const steps = [...document.querySelectorAll(".production-steps a")];
const editorSections = steps.map((step) => document.querySelector(step.hash));

function initSession() {
  const raw = sessionStorage.getItem("masteraudio_user");
  if (!raw) {
    window.location.replace("/login");
    return;
  }
  try {
    currentUser = JSON.parse(raw);
    const name = String(currentUser.establishmentName || currentUser.ownerName || "Conta ativa");
    studioUserLabel.textContent = name;
    document.getElementById("studioUserInitial").textContent = [...name.trim()][0]?.toLocaleUpperCase("pt-BR") || "M";
  } catch {
    sessionStorage.removeItem("masteraudio_user");
    window.location.replace("/login");
  }
}

function showFeedback(type, message) {
  studioFeedback.className = `feedback ${type}`;
  studioFeedback.textContent = message;
  studioFeedback.hidden = false;
}

function setLoading(isLoading, label = "Gerando áudio...") {
  generateAudioBtn.disabled = isLoading;
  generateAudioBtn.querySelector(".btn-loader").hidden = !isLoading;
  generateAudioBtn.querySelector(".btn-text").textContent = isLoading ? label : "Gerar prévia de áudio";
}

function invalidateOutput() {
  spotPreview.pause();
  spotOutput.hidden = true;
}

function switchTab(mode) {
  activeMode = mode;
  const isPaste = mode === "paste";

  tabPaste.classList.toggle("active", isPaste);
  tabPaste.setAttribute("aria-selected", String(isPaste));
  panelPaste.hidden = !isPaste;

  tabAi.classList.toggle("active", !isPaste);
  tabAi.setAttribute("aria-selected", String(!isPaste));
  panelAi.hidden = isPaste;
  updateOutputSummary();
  tabPaste.tabIndex = isPaste ? 0 : -1;
  tabAi.tabIndex = isPaste ? -1 : 0;

  studioFeedback.hidden = true;
}

async function showSoundtracks() {
  soundtrackDialogStatus.textContent = "Carregando trilhas…";
  soundtrackDialogStatus.hidden = false;
  soundtrackDialogList.replaceChildren();
  soundtrackDialog.showModal();

  soundtrackRequest ??= readJson("/api/soundtracks").finally(() => { soundtrackRequest = null; });
  try {
    const tracks = await soundtrackRequest;
    if (!soundtrackDialog.open) return;
    soundtrackDialogStatus.textContent = tracks.length ? "" : "Ainda não há trilhas na biblioteca. Você pode enviar um arquivo pelo Studio.";
    soundtrackDialogStatus.hidden = Boolean(tracks.length);

    renderMediaChoices(soundtrackDialogList, tracks, {
      selectedId: soundtrackSelection?.id,
      action: "Usar trilha",
      unavailable: "Prévia indisponível.",
      select(track) {
        musicFileInput.value = "";
        setSoundtrack(track);
        soundtrackDialog.close();
      },
    });
  } catch {
    soundtrackDialogStatus.textContent = "Não foi possível carregar as trilhas. Feche e abra a seleção para tentar novamente.";
  }
}

function selectedMusic() {
  return soundtrackSelection;
}

function setSoundtrack(source) {
  soundtrackSelection = source;
  selectedSoundtrackName.textContent = source?.name || "Sem trilha";
  clearSoundtrack.hidden = !source;
  updateMusicPicker();
  invalidateOutput();
}

function updateMusicPicker() {
  suggestEntryBtn.disabled = suggestingEntry || !selectedMusic();
}

function setVoice(voice) {
  voiceSelection = voice;
  selectedVoiceName.textContent = voice ? voice.name || voice.id : "Nenhuma voz selecionada";
  updateOutputSummary();
  cachedNarration = null;
  invalidateOutput();
}

function renderVoices() {
  const normalize = (value) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR").trim();
  const query = normalize(voiceSearch.value);
  const matches = voices.filter((voice) => normalize(voice.name || voice.id).includes(query));
  voiceDialogStatus.hidden = matches.length > 0;
  voiceDialogStatus.textContent = voices.length ? "Nenhum locutor encontrado com esse nome." : "Nenhuma voz cadastrada no Voz Studio.";
  renderMediaChoices(voiceDialogList, matches, {
    selectedId: voiceSelection?.id,
    action: "Usar voz",
    unavailable: "Amostra indisponível.",
    select(voice) {
      setVoice(voice);
      voiceDialog.close();
    },
  });
}

async function showVoices() {
  voiceSearch.value = "";
  voiceSearch.disabled = true;
  voiceDialogStatus.textContent = "Carregando locutores…";
  voiceDialogStatus.hidden = false;
  clearMediaChoices(voiceDialogList);
  voiceDialog.showModal();

  voiceRequest ??= readJson("/spots/voices").finally(() => { voiceRequest = null; });
  try {
    voices = await voiceRequest;
    if (!voiceDialog.open) return;
    if (voiceSelection && !voices.some(({ id }) => id === voiceSelection.id)) setVoice(undefined);
    renderVoices();
    voiceSearch.disabled = !voices.length;
  } catch {
    voiceDialogStatus.textContent = "Não foi possível carregar as vozes. Confira se o Voz Studio está aberto e tente novamente.";
  }
}

function setVideoLoading(isLoading, label = "") {
  videoGenerating = isLoading;
  generateVideoBtn.disabled = videoGenerating || !selectedThemeId;
  generateVideoBtn.querySelector(".btn-loader").hidden = !isLoading;
  generateVideoBtn.querySelector(".btn-text").textContent = isLoading ? "Gerando vídeo…" : "Gerar vídeo";
  const message = isLoading ? label : "";
  if (videoProgress.textContent !== message) videoProgress.textContent = message;
  videoProgress.hidden = !message;
}

function updateOutputSummary() {
  const offers = getVideoOffers();
  const count = offers.length;
  studioPreview.update(offers, videoBrand.value, videoFormat.value);
  outputProducts.textContent = count ? String(count) : "Nenhum adicionado";
  outputVoice.textContent = voiceSelection ? voiceSelection.name || voiceSelection.id : "Selecione na etapa de locução";
  document.getElementById("monitorFormat").textContent = videoFormat.value;
  const [width, height] = videoFormat.value.split(":").map(Number);
  const frame = document.getElementById("monitorFrame");
  frame.style.setProperty("--preview-ratio", `${width} / ${height}`);
  frame.style.setProperty("--preview-width-ratio", String(width / height));
  const resolved = { products: count > 0, text: activeMode === "ai" || narrationText.value.trim().length >= 5, voice: Boolean(voiceSelection) };
  if (resolved[videoFeedback.dataset.validation]) {
    videoFeedback.hidden = true;
    delete videoFeedback.dataset.validation;
  }
}

function showThemePreview(card) {
  const name = card?.querySelector(".theme-card-name")?.textContent || "";
  const thumbnail = card?.querySelector(".theme-preview img")?.getAttribute("src");
  void studioPreview.select(card?.dataset.themeId, name, thumbnail);
}

function showMonitorVideo(show) {
  monitorVideo.hidden = !show;
  themeMonitor.hidden = show;
  studioPreview.setVisible(!show);
  switchMonitorView.textContent = show ? "Ver prévia do tema" : "Ver vídeo gerado";
  if (!show) monitorVideo.pause();
}

function resetVideoPreview() {
  videoOutput.hidden = true;
  switchMonitorView.hidden = false;
  showMonitorVideo(false);
  if (monitorVideo.hasAttribute("src")) {
    monitorVideo.removeAttribute("src");
    monitorVideo.load();
  }
}

function updateGalleryControls() {
  themePrevious.disabled = themeGallery.scrollLeft <= 1;
  themeNext.disabled = themeGallery.scrollLeft + themeGallery.clientWidth >= themeGallery.scrollWidth - 2;
}

function scrollGallery(direction) {
  themeGallery.scrollBy({
    left: direction * themeGallery.clientWidth * .83,
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  });
}

function ensureThemeVisible(card) {
  const gallery = themeGallery.getBoundingClientRect();
  const item = card.getBoundingClientRect();
  if (item.left < gallery.left) themeGallery.scrollLeft += item.left - gallery.left - 5;
  if (item.right > gallery.right) themeGallery.scrollLeft += item.right - gallery.right + 5;
}

function updateActiveStep() {
  const active = Math.max(0, editorSections.findLastIndex((section) => section.getBoundingClientRect().top <= 115));
  steps.forEach((step, index) => {
    if (index === active) step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
  });
}

function focusEditorField(field) {
  const details = field.closest("details");
  if (details) details.open = true;
  field.focus({ preventScroll: true });
  field.scrollIntoView({ block: "center" });
}

function showProductFeedback(type, message) {
  productFeedback.className = `feedback ${type}`;
  productFeedback.textContent = message;
  productFeedback.hidden = false;
}

function renderProductCards() {
  productCards.innerHTML = products.map((product, index) => `
    <article class="product-card" data-index="${index}" aria-labelledby="productHeading${index}">
      <header class="product-card-heading">
        <strong id="productHeading${index}">Produto ${index + 1}</strong>
        <button type="button" class="remove-product" aria-label="Remover produto ${index + 1}">Remover</button>
      </header>
      <div class="product-thumbnail">
        ${product.imageData ? `<img src="${escapeHtml(product.imageData)}" alt="Imagem do produto ${index + 1}" />` : "<span>Sem foto</span>"}
      </div>
      <div class="product-fields">
        <div class="product-name">
          <label for="productName${index}">Nome do produto</label>
          <input id="productName${index}" type="text" data-field="name" value="${escapeHtml(product.name)}" placeholder="Ex. Arroz Tio João" maxlength="80" />
        </div>
        <div>
          <label for="productPrice${index}">Preço (R$)</label>
          <input id="productPrice${index}" type="text" data-field="price" value="${escapeHtml(product.price)}" placeholder="24,90" inputmode="decimal" />
        </div>
        <div>
          <label for="productSize${index}">Peso ou quantidade</label>
          <input id="productSize${index}" type="text" data-field="size" value="${escapeHtml(product.size)}" placeholder="Ex. 5 kg" maxlength="40" />
        </div>
        ${videoTemplate.value === "Acougue" ? `<div>
          <label for="productUnit${index}">Unidade do preço</label>
          <input id="productUnit${index}" type="text" data-field="acougueUnit" value="${escapeHtml(product.acougueUnit)}" placeholder="Ex. un. ou kg" maxlength="12" />
        </div>` : ""}
      </div>
      <div class="product-image-tools">
        <label class="inline-btn product-image-upload">
          ${product.imageData ? "Trocar foto" : "Enviar foto"}
          <input type="file" data-image-input aria-label="Enviar foto do produto ${index + 1}" accept="image/png,image/jpeg,image/webp" />
        </label>
        <button type="button" class="inline-btn search-product-image"${product.searchingImages ? " disabled" : ""}>${product.searchingImages ? "Buscando fotos…" : "Buscar no Bing Imagens"}</button>
      </div>
      ${product.imageResults?.length ? `<div class="product-image-results">${product.imageResults.map((item, resultIndex) => `<button type="button" class="select-product-image" data-result-index="${resultIndex}"><img src="${escapeHtml(item.imageData)}" alt="${escapeHtml(item.title || `Foto com fundo branco ${resultIndex + 1}`)}" /></button>`).join("")}</div>` : ""}
    </article>
  `).join("");
  document.getElementById("productsEmpty").hidden = products.length > 0;
  updateOutputSummary();
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}

function addProduct(product = {}) {
  products.push({ name: product.name || "", price: product.price ?? "", size: product.size || "", imageData: product.imageData || "" });
  renderProductCards();
}

function importProductList() {
  const lines = videoOffers.value.split(/\r\n|\n|\r|\u2028|\u2029/);
  const parsed = lines.map((line) => ({ line: line.trim(), product: parseProductLine(line) })).filter((item) => item.line);
  const imported = parsed.map((item) => item.product).filter(Boolean);
  if (!imported.length) {
    showProductFeedback("error", `Não consegui ler nenhuma das ${parsed.length || "linhas"} linhas. Use: Arroz Tio João — R$ 24,90 — 5 kg.`);
    return;
  }
  // Remove o card inicial vazio criado para facilitar a entrada manual.
  products = products.filter((product) => product.name.trim() || String(product.price).trim() || product.imageData);
  products.push(...imported);
  renderProductCards();
  const rejectedRows = parsed.filter((item) => !item.product).map((item) => item.line);
  const rejected = rejectedRows.length;
  document.getElementById("importOffers").open = rejected > 0;
  videoOffers.value = rejectedRows.join("\n");
  showProductFeedback("success", `${imported.length} produto(s) adicionados${rejected ? `; ${rejected} linha(s) ignorada(s)` : ""}. Confira os cards abaixo.`);
}

function updateVideoTemplateFields() {
  // Os produtos fazem parte do fluxo para todos os temas, inclusive os personalizados.
  // Alguns layouts prontos podem usar apenas parte dos dados, mas a edição dos cards
  // precisa continuar disponível para o usuário.
  videoOffersGroup.hidden = false;
  const verticalOffer = VERTICAL_OFFER_TEMPLATES.has(videoTemplate.value);
  if (verticalOffer) videoFormat.value = "9:16";
  for (const option of videoFormat.options) {
    option.disabled = verticalOffer && option.value !== "9:16";
  }
  videoTitle.closest(".field-group").hidden = verticalOffer;
  document.getElementById("formatHint").hidden = !verticalOffer;
  acougueLogoGroup.hidden = !verticalOffer;
  themeGalleryEmpty.hidden = themeGallery.childElementCount > 0;
  generateVideoBtn.disabled = videoGenerating || !selectedThemeId;
  renderProductCards();
}

function renderStudioThemes() {
  const { themes, animations } = themeCatalog;
  const category = studioThemeFilter.value;
  const cards = themesInCategory(themes, category).map((theme) => createThemeCard(theme, animations));
  const current = cards.find((card) => card.dataset.themeId === selectedThemeId) || cards[0];
  themeGallery.replaceChildren(...cards);
  document.getElementById("themeCount").textContent = cards.length === 1 ? "1 tema disponível" : `${cards.length} temas disponíveis`;
  document.getElementById("galleryControls").hidden = !cards.length;
  themeGalleryEmptyMessage.textContent = category ? "Nenhum tema nesta categoria." : "Nenhum tema disponível.";
  if (current) {
    current.click();
    ensureThemeVisible(current);
  } else {
    selectedThemeId = null;
    videoTemplate.value = "";
    showThemePreview(null);
    updateVideoTemplateFields();
  }
  updateGalleryControls();
}

async function loadUploadedThemes() {
  try {
    themeCatalog = await themeRequest();
    populateThemeFilter(studioThemeFilter, themeCatalog.categories);
    studioThemeFilterControl.hidden = !themeCatalog.categories.length;
    renderStudioThemes();
    themeGalleryFeedback.hidden = true;
  } catch {
    themeGalleryEmptyMessage.textContent = "A galeria de temas está indisponível.";
    themeGalleryFeedback.textContent = "Atualize a página para tentar carregar os temas novamente.";
    themeGalleryFeedback.hidden = false;
  }
}

function unitFromList(value) {
  const unit = (value || "").trim().toLocaleLowerCase("pt-BR");
  if (/^(?:(?:por|o)\s+|\/\s*)?(?:kg|quilos?|quilogramas?)$/.test(unit)) return "kg";
  if (/^(?:(?:por|o)\s+|\/\s*)?(?:l|litros?)$/.test(unit)) return "L";
  if (/^(?:por\s+|\/\s*)?(?:un\.?|unidades?)$/.test(unit)) return "un.";
  return "";
}

function studioOfferUnit(offer) {
  const explicit = offer.acougueUnit?.trim();
  if (explicit) return unitFromList(explicit) || explicit;
  if (offer.unit && offer.unit !== offer.size && offer.unit !== "unidade") return unitFromList(offer.unit) || offer.unit.trim();
  return unitFromList(offer.size);
}

function getVideoOffers({ forScript = false } = {}) {
  return products
    .map((offer) => ({ ...offer, editorKey: offer, name: offer.name.trim(), price: parsePrice(offer.price),
      unit: studioOfferUnit(offer) || (forScript ? "" : "un."),
    }))
    .filter((offer) => offer.name && Number.isFinite(offer.price));
}

const priceForScript = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: false,
});

function getScriptContext() {
  const cards = getVideoOffers({ forScript: true });
  const offers = cards.length ? cards : videoOffers.value.split(/\r\n|\n|\r|\u2028|\u2029/)
    .map(parseProductLine)
    .filter(Boolean)
    .map((offer) => ({ ...offer, unit: studioOfferUnit(offer) }));
  return JSON.stringify({
    brief: aiPrompt.value.trim(),
    kind: aiKind.value,
    duration: Number(aiDuration.value || 30),
    validity: aiValidity.value.trim(),
    conditions: aiConditions.value.trim(),
    tone: aiTone.value,
    brand: videoBrand.value.trim(),
    title: videoTitle.closest(".field-group").hidden ? "" : videoTitle.value.trim(),
    offers: offers.map((offer) => ({
      name: offer.name.slice(0, 80),
      price: priceForScript.format(offer.price),
      size: (offer.unit && unitFromList(offer.size) === offer.unit ? "" : offer.size || "").trim().slice(0, 40),
      unit: offer.unit.trim().slice(0, 12),
    })),
  });
}

function showScriptDetails({ title, direction, review }) {
  aiScriptTitle.textContent = title;
  aiScriptDirection.textContent = direction;
  aiScriptReview.querySelector("ul").replaceChildren(...review.map((item) => {
    const li = document.createElement("li");
    li.textContent = item;
    return li;
  }));
  aiScriptReview.hidden = !review.length;
  aiScriptDetails.hidden = false;
}

async function getSpokenScript() {
  const text = await generateScript();
  if (/\[[^\]\n]+\]/.test(text)) {
    throw new Error("Preencha os campos entre colchetes no roteiro antes de gerar a voz.");
  }
  return text;
}

async function generateScript({ regenerate = false } = {}) {
  const context = getScriptContext();
  if (!regenerate && scriptContext === context && aiScript.value.trim().length >= 5) {
    return aiScript.value.trim();
  }
  if (scriptRequest && scriptRequest.context !== context) {
    throw new Error("Aguarde o roteiro em andamento e tente novamente.");
  }
  if (!scriptRequest) {
    generateScriptBtn.disabled = true;
    aiScript.readOnly = true;
    generateScriptBtn.textContent = "Gerando roteiro...";
    const request = readJson("/api/audio/script", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: context,
    }).then((result) => {
      const { text, pronunciation = [] } = result;
      if (getScriptContext() !== context) {
        throw new Error("Os dados mudaram durante a geração. Gere o roteiro novamente.");
      }
      aiScript.value = text;
      scriptPronunciations = pronunciation;
      showScriptDetails(result);
      scriptContext = context;
      cachedNarration = null;
      invalidateOutput();
      return text;
    }).finally(() => {
      scriptRequest = null;
      generateScriptBtn.disabled = false;
      aiScript.readOnly = false;
      generateScriptBtn.textContent = "Gerar roteiro com IA";
    });
    scriptRequest = { context, request };
  }
  return scriptRequest.request;
}

async function generateReelForgeVideo() {
  if (videoGenerating || !selectedThemeId) return;
  videoFeedback.hidden = true;
  resetVideoPreview();
  if (!getVideoOffers().length && videoOffers.value.trim()) {
    importProductList();
  }
  const template = videoTemplate.value;
  const payload = {
    template,
    format: videoFormat.value,
    brand: videoBrand.value.trim() || "Minha loja",
    title: videoTitle.value.trim() || "Ofertas da semana",
  };
  if (selectedThemeId) payload.themeId = selectedThemeId;
  payload.offers = getVideoOffers().map(({ editorKey, ...offer }) => {
    if (!selectedThemeId) return offer;
    const visualLayout = studioPreview.getOfferLayout(editorKey);
    return Object.keys(visualLayout).length ? { ...offer, visualLayout } : offer;
  });
  if (!payload.offers.length) {
    showVideoFeedback("error", "Adicione pelo menos um produto com nome e preço.", "products");
    focusEditorField(productCards.querySelector("input[data-field=name]") || addProductBtn);
    return;
  }
  if (template === "MotionAd") payload.subtitle = "Aproveite as melhores ofertas";
  if (template === "AppShowcase") payload.subtitle = "Tudo na palma da sua mão";

  const mode = activeMode;
  const pastedText = narrationText.value.trim();
  if (mode === "paste" && pastedText.length < 5) {
    showVideoFeedback("error", "Cole a narração antes de gerar o vídeo.", "text");
    focusEditorField(narrationText);
    return;
  }
  if (!voiceSelection) {
    showVideoFeedback("error", "Escolha uma voz antes de gerar o vídeo.", "voice");
    focusEditorField(openVoices);
    return;
  }

  const voice = voiceSelection.id;
  const music = selectedMusic();
  setVideoLoading(true, mode === "ai" ? "Preparando roteiro..." : "Gerando narração no Qwen3...");
  try {
    await generationCredits.check();
    const narrationTextValue = mode === "ai" ? await getSpokenScript() : pastedText;
    const voiceText = mode === "ai" ? applyAiPronunciation(narrationTextValue, scriptPronunciations) : narrationTextValue;
    const narration = await generateVoiceWav(voice, voiceText, (message) => setVideoLoading(true, message));
    payload.narrationData = dataUrlFromArrayBuffer(narration.arrayBuffer);
    payload.narrationText = narrationTextValue;
    if (VERTICAL_OFFER_TEMPLATES.has(template)) {
      if (acougueLogo.files[0]) payload.logoData = await dataUrlFromFile(acougueLogo.files[0]);
      if (offerBadge.files[0]) payload.badgeData = await dataUrlFromFile(offerBadge.files[0]);
    }
    if (music instanceof File) payload.musicData = await dataUrlFromFile(music);
    else if (music) payload.soundtrackId = music.id;
    setVideoLoading(true, "Enviando narração e produtos para o ReelForge...");
    const job = await submitVideo(payload);
    let status;
    do {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      status = await readJson(`/api/video/status/${encodeURIComponent(job.jobId)}`);
      setVideoLoading(true, status.message || "Renderizando no ReelForge...");
      if (status.status === "error") throw new Error(status.message || "O ReelForge não conseguiu gerar o vídeo.");
    } while (status.status !== "done");
    videoDownload.href = status.downloadUrl;
    videoOutput.hidden = false;
    monitorVideo.src = status.downloadUrl;
    showMonitorVideo(true);
    showVideoFeedback("success", status.syncMode === "duration"
      ? "Vídeo pronto. As trocas foram distribuídas pela duração da locução. Para sincronizar por produto, mencione os nomes na ordem dos cards."
      : "Vídeo gerado com sucesso.");
  } catch (err) {
    showVideoFeedback("error", err.message || "Erro ao gerar o vídeo.");
  } finally {
    setVideoLoading(false);
    generationCredits.update();
  }
}

async function submitVideo(payload) {
  const body = JSON.stringify(payload);
  const blob = new Blob([body]);
  const partBytes = 3 * 1024 * 1024;
  if (blob.size > 64 * 1024 * 1024) {
    throw new Error("O vídeo excede 64 MB de dados de entrada. Use imagens ou uma trilha menores.");
  }

  let requestBody = body;
  if (blob.size > 4_000_000) {
    const uploadId = crypto.randomUUID().replaceAll("-", "");
    const parts = Math.ceil(blob.size / partBytes);
    for (let index = 0; index < parts; index += 1) {
      setVideoLoading(true, `Enviando parte ${index + 1} de ${parts}…`);
      await readJson(`/api/video/upload/${uploadId}/${index}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: blob.slice(index * partBytes, (index + 1) * partBytes),
      });
    }
    requestBody = JSON.stringify({ uploadId, parts });
  }

  return readJson("/api/video/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Generation-Id": generationCredits.requestId() },
    body: requestBody,
  });
}

function showVideoFeedback(type, message, validation = "") {
  videoFeedback.dataset.validation = validation;
  videoFeedback.className = `feedback ${type}`;
  videoFeedback.textContent = message;
  videoFeedback.hidden = false;
}

function dataUrlFromArrayBuffer(arrayBuffer, mime = "audio/wav") {
  let binary = "";
  const bytes = new Uint8Array(arrayBuffer);
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return `data:${mime};base64,${btoa(binary)}`;
}

function dataUrlFromFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/* ---------- Events ---------- */

tabPaste.addEventListener("click", () => switchTab("paste"));
tabAi.addEventListener("click", () => switchTab("ai"));
tabPaste.parentElement.addEventListener("keydown", (event) => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const mode = event.key === "Home" ? "paste" : event.key === "End" ? "ai" : activeMode === "ai" ? "paste" : "ai";
  switchTab(mode);
  (mode === "paste" ? tabPaste : tabAi).focus();
});

openSoundtracks.addEventListener("click", showSoundtracks);
soundtrackDialog.addEventListener("close", () => {
  if (!soundtrackDialog.open) clearMediaChoices(soundtrackDialogList);
});
uploadMusicFile.addEventListener("click", () => musicFileInput.click());
musicFileInput.addEventListener("change", () => {
  if (musicFileInput.files[0]) setSoundtrack(musicFileInput.files[0]);
});
clearSoundtrack.addEventListener("click", () => {
  musicFileInput.value = "";
  setSoundtrack(undefined);
  openSoundtracks.focus();
});

openVoices.addEventListener("click", showVoices);
voiceSearch.addEventListener("input", renderVoices);
voiceDialog.addEventListener("close", () => {
  if (!voiceDialog.open) clearMediaChoices(voiceDialogList);
});

narrationText.addEventListener("input", () => {
  updateOutputSummary();
  cachedNarration = null;
  invalidateOutput();
});

aiScript.addEventListener("input", () => {
  scriptContext = getScriptContext();
  cachedNarration = null;
  invalidateOutput();
});

generateScriptBtn.addEventListener("click", async () => {
  studioFeedback.hidden = true;
  try {
    await generateScript({ regenerate: true });
    showFeedback("success", "Roteiro pronto. Revise o texto e gere o áudio ou o vídeo.");
  } catch (err) {
    showFeedback("error", err.message);
  }
});

entrySecondsInput.addEventListener("input", invalidateOutput);
duckDbInput.addEventListener("input", invalidateOutput);

suggestEntryBtn.addEventListener("click", async () => {
  const source = selectedMusic();
  if (!source) return;
  studioFeedback.hidden = true;
  suggestingEntry = true;
  updateMusicPicker();
  try {
    const music = await decodeSelectedMusic(source);
    if (source !== selectedMusic()) return;
    const suggested = suggestEntry(music);
    entrySecondsInput.value = suggested;
    invalidateOutput();
    showFeedback("success", `Entrada sugerida em ${String(suggested).replace(".", ",")} s.`);
  } catch (err) {
    showFeedback("error", err.message);
  } finally {
    suggestingEntry = false;
    updateMusicPicker();
  }
});

studioLogoutBtn.addEventListener("click", () => {
  sessionStorage.removeItem("masteraudio_user");
  window.location.replace("/logout");
});

audioForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  studioFeedback.hidden = true;
  invalidateOutput();

  const mode = activeMode;
  const pastedText = narrationText.value.trim();
  if (mode === "paste" && pastedText.length < 5) {
    showFeedback("error", "Cole o texto da narração (mínimo de 5 caracteres).");
    narrationText.focus();
    return;
  }

  if (!voiceSelection) {
    showFeedback("error", "Escolha uma voz do Qwen3 TTS.");
    openVoices.focus();
    return;
  }

  if (!entrySecondsInput.checkValidity() || !duckDbInput.checkValidity()) {
    showFeedback("error", "Informe uma entrada entre 0 e 30 s e redução entre 6 e 36 dB.");
    focusEditorField(entrySecondsInput.checkValidity() ? duckDbInput : entrySecondsInput);
    return;
  }

  const voice = voiceSelection.id;
  const voiceName = voiceSelection.name || voice;
  const music = selectedMusic();
  setLoading(true, mode === "ai" ? "Preparando roteiro..." : "Preparando...");

  try {
    const text = mode === "ai" ? await getSpokenScript() : pastedText;
    const musicBuffer = music ? await decodeSelectedMusic(music) : null;

    const voiceText = mode === "ai" ? applyAiPronunciation(text, scriptPronunciations) : text;
    const narration = await generateVoiceWav(voice, voiceText, (message) => setLoading(true, message));
    if (narration.buffer.duration > 180) {
      throw new Error("Use uma locução de até 3 minutos.");
    }

    let finalBlob;
    if (musicBuffer) {
      setLoading(true, "Mixando música e locução...");
      const wavBuffer = renderSpot(
        musicBuffer,
        narration.buffer,
        Number(entrySecondsInput.value),
        Number(duckDbInput.value)
      );
      finalBlob = new Blob([wavBuffer], { type: "audio/wav" });
    } else {
      finalBlob = new Blob([narration.arrayBuffer], { type: "audio/wav" });
    }

    if (outputUrl) URL.revokeObjectURL(outputUrl);
    outputUrl = URL.createObjectURL(finalBlob);
    spotPreview.src = outputUrl;
    spotDownload.href = outputUrl;
    spotOutput.hidden = false;

    fetch("/api/audio/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cadastroId: currentUser?.id ? Number(currentUser.id) : null,
        mode,
        narration: text,
        background: music?.name || "Sem fundo",
        voice: voiceName,
      }),
    }).catch(() => {});

    showFeedback(
      "success",
      musicBuffer
        ? "Spot mixado com sucesso! Ouça abaixo ou baixe o WAV."
        : "Locução gerada sem música de fundo. Ouça abaixo ou baixe o WAV."
    );
  } catch (err) {
    showFeedback(
      "error",
      err.name === "EncodingError"
        ? "Não consegui abrir esse formato de áudio. Tente MP3 ou WAV."
        : err.message || "Erro ao gerar o áudio."
    );
  } finally {
    setLoading(false);
  }
});

videoTemplate.addEventListener("change", updateVideoTemplateFields);
studioThemeFilter.addEventListener("change", renderStudioThemes);
themeGallery.addEventListener("click", (event) => {
  const card = event.target.closest(".theme-card");
  if (!card) return;
  videoTemplate.value = card.dataset.template;
  selectedThemeId = card.dataset.themeId || null;
  themeGallery.querySelectorAll(".theme-card").forEach((item) => {
    const selected = item === card;
    item.classList.toggle("selected", selected);
    item.setAttribute("aria-checked", String(selected));
    item.tabIndex = selected ? 0 : -1;
  });
  showThemePreview(card);
  showMonitorVideo(false);
  updateVideoTemplateFields();
});
themeGallery.addEventListener("keydown", (event) => {
  const index = [...themeGallery.children].indexOf(event.target);
  if (index < 0) return;
  const count = themeGallery.children.length;
  const destination = {
    ArrowLeft: (index - 1 + count) % count,
    ArrowRight: (index + 1) % count,
    Home: 0,
    End: count - 1,
  }[event.key];
  if (destination === undefined) return;
  event.preventDefault();
  const nextCard = themeGallery.children[destination];
  nextCard.click();
  nextCard.focus({ preventScroll: true });
  ensureThemeVisible(nextCard);
});
themeGallery.addEventListener("scroll", updateGalleryControls, { passive: true });
new ResizeObserver(updateGalleryControls).observe(themeGallery);
themePrevious.addEventListener("click", () => scrollGallery(-1));
themeNext.addEventListener("click", () => scrollGallery(1));
monitorImage.addEventListener("error", () => {
  studioPreview.stillFailed();
});
monitorVideo.addEventListener("error", () => {
  if (videoOutput.hidden) return;
  showMonitorVideo(false);
  switchMonitorView.hidden = true;
  showVideoFeedback("error", "O vídeo está pronto para baixar. O player não conseguiu reproduzi-lo.");
});
switchMonitorView.addEventListener("click", () => showMonitorVideo(monitorVideo.hidden));
for (const input of [acougueLogo, offerBadge]) {
  input.addEventListener("change", () => {
    const filename = input.closest(".file-picker").querySelector(".file-picker-name");
    filename.textContent = input.files[0]?.name || "Nenhum arquivo";
    filename.title = filename.textContent;
    studioPreview.setAsset(input === acougueLogo ? "logo" : "badge", input.files[0]);
  });
}
videoBrand.addEventListener("input", updateOutputSummary);
window.addEventListener("scroll", updateActiveStep, { passive: true });
videoFormat.addEventListener("change", updateOutputSummary);
generateVideoBtn.addEventListener("click", generateReelForgeVideo);
addProductBtn.addEventListener("click", () => {
  addProduct();
  focusEditorField(productCards.lastElementChild.querySelector("input"));
});
importProductsBtn.addEventListener("click", importProductList);
productCards.addEventListener("input", (event) => {
  const card = event.target.closest(".product-card");
  if (!card || !event.target.dataset.field) return;
  const product = products[Number(card.dataset.index)];
  const field = event.target.dataset.field;
  product[field] = event.target.value;
  if (field === "name" && product.imageResults?.length) {
    product.imageResults = [];
    card.querySelector(".product-image-results")?.remove();
  }
  updateOutputSummary();
});
productCards.addEventListener("click", (event) => {
  const card = event.target.closest(".product-card");
  if (!card) return;
  const index = Number(card.dataset.index);
  if (event.target.classList.contains("remove-product")) {
    products[index].imageRequest?.abort();
    products.splice(index, 1);
    renderProductCards();
    (productCards.children[index]?.querySelector(".remove-product") || addProductBtn).focus();
  }
  if (event.target.classList.contains("search-product-image")) {
    const product = products[index];
    if (!product.name.trim()) {
      showProductFeedback("error", "Informe o nome do produto para buscar uma foto.");
      focusEditorField(card.querySelector("input[data-field=name]"));
      return;
    }
    const name = product.name.trim();
    if (product.searchingImages) return;
    product.searchingImages = true;
    product.imageResults = [];
    renderProductCards();
    showProductFeedback("success", `Buscando fotos com fundo branco para ${name}…`);
    const isCurrent = () => products.includes(product) && product.name.trim() === name;
    readJson(`/api/products/search-images?query=${encodeURIComponent(name)}`)
      .then((data) => {
        if (!isCurrent()) return;
        product.imageResults = data.results || [];
        showProductFeedback(
          product.imageResults.length ? "success" : "error",
          product.imageResults.length ? "Escolha uma das fotos com fundo branco." : "O Bing não retornou fotos com fundo branco para este produto.",
        );
      })
      .catch((err) => {
        if (isCurrent()) showProductFeedback("error", err.message);
      })
      .finally(() => {
        product.searchingImages = false;
        if (products.includes(product)) renderProductCards();
      });
  }
  const imageButton = event.target.closest(".select-product-image");
  if (imageButton) {
    const product = products[index];
    const result = product.imageResults?.[Number(imageButton.dataset.resultIndex)];
    if (result) void applyProductImage(product, result.imageData);
  }
});

async function applyProductImage(product, image) {
  product.imageRequest?.abort();
  const request = new AbortController();
  product.imageRequest = request;
  const isCurrent = () => products.includes(product) && product.imageRequest === request;
  showProductFeedback("success", "Removendo o fundo da foto…");
  try {
    const imageData = image instanceof File ? await dataUrlFromFile(image) : image;
    if (!isCurrent()) return;
    const processed = await readJson("/api/video/image", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageData }),
      signal: request.signal,
    });
    if (!isCurrent()) return;
    product.imageData = processed.imageData;
    product.imageResults = [];
    renderProductCards();
    showProductFeedback("success", "Foto adicionada com fundo transparente.");
  } catch (error) {
    if (isCurrent() && error.name !== "AbortError") {
      showProductFeedback("error", error.message || "Não foi possível recortar a foto.");
    }
  } finally {
    if (product.imageRequest === request) delete product.imageRequest;
  }
}

productCards.addEventListener("change", (event) => {
  if (!event.target.matches("[data-image-input]") || !event.target.files[0]) return;
  const card = event.target.closest(".product-card");
  const product = products[Number(card.dataset.index)];
  void applyProductImage(product, event.target.files[0]);
});
updateVideoTemplateFields();
loadUploadedThemes();
window.addEventListener("pageshow", (event) => {
  if (event.persisted) void loadUploadedThemes();
});
addProduct();

initSession();
switchTab(activeMode);
updateActiveStep();
