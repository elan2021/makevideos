const clientList = document.getElementById("clientList");
async function loadClients() {
  const status = document.getElementById("clientListStatus");
  try {
    const response = await fetch("/api/admin/clientes", {cache:"no-store"});
    if (!response.ok) throw Error("Não foi possível carregar os clientes.");
    const clients = await response.json();
    clientList.replaceChildren();
    for (const client of clients) {
      const row = document.createElement("p");
      row.style.cssText="padding:12px 0;border-bottom:1px solid #dfe4df;overflow-wrap:anywhere";
      const title = document.createElement("strong");
      title.textContent = client.business;
      const detail = document.createElement("span");
      detail.style.display = "block";
      detail.textContent = client.owner + " · +" + client.phone + (client.balances ? " · " + client.balances.video + " vídeos / " + client.balances.spot + " áudios" : " · Conta anterior");
      row.append(title,detail);
      clientList.append(row);
    }
    status.textContent = clients.length ? clients.length + " clientes" : "Nenhum cliente cadastrado.";
  } catch (e) {
    status.textContent = e.message;
  }
}
document.addEventListener("client-created", loadClients);
void loadClients();
