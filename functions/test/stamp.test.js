const { test } = require("node:test");
const assert = require("node:assert/strict");
const stamp = require("../lib/stamp");
const stampStore = require("../lib/stamp-store");
const shop = require("../lib/shop");
const industries = require("../lib/industries");
const fs = require("node:fs");
const path = require("node:path");

test("オプション料金: 1,000円／3,800円（税別）の2段", () => {
  assert.equal(stamp.STAMP_OPTIONS.stamp.priceYenExTax, 1000);
  assert.equal(stamp.STAMP_OPTIONS.full.priceYenExTax, 3800);
  assert.equal(stamp.tierAllowsCoupon("stamp"), false);
  assert.equal(stamp.tierAllowsCoupon("full"), true);
  assert.equal(stamp.tierAllowsCoupon(null), false);
  // price ID は env 参照（未設定なら申し込めない形）
  delete process.env.STRIPE_PRICE_ID_STAMP;
  assert.equal(stamp.stampOptionPriceId("stamp"), null);
  process.env.STRIPE_PRICE_ID_STAMP = "price_test_stamp";
  assert.equal(stamp.stampOptionPriceId("stamp"), "price_test_stamp");
  assert.equal(stamp.stampTierForPrice("price_test_stamp"), "stamp");
  delete process.env.STRIPE_PRICE_ID_STAMP;
});

test("利用できる段: 契約中だけ効く。課金ゲート対象外はフル相当", () => {
  assert.equal(stamp.entitledTier({ stampPlan: "stamp", stampPlanStatus: "active" }, { billingStatus: "active" }), "stamp");
  assert.equal(stamp.entitledTier({ stampPlan: "full", stampPlanStatus: "cancelled" }, { billingStatus: "active" }), null);
  assert.equal(stamp.entitledTier({}, { billingStatus: "active" }), null);
  assert.equal(stamp.entitledTier({}, {}), "full"); // レガシー（運営者自身）
  assert.equal(stamp.entitledTier({}, null), null);
});

test("設定の検証: 集める数・特典・デザイン・種類", () => {
  const v = stamp.validateStampSettingsPatch({
    stampEnabled: true, stampGoal: 12, stampRewardText: "好きな餃子1皿無料",
    stampDesign: { color: "#C0392B", text: "餃", title: "餃子パスポート",
      kinds: [{ id: "nepal", label: "ネパール モモ" }, { label: "モンゴル ボーズ" }] },
  });
  assert.equal(v.ok, true);
  assert.equal(v.value.stampDesign.color, "#c0392b");
  assert.equal(v.value.stampDesign.kinds[1].id, "k2");
  assert.equal(stamp.validateStampSettingsPatch({ stampGoal: 1 }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampGoal: 61 }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampDesign: { color: "red" } }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampDesign: { text: "1234567" } }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampDesign: { kinds: [{ label: "" }] } }).ok, false);
  // デザインは部分更新で今の値を残す
  const merged = stamp.validateStampDesign({ color: "#123456" },
    { color: "#c0392b", text: "餃", title: "餃子パスポート", kinds: [{ id: "a", label: "A" }] });
  assert.equal(merged.ok, true);
  assert.equal(merged.value.text, "餃");
  assert.equal(merged.value.kinds.length, 1);
});

test("設定検証（shop.validateSettings）にスタンプ分が入る", () => {
  const v = shop.validateSettings({ stampEnabled: true, stampGoal: 10 });
  assert.equal(v.ok, true);
  assert.equal(v.value.stampEnabled, true);
  assert.equal(shop.validateSettings({ stampGoal: 0 }).ok, false);
  // 契約の段は設定変更では書けない（サーバーだけ）
  const v2 = shop.validateSettings({ stampPlan: "full", stampPlanStatus: "active" });
  assert.equal(v2.ok, false);
});

test("今日の種類は日付で回る", () => {
  const design = { kinds: [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }] };
  const d1 = stamp.kindForDate(design, "2026-12-15");
  const d2 = stamp.kindForDate(design, "2026-12-16");
  const d4 = stamp.kindForDate(design, "2026-12-18");
  assert.notEqual(d1.id, d2.id);
  assert.equal(d1.id, d4.id);
  assert.equal(stamp.kindForDate({ kinds: [] }, "2026-12-15"), null);
});

