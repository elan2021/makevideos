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
  const handle = document.createElement("span");
  selection.className = "studio-layout-selection";
  selection.hidden = true;
  selection.setAttribute("aria-hidden", "true");
  handle.className = "studio-layout-handle";
  selection.append(handle);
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
  let theme;
  let editing = false;
  let gesture;
  let offerNames = "";

  function layout(id = theme?.id) {
    return drafts.get(id) || {};
  }

  function box(layer = layers.value) {
    return { ...theme.defaults.layout[layer], ...theme.settings.layout[layer], ...layout()[layer] };
  }

  function updateSelection() {
    selection.hidden = !editing || !theme || !layers.value;
    if (selection.hidden) return;
    const { width, height } = theme.defaults.layout.paper;
    const { x, y, width: w, height: h } = box();
    const clamp = value => Math.max(0, Math.min(100, value));
    const left = Math.min(98, clamp(x * 100 / width));
    const top = Math.min(98, clamp(y * 100 / height));
    Object.assign(selection.style, {
      left: `${left}%`, top: `${top}%`,
      width: `${Math.max(2, clamp((x + w) * 100 / width) - left)}%`,
      height: `${Math.max(2, clamp((y + h) * 100 / height) - top)}%`,
    });
    reset.disabled = !(layers.value in layout());
  }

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
    drafts.set(theme.id, draft);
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
        drafts.set(theme.id, draft);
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
  offers.addEventListener("change", onChange);
  reset.addEventListener("click", () => {
    delete layout()[layers.value];
    drawFields();
    onChange();
    layers.focus();
  });

  frame.addEventListener("pointerdown", event => {
    if (!editing || !event.isPrimary || event.button !== 0) return;
    const hit = event.target.closest("[data-theme-layer], [data-l1-part]");
    const layer = hit?.dataset.themeLayer || hit?.dataset.l1Part;
    const bounds = selection.getBoundingClientRect();
    const inside = event.clientX >= bounds.left && event.clientX <= bounds.right
      && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
    if (event.target !== handle && !inside) {
      if (![...layers.options].some(option => option.value === layer)) return;
      layers.value = layer;
      drawFields();
    }
    const area = host.getBoundingClientRect();
    if (!area.width || !area.height) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, area, start: box(), resize: event.target === handle };
    frame.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  frame.addEventListener("pointermove", event => {
    if (!gesture || gesture.id !== event.pointerId) return;
    const { area, start, x, y, resize } = gesture;
    const { width, height } = theme.defaults.layout.paper;
    const dx = (event.clientX - x) / area.width * width;
    const dy = (event.clientY - y) / area.height * height;
    change(resize ? { width: start.width + dx, height: start.height + dy } : { x: start.x + dx, y: start.y + dy });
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
    sync(active, available, products) {
      editing = active;
      if (!editing) gesture = null;
      frame.classList.toggle("studio-is-editing", editing);
      button.hidden = !available;
      button.textContent = editing ? "Concluir edição" : "Editar prévia";
      button.setAttribute("aria-expanded", String(editing));
      panel.hidden = !editing;
      const titles = products.map(({ name }) => name);
      const signature = JSON.stringify(titles);
      if (offerNames !== signature) {
        const index = Number(offers.value);
        offers.replaceChildren(...titles.map((name, i) => new Option(name, String(i))));
        if (index < titles.length) offers.value = String(index);
        offerNames = signature;
      }
      offerField.hidden = titles.length < 2;
      updateSelection();
    },
    offerIndex: () => Number(offers.value),
    layout,
  };
}
