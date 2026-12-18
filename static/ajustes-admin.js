const element = (id) => document.getElementById(id);
const gallery = element("adjustGallery");
const filter = element("adjustFilter");
const editor = element("adjustEditor");
const productForm = element("testProduct");
const settingsForm = element("themeSettings");
const layerSelect = element("editLayer");
const preview = element("adjustPreviewImage");
const previewCaption = element("adjustPreviewCaption");
const previewState = element("adjustPreviewState");
const feedback = element("adjustFeedback");
const renderButton = element("renderAdjustment");
const saveButton = element("saveAdjustment");
const liveSurface = element("liveThemeSurface");
const liveArtwork = element("liveThemeArtwork");
const liveSelection = element("liveLayerSelection");
const liveLayerSelect = element("liveLayerSelect");
const toggleLayerVisibility = element("toggleLayerVisibility");
const playThemeMotion = element("playThemeMotion");
const artboard = { width: 941, height: 1672 };

const layerGroups = [
  ["Produto e preço", {
    product: "Foto do produto", name: "Nome do produto", description: "Descrição",
    pricePlate: "Placa de preço", currency: "Símbolo da moeda", price: "Valor inteiro",
    cents: "Centavos", unit: "Unidade do preço", priceUnderline: "Detalhe da placa",
  }],
  ["Arte e marca", {
    paper: "Fundo", header: "Cabeçalho", headline: "Selo principal / letreiro", cleaver: "Elemento do cabeçalho",
    footer: "Rodapé", badge: "Selo da oferta", logo: "Logo da loja",
    logoBorder: "Moldura da logo", brand: "Nome da loja",
  }],
];
const fieldLabels = { x: "Horizontal (X)", y: "Vertical (Y)", width: "Largura", height: "Altura", fontSize: "Tamanho da fonte" };
const colorLabels = { ink: "Nome e descrição", price: "Valor e centavos", unit: "Unidade" };
const drafts = new Map();
let catalog;
let selectedId = new URLSearchParams(location.search).get("tema");
let selectedDraft;
let previewUrl;
let previewVersion = 0;
let renderedVersion = -1;
let rendering = false;
let liveEditor;
let liveUnavailable = false;
let loadingLiveEditor;
let liveFrame = 0;
let photoUrl;
let gesture;
let playingMotion = false;

const activeLivePreview = () => Boolean(liveEditor && !liveUnavailable && selectedDraft);

function dirty(draft) {
  return JSON.stringify(draft.settings) !== draft.baseline;
}

function updateButtons() {
  renderButton.hidden = activeLivePreview();
  renderButton.disabled = !selectedDraft || rendering;
  renderButton.textContent = rendering ? "Renderizando…" : "Atualizar prévia";
  saveButton.disabled = !selectedDraft || selectedDraft.saving || !dirty(selectedDraft);
  saveButton.textContent = selectedDraft?.saving ? "Salvando…" : "Salvar alterações";
}

function showFeedback(type, message) {
  feedback.className = `feedback ${type}`;
  feedback.textContent = message;
  feedback.hidden = false;
}

function updatePreviewState() {
  previewVersion += 1;
  if (activeLivePreview()) {
    drawLiveSelection();
    scheduleLivePreview();
  }
  else if (renderedVersion >= 0) {
    previewState.textContent = "Dados alterados. Atualize a prévia para conferir.";
    previewState.hidden = false;
  }
  updateButtons();
}

function showArtwork(source, alt, caption) {
  preview.hidden = !source;
  element("adjustPlaceholder").hidden = Boolean(source);
  preview.alt = alt;
  if (source) preview.src = source;
  else preview.removeAttribute("src");
  previewCaption.textContent = caption;
}