test("QRコードの署名: 印刷用は常時、その場用はその日（前日も可）だけ", () => {
  const secret = stamp.newSecret();
  const print = stamp.signCode(secret, "site1", "print");
  const daily = stamp.signCode(secret, "site1", "daily", "2026-12-15");
  assert.equal(stamp.verifyCode(secret, "site1", print, "2026-12-15", "2026-12-14"), "print");
  assert.equal(stamp.verifyCode(secret, "site1", daily, "2026-12-15", "2026-12-14"), "daily");
  assert.equal(stamp.verifyCode(secret, "site1", daily, "2026-12-16", "2026-12-15"), "daily");
  assert.equal(stamp.verifyCode(secret, "site1", daily, "2026-12-17", "2026-12-16"), null);
  assert.equal(stamp.verifyCode(secret, "site2", print, "2026-12-15", "2026-12-14"), null);
  assert.equal(stamp.verifyCode(secret, "site1", "forged-code-value-1234", "2026-12-15", "2026-12-14"), null);
  // 作り直す（秘密鍵を替える）と古いコードは使えない
  assert.equal(stamp.verifyCode(stamp.newSecret(), "site1", print, "2026-12-15", "2026-12-14"), null);
});

test("お客さんトークンはハッシュで照合する", () => {
  const creds = stamp.newCustomer();
  assert.equal(stamp.isCustomerId(creds.customerId), true);
  assert.equal(stamp.tokenMatches(creds.token, stamp.hashToken(creds.token)), true);
  assert.equal(stamp.tokenMatches("wrong", stamp.hashToken(creds.token)), false);
});

test("クーポンコードと状態", () => {
  const code = stamp.newCouponCode();
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(stamp.normalizeCouponCode(code.toLowerCase().replace("-", "")), code);
  assert.equal(stamp.normalizeCouponCode("abc"), null);
  assert.equal(stamp.couponState({ status: "issued", validUntil: "2026-12-31" }, "2026-12-15"), "issued");
  assert.equal(stamp.couponState({ status: "issued", validUntil: "2026-12-14" }, "2026-12-15"), "expired");
  assert.equal(stamp.couponState({ status: "used", validUntil: "2026-12-31" }, "2026-12-15"), "used");
});

test("プッシュ通知・購読の検証", () => {
  assert.equal(stamp.validatePushMessage({ title: "今日の国", body: "ボーズ" }).ok, true);
  assert.equal(stamp.validatePushMessage({ title: "", body: "x" }).ok, false);
  assert.equal(stamp.validatePushMessage({ title: "x", body: "y", url: "javascript:alert(1)" }).ok, false);
  assert.equal(stamp.validatePushSubscription({
    subscription: { endpoint: "https://push.example/abc", keys: { p256dh: "k", auth: "a" } },
  }).ok, true);
  assert.equal(stamp.validatePushSubscription({ subscription: { endpoint: "http://x", keys: {} } }).ok, false);
});

test("業種タイプ: 飲食型・予約会計型で使え、予約だけ型・サイトだけ型では使えない", () => {
  assert.equal(industries.industryAllows("restaurant", "stampPush"), true);
  assert.equal(industries.industryAllows("reservePay", "stampPush"), true);
  assert.equal(industries.industryAllows("reservePayNomination", "stampPush"), true);
  assert.equal(industries.industryAllows("reservation", "stampPush"), false);
  assert.equal(industries.industryAllows("siteonly", "stampPush"), false);
  assert.equal(industries.industryAllows(null, "stampPush"), true); // 未設定は従来どおり
});

