"use strict";

const byId = (id) => document.getElementById(id);
const asset = (name) => `/${model().folder}/${name}`;
const preview = byId("flyerCanvas");
const WIDTH = 595.276;
const HEIGHT = 841.89;
const fields = { name: "flyerProductName", price: "flyerProductPrice", size: "flyerProductSize", unit: "flyerProductUnit" };
const superOfertasDemo = [
  ["Alcatra", 33.99, "kg"], ["Milho", 10.99, "kg"], ["Mandioca", 5.99, "kg"],
  ["Salsicha Borcelle", 10.99, "kg"], ["Melancia", 17.99, "kg"], ["Óleo de soja", 10.99, "kg"],
  ["Linguiça Toscana", 22.99, "kg"], ["Pão francês", 15.99, "kg"], ["Leite", 5.99, "kg"],
];
const columns = [
  { photo: [35, 159], text: [30, 110], price: [120.4, 197.3], ink: "#fff", pick: [24, 205] },
  { photo: [231, 159], text: [218, 302], price: [308.8, 385.6], ink: "#080800", pick: [216, 392] },
  { photo: [403, 152], text: [393, 477], price: [484.7, 561.5], ink: "#080800", pick: [392, 571] },
];
const rows = [
  { photo: [253, 100], price: [360.1, 358.7, 358.1], pick: [243, 408] },
  { photo: [408, 107], price: [524.2, 522.5, 521], pick: [408, 576] },
  { photo: [576, 106], price: [688.3, 686.3, 684.8], pick: [576, 745] },
];
const imageCache = new Map();
const superOfertasValidity = "Ofertas válidas de 01/06 a 01/07 ou enquanto durarem os estoques.";
const e2Validity = "Ofertas válidas enquanto durarem os estoques.";
const models = {
  "super-ofertas": { folder: "encarte-a4", perPage: 9, demo: superOfertasDemo, brand: "Borcelle", validity: superOfertasValidity },
  "mais-barato": { folder: "encarte-e2", perPage: e2Slots.length, demo: e2Demo, brand: "Minha loja", validity: e2Validity },
};
const state = { products: [], brand: "Minha loja", validity: "", seal: "", sample: false, model: "super-ofertas" };
const model = () => models[state.model];
const backgroundSource = (layout) => model().uploaded ? layout?.imagens.fundo : asset("fundo.webp");
const sealSource = () => model().uploaded
  ? positions?.selo && (state.seal || positions.imagens.selo)
  : state.seal || asset("selo.webp");
const layoutCache = new Map();
let selected;
let page = 0;
let positions;
let imageDialogRequest;
let raf = 0;
let savingTimer;
let db;
let draftKey;
let ready = false;
let preparingPrint = false;

function responseJson(url, options) {
  return fetch(url, options).then(async (response) => {
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Não foi possível concluir a operação.");
    return data;
  });
}

function imageFile(file) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error("Escolha uma imagem PNG, JPG ou WebP.");
  if (file.size > 6 * 1024 * 1024) throw new Error("Escolha uma imagem de até 6 MB.");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Não foi possível abrir a imagem."));
    reader.readAsDataURL(file);
  });
}

function imageFor(src) {
  if (!src) return null;
  if (!imageCache.has(src)) {
    const image = new Image();
    const item = { image, loaded: false };
    item.done = new Promise((resolve) => {
      image.onload = () => { item.loaded = true; redraw(); resolve(item); };
      image.onerror = () => { item.failed = true; resolve(item); };
      image.src = src;
    });
    imageCache.set(src, item);
  }
  return imageCache.get(src);
}

function currentProduct() {
  return state.products.find(({ id }) => id === selected);
}

const pageCount = () => Math.max(1, Math.ceil(state.products.length / model().perPage));

function feedback(message, error = false) {
  const status = byId("flyerFeedback");
  status.textContent = t(message);
  status.dataset.error = String(error);
  status.hidden = !message;
}

function draftDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("masteraudio-flyer", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("drafts");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function readDraft() {
  return new Promise((resolve, reject) => {
    const request = db.transaction("drafts").objectStore("drafts").get(draftKey);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function storeDraft() {
  if (!db) return;
  const transaction = db.transaction("drafts", "readwrite");
  const products = state.products.map(({ id, name, price, size, unit, imageData, demoArt }) =>
    ({ id, name, price, size, unit, imageData, demoArt }));
  transaction.objectStore("drafts").put({ ...state, products }, draftKey);
  transaction.onerror = () => feedback("O navegador não conseguiu guardar este rascunho.", true);
}

function changed() {
  redraw();
  clearTimeout(savingTimer);
  savingTimer = setTimeout(storeDraft, 220);
}

function productRow(product) {
  const row = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.product = product.id;
  button.setAttribute("aria-current", String(product.id === selected));
  const thumb = document.createElement(product.imageData ? "img" : "span");
  if (product.imageData) {
    thumb.src = product.imageData;
    thumb.alt = "";
    thumb.loading = "lazy";
  } else {
    thumb.textContent = "—";
    thumb.className = "flyer-no-photo";
  }
  const name = document.createElement("span");
  name.className = "flyer-row-name";
  name.textContent = product.name || t("Produto sem nome");
  const price = document.createElement("span");
  price.className = "flyer-row-price";
  const amount = parsePrice(product.price);
  price.textContent = Number.isFinite(amount) ? amount.toLocaleString(appLocale, { style: "currency", currency: appCurrency, currencyDisplay:"narrowSymbol" }) : "";
  button.append(thumb, name, price);
  row.append(button);
  return row;
}

function renderControls(refreshInputs = false) {
  const product = currentProduct();
  const list = byId("flyerProducts");
  const scroll = list.scrollTop;
  list.replaceChildren(...state.products.map(productRow));
  list.scrollTop = scroll;
  byId("flyerProductCount").textContent = `${state.products.length} ${state.products.length === 1 ? "produto" : "produtos"}`;
  byId("flyerProductEditor").hidden = !product;
  byId("flyerEmpty").hidden = !!state.products.length;
  byId("flyerEmpty").textContent = `Importe uma lista ou adicione um produto. Este modelo acomoda até ${model().perPage} ofertas por folha.`;
  byId("flyerExample").hidden = !!state.products.length || !model().demo;
  if (product && refreshInputs) {
    for (const [key, id] of Object.entries(fields)) byId(id).value = product[key];
  }
  const index = state.products.indexOf(product);
  byId("flyerMoveUp").disabled = index < 1;
  byId("flyerMoveDown").disabled = index < 0 || index === state.products.length - 1;
  byId("flyerRemovePhoto").disabled = !product?.imageData;
  const hasSeal = !model().uploaded || Boolean(positions?.selo);
  byId("flyerSealControl").hidden = !hasSeal;
  byId("flyerResetSeal").hidden = !hasSeal || !state.seal;
  page = Math.min(page, pageCount() - 1);
  byId("flyerPageNumber").textContent = `Folha ${page + 1} de ${pageCount()}`;
  byId("flyerPrevious").disabled = page <= 0;
  byId("flyerNext").disabled = page + 1 >= pageCount();
  byId("flyerPrint").disabled = !ready || !state.products.length || preparingPrint;
  redraw();
}

function selectProduct(product, focus = false) {
  selected = product?.id;
  if (product) page = Math.floor(state.products.indexOf(product) / model().perPage);
  renderControls(true);
  if (focus && product) byId(fields.name).focus();
}

function addProduct(data = {}) {
  const product = { id: crypto.randomUUID(), name: "", price: "", size: "", unit: "", imageData: "", ...data };
  state.products.push(product);
  return product;
}

function loadExample() {
  state.sample = true;
  state.brand = model().brand;
  state.validity = model().validity;
  model().demo.forEach(([name, price, unit, size = ""], i) => {
    const key = `produto-${i + 1}`;
    addProduct({ name, price: price.toFixed(2).replace(".", ","), size, unit, imageData: asset(`${key}.webp`), demoArt: key });
  });
  byId("flyerBrand").value = state.brand;
  byId("flyerValidity").value = state.validity;
  selectProduct(state.products[0]);
  changed();
  feedback("Exemplo carregado. Ao importar sua lista, as ofertas do exemplo serão substituídas.");
}

function splitListColumns(line, delimiter) {
  const cells = [""];
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"' && line[i+1] === '"' && quoted) { cells[cells.length-1] += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (char === delimiter && !quoted) cells.push("");
    else cells[cells.length-1] += char;
  }
  return cells.map((cell) => cell.trim());
}

function parseDelimitedLine(line, delimiter) {
  const [name, amount, size = "", unit = ""] = splitListColumns(line, delimiter);
  if (!name || !amount || !/^(?:R\$\s*)?\d[\d.,\s]*$/i.test(amount)) return null;
  const price = parsePrice(amount);
  return Number.isFinite(price) ? { name, price, size, unit } : null;
}

function parseListLine(line) {
  const table = parseDelimitedLine(line, "\t") || parseDelimitedLine(line, ";");
  if (table) return table;
  const product = parseProductLine(line);
  return product ? { ...product, unit: "" } : parseDelimitedLine(line, ",");
}

function importList() {
  const input = byId("flyerList");
  const accepted = [];
  const rejected = [];
  for (const raw of input.value.split(/\r\n|[\r\n\u2028\u2029]/)) {
    const line = raw.trim();
    if (!line || /^(nome|produto)[;\t,][" ]*pre[cç]o\b/i.test(line)) continue;
    const result = parseListLine(line);
    if (!result) { rejected.push(line); continue; }
    const quantity = /^(kg|un\.?|unidade|l|litro|litros)$/i.test(result.size) ? result.size : "";
    accepted.push({ name: result.name.slice(0, 80), price: result.price.toFixed(2).replace(".", ","),
      size: quantity ? "" : result.size.slice(0, 26), unit: (result.unit || quantity || "un.").slice(0, 8) });
  }
  if (!accepted.length) { feedback("Use uma oferta por linha, como Arroz — R$ 24,90 — 5 kg.", true); return; }
  if (state.sample) {
    state.sample = false;
    state.products = [];
    if (state.brand === "Borcelle") byId("flyerBrand").value = state.brand = "Minha loja";
    if ([superOfertasValidity, e2Validity].includes(state.validity)) byId("flyerValidity").value = state.validity = "";
  } else if (byId("flyerImportMode").value === "replace") {
    for (const product of state.products) product.photoRequest?.abort();
    state.products = [];
  }
  const products = accepted.map(addProduct);
  selectProduct(products[0]);
  input.value = rejected.join("\n");
  changed();
  feedback(`${accepted.length} ${accepted.length === 1 ? "produto adicionado" : "produtos adicionados"}.${rejected.length ? ` Revise as ${rejected.length} linhas que ficaram na lista.` : ""}`);
}

function paintImage(ctx, source, rect, fit = false) {
  const item = imageFor(source);
  if (!item?.loaded) return;
  const [x, y, w, h] = rect;
  const { image } = item;
  if (!fit) { ctx.drawImage(image, x, y, w, h); return; }
  const ratio = Math.min(w / image.naturalWidth, h / image.naturalHeight);
  const iw = image.naturalWidth * ratio;
  const ih = image.naturalHeight * ratio;
  ctx.drawImage(image, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
}

function font(ctx, size, weight) {
  ctx.font = `${weight} ${size}px "Bricolage Grotesque", Arial, sans-serif`;
}

function text(ctx, content, x, y, width, size, weight = 700, color = "#100a03", align = "left") {
  if (!content) return;
  font(ctx, size, weight);
  const measured = ctx.measureText(content).width;
  if (measured > width) font(ctx, Math.max(size * .56, size * width / measured), weight);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.fillText(content, x, y, width);
}

function lines(ctx, label, width, size, maxLines = 2) {
  font(ctx, size, 800);
  const words = label.split(/\s+/).filter(Boolean);
  const result = [];
  for (const word of words) {
    const last = result.at(-1);
    if (last && (ctx.measureText(last + " " + word).width <= width || result.length === maxLines)) {
      result[result.length - 1] += " " + word;
    } else result.push(word);
  }
  return result;
}

function drawPrice(ctx, product, col, y) {
  const amount = parsePrice(product.price);
  if (!Number.isFinite(amount)) return;
  const [whole, cents] = (isChile ? amount.toFixed(0) : amount.toFixed(2)).split(".");
  const [left] = col.price;
  ctx.fillStyle = col.ink === "#fff" ? "#ba1708" : "#ffbe04";
  ctx.beginPath();
  ctx.roundRect(left, y, col.price[1] - left, 42, 11.5);
  ctx.fill();
  text(ctx, currencySymbol, left + 7, y + 24, 14, 9.5, 800, col.ink);
  text(ctx, whole, left + 51, y + 23, 31, 24, 900, col.ink, "right");
  if (!isChile) text(ctx, "," + cents, left + 54, y + 15, 19, 11, 900, col.ink);
  text(ctx, product.unit || "un.", left + 55, y + 27, 17, 9.5, 800, col.ink);
}

function drawSheet(canvas, index, resolution, highlight = false) {
  const w = Math.round(WIDTH * resolution);
  const h = Math.round(HEIGHT * resolution);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(w / WIDTH, 0, 0, h / HEIGHT, 0, 0);
  ctx.fillStyle = "#850d04"; ctx.fillRect(0, 0, WIDTH, HEIGHT);
  if (!positions) return;
  if (model().uploaded) {
    drawUploadedSheet(ctx, index, positions, highlight);
    return;
  }
  if (state.model === "mais-barato") {
    drawE2Sheet(ctx, index, positions, highlight);
    return;
  }
  paintImage(ctx, asset("fundo.webp"), [0, 0, WIDTH, HEIGHT]);
  paintImage(ctx, state.seal || asset("selo.webp"), positions.selo, Boolean(state.seal));
  if (!state.seal) text(ctx, state.brand, 409, 188, 132, 28, 900, "#ed491e", "center");
  text(ctx, state.brand, 90, 784, 109, 21, 600, "#ffc61a");
  for (const [lineIndex, line] of lines(ctx, state.validity, 223, 12).entries()) {
    text(ctx, line, 405, 777 + lineIndex * 13, 223, 12, 600, "#fff5e8", "center");
  }
  const { perPage } = model();
  const products = state.products.slice(index * perPage, (index + 1) * perPage);
  products.forEach((product, i) => {
    const col = columns[i % 3];
    const row = rows[Math.floor(i / 3)];
    const priceY = row.price[i % 3];
    const exactDemoPosition = product.demoArt === `produto-${i+1}` && product.imageData === asset(`${product.demoArt}.webp`);
    paintImage(ctx, product.imageData, exactDemoPosition ? positions[product.demoArt]
      : [col.photo[0], row.photo[0], col.photo[1], row.photo[1]], !exactDemoPosition);
    const width = col.text[1] - col.text[0];
    const names = lines(ctx, product.name.toLocaleUpperCase("pt-BR"), width, 13.5);
    const caption = (product.size || product.unit).toLocaleUpperCase("pt-BR");
    if (caption) names.push(caption);
    names.forEach((name, n) => text(ctx, name, col.text[1], priceY + 21 + (n - (names.length - 1) / 2) * 13, width, 13.5, 800, "#090904", "right"));
    drawPrice(ctx, product, col, priceY);
    if (highlight && product.id === selected) {
      ctx.save();
      ctx.strokeStyle = col.ink === "#fff" ? "#fff" : "#a32213";
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(col.pick[0] + 5, row.pick[0] + 5, col.pick[1] - col.pick[0] - 10, row.pick[1] - row.pick[0] - 10);
      ctx.restore();
    }
  });
}

function redraw() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    drawSheet(preview, page, 2.5, true);
  });
}

async function applyPhoto(product, picture) {
  product.photoRequest?.abort();
  const request = new AbortController();
  product.photoRequest = request;
  const current = () => state.products.includes(product) && product.photoRequest === request;
  feedback("Removendo o fundo da foto…");
  try {
    const source = picture instanceof File ? await imageFile(picture) : picture;
    if (!current()) return;
    const { imageData } = await responseJson("/api/video/image", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ imageData: source }),
      signal: request.signal,
    });
    if (!current()) return;
    product.imageData = imageData;
    delete product.demoArt;
    renderControls();
    changed();
    feedback("Foto adicionada com fundo transparente.");
  } catch (error) {
    if (current() && error.name !== "AbortError") feedback(error.message, true);
  } finally {
    if (product.photoRequest === request) delete product.photoRequest;
  }
}

