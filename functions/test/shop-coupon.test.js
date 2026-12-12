const { test } = require("node:test");
const assert = require("node:assert/strict");
const shop = require("../lib/shop");
const store = require("../lib/shop-store");
const fs = require("node:fs");
const path = require("node:path");

test("クーポン設定の検証: 内容・期間・解除", () => {
  assert.equal(shop.validateCoupon(null).ok, true);
  assert.equal(shop.validateCoupon(null).value, null);
  const v = shop.validateCoupon({ text: "次回餃子無料", trigger: "order", validFrom: "2026-12-13", validUntil: "2026-12-13" });
  assert.equal(v.ok, true);
  assert.deepEqual(v.value, { text: "次回餃子無料", trigger: "order", validFrom: "2026-12-13", validUntil: "2026-12-13" });
  // 期間なしは常時
  assert.deepEqual(shop.validateCoupon({ text: "10%オフ" }).value,
    { text: "10%オフ", trigger: "order", validFrom: null, validUntil: null });
  assert.equal(shop.validateCoupon({}).ok, false); // 内容なし
  assert.equal(shop.validateCoupon({ text: "  " }).ok, false);
  assert.equal(shop.validateCoupon({ text: "x".repeat(101) }).ok, false);
  assert.equal(shop.validateCoupon({ text: "無料", validFrom: "2026/12/13" }).ok, false);
  assert.equal(shop.validateCoupon({ text: "無料", validFrom: "2026-12-14", validUntil: "2026-12-13" }).ok, false);
  assert.equal(shop.validateCoupon("次回無料").ok, false);
});

test("商品検証にクーポン設定が入る（登録・変更・解除）", () => {
  const v = shop.validateItem({ name: "ラーメン", price: 800, coupon: { text: "次回餃子無料" } });
  assert.equal(v.ok, true);
  assert.equal(v.value.coupon.text, "次回餃子無料");
  assert.equal(shop.validateItem({ name: "ラーメン", price: 800 }).value.coupon, null);
  assert.equal(shop.validateItem({ coupon: null }, { partial: true }).value.coupon, null);
  assert.equal(shop.validateItem({ coupon: { text: "" } }, { partial: true }).ok, false);
  // 当たりとクーポンは同じ商品に両方付けられる
  const both = shop.validateItem({ lottery: { chance: 10, prizeText: "味玉" }, coupon: { text: "10%オフ" } }, { partial: true });
  assert.equal(both.ok, true);
});

test("期間判定: 今日だけ・期間指定・常時", () => {
  const todayOnly = { validFrom: "2026-12-13", validUntil: "2026-12-13" };
  assert.equal(shop.isPeriodActive(todayOnly, "2026-12-13"), true);
  assert.equal(shop.isPeriodActive(todayOnly, "2026-12-14"), false); // 翌日は付かない
  assert.equal(shop.isPeriodActive(todayOnly, "2026-12-12"), false);
  assert.equal(shop.isPeriodActive({ validFrom: null, validUntil: "2026-12-25" }, "2026-12-13"), true);
  assert.equal(shop.isPeriodActive({ validFrom: "2026-12-20", validUntil: null }, "2026-12-13"), false);
  assert.equal(shop.isPeriodActive({ validFrom: null, validUntil: null }, "2026-12-13"), true);
  assert.equal(shop.isPeriodActive(null, "2026-12-13"), false);
});

const items = new Map([
  ["ramen", { id: "ramen", name: "ラーメン", price: 800, available: true,
    coupon: { text: "次回餃子無料", trigger: "order", validFrom: "2026-12-13", validUntil: "2026-12-13" } }],
  ["gyoza", { id: "gyoza", name: "餃子", price: 400, available: true,
    coupon: { text: "10%オフ", trigger: "order", validFrom: null, validUntil: null } }],
  ["drink", { id: "drink", name: "ドリンク", price: 300, available: true, coupon: null }],
]);

test("クーポン発行: 期間内だけ、同じ商品は1注文1枚、内容を控える", () => {
  const lines = [
    { itemId: "ramen", qty: 3 }, // 数量分は出ない
    { itemId: "ramen", qty: 1 }, // 同じ商品の重複行でも1枚
    { itemId: "gyoza", qty: 1 },
    { itemId: "drink", qty: 2 }, // クーポンなし
  ];
  const coupons = shop.issueCoupons(lines, items, "2026-12-13");
  assert.equal(coupons.length, 2);
  assert.equal(coupons[0].text, "次回餃子無料");
  assert.equal(coupons[0].itemName, "ラーメン");
  assert.equal(coupons[0].issuedDate, "2026-12-13");
  assert.equal(coupons[1].text, "10%オフ");
  // 翌日は「今日だけ」のクーポンが付かず、常時のものだけ付く
  const nextDay = shop.issueCoupons(lines, items, "2026-12-14");
  assert.deepEqual(nextDay.map(c => c.text), ["10%オフ"]);
});

test("当たり・ガチャも期間外は引かない", () => {
  const dated = new Map([
    ["gyoza", { id: "gyoza", name: "餃子", lottery: { style: "gacha", chance: 100, prizeText: "ドリンク", validFrom: "2026-12-13", validUntil: "2026-12-13" } }],
  ]);
  assert.equal(shop.drawLotteries([{ itemId: "gyoza", qty: 1 }], dated, () => 0, "2026-12-13").length, 1);
  assert.equal(shop.drawLotteries([{ itemId: "gyoza", qty: 1 }], dated, () => 0, "2026-12-14").length, 0);
  // 期間の検証は当たり側でも効く
  assert.equal(shop.validateLottery({ chance: 10, prizeText: "味玉", validFrom: "2026-12-14", validUntil: "2026-12-13" }).ok, false);
  assert.equal(shop.validateLottery({ chance: 10, prizeText: "味玉", validUntil: "2026-12-25" }).value.validUntil, "2026-12-25");
});

test("商品・注文の形にクーポンが乗る", () => {
  const item = store.itemShape("ramen", { name: "ラーメン", price: 800, coupon: { text: "次回餃子無料", trigger: "order", validFrom: "2026-12-13", validUntil: "2026-12-13" } });
  assert.equal(item.coupon.text, "次回餃子無料");
  assert.equal(store.itemShape("x", { name: "X", price: 100 }).coupon, null);
  const order = store.orderShape("o1", { items: [], total: 800, status: "new", source: "mobile",
    coupons: [{ id: "c1", itemId: "ramen", itemName: "ラーメン", text: "次回餃子無料", issuedDate: "2026-12-13" }] });
  assert.equal(order.coupons[0].text, "次回餃子無料");
  assert.equal(store.orderShape("o2", { items: [], total: 0, status: "new", source: "pos" }).coupons.length, 0);
});

test("画面と説明書にクーポンがある", () => {
  const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");
  assert.match(shopHtml, /couponBadge/);
  assert.match(shopHtml, /クーポン付き/);
  assert.match(shopHtml, /couponsHtml/);
  assert.match(shopHtml, /クーポン発行/); // POS表示
  assert.match(shopHtml, /periodActive/); // その日の出方だけバッジに出る
  const consoleHtml = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
  assert.match(consoleHtml, /当たり・ガチャ・クーポン/);
  assert.match(consoleHtml, /data-coupon-text/);
  const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
  assert.match(manual, /クーポン（モバイルオーダーのお楽しみ）/);
  assert.match(manual, /"coupon"/);
  assert.match(manual, /今日はラーメン頼むと次回餃子無料クーポン付けて/);
});