// ---- 偽Firestore ----
function fakeDb() {
  const docs = new Map();
  let seq = 0;
  const snap = (path) => ({
    exists: docs.has(path),
    id: path.split("/").pop(),
    data: () => docs.get(path),
  });
  const docRef = (path) => ({
    id: path.split("/").pop(),
    path,
    get: async () => snap(path),
    set: async (data, opts) => {
      const clean = { ...data };
      for (const k of Object.keys(clean)) {
        if (clean[k] && typeof clean[k] === "object" && clean[k]._serverTimestamp) {
          clean[k] = { toDate: () => new Date("2026-12-15T03:00:00Z") };
        }
      }
      docs.set(path, opts && opts.merge ? { ...(docs.get(path) || {}), ...clean } : clean);
    },
    update: async (data) => { await docRef(path).set(data, { merge: true }); },
    delete: async () => { docs.delete(path); },
  });
  const collection = (path) => ({
    doc: (id) => docRef(`${path}/${id || `auto${++seq}`}`),
    get: async () => {
      const prefix = `${path}/`;
      const found = [...docs.keys()].filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"));
      return { docs: found.map(k => ({ id: k.split("/").pop(), ref: docRef(k), data: () => docs.get(k) })), size: found.length, empty: !found.length };
    },
    where: (field, _op, value) => {
      const query = (filters) => ({
        limit: () => query(filters),
        where: (f2, _o2, v2) => query([...filters, [f2, v2]]),
        get: async () => {
          const all = await collection(path).get();
          const found = all.docs.filter(d => filters.every(([f, v]) => d.data()[f] === v));
          return { docs: found, size: found.length, empty: !found.length };
        },
      });
      return query([[field, value]]);
    },
  });
  return {
    doc: docRef,
    collection,
    runTransaction: async (fn) => fn({
      get: async (ref) => (ref.path ? snap(ref.path) : ref.get()),
      set: (ref, data, opts) => { void docRef(ref.path).set(data, opts); },
      update: (ref, data) => { void docRef(ref.path).set(data, { merge: true }); },
    }),
    _docs: docs,
  };
}
// admin.firestore.FieldValue.serverTimestamp の代わりは実物が使われるため、
// 偽DBではオブジェクトのまま保存される。iso() は toDate が無ければ null を返す。

const SETTINGS = {
  stampEnabled: true, stampGoal: 2, stampRewardText: "好きな餃子1皿無料",
  stampCouponValidDays: 60,
  stampDesign: { color: "#c0392b", text: "餃", title: "餃子パスポート", imageUrl: "",
    kinds: [{ id: "nepal", label: "ネパール モモ" }, { id: "mongolia", label: "モンゴル ボーズ" }] },
};

test("スタンプを押す: 1日1個、種類が付く、目標でクーポン発行（フルセット）", async () => {
  const db = fakeDb();
  const codes = await stampStore.stampCodes(db, "site1", "2026-12-15");
  const first = await stampStore.claimStamp(db, "site1", SETTINGS, "full",
    { code: codes.printCode }, "2026-12-15");
  assert.equal(first.status, 200);
  assert.equal(first.body.already, false);
  assert.ok(first.body.customerId && first.body.token);
  assert.equal(first.body.state.total, 1);
  assert.ok(first.body.kind && first.body.kind.label);
  // 同じ日に連打しても増えない
  const again = await stampStore.claimStamp(db, "site1", SETTINGS, "full",
    { code: codes.printCode, customerId: first.body.customerId, token: first.body.token }, "2026-12-15");
  assert.equal(again.body.already, true);
  assert.equal(again.body.state.total, 1);
  // 翌日で2個目 → 目標達成でクーポン発行
  const codes2 = await stampStore.stampCodes(db, "site1", "2026-12-16");
  const second = await stampStore.claimStamp(db, "site1", SETTINGS, "full",
    { code: codes2.dailyCode, customerId: first.body.customerId, token: first.body.token }, "2026-12-16");
  assert.equal(second.body.state.total, 2);
  assert.ok(second.body.issuedCoupon);
  assert.equal(second.body.issuedCoupon.text, "好きな餃子1皿無料");
  assert.equal(second.body.state.coupons.length, 1);
  // 消し込み → 使用済み。もう一度は止まる
  const code = second.body.issuedCoupon.code;
  const redeemed = await stampStore.redeemCoupon(db, "site1", code.toLowerCase(), "2026-12-16");
  assert.equal(redeemed.status, 200);
  assert.equal(redeemed.body.coupon.status, "used");
  const twice = await stampStore.redeemCoupon(db, "site1", code, "2026-12-16");
  assert.equal(twice.status, 409);
  const missing = await stampStore.redeemCoupon(db, "site1", "AAAA-2222", "2026-12-16");
  assert.equal(missing.status, 404);
});

test("1,000円の段ではクーポンは発行されない。偽コードは止まる", async () => {
  const db = fakeDb();
  const codes = await stampStore.stampCodes(db, "site1", "2026-12-15");
  const bad = await stampStore.claimStamp(db, "site1", SETTINGS, "stamp",
    { code: "forged-code-value-1234" }, "2026-12-15");
  assert.equal(bad.status, 403);
  const first = await stampStore.claimStamp(db, "site1", SETTINGS, "stamp",
    { code: codes.printCode }, "2026-12-15");
  const second = await stampStore.claimStamp(db, "site1", SETTINGS, "stamp",
    { code: codes.printCode, customerId: first.body.customerId, token: first.body.token }, "2026-12-16");
  assert.equal(second.body.state.total, 2);
  assert.equal(second.body.issuedCoupon, null);
  assert.equal(second.body.state.achievedCount, 1);
});

