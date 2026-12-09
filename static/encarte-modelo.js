"use strict";

function uploadedViewport(layout) {
  const largura = layout.arte.largura;
  const altura = layout.arte.altura;
  const scale = Math.min(WIDTH / largura, HEIGHT / altura);
  return { x: (WIDTH - largura * scale) / 2, y: (HEIGHT - altura * scale) / 2, scale };
}

function uploadedHitIndex(layout, x, y) {
  const viewport = uploadedViewport(layout);
  const px = (x - viewport.x) / viewport.scale;
  const py = (y - viewport.y) / viewport.scale;
  return layout.ofertas.findIndex(({ area }) =>
    px >= area.x && px < area.x + area.largura && py >= area.y && py < area.y + area.altura);
}

const boxValues = ({ x, y, largura, altura }) => [x, y, largura, altura];

function modelText(ctx, content, field, weight = 750) {
  if (!content || !field) return;
  const { x, y, largura, altura, estilo } = field;
  const size = Math.min(estilo.tamanho, altura / estilo.linhas);
  const align = { esquerda: "left", centro: "center", direita: "right" }[estilo.alinhamento];
  const anchor = align === "center" ? x + largura / 2 : align === "right" ? x + largura : x;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, largura, altura);
  ctx.clip();
  ctx.fillStyle = estilo.cor;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.font = `${weight} ${size}px "${estilo.fonte}", Arial, sans-serif`;
  const words = String(content).trim().split(/\s+/);
  const wrapped = [];
  for (const word of words) {
    const last = wrapped.at(-1);
    if (last && (ctx.measureText(last + " " + word).width <= largura || wrapped.length >= estilo.linhas)) {
      wrapped[wrapped.length - 1] += " " + word;
    } else {
      wrapped.push(word);
    }
  }
  for (const [index, line] of wrapped.entries()) {
    ctx.fillText(line, anchor, y + altura / 2 + (index - (wrapped.length - 1) / 2) * size, largura);
  }
  ctx.restore();
}

function drawUploadedSheet(ctx, index, layout, highlight) {
  const { x, y, scale } = uploadedViewport(layout);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  paintImage(ctx, layout.imagens.fundo, [0, 0, layout.arte.largura, layout.arte.altura]);
  if (layout.selo) {
    paintImage(ctx, state.seal || layout.imagens.selo, boxValues(layout.selo.area), true);
  }
  modelText(ctx, state.brand, layout.marca);
  modelText(ctx, state.validity, layout.validade);
  const count = layout.ofertas.length;
  state.products.slice(index * count, (index + 1) * count).forEach((product, index) => {
    const slot = layout.ofertas[index];
    paintImage(ctx, product.imageData, boxValues(slot.foto), true);
    modelText(ctx, product.name.toLocaleUpperCase("pt-BR"), slot.nome);
    modelText(ctx, product.size, slot.descricao, 600);
    const price = parsePrice(product.price);
    if (Number.isFinite(price)) {
      const currency = price.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
      modelText(ctx, currency, slot.preco, 900);
      modelText(ctx, product.unit || "un.", slot.unidade, 650);
    }
    if (highlight && product.id === selected) {
      ctx.save();
      ctx.strokeStyle = "#155ccf";
      ctx.lineWidth = 2 / scale;
      ctx.setLineDash([5 / scale, 3 / scale]);
      ctx.strokeRect(...boxValues(slot.area));
      ctx.restore();
    }
  });
  ctx.restore();
}
