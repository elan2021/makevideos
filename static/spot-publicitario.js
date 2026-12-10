const spotBriefForm = document.getElementById("spotBriefForm");
const spotTabs = [...document.querySelectorAll(".spot-tabs [role=tab]")];
const spotPastedText = document.getElementById("spotPastedText");
const spotGeneratedScript = document.getElementById("spotGeneratedScript");
const spotText = document.getElementById("spotText");
const briefFeedback = document.getElementById("briefFeedback");
const writeSpot = document.getElementById("writeSpot");
const spotChatInput = document.getElementById("spotBrief");
const spotConversation = document.getElementById("spotConversation");
const spotTone = document.getElementById("spotTone");
const spotDuration = document.getElementById("spotDuration");
const finishSpotScript = document.getElementById("finishSpotScript");
const resetSpotChat = document.getElementById("resetSpotChat");
const spotMessages = [];
const maxChatTurns = 12;
const spotVoiceDialog = document.getElementById("spotVoiceDialog");
const spotOpenVoices = document.getElementById("spotOpenVoices");
const spotVoiceList = document.getElementById("spotVoiceList");
const spotVoiceStatus = document.getElementById("spotVoiceStatus");
const spotVoiceSearch = document.getElementById("spotVoiceSearch");
const spotSelectedVoice = document.getElementById("spotSelectedVoice");
const spotMusic = document.getElementById("spotMusic");
const spotMusicFile = document.getElementById("spotMusicFile");
const spotEntry = document.getElementById("spotEntry");
const spotDuck = document.getElementById("spotDuck");
const makeSpotAudio = document.getElementById("makeSpotAudio");
const spotAudioFeedback = document.getElementById("spotAudioFeedback");
const spotMp3Output = document.getElementById("spotMp3Output");
const spotMp3Player = document.getElementById("spotMp3Player");
const spotMp3Download = document.getElementById("spotMp3Download");

let spotVoice;
let voiceChoices = [];
let voiceRequest;
let tracks = new Map();
let spotMp3Url;
let audioRevision = 0;
let spotPronunciations = [];

function showSpotFeedback(target, type, message) {
  target.className = `feedback ${type}`;
  target.textContent = message;
  target.hidden = false;
}

let activeTab = spotTabs[0];

function selectSpotTab(tab) {
  if (tab === activeTab) return;
  activeTab = tab;
  for (const item of spotTabs) {
    const selected = item === tab;
    item.setAttribute("aria-selected", String(selected));
    item.tabIndex = selected ? 0 : -1;
    document.getElementById(item.getAttribute("aria-controls")).hidden = !selected;
  }
  invalidateSpotAudio();
}

for (const [index, tab] of spotTabs.entries()) {
  tab.addEventListener("click", () => selectSpotTab(tab));
  tab.addEventListener("keydown", (event) => {
    const targets = { ArrowLeft: 1 - index, ArrowRight: 1 - index, Home: 0, End: 1 };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    const target = spotTabs[targets[event.key]];
    selectSpotTab(target);
    target.focus();
  });
}

function invalidateSpotAudio() {
  audioRevision += 1;
  if (!spotMp3Url) return;
  spotMp3Player.pause();
  spotMp3Player.removeAttribute("src");
  spotMp3Player.load();
  spotMp3Download.removeAttribute("href");
  spotMp3Output.hidden = true;
  URL.revokeObjectURL(spotMp3Url);
  spotMp3Url = undefined;
  if (spotAudioFeedback.classList.contains("success")) spotAudioFeedback.hidden = true;
}

function displayDraft(result) {
  spotText.value = result.text;
  spotPronunciations = result.pronunciation ?? [];
  spotGeneratedScript.hidden = false;
  if (activeTab === spotTabs[1]) {
    invalidateSpotAudio();
  }
}

function addSpotMessage(role, text) {
  const bubble = document.createElement("p");
  bubble.className = "spot-message";
  bubble.dataset.role = role;
  const author = document.createElement("strong");
  author.textContent = role === "user" ? "Você" : "Assistente de roteiro";
  const message = document.createElement("span");
  message.textContent = text;
  bubble.append(author, message);
  spotConversation.append(bubble);
  spotConversation.scrollTop = spotConversation.scrollHeight;
  return bubble;
}