test("コードを作り直すと古い店頭QRは使えない", async () => {
  const db = fakeDb();
  const before = await stampStore.stampCodes(db, "site1", "2026-12-15");
  await stampStore.rotateSecret(db, "site1");
  const result = await stampStore.claimStamp(db, "site1", SETTINGS, "full",
    { code: before.printCode }, "2026-12-15");
  assert.equal(result.status, 403);
});

test("プッシュ購読と送信: 履歴が残り、消えた購読は掃除される", async () => {
  const db = fakeDb();
  await stampStore.saveSubscription(db, "site1", null,
    { endpoint: "https://push.example/a", keys: { p256dh: "k1", auth: "a1" } });
  await stampStore.saveSubscription(db, "site1", null,
    { endpoint: "https://push.example/b", keys: { p256dh: "k2", auth: "a2" } });
  const sender = async (sub) => sub.endpoint.endsWith("/a")
    ? { ok: true } : { ok: false, gone: true };
  const result = await stampStore.sendPushToAll(db, "site1",
    { title: "今日の国はモンゴルです", body: "ボーズが蒸し上がりました。", url: null }, "owner", sender);
  assert.equal(result.targetCount, 2);
  assert.equal(result.successCount, 1);
  assert.equal(result.removedCount, 1);
  const subs = await stampStore.listSubscriptions(db, "site1");
  assert.equal(subs.length, 1);
  const messages = await stampStore.listPushMessages(db, "site1");
  assert.equal(messages.length, 1);
  assert.equal(messages[0].title, "今日の国はモンゴルです");
  const summary = await stampStore.ownerSummary(db, "site1", "2026-12-15");
  assert.equal(summary.subscriberCount, 1);
});

test("画面と説明書にスタンプ・プッシュ通知が入っている", () => {
  const root = path.join(__dirname, "..", "..");
  const consoleHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.match(consoleHtml, /shopStampSection/);
  assert.match(consoleHtml, /月額1,000円（税別）/);
  assert.match(consoleHtml, /月額3,800円（税別）/);
  const stampHtml = fs.readFileSync(path.join(root, "public/stamp.html"), "utf8");
  assert.match(stampHtml, /ホーム画面にしまってね/);
  assert.match(stampHtml, /stamp-sw\.js/);
  const manual = fs.readFileSync(path.join(root, "public/ai-manual.html"), "utf8");
  assert.match(manual, /スタンプ＋プッシュ通知（別料金オプション）/);
  assert.match(manual, /shop\/push/);
  assert.match(manual, /stampTriggers/);
  assert.match(manual, /今日の国を頼んだらスタンプ押して/);
  assert.match(consoleHtml, /stampTrigOrderItem/);
});

test("押印トリガー設定: 組み合わせを一括で受け取り、部分更新で他を残す", () => {
  const v = stamp.validateStampSettingsPatch({
    stampDailyLimit: 3,
    stampTriggers: { qr: false, reservation: true, reservationTiming: "arrived",
      amount: true, amountMode: "threshold", amountYen: 3000, amountCount: 2, amountSource: "checkout",
      kinds: { checkout: "mongolia" } },
  });
  assert.equal(v.ok, true);
  assert.equal(v.value.stampTriggers.qr, false);
  assert.equal(v.value.stampTriggers.order, false);
  assert.equal(v.value.stampTriggers.amountCount, 2);
  assert.equal(v.value.stampTriggers.kinds.checkout, "mongolia");
  // 部分更新: 今の組み合わせを残して1つだけ足す
  const v2 = stamp.validateStampSettingsPatch(
    { stampTriggers: { orderItem: true } }, { stampTriggers: v.value.stampTriggers });
  assert.equal(v2.ok, true);
  assert.equal(v2.value.stampTriggers.orderItem, true);
  assert.equal(v2.value.stampTriggers.reservation, true);
  assert.equal(v2.value.stampTriggers.qr, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampDailyLimit: 0 }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampTriggers: { amountYen: 0 } }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampTriggers: { kinds: { bogus: "x" } } }).ok, false);
  // 旧設定（トリガー無し）はQRだけ・1日1個
  const resolved = stamp.resolveStampSettings({});
  assert.equal(resolved.stampDailyLimit, 1);
  assert.equal(resolved.stampTriggers.qr, true);
  assert.equal(resolved.stampTriggers.order, false);
});

