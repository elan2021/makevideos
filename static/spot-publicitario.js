const spotBriefForm = document.getElementById("spotBriefForm");
const spotKind = document.getElementById("spotKind");
const spotText = document.getElementById("spotText");
const briefFeedback = document.getElementById("briefFeedback");
const writeSpot = document.getElementById("writeSpot");
const copySpotText = document.getElementById("copySpotText");
const copyFeedback = document.getElementById("copyFeedback");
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
const spotWavOutput = document.getElementById("spotWavOutput");
const spotWavPlayer = document.getElementById("spotWavPlayer");
const spotWavDownload = document.getElementById("spotWavDownload");

let spotVoice;
let voiceChoices = [];
let voiceRequest;
let tracks = new Map();
let spotWavUrl;
let audioRevision = 0;
let spotPronunciations = [];

function showSpotFeedback(target, type, message) {
  target.className = `feedback ${type}`;
  target.textContent = message;
  target.hidden = false;
}

function channel() {
  return spotBriefForm.elements.channel.value;
}

function updateBriefFields() {
  const isEvent = spotKind.value === "evento";
  const isStreet = channel() === "carro de som";
  document.getElementById("spotSubjectLabel").textContent = isEvent ? "Nome do evento" : "O que está sendo anunciado?";
  document.getElementById("spotSubject").placeholder = isEvent ? "Ex. Encontro de famílias" : "Ex. Ofertas de fim de semana";
  document.getElementById("spotLocationLabel").textContent = isStreet || isEvent ? "Local ou endereço" : "Local ou setor";
  document.getElementById("spotLocation").placeholder = isStreet || isEvent ? "Ex. Rua das Flores, número 120" : "Ex. Setor de hortifruti";
  document.getElementById("spotLandmark").disabled = !isStreet;
  document.getElementById("landmarkField").hidden = !isStreet;
  document.getElementById("spotParticipants").disabled = !isEvent;
  document.getElementById("participantsField").hidden = !isEvent;
  document.getElementById("carNotice").hidden = !isStreet;
}

function draftInput() {
  const fields = Object.fromEntries(new FormData(spotBriefForm));
  fields.duration = Number(fields.duration);
  return JSON.stringify(fields);
}

function invalidateSpotAudio() {
  audioRevision += 1;
  if (!spotWavUrl) return;
  spotWavPlayer.pause();
  spotWavPlayer.removeAttribute("src");
  spotWavPlayer.load();
  spotWavDownload.removeAttribute("href");
  spotWavOutput.hidden = true;
  URL.revokeObjectURL(spotWavUrl);
  spotWavUrl = undefined;
  if (spotAudioFeedback.classList.contains("success")) spotAudioFeedback.hidden = true;
}

function updateScript() {
  copySpotText.disabled = !spotText.value.trim();
  copyFeedback.hidden = true;
  invalidateSpotAudio();
}

function displayDraft(result) {
  spotText.value = result.text;
  spotPronunciations = result.pronunciation ?? [];
  document.getElementById("scriptEstimate").textContent = result.title;
  document.getElementById("voiceDirection").textContent = result.direction;
  document.getElementById("spotReview").replaceChildren(...result.review.map((item) => {
    const line = document.createElement("li");
    line.textContent = item;
    return line;
  }));
  document.getElementById("reviewPanel").hidden = !result.review.length;
  document.getElementById("draftDetails").hidden = false;
  updateScript();
  spotText.focus();
}

spotBriefForm.addEventListener("change", updateBriefFields);
spotBriefForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = draftInput();
  const previousText = spotText.value;
  writeSpot.disabled = true;
  writeSpot.textContent = "Gerando roteiro…";
  briefFeedback.hidden = true;
  try {
    const result = await readJson("/api/audio/advertising-script", {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
    });
    if (body !== draftInput() || previousText !== spotText.value) {
      throw new Error("Os dados ou o texto mudaram durante a geração. Gere o roteiro novamente.");
    }
    displayDraft(result);
  } catch (error) {
    showSpotFeedback(briefFeedback, "error", error.message);
  } finally {
    writeSpot.disabled = false;
    writeSpot.textContent = "Gerar roteiro com IA";
  }
});

spotText.addEventListener("input", updateScript);
copySpotText.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(spotText.value.trim());
    copyFeedback.textContent = "Texto copiado.";
  } catch {
    spotText.focus();
    spotText.select();
    copyFeedback.textContent = "Texto selecionado. Use o comando de copiar do seu dispositivo.";
  }
  copyFeedback.hidden = false;
});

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

makeSpotAudio.addEventListener("click", async () => {
  const text = spotText.value.trim();
  const voice = spotVoice;
  const music = selectedTrack();
  if (text.length < 5 || /\[[^\]\n]+\]/.test(text)) {
    showSpotFeedback(spotAudioFeedback, "error", "Complete o texto da locução antes de gerar o áudio.");
    spotText.focus();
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
    const voiceText = applyAiPronunciation(text, spotPronunciations);
    const narration = await generateVoiceWav(voice.id, voiceText, (message) => {
      makeSpotAudio.textContent = message;
    }, { spot: true });
    if (revision !== audioRevision) throw new Error("A locução ou a trilha foi alterada durante a geração. Gere o áudio novamente.");
    const audio = background ? renderSpot(background, narration.buffer, entry, duck) : narration.arrayBuffer;
    spotWavUrl = URL.createObjectURL(new Blob([audio], { type: "audio/wav" }));
    spotWavPlayer.src = spotWavUrl;
    spotWavDownload.href = spotWavUrl;
    spotWavOutput.hidden = false;
    showSpotFeedback(spotAudioFeedback, "success", "Spot pronto para ouvir e baixar.");
  } catch (error) {
    showSpotFeedback(spotAudioFeedback, "error", error.message || "Não foi possível gerar o áudio.");
  } finally {
    makeSpotAudio.textContent = "Gerar áudio";
    makeSpotAudio.disabled = false;
    generationCredits.update();
  }
});

try {
  if (!JSON.parse(sessionStorage.getItem("masteraudio_user"))) window.location.replace("/login");
} catch {
  window.location.replace("/login");
}
updateBriefFields();
void loadSpotMusic();
