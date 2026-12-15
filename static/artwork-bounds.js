"use strict";

function createArtworkBounds(refreshSelection) {
  const imageBounds = new WeakMap();

  function artworkBounds(image) {
    const source = image.currentSrc || image.src;
    const cached = imageBounds.get(image);
    if (cached?.source === source) return cached.bounds;

    const result = { source, bounds: null };
    imageBounds.set(image, result);
    const measure = bitmap => {
      const canvas = document.createElement("canvas");
      const ratio = Math.min(1, 256 / Math.max(bitmap.naturalWidth, bitmap.naturalHeight));
      canvas.width = Math.max(1, Math.ceil(bitmap.naturalWidth * ratio));
      canvas.height = Math.max(1, Math.ceil(bitmap.naturalHeight * ratio));
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let left = canvas.width, top = canvas.height, right = 0, bottom = 0;
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (data[(y * canvas.width + x) * 4 + 3] < 24) continue;
          left = Math.min(left, x);
          top = Math.min(top, y);
          right = Math.max(right, x + 1);
          bottom = Math.max(bottom, y + 1);
        }
      }
      if (right > left && bottom > top) {
        result.bounds = [left / canvas.width, top / canvas.height, right / canvas.width, bottom / canvas.height];
      }
    };
    try {
      measure(image);
    } catch (error) {
      if (error.name !== "SecurityError") throw error;
      const bitmap = new Image();
      bitmap.crossOrigin = "anonymous";
      bitmap.onload = () => {
        try { measure(bitmap); } catch { return; }
        refreshSelection();
      };
      bitmap.src = source;
    }
    return result.bounds;
  }

  function visualBounds(element) {
    if (!element) return null;
    const image = element.matches("img") ? element : element.querySelector(":scope > img");
    if (image) {
      if (!image.complete || !image.naturalWidth || !image.clientWidth || !image.clientHeight) return null;
      const rect = image.getBoundingClientRect();
      const contain = getComputedStyle(image).objectFit === "contain";
      const fit = Math.min(image.clientWidth / image.naturalWidth, image.clientHeight / image.naturalHeight);
      const w = contain ? rect.width * image.naturalWidth * fit / image.clientWidth : rect.width;
      const h = contain ? rect.height * image.naturalHeight * fit / image.clientHeight : rect.height;
      const x = rect.left + (rect.width - w) / 2;
      const y = rect.top + (rect.height - h) / 2;
      const [left, top, right, bottom] = artworkBounds(image) || [0, 0, 1, 1];
      return new DOMRect(x + w * left, y + h * top, w * (right - left), h * (bottom - top));
    }
    if (element.textContent.trim()) {
      const text = document.createRange();
      text.selectNodeContents(element);
      const bounds = text.getBoundingClientRect();
      if (bounds.width && bounds.height) return bounds;
    }
    return element.getBoundingClientRect();
  }

  return visualBounds;
}