async function findPhoto() {
  const product = currentProduct();
  const name = product?.name.trim();
  if (!name) { feedback("Informe o nome do produto para buscar uma foto.", true); byId(fields.name).focus(); return; }
  imageDialogRequest?.abort();
  const controller = new AbortController();
  imageDialogRequest = controller;
  const dialog = byId("flyerPhotoDialog");
  const results = byId("flyerPhotoResults");
  const status = byId("flyerPhotoStatus");
  results.replaceChildren();
  status.textContent = `Buscando fotos com fundo branco para ${name}…`;
  dialog.showModal();
  try {
    const data = await responseJson(`/api/products/search-images?query=${encodeURIComponent(name)}`, { signal: controller.signal });
    if (imageDialogRequest !== controller) return;
    const items = (data.results || []).filter(({ imageData }) => typeof imageData === "string" && imageData.startsWith("data:image/"));
    status.textContent = items.length ? "Selecione uma foto para inserir com fundo transparente." : "Nenhuma foto encontrada. Ajuste o nome ou envie uma imagem.";
    for (const [index, item] of items.entries()) {
      const button = document.createElement("button");
      button.type = "button";
      const img = new Image();
      img.src = item.imageData; img.alt = item.title || `Foto ${index + 1}`;
      button.append(img);
      button.addEventListener("click", () => { dialog.close(); void applyPhoto(product, item.imageData); });
      results.append(button);
    }
  } catch (error) {
    if (imageDialogRequest === controller && error.name !== "AbortError") status.textContent = error.message;
  }
}

