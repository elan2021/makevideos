const gallery = document.getElementById("themeAdminGallery");
const empty = document.getElementById("themeAdminEmpty");
const feedback = document.getElementById("themeAdminFeedback");
const animationInput = document.getElementById("themeAnimation");
const importCategory = document.getElementById("themeImportCategory");
const animationHint = document.getElementById("themeAnimationHint");
const uploadButton = document.getElementById("uploadThemeBtn");
const zipInput = document.getElementById("themeZip");
const deleteControl = document.getElementById("themeDeleteControl");
const deleteButton = document.getElementById("deleteThemeBtn");
const categoryForm = document.getElementById("categoryForm");
const categoryName = document.getElementById("categoryName");
const categorySave = document.getElementById("categorySave");
const categoryCancelControl = document.getElementById("categoryCancelControl");
const categoryCancel = document.getElementById("categoryCancel");
const categoryList = document.getElementById("themeCategories");
const filterControl = document.getElementById("adminThemeFilterControl");
const filter = document.getElementById("adminThemeCategoryFilter");
const assignment = document.getElementById("themeCategoryAssignment");
const assignmentTitle = document.getElementById("themeCategoryAssignmentTitle");
const choices = document.getElementById("themeCategoryChoices");
const assignmentSave = document.getElementById("themeCategorySave");
const inspector = document.getElementById("themeInspector");
const inspectorTitle = document.getElementById("themeInspectorTitle");
const inspectorImage = document.getElementById("themeInspectorImage");
const inspectorPlaceholder = document.getElementById("themeInspectorPlaceholder");
const inspectorFeedback = document.getElementById("themeInspectorFeedback");
const categoryFeedback = document.getElementById("themeCategoryFeedback");
const uploadFeedback = document.getElementById("themeUploadFeedback");
const dropZone = document.getElementById("themeDropZone");
const search = document.getElementById("adminThemeSearch");
const clearFilters = document.getElementById("clearAdminFilters");
const libraryCount = document.getElementById("adminThemeCount");

let catalog;
let selectedThemeId = null;
let editingCategory = null;
let changingCatalog = false;

function showAdminFeedback(type, message, target = feedback) {
  const output = target === inspectorFeedback && !inspector.open ? feedback : target;
  output.classList.remove("success", "error");
  output.classList.add(type);
  output.textContent = message;
  output.hidden = false;
}

function updateAnimationHint() {
  const animation = catalog?.animations.find(({ id }) => id === animationInput.value);
  animationHint.textContent = animation
    ? animation.description
    : "";
}

function updateAdminControls() {
  const ready = Boolean(catalog);
  uploadButton.disabled = !ready || changingCatalog;
  uploadButton.textContent = dropZone.getAttribute("aria-busy") === "true" ? "Importando…" : "Selecionar arquivo ZIP";
  animationInput.disabled = !ready || changingCatalog;
  importCategory.disabled = !ready || changingCatalog;
  search.disabled = !ready;
  categorySave.disabled = !ready || changingCatalog;
  assignmentSave.disabled = changingCatalog;
  deleteButton.disabled = changingCatalog;
  for (const button of categoryList.querySelectorAll("button")) button.disabled = changingCatalog;
  deleteControl.hidden = !selectedThemeId;
  if (!ready && !changingCatalog) libraryCount.textContent = "Biblioteca indisponível";
}

function renderAssignment(theme) {
  const hasCategories = catalog.categories.length > 0;
  assignmentSave.hidden = !hasCategories;
  document.getElementById("themeAssignmentEmpty").hidden = hasCategories;
  choices.replaceChildren(...catalog.categories.map(({ id, name }) => {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.name = "categoryIds";
    input.value = id;
    input.checked = theme.categoryIds.includes(id);
    label.append(input, name);
    return label;
  }));
}

