const accessForm = document.getElementById("accountAccess");

accessForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = accessForm.querySelector('[type="submit"]');
  const feedback = document.getElementById("accountFeedback");
  submit.disabled = true;
  feedback.hidden = true;
  feedback.className = "feedback error";
  try {
    const response = await fetch(accessForm.action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(accessForm))),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "Não foi possível continuar. Tente novamente.");
    }
    if (accessForm.dataset.destination) {
      window.location.replace(accessForm.dataset.destination);
      return;
    }
    const result = await response.json();
    accessForm.reset();
    document.dispatchEvent(new Event("client-created"));
    feedback.textContent = result.message;
    feedback.className = "feedback success";
    feedback.hidden = false;
    submit.disabled = false;
  } catch (error) {
    feedback.textContent = error.message || "Não foi possível continuar.";
    feedback.hidden = false;
    submit.disabled = false;
  }
});

for (const button of document.querySelectorAll("[data-admin-logout]")) {
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const response = await fetch("/admin/logout", { method: "POST" });
      if (!response.ok) throw new Error();
      window.location.replace("/admin/login");
    } catch {
      button.textContent = "Tentar sair novamente";
      button.disabled = false;
    }
  });
}