async function printFlyer() {
  preparingPrint = true;
  const status = byId("flyerExportFeedback");
  status.textContent = "Preparando as folhas para impressão…";
  status.hidden = false;
  renderControls();
  try {
    const sources = [backgroundSource(positions), sealSource(), ...state.products.map(({ imageData }) => imageData)].filter(Boolean);
    const images = await Promise.all([...new Set(sources)].map((src) => imageFor(src).done));
    if (images.some((image) => image.failed)) throw new Error("Uma das imagens não carregou. Confira as fotos antes de imprimir.");
    const deck = byId("flyerPrintSheets");
    deck.replaceChildren(...Array.from({ length: pageCount() }, (_, i) => {
      const canvas = document.createElement("canvas");
      drawSheet(canvas, i, 3.5);
      return canvas;
    }));
    window.print();
    status.hidden = true;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    preparingPrint = false;
    renderControls();
  }
}

byId("flyerAdd").addEventListener("click", () => { state.sample = false; selectProduct(addProduct(), true); changed(); });
byId("flyerExample").addEventListener("click", loadExample);
byId("flyerImport").addEventListener("click", importList);
byId("flyerFile").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  try {
    const decoded = await file.text();
    byId("flyerList").value = decoded.includes("\ufffd") ? new TextDecoder("windows-1252").decode(await file.arrayBuffer()) : decoded;
    feedback("Lista carregada. Clique em Importar lista para adicionar as ofertas.");
  } catch { feedback("Não foi possível abrir a lista.", true); }
});
byId("flyerProducts").addEventListener("click", (event) => {
  const link = event.target.closest("[data-product]");
  if (link) selectProduct(state.products.find(({ id }) => id === link.dataset.product), true);
});
for (const [key, id] of Object.entries(fields)) {
  byId(id).addEventListener("input", (event) => {
    const product = currentProduct();
    if (!product) return;
    product[key] = event.target.value;
    state.sample = false;
    const index = state.products.indexOf(product);
    byId("flyerProducts").children[index].replaceWith(productRow(product));
    changed();
  });
}
for (const [key, id] of [["brand", "flyerBrand"], ["validity", "flyerValidity"]]) {
  byId(id).addEventListener("input", (event) => { state[key] = event.target.value; changed(); });
}
byId("flyerRemove").addEventListener("click", () => {
  const product = currentProduct(), index = state.products.indexOf(product);
  if (index < 0) return;
  product.photoRequest?.abort();
  state.products.splice(index, 1);
  state.sample = false;
  selectProduct(state.products[index] || state.products[index - 1]);
  changed();
});
for (const [id, delta] of [["flyerMoveUp", -1], ["flyerMoveDown", 1]]) {
  byId(id).addEventListener("click", () => {
    const product = currentProduct(), index = state.products.indexOf(product);
    if (index < 0 || !state.products[index + delta]) return;
    [state.products[index], state.products[index + delta]] = [state.products[index + delta], product];
    state.sample = false;
    selectProduct(product);
    changed();
  });
}
byId("flyerSearch").addEventListener("click", findPhoto);
byId("flyerPhotoDialog").addEventListener("close", () => { imageDialogRequest?.abort(); imageDialogRequest = null; });
byId("flyerPhoto").addEventListener("change", (event) => {
  const file = event.target.files[0]; event.target.value = "";
  const product = currentProduct();
  if (file && product) void applyPhoto(product, file);
});
byId("flyerRemovePhoto").addEventListener("click", () => {
  const product = currentProduct();
  if (!product) return;
  product.photoRequest?.abort();
  product.imageData = "";
  renderControls();
  changed();
});
byId("flyerSeal").addEventListener("change", async (event) => {
  const file = event.target.files[0]; event.target.value = "";
  if (!file) return;
  try {
    const src = await imageFile(file);
    if ((await imageFor(src).done).failed) throw new Error("Não foi possível abrir o selo.");
    state.seal = src; renderControls(); changed();
  } catch (error) { feedback(error.message, true); }
});
byId("flyerResetSeal").addEventListener("click", () => { state.seal = ""; renderControls(); changed(); });
byId("flyerPrevious").addEventListener("click", () => { page--; renderControls(); });
byId("flyerNext").addEventListener("click", () => { page++; renderControls(); });
byId("flyerPrint").addEventListener("click", printFlyer);
window.addEventListener("afterprint", () => byId("flyerPrintSheets").replaceChildren());
document.addEventListener("visibilitychange", () => {
  if (document.hidden && savingTimer) { clearTimeout(savingTimer); storeDraft(); }
});
preview.addEventListener("click", (event) => {
  const box = preview.getBoundingClientRect();
  const x = (event.clientX - box.left) * WIDTH / box.width;
  const y = (event.clientY - box.top) * HEIGHT / box.height;
  let index;
  if (model().uploaded) index = positions ? uploadedHitIndex(positions, x, y) : -1;
  else if (state.model === "mais-barato") index = e2HitIndex(x, y);
  else {
    const row = rows.findIndex(({ pick: [start, end] }) => y >= start && y < end);
    const col = columns.findIndex(({ pick: [start, end] }) => x >= start && x < end);
    index = row >= 0 && col >= 0 ? row * 3 + col : -1;
  }
  const product = index >= 0 ? state.products[page * model().perPage + index] : null;
  if (product) selectProduct(product, true);
});

