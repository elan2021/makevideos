"use strict";

const hostedLogin = document.getElementById("hostedLogin");
const hostedPassword = document.getElementById("hostedPassword");
const hostedFeedback = document.getElementById("hostedFeedback");
const hostedSubmit = hostedLogin.querySelector("button");
const hostedOtp = document.getElementById("hostedOtp");
const hostedPhone = document.getElementById("hostedPhone");
const hostedCode = document.getElementById("hostedCode");
const otpSubmit = document.getElementById("hostedOtpSubmit");
const otpBack = document.getElementById("hostedOtpBack");
let waitingForCode = false;

async function resumeHostedSession() {
  const response = await fetch("/api/auth/session", { cache: "no-store" });
  if (!response.ok) return false;
  const { user } = await response.json();
  sessionStorage.setItem("masteraudio_user", JSON.stringify(user));
  window.location.replace("/studio");
  return true;
}

async function bootHostedLogin() {
  sessionStorage.removeItem("masteraudio_user");
  if (await resumeHostedSession()) return;
  const response = await fetch("/api/auth/method", { cache: "no-store" });
  if (!response.ok) throw new Error("Não foi possível carregar o login.");
  const { method } = await response.json();
  hostedOtp.hidden = method !== "whatsapp";
  hostedLogin.hidden = method === "whatsapp";
}

function showHostedError(error) {
  hostedFeedback.textContent = t(error.message);
  hostedFeedback.hidden = false;
}

bootHostedLogin().catch(showHostedError);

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
    showHostedError(error);
    hostedPassword.focus();
  } finally {
    hostedSubmit.disabled = false;
  }
});

function showCodeStep(show) {
  waitingForCode = show;
  hostedPhone.disabled = show;
  hostedCode.disabled = !show;
  document.getElementById("hostedPhoneField").hidden = show;
  document.getElementById("hostedCodeField").hidden = !show;
  otpBack.hidden = !show;
  otpSubmit.textContent = show ? t("Entrar") : t("Enviar código");
  hostedCode.value = "";
  (show ? hostedCode : hostedPhone).focus();
}

otpBack.addEventListener("click", () => {
  hostedFeedback.hidden = true;
  showCodeStep(false);
});

hostedOtp.addEventListener("submit", async (event) => {
  event.preventDefault();
  hostedFeedback.hidden = true;
  otpSubmit.disabled = true;
  otpBack.disabled = true;
  try {
    const data = { whatsapp: hostedPhone.value };
    if (waitingForCode) data.code = hostedCode.value;
    const response = await fetch(waitingForCode ? "/api/auth/verify-otp" : hostedOtp.action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!response.ok) {
      const { error } = await response.json();
      throw new Error(error || "Não foi possível continuar.");
    }
    if (!waitingForCode) showCodeStep(true);
    else if (!await resumeHostedSession()) throw new Error("Não foi possível iniciar a sessão.");
  } catch (error) {
    showHostedError(error);
  } finally {
    otpSubmit.disabled = false;
    otpBack.disabled = false;
  }
});
