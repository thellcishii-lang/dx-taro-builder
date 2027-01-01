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

test("厨房: 明細ごとの段階で状態が寄る（注文入ったよ→準備中→提供可→提供済み）", () => {
  const one = shop.applyLineStage(order(), 0, "ready");
  assert.equal(one.ok, true);
  assert.deepEqual(one.readyLineIndexes, [0]);
  assert.deepEqual(one.servedLineIndexes, []);
  assert.equal(one.status, "preparing");
  const allReady = shop.applyLineStage(order({ status: "preparing", readyLineIndexes: [0] }), 1, "ready");
  assert.equal(allReady.status, "ready");
  const oneServed = shop.applyLineStage(order({ status: "ready" }), 0, "served");
  assert.deepEqual(oneServed.servedLineIndexes, [0]);
  assert.equal(oneServed.status, "ready"); // 残りも全部提供可なので配膳待ち
  const allServed = shop.applyLineStage(
    order({ status: "preparing", readyLineIndexes: [0, 1], servedLineIndexes: [0] }), 1, "served");
  assert.equal(allServed.status, "served");
  // 押し間違いを戻す: 提供済み→提供可、提供可→まだ
  const back = shop.applyLineStage(order({ status: "served" }), 1, "ready");
  assert.deepEqual(back.servedLineIndexes, [0]);
  assert.equal(back.status, "ready");
  const back2 = shop.applyLineStage(order({ status: "ready" }), 1, "none");
  assert.deepEqual(back2.readyLineIndexes, [0]);
  assert.equal(back2.status, "preparing");
  // 旧形 applyServedLine: 外したら提供可に戻る
  assert.equal(shop.applyServedLine(order(), 0, true).status, "preparing");
  assert.deepEqual(shop.applyServedLine(order({ status: "served" }), 1, false).readyLineIndexes, [0, 1]);
  // 会計済み・取消は変更できない。明細番号・stage の範囲外も弾く
  assert.equal(shop.applyLineStage(order({ status: "paid" }), 0, "ready").ok, false);
  assert.equal(shop.applyLineStage(order({ status: "cancelled" }), 0, "ready").ok, false);
  assert.equal(shop.applyLineStage(order(), 5, "ready").ok, false);
  assert.equal(shop.applyLineStage(order(), 0, "done").ok, false);
  // 状態遷移に ready が入っている
  assert.equal(shop.canTransitionOrder("preparing", "ready"), true);
  assert.equal(shop.canTransitionOrder("ready", "served"), true);
  assert.equal(shop.canTransitionOrder("paid", "ready"), false);
});

test("厨房: ready/served は全明細提供可扱い、不正な保存値は落とす", () => {
  assert.deepEqual(shop.resolveReadyLineIndexes(order({ status: "ready" })), [0, 1]);
  assert.deepEqual(shop.resolveServedLineIndexes(order({ status: "served" })), [0, 1]);
  assert.deepEqual(
    shop.resolveReadyLineIndexes(order({ status: "preparing", readyLineIndexes: [1, 1, 9, -1, "x"], servedLineIndexes: [0] })),
    [0, 1]);
  assert.deepEqual(shop.resolveReadyLineIndexes({ status: "new" }), []);
});

test("厨房: 古い順、提供済み・会計済み・取消は出ない", () => {
  const list = shop.kitchenOrders([
    { id: "served1", status: "served", orderDate: "2026-12-15", createdAt: "2026-12-15T00:30:00Z" },
    { id: "paid1", status: "paid", orderDate: "2026-12-15", createdAt: "2026-12-15T01:00:00Z" },
    { id: "new2", status: "new", orderDate: "2026-12-15", createdAt: "2026-12-15T03:00:00Z" },
    { id: "cancel1", status: "cancelled", orderDate: "2026-12-15", createdAt: "2026-12-15T02:00:00Z" },
    { id: "ready1", status: "ready", orderDate: "2026-12-15", createdAt: "2026-12-15T02:30:00Z" },
    { id: "old1", status: "preparing", orderDate: "2026-12-14", createdAt: "2026-12-14T03:00:00Z" },
    { id: "future1", status: "new", orderDate: "2026-12-16", createdAt: "2026-12-16T03:00:00Z" },
  ], "2026-12-15");
  assert.deepEqual(list.map(o => o.id), ["old1", "ready1", "new2"]);
  assert.deepEqual(shop.kitchenCounts(list), { new: 1, preparing: 1, ready: 1, open: 3 });
});

test("厨房: 作成時間（prepMinutes）を商品に入れられ、注文明細に残る", () => {
  const v = shop.validateItem({ name: "ラーメン", price: 800, prepMinutes: 15 });
  assert.equal(v.ok, true);
  assert.equal(v.value.prepMinutes, 15);
  assert.equal(shop.validateItem({ prepMinutes: null }, { partial: true }).value.prepMinutes, null);
  assert.equal(shop.validateItem({ prepMinutes: 0 }, { partial: true }).value.prepMinutes, null);
  assert.equal(shop.validateItem({ prepMinutes: 181 }, { partial: true }).ok, false);
  assert.equal(shop.validateItem({ prepMinutes: 1.5 }, { partial: true }).ok, false);
  const built = shop.buildOrderLines([{ itemId: "a", qty: 2 }],
    new Map([["a", { id: "a", name: "ラーメン", price: 800, prepMinutes: 15 }]]));
  assert.equal(built.lines[0].prepMinutes, 15);
});