test("金額条件と種類指定と案内文", () => {
  assert.equal(stamp.amountStampCount({ amount: true, amountYen: 3000, amountCount: 2 }, 2999), 0);
  assert.equal(stamp.amountStampCount({ amount: true, amountYen: 3000, amountCount: 2 }, 3000), 2);
  assert.equal(stamp.amountStampCount({ amount: true, amountMode: "per", amountYen: 500 }, 1600), 3);
  assert.equal(stamp.amountStampCount({ amount: false, amountYen: 500 }, 5000), 0);
  const design = SETTINGS.stampDesign;
  const kind = stamp.kindForTrigger(design, { kinds: { checkout: "mongolia" } }, "checkout", "2026-12-15");
  assert.equal(kind.id, "mongolia");
  const guide = stamp.stampTriggerGuide(
    { ...SETTINGS, stampDailyLimit: 3,
      stampTriggers: { qr: true, orderItem: true, amount: true, amountYen: 3000, amountCount: 2, amountSource: "checkout" } },
    ["モンゴル ボーズ"]);
  assert.ok(guide.some(g => g.includes("モンゴル ボーズ")));
  assert.ok(guide.some(g => g.includes("3,000円以上で2個")));
  assert.ok(guide.some(g => g.includes("1日に押せるのは3個まで")));
});

test("押印エンジン: 冪等性・1日上限・複数個・クーポン", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, stampDailyLimit: 3 };
  const codes = await stampStore.stampCodes(db, "site1", "2026-12-15");
  const first = await stampStore.claimStamp(db, "site1", settings, "full",
    { code: codes.printCode }, "2026-12-15");
  const customerId = first.body.customerId;
  assert.equal(first.body.awarded, 1);
  // 注文トリガーで対象商品2個分 → 合計3個で目標（2個）を跨いでクーポン1枚
  const order = await stampStore.awardStamps(db, "site1", settings, "full",
    { customerId, trigger: "orderItem", eventId: "order1", count: 2, today: "2026-12-15" });
  assert.equal(order.awarded, 2);
  assert.equal(order.issuedCoupons.length, 1);
  // 同じ注文を再処理しても二重に押されない
  const retry = await stampStore.awardStamps(db, "site1", settings, "full",
    { customerId, trigger: "orderItem", eventId: "order1", count: 2, today: "2026-12-15" });
  assert.equal(retry.already, true);
  assert.equal(retry.awarded, 0);
  // 1日上限3個に達しているので会計では押せない（イベントは記録される）
  const capped = await stampStore.awardStamps(db, "site1", settings, "full",
    { customerId, trigger: "checkout", eventId: "co1", count: 1, today: "2026-12-15" });
  assert.equal(capped.awarded, 0);
  assert.equal(capped.capped, true);
  const state = await stampStore.customerState(db, "site1", settings, customerId, "2026-12-15");
  assert.equal(state.total, 3);
  assert.deepEqual(state.stamps.map(x => x.trigger), ["qr", "orderItem", "orderItem"]);
});

test("QRトリガーがオフの店ではQRで押せない", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, stampTriggers: { qr: false, reservation: true } };
  const codes = await stampStore.stampCodes(db, "site1", "2026-12-15");
  const result = await stampStore.claimStamp(db, "site1", settings, "full",
    { code: codes.printCode }, "2026-12-15");
  assert.equal(result.status, 409);
  assert.equal(result.body.error, "stamp_qr_off");
});

test("商品のスタンプ対象指定（validateItem）", () => {
  const v = shop.validateItem({ name: "今日の国", price: 680, stampTarget: true });
  assert.equal(v.ok, true);
  assert.equal(v.value.stampTarget, true);
  const patch = shop.validateItem({ stampTarget: false }, { partial: true });
  assert.equal(patch.ok, true);
  assert.equal(shop.validateItem({ stampTarget: "yes" }, { partial: true }).ok, false);
});

