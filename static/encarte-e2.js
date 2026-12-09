"use strict";

const e2Width = 754.5;
const e2Height = 1172.25;
const e2Demo = [
  ["Cerveja Antarctica", 2.59, "un.", "350 ml"], ["Maionese Hellmann's", 8.99, "un.", "500 g"],
  ["Óleo de soja", 5.99, "un.", "500 ml"], ["Leite integral", 4.79, "un.", "1 L"],
  ["Cerveja Brahma", 2.99, "un.", "Retornável"], ["Cerveja Antarctica", 6.99, "un.", "1 L"],
  ["Cerveja Kaiser", 3.19, "un.", "473 ml"], ["Refrigerante", 13.99, "un.", "2 L"],
  ["Arroz", 27.79, "un.", "5 kg"], ["Feijão carioca", 11.99, "un.", "1 kg"],
  ["Açúcar cristal", 15.99, "un.", "1 kg"], ["Café", 14.79, "un.", "500 g"],
  ["Farinha defumada", 3.99, "un.", "1 kg"], ["Mortadela defumada", 0.99, "un."],
  ["Rosquinha de coco", 3.99, "un.", "300 g"], ["Papel higiênico", 10.99, "un.", "15 rolos"],
  ["Acém", 23.99, "kg"], ["Coxão duro", 28.99, "kg"], ["Panceta", 19.99, "kg"],
  ["Coxa de frango", 7.99, "kg"], ["Frango a passarinho", 9.99, "kg"],
];

const e2Slots = [
  ...[99, 258, 418, 577].map((x) => ({ kind: "feature", x, y: 319, w: 151, h: 215 })),
  ...[546, 683, 822].flatMap((y) => [30, 203, 377, 551].map((x) => ({ kind: "grocery", x, y, w: 172, h: 135 }))),
  ...[28, 170, 313, 455, 598].map((x) => ({ kind: "butcher", x, y: 1018, w: 139, h: 138 })),
];

function e2Viewport() {
  const scale = HEIGHT / e2Height;
  return { left: (WIDTH - e2Width * scale) / 2, scale };
}

function e2HitIndex(x, y) {
  const { left, scale } = e2Viewport();
  x = (x - left) / scale;
  y /= scale;
  return e2Slots.findIndex((slot) => x >= slot.x && x < slot.x + slot.w && y >= slot.y && y < slot.y + slot.h);
}

function e2Price(ctx, product, x, y, width, ink, amountSize, showUnit) {
  const amount = parsePrice(product.price);
  if (!Number.isFinite(amount)) return;
  ctx.save();
  ctx.shadowColor = ink === "#fff" ? "#5b4700" : "#66511b";
  ctx.shadowOffsetX = 1;
  ctx.shadowOffsetY = 1.5;
  text(ctx, amount.toLocaleString("pt-BR", {minimumFractionDigits: 2, maximumFractionDigits: 2}),
    x, y, width, amountSize, 900, ink);
  ctx.restore();
  if (showUnit) text(ctx, product.unit || "un.", x, y + 18, width, 10, 800, ink === "#fff" ? "#524400" : "#191913");
}

function drawE2Product(ctx, product, slot, index, positions, highlight) {
  const {kind, x, y, w, h} = slot;
  const feature = kind === "feature";
  const butcher = kind === "butcher";
  const box = feature ? [x + 9, y + 32, 130, 124]
    : butcher ? [x + 6, y + 9, w - 10, 96] : [x + 4, y + 2, 101, h - 8];
  const demoBox = positions[product.demoArt];
  const followsDemo = demoBox && product.demoArt === `produto-${index+1}` && product.imageData === asset(`${product.demoArt}.webp`);
  const exactDemo = followsDemo && (kind !== "grocery" || demoBox[0] + demoBox[2] < x + 106);
  paintImage(ctx, product.imageData, exactDemo ? demoBox : box, !exactDemo);
  const tx = x + (feature || butcher ? 7 : 108);
  const ty = y + (feature ? 174 : butcher ? 114 : 22);
  const tw = feature ? 75 : butcher ? w - 12 : 62;
  const size = feature ? 12 : butcher ? 11 : 12;
  const label = butcher && !product.size && product.unit ? `${product.name} ${product.unit}` : product.name;
  const name = lines(ctx, label.toLocaleUpperCase("pt-BR"), tw, size, feature || butcher ? 2 : 3);
  if (product.size) name.push(product.size.toLocaleUpperCase("pt-BR"));
  name.forEach((item, n) => text(ctx, item, tx, ty + n * 12, tw, size, 850, "#181607"));
  const priceX = x + (feature ? 86 : butcher ? 75 : 110);
  const priceY = y + (feature ? 176 : butcher ? 96 : 92);
  e2Price(ctx, product, priceX, priceY, feature ? 60 : 61, feature ? "#fff" : "#f2cf0d", feature ? 25 : 28, !butcher);
  if (highlight) {
    ctx.save();
    ctx.strokeStyle = feature || butcher ? "#142b7c" : "#2151ad";
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 3]);
    ctx.strokeRect(x + 2, y + 2, w - 5, h - 5);
    ctx.restore();
  }
}

function drawE2Sheet(ctx, index, positions, highlight) {
  const { left, scale } = e2Viewport();
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.save();
  ctx.translate(left, 0);
  ctx.scale(scale, scale);
  paintImage(ctx, asset("fundo.webp"), [0, 0, e2Width, e2Height]);
  paintImage(ctx, state.seal || asset("selo.webp"), positions.selo, Boolean(state.seal));
  text(ctx, state.brand, 205, 21, 225, 15, 900, "#102450", "center");
  const notice = lines(ctx, state.validity, 229, 9, 2);
  notice.forEach((item, n) => text(ctx, item, 205, 33 + n * 9, 229, 9, 800, "#102450", "center"));
  for (const [i, product] of state.products.slice(index * e2Slots.length, (index + 1) * e2Slots.length).entries()) {
    drawE2Product(ctx, product, e2Slots[i], i, positions, highlight && product.id === selected);
  }
  ctx.restore();
}
