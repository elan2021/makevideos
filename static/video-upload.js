"use strict";

const VIDEO_PART_SIZE = 3 * 1024 * 1024;

function createVideoSubmission(payload) {
  const body = JSON.stringify(payload);
  const blob = new Blob([body]);
  if (blob.size > 64 * 1024 * 1024) {
    throw new Error("O vídeo excede 64 MB de dados de entrada. Use imagens ou uma trilha menores.");
  }
  const uploadId = blob.size > 4_000_000 ? generationCredits.requestId() : undefined;
  const parts = uploadId ? Math.ceil(blob.size / VIDEO_PART_SIZE) : 0;
  return {
    requestId: generationCredits.requestId(), uploadId, parts, nextPart: 0,
    body: uploadId ? JSON.stringify({uploadId, parts}) : body, blob,
  };
}

async function readVideoJson(path, options, connectionMessage, attempts = 1) {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 55_000);
    try {
      return await readJson(path, {...options, signal: controller.signal});
    } catch (error) {
      const network = error instanceof TypeError || error.name === "AbortError";
      const temporary = network || [408, 429, 502, 503, 504].includes(error.status);
      if (!temporary) throw error;
      if (attempt + 1 >= attempts) {
        if (network) throw new Error(connectionMessage, {cause: error});
        throw error;
      }
    } finally {
      clearTimeout(timer);
    }
    await new Promise(resolve => setTimeout(resolve, 750 * (attempt + 1)));
  }
}

async function sendVideoSubmission(submission, onProgress) {
  const {blob, uploadId, parts, requestId, body} = submission;
  for (; submission.nextPart < parts; submission.nextPart++) {
    const index = submission.nextPart;
    onProgress(`Enviando parte ${index + 1} de ${parts}…`);
    await readVideoJson(`/api/video/upload/${uploadId}/${index}`, {
      method: "POST",
      headers: {"Content-Type": "application/octet-stream"},
      body: blob.slice(index * VIDEO_PART_SIZE, (index + 1) * VIDEO_PART_SIZE),
    }, `A conexão caiu ao enviar a parte ${index + 1}. Toque em Tentar novamente para retomar.`, 3);
  }
  onProgress("Enviando o pedido ao renderizador…");
  return readVideoJson("/api/video/generate", {
    method: "POST",
    headers: {"Content-Type": "application/json", "X-Generation-Id": requestId},
    body,
  }, "Não consegui confirmar o envio ao renderizador. Toque em Tentar novamente.");
}

function submitVideo(payload, onProgress) {
  return sendVideoSubmission(createVideoSubmission(payload), onProgress);
}