async function loadModel() {
  const key = state.model;
  ready = false;
  positions = undefined;
  byId("flyerModel").value = key;
  selectProduct(currentProduct());
  try {
    const source = model().uploaded ? `/api/flyer-themes/${key}` : asset("posicoes.json");
    if (!layoutCache.has(key)) layoutCache.set(key, responseJson(source));
    const layout = await layoutCache.get(key);
    if (key !== state.model) return;
    const background = await imageFor(backgroundSource(layout)).done;
    if (key !== state.model) return;
    if (background.failed) throw new Error("O fundo do encarte não carregou.");
    positions = layout;
    ready = true;
    renderControls();
  } catch (error) {
    layoutCache.delete(key);
    if (key === state.model) feedback(error.message, true);
  }
}

async function refreshUploadedModels() {
  const uploaded = await responseJson("/api/flyer-themes", { cache: "no-store" });
  const select = byId("flyerModel");
  select.querySelector('[data-uploaded-models]')?.remove();
  if (!uploaded.length) return;
  const group = document.createElement("optgroup");
  group.label = "Modelos importados";
  group.dataset.uploadedModels = "";
  for (const item of uploaded) {
    models[item.id] = { uploaded: true, perPage: item.perPage };
    group.append(new Option(`${item.name} · ${item.perPage} ${item.perPage === 1 ? "oferta" : "ofertas"}`, item.id));
  }
  select.append(group);
  if (Object.hasOwn(models, state.model)) select.value = state.model;
}