test("商品ごとの種類指定（stampKindId）と注文イベントの種類分け", () => {
  const v = shop.validateItem({ name: "ボーズ", price: 680, stampTarget: true, stampKindId: "mongolia" });
  assert.equal(v.ok, true);
  assert.equal(v.value.stampKindId, "mongolia");
  assert.equal(shop.validateItem({ stampKindId: "" }, { partial: true }).value.stampKindId, null);
  assert.equal(shop.validateItem({ stampKindId: "モンゴル" }, { partial: true }).ok, false);
  // 注文イベントは種類ごとに分かれる（ボーズ2個→モンゴル、モモ1個→ネパール）
  const store = require("../lib/shop-store");
  const itemsById = new Map([
    ["booz", { stampTarget: true, stampKindId: "mongolia" }],
    ["momo", { stampTarget: true, stampKindId: "nepal" }],
    ["beer", { stampTarget: false, stampKindId: null }],
  ]);
  const events = store.orderStampEvents(
    { stampTriggers: { orderItem: true } }, "order9",
    [{ itemId: "booz", qty: 2 }, { itemId: "momo", qty: 1 }, { itemId: "beer", qty: 3 }],
    itemsById, 3000);
  assert.equal(events.length, 2);
  const byKind = Object.fromEntries(events.map(e => [e.kindId, e]));
  assert.equal(byKind.mongolia.count, 2);
  assert.equal(byKind.mongolia.eventId, "order9_mongolia");
  assert.equal(byKind.nepal.count, 1);
});

test("目標の数え方: kinds / both の検証と制覇判定（重複は数えない）", () => {
  assert.equal(stamp.validateStampSettingsPatch({ stampGoalMode: "kinds", stampKindUnit: "か国" }).ok, true);
  assert.equal(stamp.validateStampSettingsPatch({ stampGoalMode: "all" }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampKindUnit: "" }).ok, false);
  assert.equal(stamp.resolveStampSettings({}).stampGoalMode, "count");
  // 1日上限は大きく取れる（その日に制覇）
  assert.equal(stamp.validateStampSettingsPatch({ stampDailyLimit: 20 }).ok, true);
  assert.equal(stamp.validateStampSettingsPatch({ stampDailyLimit: 1000 }).ok, false);
  const design = SETTINGS.stampDesign;
  let p = stamp.kindProgress(design, { mongolia: 3 });
  assert.equal(p.completeCount, 0);
  assert.equal(p.remaining, 1);
  assert.deepEqual(p.missing.map(k => k.id), ["nepal"]);
  p = stamp.kindProgress(design, { mongolia: 3, nepal: 1 });
  assert.equal(p.completeCount, 1);
  assert.equal(p.remaining, 1); // 次の周回はモンゴル済み、ネパール残り
  assert.deepEqual(p.collected.map(k => k.id), ["mongolia"]);
  p = stamp.kindProgress(design, { mongolia: 2, nepal: 2 });
  assert.equal(p.completeCount, 2);
  assert.equal(p.remaining, 2);
});

test("制覇: その日に注文を重ねて全種類そろうとクーポン発行・二重押印なし", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, stampGoalMode: "kinds", stampKindUnit: "か国",
    stampDailyLimit: 20, stampTriggers: { qr: true, orderItem: true } };
  const { customer } = await stampStore.ensureCustomer(db, "site1", null, null);
  const customerId = customer.id;
  // モンゴルを2回頼んでも制覇には近づかない（重複は数えない）
  const dup = await stampStore.awardStamps(db, "site1", settings, "full",
    { customerId, trigger: "orderItem", eventId: "o1_mongolia", count: 2, kindId: "mongolia", today: "2026-12-15" });
  assert.equal(dup.awarded, 2);
  assert.equal(dup.conquered, 0);
  assert.equal(dup.issuedCoupons.length, 0);
  assert.equal(dup.kind.label, "モンゴル ボーズ");
  // ネパールを頼むと全2か国そろって制覇、クーポン1枚
  const win = await stampStore.awardStamps(db, "site1", settings, "full",
    { customerId, trigger: "orderItem", eventId: "o2_nepal", count: 1, kindId: "nepal", today: "2026-12-15" });
  assert.equal(win.conquered, 1);
  assert.equal(win.issuedCoupons.length, 1);
  // 同じ注文の再処理では二重に押されず、制覇も増えない
  const retry = await stampStore.awardStamps(db, "site1", settings, "full",
    { customerId, trigger: "orderItem", eventId: "o2_nepal", count: 1, kindId: "nepal", today: "2026-12-15" });
  assert.equal(retry.already, true);
  assert.equal(retry.awarded, 0);
  assert.equal(retry.conquered, 0);
  const state = await stampStore.customerState(db, "site1", settings, customerId, "2026-12-15");
  assert.equal(state.goalMode, "kinds");
  assert.equal(state.kindUnit, "か国");
  assert.equal(state.kindTotal, 2);
  assert.equal(state.kindCompleteCount, 1);
  assert.equal(state.kindRemaining, 1); // 次の周回: モンゴルは2個目済み、ネパール残り
  assert.deepEqual(state.kindMissing.map(k => k.id), ["nepal"]);
  assert.equal(state.coupons.length, 1);
});

