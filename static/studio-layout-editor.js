"use strict";

function createStudioLayoutEditor(host, { onToggle, onChange }) {
  const panel = document.getElementById("studioLayoutControls");
  const button = document.getElementById("studioLayoutToggle");
  const layers = document.getElementById("studioLayoutLayer");
  const offers = document.getElementById("studioLayoutOffer");
  const offerField = document.getElementById("studioLayoutOfferField");
  const fields = document.getElementById("studioLayoutFields");
  const reset = document.getElementById("studioLayoutReset");
  const frame = host.parentElement;
  const selection = document.createElement("div");
  selection.className = "studio-layout-selection";
  selection.hidden = true;
  selection.setAttribute("aria-hidden", "true");
  const corners = ["top-left", "top-right", "bottom-left", "bottom-right"];
  for (const corner of corners) {
    const handle = document.createElement("span");
    handle.className = "studio-layout-handle";
    handle.dataset.corner = corner;
    selection.append(handle);
  }
  frame.append(selection);

  const labels = {
    product: "Foto do produto", name: "Nome do produto", description: "Descrição",
    pricePlate: "Placa de preço", currency: "Moeda", price: "Valor inteiro",
    cents: "Centavos", unit: "Unidade do preço", priceUnderline: "Detalhe do preço",
    paper: "Fundo", header: "Cabeçalho", headline: "Selo principal", cleaver: "Detalhe do cabeçalho",
    footer: "Rodapé", badge: "Selo da oferta", logo: "Logo da loja", logoBorder: "Moldura da logo",
    brand: "Nome da loja",
  };
  const names = { x: "Horizontal", y: "Vertical", width: "Largura", height: "Altura", fontSize: "Fonte" };
  const drafts = new Map();
  const imageBounds = new WeakMap();
  const layerSelector = "[data-theme-layer], [data-l1-part]";
  let theme;
  let editing = false;
  let gesture;
  const sampleOffer = {};
  let products = [];

  function layout(offer = products[Number(offers.value)]?.editorKey || sampleOffer) {
    return drafts.get(theme?.id)?.get(offer) || {};
  }

  function saveLayout(draft) {
    if (!drafts.has(theme.id)) drafts.set(theme.id, new WeakMap());
    const offer = products[Number(offers.value)]?.editorKey || sampleOffer;
    drafts.get(theme.id).set(offer, draft);
  }

  function box(layer = layers.value) {
    return { ...theme.defaults.layout[layer], ...theme.settings.layout[layer], ...layout()[layer] };
  }

  function layerElement(layer) {
    const key = CSS.escape(layer);
    return host.querySelector(`[data-theme-layer="${key}"], [data-l1-part="${key}"]`);
  }

  function artworkBounds(image) {
    const source = image.currentSrc || image.src;
    const cached = imageBounds.get(image);
    if (cached?.source === source) return cached.bounds;

    const result = { source, bounds: null };
    imageBounds.set(image, result);
    const measure = bitmap => {
      const canvas = document.createElement("canvas");
      const ratio = Math.min(1, 256 / Math.max(bitmap.naturalWidth, bitmap.naturalHeight));
      canvas.width = Math.max(1, Math.ceil(bitmap.naturalWidth * ratio));
      canvas.height = Math.max(1, Math.ceil(bitmap.naturalHeight * ratio));
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let left = canvas.width, top = canvas.height, right = 0, bottom = 0;
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (data[(y * canvas.width + x) * 4 + 3] < 24) continue;
          left = Math.min(left, x);
          top = Math.min(top, y);
          right = Math.max(right, x + 1);
          bottom = Math.max(bottom, y + 1);
        }
      }
      if (right > left && bottom > top) {
        result.bounds = [left / canvas.width, top / canvas.height, right / canvas.width, bottom / canvas.height];
      }
    };
    try {
      measure(image);
    } catch (error) {
      if (error.name !== "SecurityError") throw error;
      const bitmap = new Image();
      bitmap.crossOrigin = "anonymous";
      bitmap.onload = () => {
        measure(bitmap);
        refreshSelection();
      };
      bitmap.src = source;
    }
    return result.bounds;
  }

  function visualBounds(layer) {
    const element = layerElement(layer);
    if (!element) return null;
    const image = element.matches("img") ? element : element.querySelector(":scope > img");
    if (image) {
      if (!image.complete || !image.naturalWidth || !image.clientWidth || !image.clientHeight) return null;
      const rect = image.getBoundingClientRect();
      const contain = getComputedStyle(image).objectFit === "contain";
      const fit = Math.min(image.clientWidth / image.naturalWidth, image.clientHeight / image.naturalHeight);
      const w = contain ? rect.width * image.naturalWidth * fit / image.clientWidth : rect.width;
      const h = contain ? rect.height * image.naturalHeight * fit / image.clientHeight : rect.height;
      const x = rect.left + (rect.width - w) / 2;
      const y = rect.top + (rect.height - h) / 2;
      const [left, top, right, bottom] = artworkBounds(image) || [0, 0, 1, 1];
      return new DOMRect(x + w * left, y + h * top, w * (right - left), h * (bottom - top));
    }
    if (element.textContent.trim()) {
      const text = document.createRange();
      text.selectNodeContents(element);
      const bounds = text.getBoundingClientRect();
      if (bounds.width && bounds.height) return bounds;
    }
    return element.getBoundingClientRect();
  }

  function updateSelection() {
    if (!editing || !theme || !layers.value) {
      selection.hidden = true;
      return;
    }
    reset.disabled = !(layers.value in layout());
    const bounds = visualBounds(layers.value);
    const area = host.getBoundingClientRect();
    const left = Math.max(bounds?.left ?? area.right, area.left);
    const top = Math.max(bounds?.top ?? area.bottom, area.top);
    const right = Math.min(bounds?.right ?? area.left, area.right);
    const bottom = Math.min(bounds?.bottom ?? area.top, area.bottom);
    selection.hidden = right <= left || bottom <= top;
    if (selection.hidden) return;
    const parent = frame.getBoundingClientRect();
    Object.assign(selection.style, {
      left: `${left - parent.left - frame.clientLeft}px`,
      top: `${top - parent.top - frame.clientTop}px`,
      width: `${right - left}px`,
      height: `${bottom - top}px`,
    });
  }

  let selectionFrame = 0;
  function refreshSelection() {
    if (!editing || selectionFrame) return;
    selectionFrame = requestAnimationFrame(() => {
      selectionFrame = 0;
      updateSelection();
    });
  }

  new MutationObserver(refreshSelection).observe(host, {
    attributes: true, attributeFilter: ["style", "src"], childList: true, characterData: true, subtree: true,
  });
  new ResizeObserver(refreshSelection).observe(host);
  host.addEventListener("load", refreshSelection, true);
  document.fonts.ready.then(refreshSelection);

  function change(values) {
    const layer = layers.value;
    const draft = layout();
    const existing = { ...draft[layer] };
    const original = { ...theme.defaults.layout[layer], ...theme.settings.layout[layer] };
    for (const [key, value] of Object.entries(values)) {
      const [min, max] = theme.limits[key];
      const next = Math.max(min, Math.min(max, Math.round(value * 10) / 10));
      if (next === original[key]) delete existing[key];
      else existing[key] = next;
    }
    if (Object.keys(existing).length) draft[layer] = existing;
    else delete draft[layer];
    saveLayout(draft);
    updateSelection();
    onChange();
  }

  function drawFields() {
    if (!theme || !layers.value) return;
    const values = box();
    fields.replaceChildren(...Object.entries(names).filter(([key]) => Number.isFinite(values[key])).map(([key, label]) => {
      const container = document.createElement("label");
      container.textContent = label;
      const input = document.createElement("input");
      input.type = "number";
      input.step = "any";
      [input.min, input.max] = theme.limits[key];
      input.value = values[key];
      input.addEventListener("input", () => {
        if (input.validity.valid && Number.isFinite(input.valueAsNumber)) change({ [key]: input.valueAsNumber });
      });
      input.addEventListener("blur", () => { input.value = box()[key]; });
      container.append(input);
      return container;
    }));
    if (layers.value === "product") {
      const order = document.createElement("label");
      order.textContent = "Camada";
      const select = document.createElement("select");
      select.append(new Option("Normal", "0"), new Option("Atrás do preço", "-1"));
      select.value = String(values.zIndex ?? 0);
      select.addEventListener("change", () => {
        const draft = layout();
        const product = { ...draft.product, zIndex: Number(select.value) };
        if (product.zIndex === (theme.settings.layout.product?.zIndex ?? 0)) delete product.zIndex;
        if (Object.keys(product).length) draft.product = product;
        else delete draft.product;
        saveLayout(draft);
        updateSelection();
        onChange();
      });
      order.append(select);
      fields.append(order);
    }
    updateSelection();
  }

  button.addEventListener("click", () => onToggle(!editing));
  layers.addEventListener("change", drawFields);
  offers.addEventListener("change", () => {
    drawFields();
    onChange();
  });
  reset.addEventListener("click", () => {
    delete layout()[layers.value];
    drawFields();
    onChange();
    layers.focus();
  });

  frame.addEventListener("pointerdown", event => {
    if (!editing || !event.isPrimary || event.button !== 0) return;
    const hit = event.target.closest(layerSelector);
    const layer = hit?.dataset.themeLayer || hit?.dataset.l1Part;
    const bounds = selection.getBoundingClientRect();
    const inside = event.clientX >= bounds.left && event.clientX <= bounds.right
      && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
    const corner = event.target.closest(".studio-layout-handle")?.dataset.corner;
    if (!corner && (selection.hidden || !inside)) {
      if (![...layers.options].some(option => option.value === layer)) return;
      layers.value = layer;
      drawFields();
    }
    const area = host.getBoundingClientRect();
    if (!area.width || !area.height) return;
    const element = layerElement(layers.value);
    const artwork = corner && (element?.matches("img") || element?.querySelector(":scope > img"));
    const visual = artwork ? visualBounds(layers.value) : null;
    const elementBounds = visual ? element.getBoundingClientRect() : null;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, area, start: box(), corner, visual, elementBounds };
    frame.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  frame.addEventListener("pointermove", event => {
    if (!gesture || gesture.id !== event.pointerId) return;
    const { area, start, x, y, corner, visual, elementBounds } = gesture;
    const { width, height } = theme.defaults.layout.paper;
    const screenX = event.clientX - x;
    const screenY = event.clientY - y;
    const dx = screenX / area.width * width;
    const dy = screenY / area.height * height;
    if (!corner) {
      change({ x: start.x + dx, y: start.y + dy });
    } else {
      const fromLeft = corner.endsWith("left");
      const fromTop = corner.startsWith("top");
      let nextWidth = start.width + (fromLeft ? -dx : dx);
      let nextHeight = start.height + (fromTop ? -dy : dy);
      let anchorX = Number(fromLeft);
      let anchorY = Number(fromTop);
      if (visual && elementBounds.width && elementBounds.height) {
        const diagonalX = visual.width * (fromLeft ? -1 : 1);
        const diagonalY = visual.height * (fromTop ? -1 : 1);
        const scale = 1 + (screenX * diagonalX + screenY * diagonalY) / (diagonalX ** 2 + diagonalY ** 2);
        const minScale = Math.max(theme.limits.width[0] / start.width, theme.limits.height[0] / start.height);
        const maxScale = Math.min(theme.limits.width[1] / start.width, theme.limits.height[1] / start.height);
        const boundedScale = Math.max(minScale, Math.min(maxScale, scale));
        nextWidth = start.width * boundedScale;
        nextHeight = start.height * boundedScale;
        anchorX = ((fromLeft ? visual.right : visual.left) - elementBounds.left) / elementBounds.width;
        anchorY = ((fromTop ? visual.bottom : visual.top) - elementBounds.top) / elementBounds.height;
      }
      nextWidth = Math.max(theme.limits.width[0], Math.min(theme.limits.width[1], nextWidth));
      nextHeight = Math.max(theme.limits.height[0], Math.min(theme.limits.height[1], nextHeight));
      change({
        x: start.x + (start.width - nextWidth) * anchorX,
        y: start.y + (start.height - nextHeight) * anchorY,
        width: nextWidth,
        height: nextHeight,
      });
    }
    [...fields.querySelectorAll("input")].forEach((input, index) => {
      const keys = Object.keys(names).filter(key => Number.isFinite(box()[key]));
      input.value = box()[keys[index]];
    });
  });
  frame.addEventListener("lostpointercapture", () => { gesture = null; });
  frame.addEventListener("dragstart", event => { if (editing) event.preventDefault(); });

  return {
    bind(details) {
      theme = details;
      if (!theme) return;
      layers.replaceChildren(...Object.keys(theme.defaults.layout)
        .map(key => new Option(labels[key] || theme.l1Layers?.[key]?.name || key, key)));
      layers.value = "product";
      offers.value = "0";
      drawFields();
    },
    sync(active, available, nextProducts) {
      editing = active;
      if (!editing) gesture = null;
      frame.classList.toggle("studio-is-editing", editing);
      button.hidden = !available;
      button.textContent = editing ? "Concluir edição" : "Editar prévia";
      button.setAttribute("aria-expanded", String(editing));
      panel.hidden = !editing;
      const index = Number(offers.value);
      const current = products[index]?.editorKey;
      const changed = products.length !== nextProducts.length || nextProducts.some(
        ({ name, editorKey }, i) => name !== products[i]?.name || editorKey !== products[i]?.editorKey,
      );
      products = nextProducts;
      if (changed) {
        const nextIndex = products.findIndex(product => product.editorKey === current);
        offers.replaceChildren(...products.map(({ name }, i) => new Option(name, String(i))));
        if (products.length) {
          offers.value = String(nextIndex >= 0 ? nextIndex : Math.min(index, products.length - 1));
        }
        if (editing) drawFields();
      }
      offerField.hidden = products.length < 2;
      updateSelection();
    },
    offerIndex: () => Number(offers.value),
    layout,
  };
}
