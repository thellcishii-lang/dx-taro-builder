const { test } = require("node:test");
const assert = require("node:assert/strict");
const shop = require("../lib/shop");
const store = require("../lib/shop-store");
const fs = require("node:fs");
const path = require("node:path");

const all = { atari: true, gacha: true, coupon: true };
const items = [
  { id: "ramen", name: "ラーメン", price: 800, available: true,
    lottery: { style: "instant", chance: 100, prizeText: "味玉" }, // trigger未設定=頼んだ時
    coupon: { text: "次回餃子無料" } },
  { id: "gyoza", name: "餃子", price: 400, available: true,
    lottery: { style: "gacha", trigger: "visit", chance: 100, prizeText: "ドリンク" }, coupon: null },
  { id: "chahan", name: "チャーハン", price: 900, available: true,
    lottery: { style: "gacha", trigger: "both", chance: 100, prizeText: "スープ" },
    coupon: { text: "次回ドリンク無料", trigger: "visit" } },
];
const itemsById = new Map(items.map(i => [i.id, i]));
const lines = items.map(i => ({ itemId: i.id, qty: 2 }));

test("trigger検証: 既定はorder、visit/both可、不正はエラー", () => {
  assert.equal(shop.validateLottery({ style: "gacha", chance: 20, prizeText: "ドリンク" }).value.trigger, "order");
  assert.equal(shop.validateLottery({ style: "gacha", chance: 20, trigger: "visit", prizeText: "ドリンク" }).value.trigger, "visit");
  assert.equal(shop.validateLottery({ style: "gacha", chance: 20, trigger: "sometimes", prizeText: "ドリンク" }).ok, false);
  assert.equal(shop.validateCoupon({ text: "次回無料" }).value.trigger, "order");
  assert.equal(shop.validateCoupon({ text: "次回無料", trigger: "both" }).value.trigger, "both");
  assert.equal(shop.validateCoupon({ text: "次回無料", trigger: "later" }).ok, false);
  // 旧設定（triggerなし）は頼んだ時として読む
  assert.equal(shop.resolveLottery({ style: "instant", chance: 10, prizeText: "味玉" }).trigger, "order");
  assert.equal(shop.resolveCoupon({ text: "次回無料" }).trigger, "order");
});

test("注文時: visit専用は引かず・付かず、order/bothだけ出る", () => {
  const draws = shop.drawLotteries(lines, itemsById, () => 0, "2026-12-13", all, "order");
  // ラーメン当たり2回 + チャーハンガチャ2回。餃子（来店専用）は出ない
  assert.equal(draws.length, 4);
  assert.equal(draws.some(d => d.itemId === "gyoza"), false);
  const coupons = shop.issueCoupons(lines, itemsById, "2026-12-13", all, "order");
  assert.deepEqual(coupons.map(c => c.itemId), ["ramen"]); // チャーハン（来店専用）は付かない
});

test("来店時: visit/bothだけ商品ごとに1回、order専用は出ない", () => {
  const offers = shop.visitFunOffers(items, all, "2026-12-13");
  assert.deepEqual(offers.map(o => `${o.itemId}:${o.kind}`), ["gyoza:gacha", "chahan:gacha", "chahan:coupon"]);
  const { draws, coupons } = shop.buildVisitFun(items, all, () => 0, "2026-12-13");
  assert.equal(draws.length, 2); // 餃子・チャーハン各1回（数量の概念なし）
  assert.equal(draws.every(d => d.result === "win" && d.revealed === false), true); // ガチャは回すまで伏せる
  assert.deepEqual(coupons.map(c => c.text), ["次回ドリンク無料"]);
  // 機能オフの分は出ない
  const gachaOff = shop.visitFunOffers(items, { atari: true, gacha: false, coupon: true }, "2026-12-13");
  assert.deepEqual(gachaOff.map(o => o.kind), ["coupon"]);
  // 期間外は出ない
  const dated = [{ ...items[1], lottery: { ...items[1].lottery, validFrom: "2026-12-14", validUntil: "2026-12-14" } }];
  assert.equal(shop.visitFunOffers(dated, all, "2026-12-13").length, 0);
  assert.equal(shop.visitFunOffers(dated, all, "2026-12-14").length, 1);
});

test("1席・1来店の制限: 開いている当日分だけが有効、会計で閉じ・期限切れで別来店", () => {
  const now = Date.parse("2026-12-13T03:00:00Z");
  const open = { status: "open", date: "2026-12-13", claimedAtMs: now - 3600 * 1000 };
  assert.equal(shop.isVisitFunActive(open, now, "2026-12-13"), true);
  assert.equal(shop.isVisitFunActive({ ...open, status: "closed" }, now, "2026-12-13"), false); // 会計済み
  assert.equal(shop.isVisitFunActive(open, now, "2026-12-14"), false); // 翌日
  assert.equal(shop.isVisitFunActive({ ...open, claimedAtMs: now - shop.VISIT_FUN_TTL_MS - 1 }, now, "2026-12-13"), false); // 6時間超
  assert.equal(shop.isVisitFunActive(null, now, "2026-12-13"), false);
});

test("来店分の表示形: 回していないガチャの結果は伏せる", () => {
  const shaped = store.visitFunShape("v1", {
    seatId: "s1", seatName: "カウンター1", date: "2026-12-13", status: "open", claimedAtMs: 1,
    lottery: [{ id: "d1", itemId: "gyoza", itemName: "餃子", style: "gacha", trigger: "visit", chance: 20, prizeText: "ドリンク", result: "win", revealed: false }],
    coupons: [{ id: "c1", itemId: "chahan", itemName: "チャーハン", text: "次回ドリンク無料", trigger: "visit", issuedDate: "2026-12-13" }],
    prizeLines: [],
  });
  assert.equal(shaped.lottery[0].result, undefined);
  assert.equal(shaped.lottery[0].prizeText, undefined);
  assert.equal(shaped.coupons[0].text, "次回ドリンク無料");
});

test("画面・説明書: 来店カード、使い方の活用例、タイミング選択がある", () => {
  const root = path.join(__dirname, "..", "..");
  const shopHtml = fs.readFileSync(path.join(root, "public/shop.html"), "utf8");
  assert.match(shopHtml, /来店お楽しみ/);
  assert.match(shopHtml, /来店ガチャを回す/);
  assert.match(shopHtml, /visit\?seat=/);
  assert.match(shopHtml, /data-visit-gacha/);
  assert.match(shopHtml, /visit-fun\?date=/); // POS表示
  const index = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.match(index, /data-lottery-trigger/);
  assert.match(index, /data-coupon-trigger/);
  assert.match(index, /QR読み込んだらガチャ回せるようにして/);
  assert.match(index, /このガチャとかどう使うの？/);
  const manual = fs.readFileSync(path.join(root, "public/ai-manual.html"), "utf8");
  assert.match(manual, /このガチャとかどう使うの？/);
  assert.match(manual, /こんな使い方ができます/);
  assert.match(manual, /来店ガチャ/);
  assert.match(manual, /今日の当たり商品/);
  assert.match(manual, /雨の日・閑散日クーポン/);
  assert.match(manual, /次回来店クーポン/);
  assert.match(manual, /確率の決め方/);
  assert.match(manual, /"trigger": "visit"/);
  assert.match(manual, /1席・1来店で1回だけ/);
  const rules = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");
  assert.match(rules, /funVisits/);
});
