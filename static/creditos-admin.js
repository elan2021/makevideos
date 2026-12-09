const creditForm = document.getElementById("creditAdminForm");
const creditPhone = document.getElementById("creditPhone");
const creditQuantity = document.getElementById("creditQuantity");
const creditPanel = document.getElementById("creditGrantPanel");
const creditAccount = document.getElementById("creditAccount");
const creditFeedback = document.getElementById("creditFeedback");
let pendingGrant = null;

creditPhone.addEventListener("input", () => { creditPanel.hidden = true; });
creditForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const grant = event.submitter?.value === "grant";
  if (grant && (!creditQuantity.value || !creditQuantity.reportValidity())) {
    creditQuantity.focus();
    return;
  }
  const payload = { whatsapp: creditPhone.value.trim() };
  if (grant) {
    payload.amount = creditQuantity.valueAsNumber;
    const signature = JSON.stringify(payload);
    if (pendingGrant?.signature !== signature) {
      pendingGrant = { signature, id: generationCredits.requestId() };
    }
    payload.requestId = pendingGrant.id;
  }
  const controls = [...creditForm.elements];
  controls.forEach(control => { control.disabled = true; });
  creditFeedback.hidden = true;
  try {
    const response = await fetch("/api/admin/credits", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Não foi possível atualizar os créditos.");
    creditAccount.textContent = `${data.establishment} · Saldo de ${data.balance} ${data.balance === 1 ? "crédito" : "créditos"}`;
    creditPanel.hidden = false;
    if (grant) {
      pendingGrant = null;
      creditQuantity.value = "";
      creditFeedback.textContent = "Créditos adicionados.";
      creditFeedback.className = "feedback success";
      creditFeedback.hidden = false;
    }
  } catch (error) {
    creditFeedback.textContent = error.message;
    creditFeedback.className = "feedback error";
    creditFeedback.hidden = false;
  } finally {
    controls.forEach(control => { control.disabled = false; });
  }
});
