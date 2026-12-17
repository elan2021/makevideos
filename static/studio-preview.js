"use strict";

let studioPreviewBundle;
function loadStudioPreviewPlayer() {
  if (typeof window.mountStudioPreview === "function") return Promise.resolve();
  if (!studioPreviewBundle) {
    studioPreviewBundle = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/theme-live.js";
      script.onload = () => {
        if (typeof window.mountStudioPreview === "function") resolve();
        else script.onerror();
      };
      script.onerror = () => { studioPreviewBundle = null; script.remove(); reject(new Error("Editor visual indisponível.")); };
      document.head.append(script);
    });
  }
  return studioPreviewBundle;
}


function createStudioPreview({ host, still, placeholder, toggle, onStateChange }) {
  const preference = matchMedia("(prefers-reduced-motion: reduce)");
  const media = {};
  let player;
  let theme;
  let themeRequest;
  let frame = 0;
  let stopWatching = () => {};
  let offers = [];
  let brand = "";
  let validity = "";
  let format = "9:16";
  let playing = !preference.matches;
  let visible = true;
  let ready = false;
  let editing = false;
  const editor = createStudioLayoutEditor(host, { onToggle: setEditing, onChange: schedule });

  function setEditing(active) {
    if (editing === active || (active && (!ready || !visible))) return;
    editing = active;
    if (player) {
      player.dispose();
      player = window.mountStudioPreview(host);
    }
    updateControls();
    schedule();
  }

  function updateControls() {
    const action = playing ? "Pausar prévia" : "Reproduzir prévia";
    toggle.hidden = !ready || !visible || editing;
    toggle.setAttribute("aria-label", action);
    toggle.title = action;
    toggle.dataset.paused = String(!playing);
    host.classList.toggle("studio-preview-ready", ready);
    host.setAttribute("aria-hidden", String(!ready));
    still.hidden = !still.hasAttribute("src");
    still.setAttribute("aria-hidden", String(ready));
    placeholder.hidden = ready || !still.hidden;
    host.setAttribute("aria-label", theme ? `Prévia animada — ${theme.name}` : "Prévia animada das ofertas");
    editor.sync(editing && ready && visible, ready && visible, offers.slice(0, 20));
    onStateChange?.({ ready: ready && visible, editing, failed: Boolean(theme?.failed) });
  }

  function waitForArtwork(current) {
    stopWatching();
    const check = () => {
      const background = host.querySelector('[data-theme-layer="paper"], [data-l1-part="l1-fundo"]');
      const image = background || host.querySelector("img");
      const bounds = image?.getBoundingClientRect();
      if (!image?.complete || !image.naturalWidth || !bounds?.width || !bounds.height || theme !== current) return;
      ready = true;
      stopWatching();
      updateControls();
    };
    const onImageError = ({ target }) => {
      if (target.matches?.('[data-theme-layer="paper"], [data-l1-part="l1-fundo"]')) current.onError();
    };
    const timeout = setTimeout(current.onError, 20000);
    const observer = new MutationObserver(check);
    observer.observe(host, { childList: true, subtree: true });
    const resize = new ResizeObserver(check);
    resize.observe(host);
    host.addEventListener("load", check, true);
    host.addEventListener("error", onImageError, true);
    stopWatching = () => {
      clearTimeout(timeout);
      observer.disconnect();
      resize.disconnect();
      host.removeEventListener("load", check, true);
      host.removeEventListener("error", onImageError, true);
      stopWatching = () => {};
    };
    check();
  }

  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const active = theme;
      if (!active?.details || !player) return;
      const itemsForPreview = offers.slice(0, 20);
      const selectedOffers = editing ? itemsForPreview.slice(editor.offerIndex(), editor.offerIndex() + 1) : itemsForPreview;
      const items = selectedOffers.map(({ name, price, size, unit, editorKey }) => ({
        name, price, size, unit, visualLayout: editor.layout(editorKey),
      }));
      const photos = selectedOffers.map(({ imageData }) => imageData || undefined);
      if (!items.length) {
        const useThemeSample = Object.keys(active.details.l1Layers || {}).some(id => id.startsWith("pdf-"));
        items.push({ name: "Produto de teste", price: 0, unit: "un.", visualLayout: editor.layout() });
        photos.push(useThemeSample ? undefined : "/api/themes/preview-product");
      }
      const { settings, id, art, l1Layers, transitionPalette } = active.details;
      player.draw({
        theme: { ...settings, themeId: id, l1Layers, transitionPalette }, art, offers: items, photos, format,
        brand: brand.trim() || "Minha loja", logo: media.logo, badge: media.badge,
        locale: typeof appLocale === "undefined" ? "pt-BR" : appLocale,
        currency: typeof currencySymbol === "undefined" ? undefined : currencySymbol,
        playing: playing && !editing && visible && !document.hidden,
      }, active.onReady, active.onError);
    });
  }

  async function select(id, name, thumbnail) {
    if (theme?.id === id && theme?.details && ready) return;
    themeRequest?.abort();
    stopWatching();
    ready = false;
    editing = false;
    editor.bind(null);
    if (player) { player.dispose(); player = null; }
    theme = id ? { id, name } : null;
    if (thumbnail) still.src = thumbnail;
    else still.removeAttribute("src");
    still.alt = theme ? `Arte do tema ${name}` : "";
    placeholder.textContent = theme ? "Carregando a prévia do tema…" : "Selecione um tema para ver a prévia.";
    updateControls();
    if (!theme) return;

    const current = theme;
    const controller = new AbortController();
    themeRequest = controller;
    current.onReady = () => { if (theme === current) waitForArtwork(current); };
    current.onError = () => {
      if (theme !== current) return;
      stopWatching();
      ready = false;
      editing = false;
      editor.bind(null);
      current.details = null;
      current.failed = true;
      if (player) { player.dispose(); player = null; }
      placeholder.textContent = "Não foi possível abrir a prévia animada.";
      updateControls();
    };
    try {
      const [, details] = await Promise.all([
        loadStudioPreviewPlayer(),
        themeRequestJson(`/api/themes/${id}/adjustments`, controller.signal),
      ]);
      if (theme !== current) return;
      current.details = details;
      editor.bind(details);
      player = window.mountStudioPreview(host);
      schedule();
    } catch (error) {
      if (error.name !== "AbortError") current.onError();
    }
  }

  toggle.addEventListener("click", () => {
    playing = !playing;
    updateControls();
    schedule();
  });
  preference.addEventListener("change", ({ matches }) => {
    if (!matches) return;
    playing = false;
    updateControls();
    schedule();
  });
  document.addEventListener("visibilitychange", schedule);

  return {
    select,
    setEditing,
    update(nextOffers, nextBrand, nextFormat, nextValidity = "") {
      offers = nextOffers;
      brand = nextBrand;
      format = nextFormat;
      validity = nextValidity;
      updateControls();
      schedule();
    },
    setVisible(value) {
      visible = value;
      if (!visible && editing) setEditing(false);
      updateControls();
      schedule();
    },
    getOfferLayout(editorKey) {
      return theme ? structuredClone(editor.layout(editorKey)) : {};
    },
    setAsset(key, file) {
      if (media[key]) URL.revokeObjectURL(media[key]);
      media[key] = file ? URL.createObjectURL(file) : undefined;
      schedule();
    },
    stillFailed() {
      still.removeAttribute("src");
      updateControls();
    },
  };
}

async function themeRequestJson(url, signal) {
  const response = await (window.studioFetch || fetch)(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("O tema não está disponível.");
  return response.json();
}
