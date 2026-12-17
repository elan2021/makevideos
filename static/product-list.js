function parsePrice(value) {
  const clean = String(value ?? "")
    .replace(/R\$\s*/i, "")
    .replace(/\s/g, "")
    .replace(/\.(?=\d{3}(?:\D|$))/g, "")
    .replace(",", ".")
    .replace(/[^\d.]/g, "")
    .trim();
  return clean ? Number(clean) : NaN;
}

function parseProductLine(line) {
  const normalized = String(line || "").replace(/^[\s•▪\-*\d.)]+/, "").trim();
  if (!normalized) return null;
  // Também aceita o formato sem travessões: "Arroz Tio João R$ 24,90 5 kg".
  const currencyMatch = normalized.match(/^(.+?)\s+(?:R?\$|€|S\/)\s*([\d.]+(?:,\d{1,2})?)\s*(?:(?:—|–|-|\|)\s*)?(.*)$/i);
  if (currencyMatch) {
    const price = parsePrice(currencyMatch[2]);
    const name = currencyMatch[1].replace(/(?:\s*[—–|]|\s+-)\s*$/, "").trim();
    if (name && Number.isFinite(price)) {
      const size = currencyMatch[3].trim();
      return { name, price, size, unit: size || (typeof isSpanish !== "undefined" && isSpanish ? "unidad" : "unidade") };
    }
  }

  const match = normalized.match(/^(.+?)(?:\s+—\s+|\s+–\s+|\s+-\s+|\s*\|\s*)((?:R?\$|€|S\/)?\s*[\d.,]+)(?:\s+—\s+|\s+–\s+|\s+-\s+|\s*\|\s*)(.+)$/i);
  if (match) {
    const price = parsePrice(match[2]);
    if (match[1].trim() && Number.isFinite(price)) {
      return { name: match[1].trim(), price, size: match[3].trim(), unit: match[3].trim() || (typeof isSpanish !== "undefined" && isSpanish ? "unidad" : "unidade") };
    }
  }

  const parts = normalized.split(/\s*(?:—|–|-|\|)\s*/).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const price = parsePrice(parts[1]);
  if (!parts[0] || !Number.isFinite(price)) return null;
  return { name: parts[0], price, size: parts.slice(2).join(" - "), unit: parts.slice(2).join(" - ") || (typeof isSpanish !== "undefined" && isSpanish ? "unidad" : "unidade") };
}
