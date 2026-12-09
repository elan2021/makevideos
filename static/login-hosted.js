"use strict";

const hostedLogin = document.getElementById("hostedLogin");
const hostedPassword = document.getElementById("hostedPassword");
const hostedFeedback = document.getElementById("hostedFeedback");
const hostedSubmit = hostedLogin.querySelector("button");

async function resumeHostedSession() {
  const response = await fetch("/api/auth/session", { cache: "no-store" });
  if (!response.ok) return false;
  const { user } = await response.json();
  sessionStorage.setItem("masteraudio_user", JSON.stringify(user));
  window.location.replace("/studio");
  return true;
}

sessionStorage.removeItem("masteraudio_user");
resumeHostedSession().catch(() => {});

hostedLogin.addEventListener("submit", async (event) => {
  event.preventDefault();
  hostedFeedback.hidden = true;
  hostedSubmit.disabled = true;
  try {
    const response = await fetch(hostedLogin.action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: hostedPassword.value }),
    });
    if (!response.ok) {
      const { error } = await response.json();
      throw new Error(error || "Não foi possível entrar.");
    }
    if (!await resumeHostedSession()) throw new Error("Não foi possível iniciar a sessão.");
  } catch (error) {
    hostedFeedback.textContent = error.message;
    hostedFeedback.hidden = false;
    hostedPassword.focus();
  } finally {
    hostedSubmit.disabled = false;
  }
});
