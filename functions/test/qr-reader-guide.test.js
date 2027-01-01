const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", "..", p), "utf8");

test("QRリーダー対応機種ガイド: options.htmlに条件・機種・流れが有る", () => {
  const html = read("public/options.html");
  assert.match(html, /QRコードリーダー対応機種ガイド/);
  assert.match(html, /画面読み取り対応/);
  assert.match(html, /USB HID/);
  assert.match(html, /Bluetooth HID/);
  for (const model of ["BC-NL3000U2", "BCR-TC2D1BK", "BC-BS802DV2", "Voyager 1470g", "BC-NL4200BT", "Voyager 1472g", "AT20Q-SM"]) {
    assert.ok(html.includes(model), model);
  }
  assert.match(html, /2027年1月1日時点/);
  assert.match(html, /レジでの流れ/);
});

test("会員QR: お客さん画面にQR表示、生成口は会員コード形式だけ許可", () => {
  const stamp = read("public/stamp.html");
  assert.match(stamp, /memberQrImg/);
  assert.match(stamp, /shop-api\/qr\?text=/);
  const shop = read("functions/shop.js");
  assert.match(shop, /memberCode = \/\^c_\[A-Za-z0-9_-\]\{10,40\}\$\//);
});
