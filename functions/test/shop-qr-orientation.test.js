const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");
const indexHtml = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

test("配膳用QRの画面（mode=serve）がある", () => {
  assert.ok(shopHtml.includes('"serve": ["配膳", "/shop-pos-icon.png"]'));
  assert.ok(shopHtml.includes('serve: "配膳"'));
  assert.ok(shopHtml.includes('(mode === "staff" || mode === "serve") ? renderStaffOrder()'));
  assert.ok(shopHtml.includes('const serveOnly = mode === "serve"'));
  // プレビューでも配膳画面が見える（未公開でも確認できる）
  assert.ok(shopHtml.includes('if (mode === "serve") {'));
});

test("QRはまとめて出る（レジ・厨房・配膳・店員・予約）", () => {
  assert.ok(indexHtml.includes('id="shopQrSection"'));
  assert.ok(indexHtml.includes("QRコード（まとめて）"));
  for (const mode of ["pos", "kitchen", "serve", "staff", "reserve-manage", "reserve"]) {
    assert.ok(indexHtml.includes(`shopUrl("${mode}")`), mode);
  }
  // 各行にプレビュー（公開前でも見られる導線）
  assert.ok(indexHtml.includes('"配膳画面 プレビュー"'));
  assert.ok(indexHtml.includes('"POSレジ プレビュー"'));
  // 席QRは従来どおり席の欄
  assert.ok(indexHtml.includes("モバイルオーダーQR（席に貼る"));
});

test("客席は向きで画面が変わる（スマホ横＝タブレット横の並び）", () => {
  assert.ok(shopHtml.includes("@media (orientation:landscape) and (min-width:600px)"));
  assert.ok(shopHtml.includes('body[data-mode="order"] main'));
  assert.ok(shopHtml.includes('body[data-mode="order"] .menu-grid'));
  // コンソールプレビューにも縦・横切替
  assert.ok(indexHtml.includes('id="shopPreviewOrientBtns"'));
  assert.ok(indexHtml.includes("data-preview-orient"));
});

const shopJs = fs.readFileSync(path.join(__dirname, "../shop.js"), "utf8");
const storeJs = fs.readFileSync(path.join(__dirname, "../lib/shop-store.js"), "utf8");

test("テスト注文: 未公開でも試せて売上に入らない", () => {
  assert.ok(shopHtml.includes("renderTestOrder"));
  assert.ok(shopHtml.includes('params.get("test") === "1"'));
  assert.ok(indexHtml.includes("テスト注文（客席画面・未公開でも試せる）"));
  // 未公開・OFFの間の所有者注文は自動でテスト扱い
  assert.ok(shopJs.includes('site.status !== "published" || !settings.enabled'));
  // 集計から除外、表示はテストバッジ
  assert.ok(storeJs.includes("filter(o => !o.test)"));
  assert.ok(shopHtml.includes("testBadge(o)"));
  // カード決済にテスト注文を混ぜない
  assert.ok(shopJs.includes("openSeatOrders(db(), siteId, seatId)).filter(o => !o.test)"));
});

test("席とモバイルオーダーの保存が店舗画面を使える状態にする", () => {
  assert.ok(indexHtml.includes('id="shopSeatSaveBtn"'));
  assert.ok(indexHtml.includes("enableBySeatSave"));
  assert.ok(indexHtml.includes("設定を保存して使えるようにする"));
});