test("キッチンディスプレイ: 専用モードでログイン必須、未対応が目立ち新着が分かる", () => {
  assert.ok(shopHtml.includes('"kitchen": ["キッチンディスプレイ", "/shop-pos-icon.png"]'));
  assert.ok(shopHtml.includes('kitchen: "キッチンディスプレイ"'));
  assert.ok(shopHtml.includes('mode === "kitchen" ? renderKitchen()'));
  assert.ok(!shopHtml.includes('else if (mode === "kitchen") renderKitchen();'));
  const fn = shopHtml.slice(shopHtml.indexOf("async function renderKitchen()"),
    shopHtml.indexOf("/* ---------- お店: 予約管理"));
  assert.ok(fn.includes("注文入ったよ"));
  assert.ok(shopHtml.includes("準備中だよ"));
  assert.ok(fn.includes("提供可"));
  assert.ok(fn.includes("全部提供可"));
  assert.ok(fn.includes("古い順"));
  assert.ok(fn.includes("prep-over"));
  assert.ok(fn.includes("作成"));
  assert.ok(fn.includes("data-kitchen-line"));
  assert.ok(fn.includes("注文が来ました"));
  assert.ok(fn.includes("kitchenSoundBtn"));
  assert.ok(fn.includes("setInterval(loadOrders, 5000)"));
  // 提供済み・会計済み・取消は厨房に出さない
  assert.ok(fn.includes('["new", "preparing", "ready"].includes(o.status)'));
  // プレビューでも見える
  assert.ok(shopHtml.includes('if (mode === "kitchen") {'));
});

test("キッチンディスプレイ: POSから開けて未対応件数が出る。飲食型以外では入口を出さない", () => {
  assert.ok(shopHtml.includes("キッチンディスプレイを開く"));
  assert.ok(shopHtml.includes("kitchenNewBadge"));
  assert.ok(shopHtml.includes('industry === "restaurant"'));
  assert.ok(indexHtml.includes("キッチンディスプレイ用（ホーム画面に貼る）"));
  assert.ok(indexHtml.includes('shopUrl("kitchen")'));
});

test("キッチンディスプレイ: AI窓口で状態を読めて、提供状態だけ書ける", () => {
  assert.ok(apiIndex.includes("kitchenCounts"));
  assert.ok(apiIndex.includes('r[3] === "orders" && r.length === 5 && req.method === "PATCH"'));
  assert.ok(apiIndex.includes('["preparing", "ready", "served"].includes(body.status)'));
  assert.ok(manual.includes("PATCH  /sites/{siteId}/shop/orders/{orderId}"));
  assert.ok(manual.includes("未対応の注文ある？"));
  assert.ok(manual.includes("キッチンディスプレイ"));
});

test("キッチンディスプレイ: 保存側は servedLineIndexes だけ追加し、状態と明細をずらさない", () => {
  assert.ok(store.includes("readyLineIndexes: shop.resolveReadyLineIndexes(d)"));
  assert.ok(store.includes("shop.applyLineStage(current, body.lineIndex"));
  assert.ok(store.includes('patch.servedLineIndexes = (Array.isArray(current.items)'));
});

test("配膳: 店員画面に提供可一覧があり、タップで提供済みにできる", () => {
  assert.ok(shopHtml.includes("提供可（配膳待ち）"));
  assert.ok(shopHtml.includes("data-staff-serve"));
  assert.ok(shopHtml.includes('stage: b.dataset.served ? "ready" : "served"'));
  assert.ok(shopHtml.includes("持って行って置いたらタップ"));
});

test("お客さん画面: 注文履歴に注文入ったよ・準備中だよ・できましたが出る", () => {
  assert.ok(shopHtml.includes('ready: "できました・配膳中"'));
  assert.ok(shopHtml.includes('new: "注文入ったよ"'));
  assert.ok(shopHtml.includes("readyLineIndexes"));
});