async function sendSpotMessage({ finish = false } = {}) {
  if (writeSpot.disabled || !spotBriefForm.reportValidity()) return;
  const typedMessage = spotChatInput.value.trim();
  const message = typedMessage || (finish ? "Gere o roteiro com o que já informei." : "");
  if (!message) {
    spotChatInput.focus();
    return;
  }

  const bubble = addSpotMessage("user", message);
  const latestDraft = spotText.value;
  const wasResponding = !finishSpotScript.hidden;
  const fields = [writeSpot, spotChatInput, spotTone, spotDuration, finishSpotScript, resetSpotChat];
  fields.forEach((field) => { field.disabled = true; });
  writeSpot.textContent = "Preparando resposta…";
  briefFeedback.hidden = true;
  let complete = false;

  try {
    const result = await readJson("/api/audio/advertising-script", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "chat",
        messages: [...spotMessages, message],
        tone: spotTone.value,
        duration: spotDuration.value === "" ? null : spotDuration.valueAsNumber,
        draft: latestDraft,
        finish,
      }),
    });
    const reply = result.question || "O roteiro está pronto. Você pode editar o texto abaixo ou pedir um ajuste aqui.";
    spotMessages.push(message, reply);
    addSpotMessage("assistant", reply);
    spotChatInput.value = "";
    resetSpotChat.hidden = false;
    complete = spotMessages.length >= maxChatTurns * 2;
    finishSpotScript.hidden = !result.question || complete;
    if (!result.question) displayDraft(result);
    if (complete) showSpotFeedback(briefFeedback, "success", "Para preparar outro roteiro, abra uma nova conversa.");
  } catch (error) {
    bubble.remove();
    finishSpotScript.hidden = !wasResponding;
    showSpotFeedback(briefFeedback, "error", error.message);
  } finally {
    fields.forEach((field) => { field.disabled = false; });
    writeSpot.disabled = complete;
    spotChatInput.disabled = complete;
    writeSpot.textContent = "Enviar mensagem";
    if (activeTab === spotTabs[1]) (complete ? resetSpotChat : spotChatInput).focus();
  }
}

spotBriefForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void sendSpotMessage();
});
finishSpotScript.addEventListener("click", () => { void sendSpotMessage({ finish: true }); });
resetSpotChat.addEventListener("click", () => {
  spotMessages.length = 0;
  spotConversation.replaceChildren(spotConversation.firstElementChild);
  spotBriefForm.reset();
  spotText.value = "";
  spotPronunciations = [];
  spotGeneratedScript.hidden = true;
  briefFeedback.hidden = true;
  finishSpotScript.hidden = true;
  resetSpotChat.hidden = true;
  spotChatInput.disabled = false;
  writeSpot.disabled = false;
  invalidateSpotAudio();
  spotChatInput.focus();
});

for (const input of [spotText, spotPastedText]) {
  input.addEventListener("input", invalidateSpotAudio);
}

function renderSpotVoices() {
  const normalize = (value) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR").trim();
  const query = normalize(spotVoiceSearch.value);
  const matches = voiceChoices.filter(({ name, id }) => normalize(name || id).includes(query));
  spotVoiceStatus.hidden = matches.length > 0;
  spotVoiceStatus.textContent = voiceChoices.length ? "Nenhum locutor encontrado." : "Nenhuma voz cadastrada no Voz Studio.";
  renderMediaChoices(spotVoiceList, matches, {
    selectedId: spotVoice?.id,
    action: "Usar voz",
    unavailable: "Amostra indisponível.",
    select(voice) {
      spotVoice = voice;
      spotSelectedVoice.textContent = voice.name || voice.id;
      invalidateSpotAudio();
      spotVoiceDialog.close();
    },
  });
}

spotOpenVoices.addEventListener("click", async () => {
  spotVoiceSearch.value = "";
  spotVoiceSearch.disabled = true;
  spotVoiceStatus.textContent = "Carregando locutores…";
  spotVoiceStatus.hidden = false;
  clearMediaChoices(spotVoiceList);
  spotVoiceDialog.showModal();
  voiceRequest ??= readJson("/spots/voices").finally(() => { voiceRequest = null; });
  try {
    voiceChoices = await voiceRequest;
    if (!spotVoiceDialog.open) return;
    if (spotVoice && !voiceChoices.some(({ id }) => id === spotVoice.id)) {
      spotVoice = undefined;
      spotSelectedVoice.textContent = "Nenhuma voz selecionada";
      invalidateSpotAudio();
    }
    renderSpotVoices();
    spotVoiceSearch.disabled = !voiceChoices.length;
  } catch {
    spotVoiceStatus.textContent = "Não foi possível carregar as vozes. Confira se o Voz Studio está aberto.";
  }
});
spotVoiceSearch.addEventListener("input", renderSpotVoices);
spotVoiceDialog.addEventListener("close", () => {
  if (!spotVoiceDialog.open) clearMediaChoices(spotVoiceList);
});

function selectedTrack() {
  return spotMusic.value === "file" ? spotMusicFile.files[0] : tracks.get(spotMusic.value);
}

function updateSpotMusic() {
  document.getElementById("spotFilePicker").hidden = spotMusic.value !== "file";
  document.getElementById("spotFileName").textContent = spotMusicFile.files[0]?.name || "Nenhum arquivo";
  document.getElementById("spotMixing").hidden = !selectedTrack();
  invalidateSpotAudio();
}