function fillLayers(draft) {
  const canva = Object.keys(draft?.l1Layers || {}).some(key => key.startsWith("pdf-"));
  const groups = canva ? layerGroups.map(([label, options]) => [label, Object.fromEntries(
    Object.entries(options).filter(([key]) => key in draft.defaults.layout),
  )]).filter(([, options]) => Object.keys(options).length) : [...layerGroups];
  if (draft?.l1Layers) {
    const entries = Object.entries(draft.l1Layers)
      .filter(([key]) => key in draft.defaults.layout)
      .map(([key, item]) => [key, item.name]);
    if (entries.length) groups.push([canva ? "Elementos da arte" : "Elementos do Carrinho Cheio", Object.fromEntries(entries)]);
  }
  for (const select of [layerSelect, liveLayerSelect]) {
    select.replaceChildren(...groups.map(([label, items]) => {
      const group = document.createElement("optgroup");
      group.label = label;
      group.hidden = canva && label === "Elementos da arte";
      group.append(...Object.entries(items).map(([id, name]) => {
        const option = new Option(name, id);
        option.dataset.label = name;
        return option;
      }));
      return group;
    }));
  }
}

function renderLayer() {
  const layer = layerSelect.value;
  const inherited = selectedDraft.defaults.layout[layer];
  const current = selectedDraft.settings.layout[layer] || {};
  const fields = Object.keys(inherited).map((key) => {
    const wrapper = document.createElement("div");
    wrapper.className = "field-group";
    const input = document.createElement("input");
    input.id = `layer-${key}`;
    input.type = "number";
    input.step = "any";
    [input.min, input.max] = selectedDraft.limits[key];
    input.dataset.key = key;
    input.placeholder = String(inherited[key]);
    input.value = current[key] ?? "";
    const label = document.createElement("label");
    label.htmlFor = input.id;
    label.textContent = fieldLabels[key];
    wrapper.append(label, input);
    return wrapper;
  });

  if (layer === "product") {
    const wrapper = document.createElement("div");
    wrapper.className = "field-group";
    const label = document.createElement("label");
    label.htmlFor = "layer-order";
    label.textContent = "Ordem da foto";
    const select = document.createElement("select");
    select.id = label.htmlFor;
    select.dataset.key = "zIndex";
    select.append(
      new Option("Padrão do tema", ""),
      new Option("Atrás dos textos", "-1"),
      new Option("Na ordem normal", "0"),
    );
    select.value = current.zIndex ?? "";
    wrapper.append(label, select);
    fields.push(wrapper);
  }

  element("layerFields").replaceChildren(...fields);
  element("resetLayer").disabled = !Object.keys(current).length;
  layerSelect.dataset.layer = layer;
  liveLayerSelect.value = layer;
  updateLayerVisibility();
  drawLiveSelection();
}

function layerBox(layer) {
  return { ...selectedDraft.defaults.layout[layer], ...selectedDraft.settings.layout[layer] };
}

function updateLayerVisibility() {
  const hidden = selectedDraft.settings.layout[layerSelect.value]?.hidden === true;
  toggleLayerVisibility.hidden = !selectedDraft.isCanva;
  toggleLayerVisibility.disabled = playingMotion;
  toggleLayerVisibility.textContent = hidden ? "Restaurar elemento" : "Excluir elemento";
  for (const select of [layerSelect, liveLayerSelect]) {
    for (const option of select.options) {
      option.textContent = option.dataset.label + (selectedDraft.settings.layout[option.value]?.hidden ? " (excluído)" : "");
    }
  }
}

toggleLayerVisibility.addEventListener("click", () => {
  if (!activeLivePreview() || !selectedDraft.isCanva || playingMotion) return;
  const layer = layerSelect.value;
  const layout = selectedDraft.settings.layout;
  const settings = { ...layout[layer] };
  if (settings.hidden) delete settings.hidden;
  else settings.hidden = true;
  if (Object.keys(settings).length) layout[layer] = settings;
  else delete layout[layer];
  renderLayer();
  updatePreviewState();
});

let selectionFrame = 0;
function refreshLiveSelection() {
  if (!activeLivePreview() || selectionFrame) return;
  selectionFrame = requestAnimationFrame(() => {
    selectionFrame = 0;
    drawLiveSelection();
  });
}

const measureArtwork = createArtworkBounds(refreshLiveSelection);

