const generationCredits = {
  requestId() {
    return crypto.randomUUID().replaceAll("-", "");
  },

  async refresh() {
    const response = await fetch("/api/credits", { cache: "no-store" });
    if (!response.ok) throw new Error("Não foi possível consultar seus créditos.");
    const data = await response.json();
    for (const output of document.querySelectorAll("[data-credit-balance]")) {
      output.hidden = !data.enabled;
      output.textContent = data.balance === 1 ? "1 crédito" : `${data.balance} créditos`;
    }
    for (const item of document.querySelectorAll("[data-credit-cost]")) item.hidden = !data.enabled;
    for (const item of document.querySelectorAll("[data-credit-admin]")) item.hidden = !data.admin;
    return data;
  },

  async check() {
    const data = await this.refresh();
    if (data.enabled && data.balance < 1) {
      throw new Error("Saldo insuficiente. Solicite créditos ao administrador.");
    }
  },

  update() {
    void this.refresh().catch(() => {});
  },
};
generationCredits.update();
