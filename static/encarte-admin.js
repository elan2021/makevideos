"use strict";

function startFlyerAdmin() {
  const form = document.getElementById("flyerThemeUpload");
  const input = document.getElementById("flyerThemeZip");
  const submit = document.getElementById("flyerThemeSubmit");
  const status = document.getElementById("flyerThemeFeedback");
  const filename = document.getElementById("flyerThemeFilename");
  const list = document.getElementById("flyerThemeList");

  function show(message, failed = false) {
    status.textContent = message;
    status.className = `feedback ${failed ? "error" : "success"}`;
    status.hidden = false;
  }

  async function refresh() {
    const models = await themeRequest("/api/flyer-themes", { cache: "no-store" });
    list.replaceChildren(...models.map(({ id, name, perPage }) => {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = `/encarte?modelo=${encodeURIComponent(id)}`;
      link.textContent = `${name} · ${perPage} ${perPage === 1 ? "oferta" : "ofertas"} por folha`;
      item.append(link);
      return item;
    }));
  }

  input.addEventListener("change", () => {
    filename.textContent = input.files[0]?.name || "Nenhum arquivo";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const file = input.files[0];
    if (!file || submit.disabled) return;
    if (!file.name.toLowerCase().endsWith(".zip") || file.size > 20 * 1024 * 1024) {
      show("Escolha um arquivo ZIP de até 20 MB.", true);
      return;
    }
    submit.disabled = input.disabled = true;
    show("Carregando o modelo…");
    try {
      const model = await themeRequest("/api/flyer-themes", {
        method: "POST", headers: { "Content-Type": "application/zip" }, body: file,
      });
      input.value = "";
      filename.textContent = "Nenhum arquivo";
      show(`${model.name} está disponível no editor de encartes.`);
      try { await refresh(); } catch {}
    } catch (error) {
      show(error.message, true);
    } finally {
      submit.disabled = input.disabled = false;
    }
  });
  void refresh().catch((error) => show(error.message, true));
}