function selectedArtwork(layer) {
  const key = CSS.escape(layer);
  const element = liveArtwork.querySelector(`[data-theme-layer="${key}"], [data-l1-part="${key}"]`);
  if (!element) return null;
  const role = `-${layer.toLowerCase()}`;
  const hasParts = selectedDraft.isCanva && layer === "headline"
    && Object.keys(selectedDraft.l1Layers).filter(id => id.endsWith(role)).length > 1;
  if (hasParts) return null;
  const visual = measureArtwork(element);
  return visual ? { visual, element: element.getBoundingClientRect() } : null;
}

function drawLiveSelection() {
  if (!activeLivePreview()) return;
  const layer = layerSelect.value;
  if (selectedDraft.settings.layout[layer]?.hidden) {
    liveSelection.hidden = true;
    return;
  }
  const area = liveSurface.getBoundingClientRect();
  const artwork = selectedArtwork(layer);
  const box = layerBox(layer);
  const visual = artwork?.visual ?? new DOMRect(
    area.left + box.x * area.width / artboard.width,
    area.top + box.y * area.height / artboard.height,
    box.width * area.width / artboard.width,
    box.height * area.height / artboard.height,
  );
  const left = Math.max(visual.left, area.left);
  const top = Math.max(visual.top, area.top);
  const right = Math.min(visual.right, area.right);
  const bottom = Math.min(visual.bottom, area.bottom);
  liveSelection.hidden = !Number.isFinite(left + top + right + bottom) || right <= left || bottom <= top;
  if (liveSelection.hidden) return;
  Object.assign(liveSelection.style, {
    left: (left - area.left) + "px", top: (top - area.top) + "px",
    width: (right - left) + "px", height: (bottom - top) + "px",
  });
}

new MutationObserver(refreshLiveSelection).observe(liveArtwork, {
  attributes: true, attributeFilter: ["style", "src"], childList: true, characterData: true, subtree: true,
});
new ResizeObserver(refreshLiveSelection).observe(liveSurface);
liveArtwork.addEventListener("load", refreshLiveSelection, true);
document.fonts.ready.then(refreshLiveSelection);

function useStaticPreview() {
  stopThemeMotion();
  liveUnavailable = true;
  liveSurface.hidden = true;
  element("liveThemeControls").hidden = true;
  stopGesture();
  if (!selectedDraft) return;
  showArtwork(selectedDraft.previewUrl, `Miniatura de ${selectedDraft.name}`, "");
  element("adjustPlaceholder").textContent = "Clique em Atualizar prévia para ver a arte.";
  updateButtons();
  previewState.textContent = "O editor visual está indisponível. Atualize a prévia para conferir os ajustes.";
  previewState.hidden = false;
}

async function openLivePreview() {
  if (!loadingLiveEditor) loadingLiveEditor = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/theme-live.js";
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
  try {
    await loadingLiveEditor;
    if (liveUnavailable || !selectedDraft) return;
    liveEditor ||= window.mountThemePreview(liveArtwork, useStaticPreview);
    liveSurface.hidden = false;
    element("liveThemeControls").hidden = false;
    showArtwork(null, "", "");
    element("adjustPlaceholder").hidden = true;
    previewState.hidden = true;
    drawLiveSelection();
    scheduleLivePreview();
    updateButtons();
  } catch {
    useStaticPreview();
  }
}

function scheduleLivePreview() {
  if (liveFrame) return;
  liveFrame = requestAnimationFrame(() => {
    liveFrame = 0;
    if (!activeLivePreview()) return;
    const product = testProduct(false) || {
      name: element("testName").value.trim(), price: "0.00",
      unit: element("testUnit").value.trim() || "kg", size: element("testSize").value.trim(),
    };
    product.name ||= "Produto de teste";
    liveEditor.draw({
      theme: { ...structuredClone(selectedDraft.settings), themeId: selectedDraft.id,
        layout: selectedDraft.isCanva
          ? Object.fromEntries(Object.keys(selectedDraft.defaults.layout).map(key => [key, layerBox(key)]))
          : selectedDraft.settings.layout,
        l1Layers: selectedDraft.l1Layers, transitionPalette: selectedDraft.transitionPalette },
      art: selectedDraft.art, product,
      photo: photoUrl || (element("useSamplePhoto").checked ? "/api/themes/preview-product" : undefined),
      brand: element("testStore").value.trim() || "Minha loja",
    });
    previewCaption.textContent = product.name;
  });
}

