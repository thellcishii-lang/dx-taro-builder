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
    where: (field, _op, value) => ({
      limit: () => collection(path).where(field, _op, value),
      get: async () => {
        const all = await collection(path).get();
        const found = all.docs.filter(d => d.data()[field] === value);
        return { docs: found, size: found.length, empty: !found.length };
      },
    }),
  });
  return {
    doc: docRef,
    collection,
    runTransaction: async (fn) => fn({
      get: async (ref) => snap(ref.path),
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
});