test("both: 個数目標と制覇の両方でクーポンが出る。kinds では個数では出ない", async () => {
  const db = fakeDb();
  const base = { ...SETTINGS, stampGoal: 2, stampDailyLimit: 20,
    stampTriggers: { qr: false, orderItem: true } };
  // kinds: 2個（同じ種類）でも個数目標では出ない
  const kindsSettings = { ...base, stampGoalMode: "kinds" };
  const { customer: custA } = await stampStore.ensureCustomer(db, "site1", null, null);
  const r1 = await stampStore.awardStamps(db, "site1", kindsSettings, "full",
    { customerId: custA.id, trigger: "orderItem", eventId: "k1", count: 2, kindId: "mongolia", today: "2026-12-15" });
  assert.equal(r1.issuedCoupons.length, 0);
  // both: 個数2個到達と制覇が同時に来たら両方分
  const db2 = fakeDb();
  const bothSettings = { ...base, stampGoalMode: "both" };
  const codes2 = await stampStore.stampCodes(db2, "site1", "2026-12-15");
  const b = await stampStore.claimStamp(db2, "site1", { ...bothSettings, stampTriggers: { qr: true } }, "full",
    { code: codes2.printCode }, "2026-12-15");
  // QRで1個（日替わりのどちらか）。残りの種類を注文すると制覇＋通算2個で個数も達成
  const stateB = await stampStore.customerState(db2, "site1", bothSettings, b.body.customerId, "2026-12-15");
  const missingId = stateB.kindMissing[0].id;
  const r2 = await stampStore.awardStamps(db2, "site1", bothSettings, "full",
    { customerId: b.body.customerId, trigger: "orderItem", eventId: "b1", count: 1, kindId: missingId, today: "2026-12-15" });
  assert.equal(r2.conquered, 1);
  assert.equal(r2.issuedCoupons.length, 2);
});

test("説明書に提案集と制覇の組み立てが入っている", () => {
  const root = path.join(__dirname, "..", "..");
  const manual = fs.readFileSync(path.join(root, "public/ai-manual.html"), "utf8");
  assert.match(manual, /こんなことも出来ます/);
  assert.match(manual, /餃子パスポート型/);
  assert.match(manual, /その日制覇型/);
  assert.match(manual, /全商品に国のスタンプを付けて/);
  assert.match(manual, /その日に制覇できるようにして/);
  assert.match(manual, /stampKindId/);
  assert.match(manual, /stampGoalMode/);
  assert.match(manual, /あと3か国で制覇/);
  const shopHtml = fs.readFileSync(path.join(root, "public/shop.html"), "utf8");
  assert.match(shopHtml, /スタンプ帳と連携中/);
  const stampHtml = fs.readFileSync(path.join(root, "public/stamp.html"), "utf8");
  assert.match(stampHtml, /で制覇！/);
  const consoleHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.match(consoleHtml, /stampGoalMode/);
  assert.match(consoleHtml, /data-stamp-kind/);
});