function setMotionPlayback(playing) {
  playingMotion = playing;
  liveSurface.classList.toggle("is-playing", playing);
  playThemeMotion.setAttribute("aria-pressed", String(playing));
  toggleLayerVisibility.disabled = playing;
  playThemeMotion.textContent = playing ? "Voltar à edição" : "Ver animação e transição";
}

function stopThemeMotion() {
  if (!playingMotion) return;
  liveEditor.stop();
  setMotionPlayback(false);
}

playThemeMotion.addEventListener("click", () => {
  if (playingMotion) stopThemeMotion();
  else if (activeLivePreview() && liveEditor.play()) {
    stopGesture();
    setMotionPlayback(true);
  }
});

function chooseLayer(layer) {
  const invalid = element("layerFields").querySelector(":invalid");
  if (invalid) {
    layerSelect.value = liveLayerSelect.value = layerSelect.dataset.layer;
    invalid.reportValidity();
    return false;
  }
  layerSelect.value = layer;
  renderLayer();
  return true;
}

function applyGesture(layer, original, start, changes) {
  const layout = selectedDraft.settings.layout;
  const next = { ...original };
  for (const [key, raw] of Object.entries(changes)) {
    const [min, max] = selectedDraft.limits[key];
    const value = Math.max(min, Math.min(max, Math.round(raw * 10) / 10));
    if (value !== start[key]) next[key] = value;
    element(`layer-${key}`).value = next[key] ?? "";
  }
  if (Object.keys(next).length) layout[layer] = next;
  else delete layout[layer];
  element("resetLayer").disabled = !(layer in layout);
  drawLiveSelection();
  updatePreviewState();
}

function resizeLayer(start, dx, dy, corner = "bottom-right", artwork) {
  const left = corner.endsWith("left");
  const top = corner.startsWith("top");
  const fit = (key, value) => {
    const [min, max] = selectedDraft.limits[key];
    return Math.max(min, Math.min(max, value));
  };
  let width = fit("width", start.width + (left ? -dx : dx));
  let height = fit("height", start.height + (top ? -dy : dy));
  let anchorX = Number(left);
  let anchorY = Number(top);
  if (artwork?.element.width && artwork.element.height) {
    const { visual, element, area } = artwork;
    const xDirection = visual.width * artboard.width / area.width * (left ? -1 : 1);
    const yDirection = visual.height * artboard.height / area.height * (top ? -1 : 1);
    const scale = 1 + (dx * xDirection + dy * yDirection) / (xDirection ** 2 + yDirection ** 2);
    const minScale = Math.max(selectedDraft.limits.width[0] / start.width, selectedDraft.limits.height[0] / start.height);
    const maxScale = Math.min(selectedDraft.limits.width[1] / start.width, selectedDraft.limits.height[1] / start.height);
    const bounded = Math.max(minScale, Math.min(maxScale, scale));
    width = start.width * bounded;
    height = start.height * bounded;
    anchorX = ((left ? visual.right : visual.left) - element.left) / element.width;
    anchorY = ((top ? visual.bottom : visual.top) - element.top) / element.height;
  }
  const changes = {
    x: start.x + (start.width - width) * anchorX,
    y: start.y + (start.height - height) * anchorY,
    width, height,
  };
  if (start.fontSize !== undefined) changes.fontSize = start.fontSize * height / start.height;
  return changes;
}

function stopGesture() {
  gesture = undefined;
  delete liveSurface.dataset.gesture;
}