byId("flyerModel").addEventListener("change", (event) => {
  state.model = event.target.value;
  page = 0;
  const url = new URL(location.href);
  url.searchParams.set("modelo", state.model);
  history.replaceState(null, "", url);
  changed();
  void loadModel();
});

async function start() {
  let user;
  try { user = JSON.parse(sessionStorage.getItem("masteraudio_user")); } catch {}
  if (!user) { location.replace("/login"); return; }
  state.brand = String(user.establishmentName || "Minha loja").slice(0, 45);
  draftKey = String(user.id ?? user.whatsapp ?? user.establishmentName ?? "local");
  try {
    db = await draftDatabase();
    const saved = await readDraft();
    if (saved && Array.isArray(saved.products)) Object.assign(state, saved);
  } catch {}
  try { await refreshUploadedModels(); } catch {}
  const requested = new URLSearchParams(location.search).get("modelo");
  if (Object.hasOwn(models, requested)) state.model = requested;
  else if (!Object.hasOwn(models, state.model)) state.model = "super-ofertas";
  byId("flyerBrand").value = state.brand;
  byId("flyerValidity").value = state.validity;
  byId("flyerWorkspace").hidden = false;
  selectProduct(state.products[0]);
  void document.fonts.load('800 15px "Bricolage Grotesque"').then(redraw).catch(() => {});
  await loadModel();
}
window.addEventListener("focus", () => {
  if (ready) void refreshUploadedModels().catch(() => {});
});
void start();
