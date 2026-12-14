async function themeRequest(path = "/api/themes", options) {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    const fallback = response.status === 413 ? "O envio excedeu o limite da nuvem."
      : `Não foi possível acessar os temas (HTTP ${response.status}).`;
    throw new Error(data?.error || fallback);
  }
  return data;
}

function populateThemeFilter(select, categories) {
  const previous = select.value;
  select.replaceChildren(
    new Option("Todos os temas", ""),
    new Option("Sem categoria", "uncategorized"),
    ...categories.map(({ id, name }) => new Option(name, id)),
  );
  if ([...select.options].some(({ value }) => value === previous)) select.value = previous;
}

function themesInCategory(themes, categoryId) {
  if (!categoryId) return themes;
  return themes.filter(({ categoryIds }) => categoryId === "uncategorized" ? !categoryIds.length : categoryIds.includes(categoryId));
}

function createThemeCard(theme, animations) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "theme-card";
  card.dataset.template = "Acougue";
  card.dataset.themeId = theme.id;
  card.setAttribute("role", "radio");
  card.setAttribute("aria-checked", "false");

  const preview = document.createElement("span");
  preview.className = "theme-preview theme-retail";
  if (theme.previewUrl) {
    const image = new Image();
    image.alt = "";
    image.src = theme.previewUrl;
    preview.classList.add("has-image");
    preview.append(image);
  } else {
    preview.textContent = "9:16";
  }

  const name = document.createElement("span");
  name.className = "theme-card-name";
  name.textContent = theme.name;

  const caption = document.createElement("small");
  caption.textContent = animations.find(({ id }) => id === theme.animation)?.name || "Tema importado";

  card.append(preview, name, caption);
  return card;
}