function renderInspector(theme) {
  inspectorTitle.textContent = theme.name;
  document.getElementById("themeInspectorAdjust").href = "/admin/ajustes?tema=" + encodeURIComponent(theme.id);
  document.getElementById("themeInspectorAnimation").textContent =
    catalog.animations.find(({ id }) => id === theme.animation)?.name || "Tema importado";
  inspectorImage.alt = `Arte do tema ${theme.name}`;
  inspectorImage.hidden = !theme.previewUrl;
  inspectorPlaceholder.hidden = Boolean(theme.previewUrl);
  if (theme.previewUrl) {
    if (inspectorImage.getAttribute("src") !== theme.previewUrl) inspectorImage.src = theme.previewUrl;
    else if (inspectorImage.complete && !inspectorImage.naturalWidth) {
      inspectorImage.hidden = true;
      inspectorPlaceholder.hidden = false;
    }
  } else {
    inspectorImage.removeAttribute("src");
  }
  renderAssignment(theme);
}

function openInspector(id) {
  const theme = catalog.themes.find((item) => item.id === id);
  if (!theme || changingCatalog) return;
  selectedThemeId = id;
  inspectorFeedback.hidden = true;
  renderInspector(theme);
  updateAdminControls();
  inspector.showModal();
}

function normalizeSearch(value) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR").trim();
}

function renderGallery() {
  const query = normalizeSearch(search.value);
  const visible = themesInCategory(catalog.themes, filter.value).filter((theme) => normalizeSearch(theme.name).includes(query));
  gallery.replaceChildren(...visible.map((theme) => {
    const card = createThemeCard(theme, catalog.animations);
    card.removeAttribute("role");
    card.removeAttribute("aria-checked");
    card.setAttribute("aria-haspopup", "dialog");
    const image = card.querySelector("img");
    if (image) {
      image.loading = "lazy";
      image.addEventListener("error", () => {
        const preview = image.parentElement;
        if (!preview) return;
        preview.classList.remove("has-image");
        preview.textContent = "Sem miniatura";
      });
    } else {
      card.querySelector(".theme-preview").textContent = "Sem miniatura";
    }
    const names = catalog.categories.filter(({ id }) => theme.categoryIds.includes(id)).map(({ name }) => name);
    const tag = document.createElement("span");
    tag.className = "admin-category-tag";
    tag.textContent = names.length > 1 ? `${names[0]} +${names.length - 1}` : names[0] || "Sem categoria";
    tag.title = names.join(", ");
    card.append(tag);
    return card;
  }));
  const filtered = Boolean(filter.value || query);
  libraryCount.textContent = filtered
    ? `${visible.length} de ${catalog.themes.length} temas`
    : `${catalog.themes.length} ${catalog.themes.length === 1 ? "tema disponível" : "temas disponíveis"}`;
  empty.hidden = visible.length > 0;
  clearFilters.hidden = !filtered;
  document.getElementById("themeAdminEmptyMessage").textContent = filtered
    ? "Nenhum tema corresponde à busca ou ao filtro."
    : "Importe um pacote ZIP para adicionar o primeiro tema.";
  const opened = catalog.themes.find(({ id }) => id === selectedThemeId);
  if (inspector.open && opened) renderInspector(opened);
}