liveSurface.addEventListener("pointerdown", (event) => {
  if (!activeLivePreview() || playingMotion || event.button !== 0 || !event.isPrimary) return;
  const handle = event.target.closest(".live-layer-handle");
  const hit = document.elementsFromPoint(event.clientX, event.clientY)
    .map(item => item.closest("[data-theme-layer]"))
    .find(item => item && liveArtwork.contains(item) && item.dataset.themeLayer in selectedDraft.defaults.layout);
  const layer = handle ? layerSelect.value : hit?.dataset.themeLayer;
  if (!layer || !chooseLayer(layer)) return;
  const mode = handle?.dataset.gesture || "move";
  const bounds = liveSurface.getBoundingClientRect();
  const artwork = mode === "resize" ? selectedArtwork(layer) : null;
  gesture = {
    layer, mode, corner: handle?.dataset.corner, pointer: event.pointerId, x: event.clientX, y: event.clientY,
    start: layerBox(layer), original: { ...selectedDraft.settings.layout[layer] },
    bounds, artwork: artwork ? { ...artwork, area: bounds } : undefined,
  };
  event.preventDefault();
  liveSurface.focus({ preventScroll: true });
  liveSurface.setPointerCapture(event.pointerId);
  liveSurface.dataset.gesture = mode;
});

liveSurface.addEventListener("dragstart", (event) => event.preventDefault());

document.addEventListener("pointermove", (event) => {
  if (!gesture || event.pointerId !== gesture.pointer) return;
  const { layer, mode, corner, x, y, bounds, start, original } = gesture;
  const { width, height } = artboard;
  const dx = (event.clientX - x) * width / bounds.width;
  const dy = (event.clientY - y) * height / bounds.height;
  if (mode === "move") {
    applyGesture(layer, original, start, { x: start.x + dx, y: start.y + dy });
    return;
  }
  applyGesture(layer, original, start, resizeLayer(start, dx, dy, corner, gesture.artwork));
});

for (const type of ["pointerup", "pointercancel"]) {
  document.addEventListener(type, (event) => {
    if (gesture?.pointer === event.pointerId) stopGesture();
  });
}
window.addEventListener("blur", stopGesture);

liveSurface.addEventListener("keydown", (event) => {
  if (!activeLivePreview() || playingMotion || event.altKey || event.ctrlKey || event.metaKey) return;
  const layer = layerSelect.value;
  if (event.key === "Delete" && selectedDraft.isCanva && !selectedDraft.settings.layout[layer]?.hidden) {
    event.preventDefault();
    toggleLayerVisibility.click();
    return;
  }
  if (selectedDraft.settings.layout[layer]?.hidden) return;
  const offset = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  if (!offset) return;
  event.preventDefault();
  const start = layerBox(layer);
  const step = event.shiftKey ? 10 : 1;
  const changes = event.target.dataset.gesture === "resize"
    ? resizeLayer(start, step * offset[0], step * offset[1], event.target.dataset.corner)
    : { x: start.x + step * offset[0], y: start.y + step * offset[1] };
  applyGesture(layer, selectedDraft.settings.layout[layer], start, changes);
});

function renderColors() {
  element("editColors").replaceChildren(...Object.entries(colorLabels).map(([key, name]) => {
    const field = document.createElement("div");
    field.className = "field-group";
    const label = document.createElement("label");
    label.htmlFor = `theme-color-${key}`;
    label.textContent = name;
    const input = document.createElement("input");
    input.type = "color";
    input.id = label.htmlFor;
    input.dataset.color = key;
    input.value = selectedDraft.settings.colors[key] || selectedDraft.defaults.colors[key];
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "inline-btn";
    reset.textContent = "Padrão";
    reset.dataset.resetColor = key;
    reset.setAttribute("aria-label", `Restaurar cor padrão de ${name.toLowerCase()}`);
    reset.disabled = !(key in selectedDraft.settings.colors);
    const group = document.createElement("div");
    group.className = "adjust-color-row";
    group.append(input, reset);
    field.append(label, group);
    return field;
  }));
}