test("バイブ: 配膳・キッチンディスプレイで新着と提供可を振動で知らせる（iPhone非対応を正直に表示）", () => {
  // 共通部品: navigator.vibrate、ON/OFFボタン、非対応端末の表示
  assert.ok(shopHtml.includes("navigator.vibrate"));
  assert.ok(shopHtml.includes("バイブをONにする"));
  assert.ok(shopHtml.includes("バイブ非対応の端末です"));
  assert.ok(shopHtml.includes("iPhoneのSafariはWebの振動に対応していない"));
  assert.ok(shopHtml.includes("画面を開いている間だけ効きます"));
  assert.ok(shopHtml.includes("VIBRATE_NEW_ORDER"));
  assert.ok(shopHtml.includes("VIBRATE_READY"));
  // 配膳画面: ボタン、提供可の検出、通知表示
  const staffFn = shopHtml.slice(shopHtml.indexOf("async function renderStaffOrder()"),
    shopHtml.indexOf("/* ---------- お店: POSレジ"));
  assert.ok(staffFn.includes('vibrateButtonHtml("staffVibrateBtn")'));
  assert.ok(staffFn.includes('makeVibrator("staffVibrateBtn")'));
  assert.ok(staffFn.includes("readyLineKeys(openOrders)"));
  assert.ok(staffFn.includes("vibrator.buzz(VIBRATE_READY)"));
  assert.ok(staffFn.includes("vibrator.buzz(VIBRATE_NEW_ORDER)"));
  assert.ok(staffFn.includes("できました（提供可）"));
  // 自分で入れた注文では自分の携帯を振動させない
  assert.ok(staffFn.includes("knownOrderIds.add(placed.id)"));
  // キッチンディスプレイ: ボタン、新着と提供可の振動、自分で提供可にした分は除く
  const kitchenFn = shopHtml.slice(shopHtml.indexOf("async function renderKitchen()"),
    shopHtml.indexOf("/* ---------- お店: 予約管理"));
  assert.ok(kitchenFn.includes('vibrateButtonHtml("kitchenVibrateBtn")'));
  assert.ok(kitchenFn.includes('makeVibrator("kitchenVibrateBtn")'));
  assert.ok(kitchenFn.includes("vibrator.buzz(VIBRATE_NEW_ORDER)"));
  assert.ok(kitchenFn.includes("vibrator.buzz(VIBRATE_READY)"));
  assert.ok(kitchenFn.includes("knownReadyKeys.add(b.dataset.id"));
  // 説明書: バイブの作法とiPhoneの制約、プッシュ通知オプションとの整理（注文の知らせには使えない）
  assert.ok(manual.includes("バイブをONにする"));
  assert.ok(manual.includes("iPhoneのSafariはWebの振動（navigator.vibrate）に対応していない"));
  assert.ok(manual.includes("Androidの携帯なら効きます"));
  assert.ok(manual.includes("プッシュ通知オプション（月額1,800円・税別）はお客さんへのお知らせ用で、注文が入った事を店員へ知らせる用途には使えません"));
  assert.ok(!manual.includes("通知は準備中"));
});

test("画面を消さない: 配膳・キッチンディスプレイにWake Lockがあり、スリープと電池を正直に表示", () => {
  // 共通部品: navigator.wakeLock、ON/OFFボタン、非対応端末の表示
  assert.ok(shopHtml.includes('navigator.wakeLock.request("screen")'));
  assert.ok(shopHtml.includes("画面を消さない"));
  assert.ok(shopHtml.includes("画面を消さない: ON"));
  assert.ok(shopHtml.includes("画面を消さない（非対応の端末です）"));
  // スリープで音・バイブが止まること、ポケットへの使い方、電池の減り
  assert.ok(shopHtml.includes("画面がスリープすると音もバイブも止まるので、「画面を消さない」をONにしてポケットへ入れてください"));
  assert.ok(shopHtml.includes("電池はその分減ります"));
  // 画面を隠すと切れるので、戻ってきた時に取り直す
  assert.ok(shopHtml.includes("visibilitychange"));
  // 配膳画面・キッチンディスプレイの両方にボタンと配線
  const staffFn = shopHtml.slice(shopHtml.indexOf("async function renderStaffOrder()"),
    shopHtml.indexOf("/* ---------- お店: POSレジ"));
  assert.ok(staffFn.includes('wakeLockButtonHtml("staffWakeLockBtn")'));
  assert.ok(staffFn.includes('makeWakeLocker("staffWakeLockBtn")'));
  const kitchenFn = shopHtml.slice(shopHtml.indexOf("async function renderKitchen()"),
    shopHtml.indexOf("/* ---------- お店: 予約管理"));
  assert.ok(kitchenFn.includes('wakeLockButtonHtml("kitchenWakeLockBtn")'));
  assert.ok(kitchenFn.includes('makeWakeLocker("kitchenWakeLockBtn")'));
  // プレビューにもボタンが出る
  assert.ok(shopHtml.includes('makeWakeLocker("staffWakeLockBtn")'));
  assert.ok(shopHtml.includes('makeWakeLocker("kitchenWakeLockBtn")'));
  // 説明書: スリープ・画面を消さない・電池・非対応端末の案内
  assert.ok(manual.includes("画面がスリープすると音もバイブも止まってしまう"));
  assert.ok(manual.includes("「画面を消さない」ボタン（Wake Lock）"));
  assert.ok(manual.includes("電池はその分減る"));
  assert.ok(manual.includes("画面を消さない（非対応の端末です）"));
});

test("作成時間: コンソール商品一覧に欄があり、説明書にも書いてある", () => {
  assert.ok(indexHtml.includes("data-prep-minutes"));
  assert.ok(indexHtml.includes("作成時間の目安"));
  assert.ok(manual.includes("prepMinutes"));
  assert.ok(manual.includes("提供可（配膳待ち）"));
});