function renderCategoryList() {
  document.getElementById("themeCategoriesEmpty").hidden = catalog.categories.length > 0;
  categoryList.replaceChildren(...catalog.categories.map(({ id, name }) => {
    const row = document.createElement("li");
    row.className = "theme-category-row";
    const label = document.createElement("span");
    const count = catalog.themes.filter((theme) => theme.categoryIds.includes(id)).length;
    label.className = "admin-category-name";
    const total = document.createElement("small");
    total.textContent = `${count} ${count === 1 ? "tema" : "temas"}`;
    label.append(name, total);
    const actions = document.createElement("div");
    actions.className = "admin-row-actions";
    row.append(label, actions);
    for (const [action, text] of [["rename", "Renomear"], ["delete", "Excluir"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "inline-btn";
      button.dataset.action = action;
      button.dataset.categoryId = id;
      button.setAttribute("aria-label", `${text} ${name}`);
      button.textContent = text;
      actions.append(button);
    }
    return row;
  }));
}

function renderCatalog() {
  const previousAnimation = animationInput.value;
  animationInput.replaceChildren(...catalog.animations.map(({ id, name }) => new Option(name, id)));
  if (catalog.animations.some(({ id }) => id === previousAnimation)) animationInput.value = previousAnimation;
  updateAnimationHint();
  const previousCategory = importCategory.value;
  importCategory.replaceChildren(
    new Option("Sem categoria", ""),
    ...catalog.categories.map(({ id, name }) => new Option(name, id)),
  );
  if (catalog.categories.some(({ id }) => id === previousCategory)) importCategory.value = previousCategory;
  populateThemeFilter(filter, catalog.categories);
  filterControl.hidden = !catalog.categories.length;
  renderCategoryList();
  renderGallery();
}

async function changeCatalog(change, target = feedback) {
  if (changingCatalog) return;
  changingCatalog = true;
  target.hidden = true;
  feedback.hidden = true;
  updateAdminControls();
  try {
    await change();
    renderCatalog();
  } catch (error) {
    showAdminFeedback("error", error.message, target);
  } finally {
    changingCatalog = false;
    updateAdminControls();
  }
}

async function importTheme(file) {
  if (!file || uploadButton.disabled) return;
  if (!file.name.toLocaleLowerCase("pt-BR").endsWith(".zip") || file.size > 20 * 1024 * 1024) {
    showAdminFeedback("error", "Envie um arquivo ZIP de até 20 MB.", uploadFeedback);
    return;
  }
  dropZone.setAttribute("aria-busy", "true");
  try {
    await changeCatalog(async () => {
      const query = new URLSearchParams({ animation: animationInput.value });
      const category = catalog.categories.find(({ id }) => id === importCategory.value);
      if (category) query.set("category", category.id);
      let body = file;
      let contentType = "application/zip";
      if (file.size > 4_000_000) {
        const uploadId = crypto.randomUUID().replaceAll("-", "");
        const partBytes = 3 * 1024 * 1024;
        const parts = Math.ceil(file.size / partBytes);
        for (let index = 0; index < parts; index += 1) {
          showAdminFeedback("info", `Enviando parte ${index + 1} de ${parts}…`, uploadFeedback);
          await themeRequest(`/api/themes/upload/${uploadId}/${index}`, {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body: file.slice(index * partBytes, (index + 1) * partBytes),
          });
        }
        body = JSON.stringify({ uploadId, parts });
        contentType = "application/json";
      }
      const theme = await themeRequest(`/api/themes?${query}`, {
        method: "POST", headers: { "Content-Type": contentType }, body,
      });
      catalog = await themeRequest();
      filter.value = "";
      search.value = "";
      const message = category
        ? `${theme.name} está disponível no Studio na categoria ${category.name}.`
        : `${theme.name} está disponível no Studio.`;
      showAdminFeedback("success", message, uploadFeedback);
    }, uploadFeedback);
  } finally {
    dropZone.removeAttribute("aria-busy");
    updateAdminControls();
  }
}

function deleteTheme() {
  const theme = catalog?.themes.find(({ id }) => id === selectedThemeId);
  if (!theme || changingCatalog) return;
  const animation = catalog.animations.find(({ id }) => id === theme.animation)?.name;
  if (!window.confirm(`Excluir “${theme.name}” (${animation}) da galeria?`)) return;
  void changeCatalog(async () => {
    await themeRequest(`/api/themes/${encodeURIComponent(theme.id)}`, { method: "DELETE" });
    catalog.themes = catalog.themes.filter(({ id }) => id !== theme.id);
    inspector.close();
    showAdminFeedback("success", `“${theme.name}” foi excluído da galeria.`);
  }, inspectorFeedback);
}

function resetCategoryForm() {
  editingCategory = null;
  categoryForm.reset();
  categorySave.textContent = "Criar categoria";
  categoryCancelControl.hidden = true;
}

function categoryAction(event) {
  if (!catalog || changingCatalog) return;
  const button = event.target.closest("button[data-category-id]");
  if (!button) return;
  const category = catalog.categories.find(({ id }) => id === button.dataset.categoryId);
  if (!category) return;
  if (button.dataset.action === "rename") {
    editingCategory = category.id;
    categoryName.value = category.name;
    categorySave.textContent = "Salvar nome";
    categoryCancelControl.hidden = false;
    categoryName.focus();
    return;
  }
  if (!window.confirm(`Excluir a categoria “${category.name}”? Os temas continuarão na galeria.`)) return;
  void changeCatalog(async () => {
    catalog = await themeRequest(`/api/theme-categories/${encodeURIComponent(category.id)}`, { method: "DELETE" });
    if (editingCategory === category.id) resetCategoryForm();
    showAdminFeedback("success", "Categoria excluída.", categoryFeedback);
  }, categoryFeedback);
}

function jsonOptions(method, body) {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

function startSoundtrackAdmin() {
  const form = document.getElementById("soundtrackUpload");
  const fileInput = document.getElementById("soundtrackFile");
  const filename = document.getElementById("soundtrackFilename");
  const save = document.getElementById("soundtrackSave");
  const status = document.getElementById("soundtrackFeedback");
  const list = document.getElementById("soundtrackList");
  const empty = document.getElementById("soundtracksEmpty");
  let tracks = [];
  let busy = true;

  function renderTracks() {
    list.replaceChildren(...tracks.map((track) => {
      const item = document.createElement("li");
      item.className = "soundtrack-item";
      const name = document.createElement("strong");
      name.textContent = track.name;
      const player = document.createElement("audio");
      player.controls = true;
      player.preload = "none";
      player.src = track.audioUrl;
      player.setAttribute("aria-label", track.name);
      player.addEventListener("play", () => {
        for (const other of list.querySelectorAll("audio")) {
          if (other !== player) other.pause();
        }
      });
      item.append(name, player);
      return item;
    }));
    empty.textContent = "Nenhuma trilha cadastrada.";
    empty.hidden = Boolean(tracks.length);
  }

  fileInput.addEventListener("change", () => {
    filename.textContent = fileInput.files[0]?.name || "Nenhum arquivo";
    filename.title = filename.textContent;
    status.hidden = true;
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const file = fileInput.files[0];
    if (!file || busy) return;
    if (file.size > 40 * 1024 * 1024 || !/\.(mp3|wav|m4a)$/i.test(file.name)) {
      showAdminFeedback("error", "Escolha um arquivo MP3, WAV ou M4A de até 40 MB.", status);
      return;
    }
    busy = true;
    save.disabled = true;
    fileInput.disabled = true;
    save.textContent = "Enviando trilha…";
    status.hidden = true;
    try {
      const query = new URLSearchParams({ filename: file.name });
      const track = await themeRequest(`/api/soundtracks?${query}`, {
        method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file,
      });
      tracks = [...tracks, track].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
      renderTracks();
      form.reset();
      filename.textContent = "Nenhum arquivo";
      filename.title = "";
      showAdminFeedback("success", `${track.name} está disponível no Studio.`, status);
    } catch (error) {
      showAdminFeedback("error", error.message, status);
    } finally {
      busy = false;
      save.disabled = false;
      fileInput.disabled = false;
      save.textContent = "Adicionar trilha";
    }
  });

  save.disabled = true;
  themeRequest("/api/soundtracks").then((result) => {
    tracks = result;
    renderTracks();
  }).catch(() => {
    empty.textContent = "Não foi possível carregar as trilhas. Atualize a página para tentar novamente.";
  }).finally(() => {
    busy = false;
    save.disabled = false;
  });
}

function startThemeAdmin() {
  try {
    const session = JSON.parse(sessionStorage.getItem("masteraudio_user"));
    if (!session || typeof session !== "object") {
      window.location.replace("/login");
      return;
    }
    const name = String(session.establishmentName || session.ownerName || "Conta ativa");
    document.getElementById("studioUserLabel").textContent = name;
    document.getElementById("themeAdminUserInitial").textContent = [...name.trim()][0]?.toLocaleUpperCase("pt-BR") || "M";
  } catch {
    window.location.replace("/login");
    return;
  }

  document.getElementById("themeAdminLogout").addEventListener("click", () => {
    sessionStorage.removeItem("masteraudio_user");
    window.location.replace("/logout");
  });
  startSoundtrackAdmin();
  startFlyerAdmin();
  uploadButton.addEventListener("click", () => zipInput.click());
  zipInput.addEventListener("change", () => {
    const file = zipInput.files[0];
    zipInput.value = "";
    importTheme(file);
  });
  dropZone.addEventListener("dragover", (event) => {
    if (!Array.from(event.dataTransfer.types).includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = uploadButton.disabled ? "none" : "copy";
    dropZone.classList.toggle("is-dragging", !uploadButton.disabled);
  });
  dropZone.addEventListener("dragleave", (event) => {
    if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove("is-dragging");
  });
  dropZone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropZone.classList.remove("is-dragging");
    const files = event.dataTransfer.files;
    if (files.length > 1 && !uploadButton.disabled) {
      showAdminFeedback("error", "Envie um tema por vez.", uploadFeedback);
      return;
    }
    void importTheme(files[0]);
  });
  animationInput.addEventListener("change", updateAnimationHint);
  deleteButton.addEventListener("click", deleteTheme);
  filter.addEventListener("change", renderGallery);
  search.addEventListener("input", renderGallery);
  clearFilters.addEventListener("click", () => {
    filter.value = "";
    search.value = "";
    renderGallery();
    search.focus();
  });
  inspectorImage.addEventListener("error", () => {
    inspectorImage.hidden = true;
    inspectorPlaceholder.hidden = false;
  });
  inspector.addEventListener("close", () => {
    const previous = selectedThemeId;
    selectedThemeId = null;
    const card = [...gallery.children].find((item) => item.dataset.themeId === previous);
    (card || search).focus();
  });
  gallery.addEventListener("click", (event) => {
    const card = event.target.closest(".theme-card");
    if (card) openInspector(card.dataset.themeId);
  });
  categoryList.addEventListener("click", categoryAction);
  categoryCancel.addEventListener("click", resetCategoryForm);
  categoryForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const id = editingCategory;
    const name = categoryName.value.trim();
    if (name.length < 2) {
      showAdminFeedback("error", "Digite um nome com pelo menos dois caracteres.", categoryFeedback);
      categoryName.focus();
      return;
    }
    void changeCatalog(async () => {
      const path = id ? `/api/theme-categories/${encodeURIComponent(id)}` : "/api/theme-categories";
      catalog = await themeRequest(path, jsonOptions(id ? "PUT" : "POST", { name }));
      resetCategoryForm();
      showAdminFeedback("success", id ? "Categoria renomeada." : "Categoria criada.", categoryFeedback);
    }, categoryFeedback);
  });
  assignment.addEventListener("submit", (event) => {
    event.preventDefault();
    const id = selectedThemeId;
    if (!id) return;
    const categoryIds = new FormData(assignment).getAll("categoryIds");
    void changeCatalog(async () => {
      catalog = await themeRequest(`/api/themes/${encodeURIComponent(id)}/categories`, jsonOptions("PUT", { categoryIds }));
      showAdminFeedback("success", "Categorias do tema atualizadas.", inspectorFeedback);
    }, inspectorFeedback);
  });

  void changeCatalog(async () => { catalog = await themeRequest(); });
}

startThemeAdmin();
