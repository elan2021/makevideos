"use strict";

async function submitVideo(payload, onProgress) {
  const body = JSON.stringify(payload);
  const blob = new Blob([body]);
  const partBytes = 3 * 1024 * 1024;
  if (blob.size > 64 * 1024 * 1024) {
    throw new Error("O vídeo excede 64 MB de dados de entrada. Use imagens ou uma trilha menores.");
  }

  let requestBody = body;
  if (blob.size > 4_000_000) {
    const uploadId = crypto.randomUUID().replaceAll("-", "");
    const parts = Math.ceil(blob.size / partBytes);
    for (let index = 0; index < parts; index += 1) {
      onProgress(`Enviando parte ${index + 1} de ${parts}…`);
      await readJson(`/api/video/upload/${uploadId}/${index}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: blob.slice(index * partBytes, (index + 1) * partBytes),
      });
    }
    requestBody = JSON.stringify({ uploadId, parts });
  }

  return readJson("/api/video/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Generation-Id": generationCredits.requestId() },
    body: requestBody,
  });
}
