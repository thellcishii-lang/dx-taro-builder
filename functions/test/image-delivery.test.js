const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const delivery = require("../lib/image-delivery");
const media = require("../lib/media-usage");
const images = require("../lib/images");

test("配信版が要るか: 長辺1600px以下・300KB以下とGIFは原画のまま", () => {
  assert.equal(delivery.needsVariant({ contentType: "image/jpeg", size: 200 * 1024, width: 1600, height: 900 }), false);
  assert.equal(delivery.needsVariant({ contentType: "image/jpeg", size: 2 * 1024 * 1024, width: 1600, height: 900 }), true);
  assert.equal(delivery.needsVariant({ contentType: "image/png", size: 100 * 1024, width: 3000, height: 2000 }), true);
  assert.equal(delivery.needsVariant({ contentType: "image/gif", size: 5 * 1024 * 1024, width: 3000, height: 2000 }), false);
});

test("配信版生成: 大きい画像は長辺1600px・300KB目安のWebPになる", async () => {
  const sharp = require("sharp");
  // ノイズ画像（圧縮が効きにくい最悪寄り）2400x1600
  const w = 2400, h = 1600;
  const raw = Buffer.alloc(w * h * 3);
  let seed = 42;
  for (let i = 0; i < raw.length; i++) { seed = (seed * 1103515245 + 12345) % 2147483648; raw[i] = seed % 256; }
  const original = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
  const variant = await delivery.makeDeliveryVariant(original, "image/jpeg");
  assert.ok(variant, "配信版ができる");
  assert.equal(variant.contentType, "image/webp");
  assert.ok(Math.max(variant.width, variant.height) <= 1600);
  assert.ok(variant.size < original.length);
  assert.ok(variant.size <= delivery.DELIVERY_TARGET_BYTES || variant.width <= 1024,
    `300KB目安か辺を落とす（実際 ${variant.size}B / ${variant.width}px）`);
});

test("配信版生成: 小さい画像と壊れたデータは null（原画のまま）", async () => {
  const sharp = require("sharp");
  const small = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#c96" } })
    .jpeg({ quality: 80 }).toBuffer();
  assert.equal(await delivery.makeDeliveryVariant(small, "image/jpeg"), null);
  assert.equal(await delivery.makeDeliveryVariant(Buffer.from("not an image"), "image/jpeg"), null);
});

test("転送量は配信版サイズで数え、差し替え表も出る", () => {
  const img = { url: "https://x/a.jpg", deliveryUrl: "https://x/a-web.webp", size: 2 * 1024 * 1024, deliverySize: 250 * 1024 };
  const html = `<img src="https://x/a.jpg">`;
  assert.equal(media.referencedBytes(html, [img]), 250 * 1024);
  assert.deepEqual(media.deliveryReplacements(html, [img]), { "https://x/a.jpg": "https://x/a-web.webp" });
  // 配信版URLが直接貼ってある場合も配信版サイズで数える
  assert.equal(media.referencedBytes(`<img src="https://x/a-web.webp">`, [img]), 250 * 1024);
  // 配信版が無い既存画像は原画サイズ
  assert.equal(media.referencedBytes(html, [{ url: "https://x/a.jpg", size: 1234 }]), 1234);
});

test("画像の形: url は配信版、originalUrl は原画", () => {
  const shape = images.imageShape("i1", {
    url: "https://x/a.jpg", deliveryUrl: "https://x/a-web.webp", deliverySize: 100, size: 999,
  }, null);
  assert.equal(shape.url, "https://x/a-web.webp");
  assert.equal(shape.originalUrl, "https://x/a.jpg");
  assert.equal(shape.deliverySize, 100);
  assert.equal(shape.size, 999); // 容量枠は原画サイズで数える
});

test("画面・公開ページ・説明書に配信時縮小がある", () => {
  const root = path.join(__dirname, "..", "..");
  const index = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");
  assert.ok(index.includes("長辺1600px・目安200〜300KBに縮めた版"));
  const view = fs.readFileSync(path.join(root, "public", "view.html"), "utf8");
  assert.ok(view.includes("td.replacements"));
  const manual = fs.readFileSync(path.join(root, "public", "ai-manual.html"), "utf8");
  assert.ok(manual.includes("配信版が使われます"));
  const store = fs.readFileSync(path.join(root, "functions", "lib", "image-store.js"), "utf8");
  assert.ok(store.includes("ensureDeliveryVariant"));
  assert.ok(store.includes("makeDeliveryVariant"));
});