function showEditor(draft, layer = "product") {
  selectedDraft = draft;
  fillLayers(draft);
  editor.hidden = false;
  element("selectedThemeName").textContent = draft.savedName;
  element("editThemeName").value = draft.settings.name;
  element("editAnimation").replaceChildren(...catalog.animations.map(({ id, name }) => new Option(name, id)));
  element("editAnimation").value = draft.settings.animation;
  element("editEffects").checked = draft.settings.soundEffects;
  layerSelect.value = layer in draft.defaults.layout ? layer : "product";
  renderLayer();
  renderColors();
  updateButtons();
  if (liveUnavailable) useStaticPreview();
  else void openLivePreview();
}

async function loadThemeDraft(id) {
  const data = await themeRequest(`/api/themes/${id}/adjustments`, { cache: "no-store" });
  return { ...data, isCanva: Object.keys(data.l1Layers || {}).some(key => key.startsWith("pdf-")),
    savedName: data.name, baseline: JSON.stringify(data.settings) };
}

window.addEventListener("focus", async () => {
  const draft = selectedDraft;
  if (!draft || draft.saving || playingMotion || gesture || dirty(draft)) return;
  try {
    const updated = await loadThemeDraft(draft.id);
    if (selectedDraft !== draft || draft.saving || playingMotion || gesture || dirty(draft)) return;
    if (updated.revision === draft.revision) return;
    drafts.set(updated.id, updated);
    showEditor(updated, layerSelect.value);
  } catch {
    // Keep the displayed version while the server is unavailable.
  }
});

function selectCard(id) {
  for (const card of gallery.children) {
    const active = card.dataset.themeId === id;
    card.classList.toggle("selected", active);
    card.setAttribute("aria-checked", String(active));
    card.tabIndex = active ? 0 : -1;
  }
}

async function chooseTheme(theme) {
  stopThemeMotion();
  selectedId = theme?.id;
  selectedDraft = undefined;
  stopGesture();
  liveSurface.hidden = true;
  element("liveThemeControls").hidden = true;
  feedback.hidden = true;
  editor.hidden = true;
  previewVersion += 1;
  renderedVersion = -1;
  previewState.hidden = true;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
  selectCard(selectedId);
  showArtwork(theme?.previewUrl, theme ? `Miniatura de ${theme.name}` : "", theme && theme.previewUrl ? "Miniatura do tema" : "");
  element("adjustPlaceholder").textContent = theme ? "Carregando a prévia do tema…" : "Selecione um tema.";
  updateButtons();
  if (!theme) return;

  const url = new URL(location.href);
  url.searchParams.set("tema", theme.id);
  history.replaceState(null, "", url);
  const cachedDraft = drafts.get(theme.id);
  if (cachedDraft && dirty(cachedDraft)) {
    showEditor(cachedDraft);
    return;
  }
  try {
    const draft = await loadThemeDraft(theme.id);
    if (selectedId !== theme.id || selectedDraft) return;
    drafts.set(theme.id, draft);
    showEditor(draft);
  } catch (error) {
    if (selectedId === theme.id) showFeedback("error", error.message);
  }
}

function updateArrows() {
  element("adjustPrevious").disabled = gallery.scrollLeft <= 1;
  element("adjustNext").disabled = gallery.scrollLeft + gallery.clientWidth >= gallery.scrollWidth - 2;
}

function selectVisibleCard(card) {
  const container = gallery.getBoundingClientRect();
  const bounds = card.getBoundingClientRect();
  if (bounds.left < container.left) gallery.scrollLeft += bounds.left - container.left - 5;
  if (bounds.right > container.right) gallery.scrollLeft += bounds.right - container.right + 5;
}

function renderGallery() {
  const visible = themesInCategory(catalog.themes, filter.value);
  const current = visible.find(({ id }) => id === selectedId) || visible[0];
  gallery.replaceChildren(...visible.map((theme) => createThemeCard(theme, catalog.animations)));
  element("adjustThemeCount").textContent = visible.length
    ? `${visible.length} ${visible.length === 1 ? "tema disponível" : "temas disponíveis"}`
    : "Nenhum tema nesta categoria.";
  element("adjustGalleryControls").hidden = !visible.length;
  if (current?.id === selectedId && selectedDraft) selectCard(selectedId);
  else void chooseTheme(current);
  const card = gallery.querySelector(".selected");
  if (card) selectVisibleCard(card);
  updateArrows();
}

