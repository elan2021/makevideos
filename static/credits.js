const invitedStudio = location.pathname.replace(/\/$/, "") === "/convite";
const inviteToken = invitedStudio ? location.hash.slice(1) : "";

function studioFetch(path, options = {}) {
  const url = new URL(path, location.href);
  if (!invitedStudio || url.origin !== location.origin || !/^\/(api|spots)\//.test(url.pathname)) {
    return fetch(path, options);
  }
  const headers = new Headers(options.headers);
  headers.set("X-Video-Invite", /^[a-f0-9]{64}$/.test(inviteToken) ? inviteToken : "invalid");
  return fetch(path, {...options, headers});
}

const generationCredits = {
  requestId() {
    return crypto.randomUUID().replaceAll("-", "");
  },

  async refresh() {
    const response = await studioFetch("/api/credits", { cache: "no-store" });
    if (!response.ok) throw new Error("Não foi possível consultar seus créditos.");
    const data = await response.json();
    for (const output of document.querySelectorAll("[data-credit-balance]")) {
      output.hidden = !data.enabled;
      output.textContent = data.balances ? data.balances.video + " vídeos · " + data.balances.spot + " áudios" : data.balance === 1 ? "1 crédito" : `${data.balance} créditos`;
    }
    for (const item of document.querySelectorAll("[data-credit-cost]")) item.hidden = !data.enabled;
    for (const item of document.querySelectorAll("[data-credit-admin]")) item.hidden = !data.admin;
    return data;
  },

  async check(kind = "video") {
    const data = await this.refresh();
    if (data.enabled && (data.balances?.[kind] ?? data.balance) < 1) {
      throw new Error("Saldo insuficiente. Solicite créditos ao administrador.");
    }
  },

  update() {
    void this.refresh().catch(() => {});
  },
};
if (!invitedStudio) generationCredits.update();
