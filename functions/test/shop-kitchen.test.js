const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const shop = require("../lib/shop");

const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");
const indexHtml = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
const apiIndex = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const store = fs.readFileSync(path.join(__dirname, "../lib/shop-store.js"), "utf8");

const order = (over = {}) => ({
  status: "new",
  items: [{ name: "ラーメン", qty: 2 }, { name: "餃子", qty: 1 }],
  servedLineIndexes: [],
  ...over,
});

test("注文きたよ: 明細ごとの「出した」で状態が寄る（全部で出したよ、一部で作ってる）", () => {
  const one = shop.applyServedLine(order(), 0, true);
  assert.equal(one.ok, true);
  assert.deepEqual(one.servedLineIndexes, [0]);
  assert.equal(one.status, "preparing");
  const all = shop.applyServedLine(order({ status: "preparing", servedLineIndexes: [0] }), 1, true);
  assert.deepEqual(all.servedLineIndexes, [0, 1]);
  assert.equal(all.status, "served");
  // 押し間違いを戻す: 出したよから1行外すと作ってるに戻る
  const back = shop.applyServedLine(order({ status: "served" }), 1, false);
  assert.deepEqual(back.servedLineIndexes, [0]);
  assert.equal(back.status, "preparing");
  // 会計済み・取消は変更できない。明細番号の範囲外も弾く
  assert.equal(shop.applyServedLine(order({ status: "paid" }), 0, true).ok, false);
  assert.equal(shop.applyServedLine(order({ status: "cancelled" }), 0, true).ok, false);
  assert.equal(shop.applyServedLine(order(), 5, true).ok, false);
  assert.equal(shop.applyServedLine(order(), -1, true).ok, false);
});

test("注文きたよ: served の注文は全明細出した扱い、不正な保存値は落とす", () => {
  assert.deepEqual(shop.resolveServedLineIndexes(order({ status: "served" })), [0, 1]);
  assert.deepEqual(
    shop.resolveServedLineIndexes(order({ status: "preparing", servedLineIndexes: [1, 1, 9, -1, "x"] })),
    [1]);
  assert.deepEqual(shop.resolveServedLineIndexes({ status: "new" }), []);
});

test("注文きたよ: 今日の未会計だけ古い順、会計済み・取消は出ない", () => {
  const list = shop.kitchenOrders([
    { id: "paid1", status: "paid", orderDate: "2026-12-15", createdAt: "2026-12-15T01:00:00Z" },
    { id: "new2", status: "new", orderDate: "2026-12-15", createdAt: "2026-12-15T03:00:00Z" },
    { id: "cancel1", status: "cancelled", orderDate: "2026-12-15", createdAt: "2026-12-15T02:00:00Z" },
    { id: "old1", status: "preparing", orderDate: "2026-12-14", createdAt: "2026-12-14T03:00:00Z" },
    { id: "future1", status: "new", orderDate: "2026-12-16", createdAt: "2026-12-16T03:00:00Z" },
  ], "2026-12-15");
  assert.deepEqual(list.map(o => o.id), ["old1", "new2"]);
  assert.deepEqual(shop.kitchenCounts(list), { new: 1, preparing: 1, served: 0, open: 2 });
});

test("注文きたよ: 専用モードでログイン必須、未対応が目立ち新着が分かる", () => {
  assert.ok(shopHtml.includes('"kitchen": ["注文きたよ", "/shop-pos-icon.png"]'));
  assert.ok(shopHtml.includes('kitchen: "注文きたよ"'));
  assert.ok(shopHtml.includes('mode === "kitchen" ? renderKitchen()'));
  assert.ok(!shopHtml.includes('else if (mode === "kitchen") renderKitchen();'));
  const fn = shopHtml.slice(shopHtml.indexOf("async function renderKitchen()"),
    shopHtml.indexOf("/* ---------- お店: 予約管理"));
  assert.ok(fn.includes("未対応"));
  assert.ok(fn.includes("作ってる"));
  assert.ok(fn.includes("全部出したよ"));
  assert.ok(fn.includes("data-kitchen-line"));
  assert.ok(fn.includes("注文が来ました"));
  assert.ok(fn.includes("kitchenSoundBtn"));
  assert.ok(fn.includes("setInterval(loadOrders, 5000)"));
  // 会計済み・取消は出さない
  assert.ok(fn.includes('["new", "preparing", "served"].includes(o.status)'));
  // プレビューでも見える
  assert.ok(shopHtml.includes('if (mode === "kitchen") {'));
});

test("注文きたよ: POSから開けて未対応件数が出る。飲食型以外では入口を出さない", () => {
  assert.ok(shopHtml.includes("注文きたよ画面を開く"));
  assert.ok(shopHtml.includes("kitchenNewBadge"));
  assert.ok(shopHtml.includes('industry === "restaurant"'));
  assert.ok(indexHtml.includes("注文きたよ画面（キッチン用・ホーム画面に貼る）"));
  assert.ok(indexHtml.includes('shopUrl("kitchen")'));
});

test("注文きたよ: AI窓口で状態を読めて、提供状態だけ書ける", () => {
  assert.ok(apiIndex.includes("kitchenCounts"));
  assert.ok(apiIndex.includes('r[3] === "orders" && r.length === 5 && req.method === "PATCH"'));
  assert.ok(apiIndex.includes('["preparing", "served"].includes(body.status)'));
  assert.ok(manual.includes("PATCH  /sites/{siteId}/shop/orders/{orderId}"));
  assert.ok(manual.includes("未対応の注文ある？"));
  assert.ok(manual.includes("注文きたよ画面"));
});

test("注文きたよ: 保存側は servedLineIndexes だけ追加し、状態と明細をずらさない", () => {
  assert.ok(store.includes("servedLineIndexes: shop.resolveServedLineIndexes(d)"));
  assert.ok(store.includes("shop.applyServedLine(current, body.lineIndex"));
  assert.ok(store.includes('patch.servedLineIndexes = (Array.isArray(current.items)'));
});