function readPhoto(file) {
  if (!file) return Promise.resolve(undefined);
  if (file.size > 6 * 1024 * 1024) return Promise.reject(new Error("Envie uma foto de até 6 MB."));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Não foi possível ler a foto de teste."));
    reader.readAsDataURL(file);
  });
}

function testProduct(validate = true) {
  const field = element("testPrice");
  const raw = field.value.trim();
  const normalized = raw.includes(",") ? raw.replace(/\./g, "").replace(",", ".") : raw;
  const price = Number(normalized);
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized) || !Number.isFinite(price)) {
    if (validate) {
      field.setCustomValidity("Informe um preço como 29,90.");
      field.reportValidity();
    }
    return null;
  }
  return { name: element("testName").value.trim(), price, unit: element("testUnit").value.trim() || "kg", size: element("testSize").value.trim() };
}

async function renderPreview() {
  const draft = selectedDraft;
  if (!draft || rendering || !settingsForm.reportValidity() || !productForm.reportValidity()) return;
  const product = testProduct();
  if (!product) return;
  const version = previewVersion;
  const settings = structuredClone(draft.settings);
  const file = element("testPhoto").files[0];
  const brand = element("testStore").value.trim();
  const useSample = element("useSamplePhoto").checked;
  rendering = true;
  feedback.hidden = true;
  updateButtons();
  previewState.textContent = "Preparando a prévia…";
  previewState.hidden = false;
  try {
    const response = await fetch(`/api/themes/${draft.id}/render-preview`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings, product, brand, useSample, photo: await readPhoto(file) }),
    });
    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || "Não foi possível carregar a prévia.");
    }
    const image = await response.blob();
    if (selectedDraft !== draft) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(image);
    renderedVersion = version;
    showArtwork(previewUrl, `Prévia renderizada com ${product.name}`, product.name);
    previewState.textContent = previewVersion === version ? "Prévia atualizada." : "Dados alterados. Atualize a prévia novamente.";
  } catch (error) {
    if (selectedDraft === draft) {
      showFeedback("error", error.message);
      previewState.hidden = true;
    }
  } finally {
    rendering = false;
    updateButtons();
  }
}

async function save() {
  const draft = selectedDraft;
  if (!draft || draft.saving || !settingsForm.reportValidity()) return;
  const settings = structuredClone(draft.settings);
  draft.saving = true;
  feedback.hidden = true;
  updateButtons();
  try {
    const saved = await themeRequest(`/api/themes/${draft.id}/adjustments`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings, revision: draft.revision }),
    });
    if (JSON.stringify(draft.settings) === JSON.stringify(settings)) draft.settings = saved.settings;
    draft.baseline = JSON.stringify(saved.settings);
    draft.revision = saved.revision;
    draft.savedName = saved.name;
    const original = catalog.themes.find(({ id }) => id === saved.id);
    if (original) Object.assign(original, { name: saved.name, animation: saved.animation });
    renderGallery();
    if (selectedDraft === draft) {
      element("selectedThemeName").textContent = saved.name;
      showFeedback("success", "Ajustes salvos. Os próximos vídeos usarão este tema atualizado.");
    }
  } catch (error) {
    if (selectedDraft === draft) showFeedback("error", error.message);
  } finally {
    draft.saving = false;
    updateButtons();
  }
}