test("仮押印: 注文では仮、会計で確定。クーポンは確定で判定、二重確定なし", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, stampGoalMode: "kinds", stampKindUnit: "か国",
    stampDailyLimit: 20, stampTriggers: { qr: true, orderItem: true } };
  const codes = await stampStore.stampCodes(db, "site1", "2026-12-15");
  const first = await stampStore.claimStamp(db, "site1", settings, "full",
    { code: codes.printCode }, "2026-12-15");
  const customerId = first.body.customerId;
  // 注文で2か国分が仮押印されても、確定前は制覇・クーポンにならない
  const store = require("../lib/shop-store");
  const events = store.orderStampEvents(settings, "orderA",
    [{ itemId: "booz", qty: 1 }, { itemId: "momo", qty: 1 }],
    new Map([["booz", { stampTarget: true, stampKindId: "mongolia" }],
             ["momo", { stampTarget: true, stampKindId: "nepal" }]]), 1360, "counter1");
  assert.ok(events.every(e => e.provisional === true && e.orderId === "orderA"));
  for (const ev of events) {
    const r = await stampStore.awardStamps(db, "site1", settings, "full",
      { customerId, today: "2026-12-15", ...ev });
    assert.equal(r.provisional, 1);
    assert.equal(r.conquered, 0);
    assert.equal(r.issuedCoupons.length, 0);
  }
  let state = await stampStore.customerState(db, "site1", settings, customerId, "2026-12-15");
  assert.equal(state.provisionalCount, 2);
  assert.equal(state.kindCompleteCount, 0);
  // 会計完了で確定 → 制覇＋クーポン
  const confirmed = await stampStore.confirmProvisional(db, "site1", settings, "full",
    { customerId, orderIds: ["orderA"], today: "2026-12-15" });
  assert.equal(confirmed.confirmed, 2);
  assert.equal(confirmed.conquered, 1);
  assert.equal(confirmed.issuedCoupons.length, 1);
  // 二重確定はしない
  const again = await stampStore.confirmProvisional(db, "site1", settings, "full",
    { customerId, orderIds: ["orderA"], today: "2026-12-15" });
  assert.equal(again.confirmed, 0);
  assert.equal(again.issuedCoupons.length, 0);
  state = await stampStore.customerState(db, "site1", settings, customerId, "2026-12-15");
  assert.equal(state.provisionalCount, 0);
  assert.equal(state.kindCompleteCount, 1);
  assert.equal(state.coupons.length, 1);
});

test("仮押印: キャンセル・日付変更では確定しない。予約は来店で確定", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, stampDailyLimit: 20, stampTriggers: { qr: true, orderItem: true } };
  const codes = await stampStore.stampCodes(db, "site1", "2026-12-15");
  const first = await stampStore.claimStamp(db, "site1", settings, "full",
    { code: codes.printCode }, "2026-12-15");
  const customerId = first.body.customerId;
  await stampStore.awardStamps(db, "site1", settings, "full",
    { customerId, trigger: "orderItem", eventId: "oX_mongolia", count: 1, kindId: "mongolia",
      provisional: true, orderId: "oX", today: "2026-12-15" });
  // 翌日に会計しても確定しない
  const late = await stampStore.confirmProvisional(db, "site1", settings, "full",
    { customerId, orderIds: ["oX"], today: "2026-12-16" });
  assert.equal(late.confirmed, 0);
  let state = await stampStore.customerState(db, "site1", settings, customerId, "2026-12-16");
  assert.equal(state.provisionalCount, 0);
  assert.equal(state.stamps.find(x => x.kindId === "mongolia").status, "expired");
  // キャンセルで仮押印が消える
  await stampStore.awardStamps(db, "site1", settings, "full",
    { customerId, trigger: "orderItem", eventId: "oY_nepal", count: 1, kindId: "nepal",
      provisional: true, orderId: "oY", today: "2026-12-16" });
  assert.equal(await stampStore.expireProvisional(db, "site1", { orderId: "oY" }), 1);
  const cancelled = await stampStore.confirmProvisional(db, "site1", settings, "full",
    { customerId, orderIds: ["oY"], today: "2026-12-16" });
  assert.equal(cancelled.confirmed, 0);
  // 予約（予約時）は仮押印、来店で確定。予約日までは期限切れにならない
  await stampStore.awardStamps(db, "site1", settings, "full",
    { customerId, trigger: "reservation", eventId: "res1", count: 1,
      provisional: true, reservationId: "res1", expiresDate: "2026-12-20", today: "2026-12-16" });
  state = await stampStore.customerState(db, "site1", settings, customerId, "2026-12-19");
  assert.equal(state.provisionalCount, 1);
  const arrived = await stampStore.confirmProvisional(db, "site1", settings, "full",
    { customerId, reservationId: "res1", today: "2026-12-20" });
  assert.equal(arrived.confirmed, 1);
});

test("説明書に仮押印と確定の説明が入っている", () => {
  const root = path.join(__dirname, "..", "..");
  const manual = fs.readFileSync(path.join(root, "public/ai-manual.html"), "utf8");
  assert.match(manual, /仮押印と確定/);
  assert.match(manual, /会計が済んだ時点で確定/);
  assert.match(manual, /クーポン発行は確定スタンプだけで判定/);
  const stampHtml = fs.readFileSync(path.join(root, "public/stamp.html"), "utf8");
  assert.match(stampHtml, /仮押印/);
  const shopHtml = fs.readFileSync(path.join(root, "public/shop.html"), "utf8");
  assert.match(shopHtml, /お会計が済むと確定します/);
});
