import { Mp3Encoder } from "./vendor/lamejs-1.2.7/lamejs.js";

function copyPcm(source, target, offset, count) {
  for (let index = 0; index < count; index++) {
    const sample = Math.max(-1, Math.min(1, source[offset + index]));
    target[index] = Math.round(sample * (sample < 0 ? 32768 : 32767));
  }
}

self.onmessage = ({ data: { left, right, sampleRate } }) => {
  const encoder = new Mp3Encoder(right ? 2 : 1, sampleRate, right ? 192 : 128);
  const blockSize = 1152;
  const leftPcm = new Int16Array(blockSize);
  const rightPcm = right ? new Int16Array(blockSize) : null;
  const chunks = [];

  for (let offset = 0; offset < left.length; offset += blockSize) {
    const count = Math.min(blockSize, left.length - offset);
    copyPcm(left, leftPcm, offset, count);
    if (right) copyPcm(right, rightPcm, offset, count);
    const leftBlock = leftPcm.subarray(0, count);
    const encoded = right
      ? encoder.encodeBuffer(leftBlock, rightPcm.subarray(0, count))
      : encoder.encodeBuffer(leftBlock);
    if (encoded.length) chunks.push(encoded);
  }

  chunks.push(encoder.flush());
  self.postMessage(new Blob(chunks, { type: "audio/mpeg" }));
};