settingsForm.addEventListener("submit", (event) => { event.preventDefault(); void save(); });
productForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!activeLivePreview()) void renderPreview();
});
productForm.addEventListener("input", (event) => {
  if (event.target.id === "testPrice") event.target.setCustomValidity("");
  updatePreviewState();
});
element("testPhoto").addEventListener("change", (event) => {
  const file = event.target.files[0];
  if (photoUrl) URL.revokeObjectURL(photoUrl);
  photoUrl = undefined;
  const error = file && (file.size > 6 * 1024 * 1024 ? "Envie uma foto de até 6 MB."
    : !["image/png", "image/jpeg", "image/webp"].includes(file.type) && "Escolha uma foto PNG, JPG ou WebP.");
  event.target.setCustomValidity(error || "");
  if (error) event.target.reportValidity();
  else if (file) photoUrl = URL.createObjectURL(file);
  element("testPhotoName").textContent = file?.name || "Nenhum arquivo";
  updatePreviewState();
});
settingsForm.addEventListener("input", (event) => {
  if (!selectedDraft || event.target === layerSelect) return;
  const input = event.target;
  const settings = selectedDraft.settings;
  if (input.id === "editThemeName") settings.name = input.value;
  else if (input.id === "editAnimation") settings.animation = input.value;
  else if (input.id === "editEffects") settings.soundEffects = input.checked;
  else if (input.dataset.color) {
    const key = input.dataset.color;
    settings.colors[key] = input.value;
    element("editColors").querySelector(`[data-reset-color="${key}"]`).disabled = false;
  } else if (input.dataset.key) {
    if (!input.validity.valid) return;
    const key = input.dataset.key;
    const layer = layerSelect.value;
    const box = settings.layout[layer] || {};
    if (input.value === "") delete box[key];
    else box[key] = Number(input.value);
    if (Object.keys(box).length) settings.layout[layer] = box;
    else delete settings.layout[layer];
    element("resetLayer").disabled = !(layer in settings.layout);
  }
  updatePreviewState();
});

layerSelect.addEventListener("change", () => chooseLayer(layerSelect.value));
liveLayerSelect.addEventListener("change", () => chooseLayer(liveLayerSelect.value));
element("resetLayer").addEventListener("click", () => {
  delete selectedDraft.settings.layout[layerSelect.value];
  renderLayer();
  layerSelect.focus();
  updatePreviewState();
});
element("editColors").addEventListener("click", (event) => {
  const key = event.target.dataset.resetColor;
  if (!key) return;
  delete selectedDraft.settings.colors[key];
  renderColors();
  element(`theme-color-${key}`).focus();
  updatePreviewState();
});

preview.addEventListener("error", () => {
  preview.hidden = true;
  element("adjustPlaceholder").hidden = false;
});
renderButton.addEventListener("click", renderPreview);
saveButton.addEventListener("click", save);
filter.addEventListener("change", renderGallery);
gallery.addEventListener("scroll", updateArrows, { passive: true });
new ResizeObserver(updateArrows).observe(gallery);
element("adjustPrevious").addEventListener("click", () => gallery.scrollBy({ left: -gallery.clientWidth * .8 }));
element("adjustNext").addEventListener("click", () => gallery.scrollBy({ left: gallery.clientWidth * .8 }));
gallery.addEventListener("click", (event) => {
  const card = event.target.closest(".theme-card");
  if (!card || (card.dataset.themeId === selectedId && selectedDraft)) return;
  void chooseTheme(catalog.themes.find(({ id }) => id === card.dataset.themeId));
});
gallery.addEventListener("keydown", (event) => {
  const cards = [...gallery.children];
  const index = cards.indexOf(event.target);
  if (index < 0) return;
  const next = {
    ArrowLeft: (index - 1 + cards.length) % cards.length, ArrowRight: (index + 1) % cards.length,
    Home: 0, End: cards.length - 1,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  cards[next].click();
  cards[next].focus({ preventScroll: true });
  selectVisibleCard(cards[next]);
});
window.addEventListener("beforeunload", (event) => {
  if ([...drafts.values()].some(dirty)) event.preventDefault();
});

async function start() {
  try {
    if (!JSON.parse(sessionStorage.getItem("masteraudio_user"))) {
      location.replace("/login");
      return;
    }
  } catch {
    location.replace("/login");
    return;
  }
  fillLayers();
  try {
    catalog = await themeRequest();
    populateThemeFilter(filter, catalog.categories);
    element("adjustFilterField").hidden = !catalog.categories.length;
    renderGallery();
  } catch (error) {
    element("adjustThemeCount").textContent = "Biblioteca indisponível.";
    element("adjustLibraryError").textContent = error.message;
    element("adjustLibraryError").hidden = false;
  }
}
void start();