async function loadSpotMusic() {
  try {
    const library = await readJson("/api/soundtracks");
    tracks = new Map(library.map((track) => [track.id, track]));
    if (library.length) {
      const options = document.createElement("optgroup");
      options.label = "Biblioteca de trilhas";
      options.append(...library.map(({ id, name }) => new Option(name, id)));
      spotMusic.append(options);
    }
  } catch {
    const feedback = document.getElementById("spotMusicFeedback");
    feedback.textContent = "Biblioteca indisponível. Você ainda pode enviar um arquivo.";
    feedback.hidden = false;
  }
}

spotMusic.addEventListener("change", updateSpotMusic);
spotMusicFile.addEventListener("change", updateSpotMusic);
for (const input of [spotEntry, spotDuck]) input.addEventListener("input", invalidateSpotAudio);

function encodeSpotMp3(buffer) {
  const left = buffer.getChannelData(0).slice();
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1).slice() : null;
  const transfers = right ? [left.buffer, right.buffer] : [left.buffer];
  return new Promise((resolve, reject) => {
    const worker = new Worker("/spot-mp3-worker.js?v=1", { type: "module" });
    const fail = () => {
      worker.terminate();
      reject(new Error("Não foi possível preparar o MP3."));
    };
    worker.addEventListener("error", fail, { once: true });
    worker.addEventListener("messageerror", fail, { once: true });
    worker.addEventListener("message", ({ data }) => {
      worker.terminate();
      resolve(data);
    }, { once: true });
    worker.postMessage({ left, right, sampleRate: buffer.sampleRate }, transfers);
  });
}

makeSpotAudio.addEventListener("click", async () => {
  const useAiText = activeTab === spotTabs[1];
  const textField = useAiText ? spotText : spotPastedText;
  const text = textField.value.trim();
  const pronunciations = useAiText ? spotPronunciations : [];
  const voice = spotVoice;
  const music = selectedTrack();
  if (text.length < 5 || /\[[^\]\n]+\]/.test(text)) {
    showSpotFeedback(spotAudioFeedback, "error", "Complete o texto da locução antes de gerar o áudio.");
    (useAiText && spotGeneratedScript.hidden ? spotChatInput : textField).focus();
    return;
  }
  if (!voice) {
    showSpotFeedback(spotAudioFeedback, "error", "Escolha a voz do locutor.");
    spotOpenVoices.focus();
    return;
  }
  if (spotMusic.value === "file" && !music) {
    showSpotFeedback(spotAudioFeedback, "error", "Selecione um arquivo de trilha sonora.");
    spotMusicFile.focus();
    return;
  }
  if (music && (!spotEntry.checkValidity() || !spotDuck.checkValidity())) {
    document.getElementById("spotMixing").open = true;
    (spotEntry.checkValidity() ? spotDuck : spotEntry).reportValidity();
    return;
  }

  invalidateSpotAudio();
  const revision = audioRevision;
  const entry = Number(spotEntry.value);
  const duck = Number(spotDuck.value);
  makeSpotAudio.disabled = true;
  makeSpotAudio.textContent = "Preparando áudio…";
  spotAudioFeedback.hidden = true;
  try {
    await generationCredits.check();
    const background = music ? await decodeSelectedMusic(music) : null;
    const voiceText = applyAiPronunciation(text, pronunciations);
    const narration = await generateVoiceWav(voice.id, voiceText, (message) => {
      makeSpotAudio.textContent = message;
    }, { spot: true });
    if (revision !== audioRevision) return;
    makeSpotAudio.textContent = "Preparando MP3…";
    const buffer = background
      ? await new OfflineAudioContext(2, 1, SAMPLE_RATE).decodeAudioData(
        renderSpot(background, narration.buffer, entry, duck)
      )
      : narration.buffer;
    const audio = await encodeSpotMp3(buffer);
    if (revision !== audioRevision) return;
    spotMp3Url = URL.createObjectURL(audio);
    spotMp3Player.src = spotMp3Url;
    spotMp3Download.href = spotMp3Url;
    spotMp3Output.hidden = false;
    showSpotFeedback(spotAudioFeedback, "success", "Spot pronto para ouvir e baixar.");
  } catch (error) {
    showSpotFeedback(spotAudioFeedback, "error", error.message || "Não foi possível gerar o áudio.");
  } finally {
    makeSpotAudio.textContent = "Gerar narração";
    makeSpotAudio.disabled = false;
    generationCredits.update();
  }
});

try {
  if (!JSON.parse(sessionStorage.getItem("masteraudio_user"))) window.location.replace("/login");
} catch {
  window.location.replace("/login");
}
void loadSpotMusic();
