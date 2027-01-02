const { test } = require("node:test");
const assert = require("node:assert/strict");
const stamp = require("../lib/stamp");
const stampStore = require("../lib/stamp-store");
const shop = require("../lib/shop");
const industries = require("../lib/industries");
const fs = require("node:fs");
const path = require("node:path");

test("オプション料金: スタンプ700円・プッシュ1,800円・クーポン11 3,000円・セット5,000円は4機能全部（税別・サイト毎）", () => {
  assert.equal(stamp.STAMP_OPTIONS.stamp.priceYenExTax, 700);
  assert.equal(stamp.STAMP_OPTIONS.push.priceYenExTax, 1800);
  assert.equal(stamp.STAMP_OPTIONS.coupon.priceYenExTax, 3000);
  assert.equal(stamp.STAMP_OPTIONS.coupon.name, "クーポン11");
  assert.equal(stamp.STAMP_OPTIONS.chat.priceYenExTax, 1500);
  assert.equal(stamp.STAMP_OPTIONS.full.priceYenExTax, 5000);
  assert.equal(stamp.OPTIONS_SUM_YEN_EX_TAX, 7000); // セット内4機能のバラ合計
  // 税込額（Stripe価格はこの額で作る）
  assert.equal(stamp.STAMP_OPTIONS.stamp.priceYenInTax, 770);
  assert.equal(stamp.STAMP_OPTIONS.push.priceYenInTax, 1980);
  assert.equal(stamp.STAMP_OPTIONS.coupon.priceYenInTax, 3300);
  assert.equal(stamp.STAMP_OPTIONS.chat.priceYenInTax, 1650);
  assert.equal(stamp.STAMP_OPTIONS.full.priceYenInTax, 5500);
  assert.deepEqual(stamp.STAMP_OPTIONS.full.features, ["stamp", "coupon", "push", "chat"]);
  // スタンプ・プッシュ・クーポン11・チャット・セット・転送量追加は開始。メニューは準備中
  for (const id of ["stamp", "push", "coupon", "chat", "full", "transfer30", "transfer100"]) {
    assert.equal(stamp.STAMP_OPTIONS[id].comingSoon, false, id);
  }
  for (const id of stamp.OPTION_IDS.filter(x => !["stamp", "push", "coupon", "chat", "full", "transfer30", "transfer100"].includes(x))) {
    assert.equal(stamp.STAMP_OPTIONS[id].comingSoon, true, id);
  }
  // price ID は env 参照（未設定なら申し込めない形＝画面では準備中）
  for (const env of ["STRIPE_PRICE_ID_STAMP", "STRIPE_PRICE_ID_PUSH", "STRIPE_PRICE_ID_COUPON",
    "STRIPE_PRICE_ID_CHAT", "STRIPE_PRICE_ID_FULL", "STRIPE_PRICE_ID_STAMP_FULL"]) {
    delete process.env[env];
  }
  for (const id of stamp.OPTION_IDS.filter(x => !["stamp", "push", "coupon", "chat", "full", "transfer30", "transfer100"].includes(x))) {
    assert.equal(stamp.stampOptionPriceId(id), null, id);
  }
  // 開始した7つはStripe本番価格を作成済みで既定値を持つ（env無しでも申し込める）
  for (const id of ["stamp", "push", "coupon", "chat", "full", "transfer30", "transfer100"]) {
    assert.match(stamp.stampOptionPriceId(id), /^price_/, id);
    assert.equal(stamp.stampTierForPrice(stamp.stampOptionPriceId(id)), id);
  }
  process.env.STRIPE_PRICE_ID_STAMP = "price_test_stamp";
  process.env.STRIPE_PRICE_ID_CHAT = "price_test_chat";
  assert.equal(stamp.stampOptionPriceId("stamp"), "price_test_stamp");
  assert.equal(stamp.stampTierForPrice("price_test_stamp"), "stamp");
  assert.equal(stamp.stampTierForPrice("price_test_chat"), "chat");
  // フルは旧env名（STRIPE_PRICE_ID_STAMP_FULL）でも読める互換。新envが優先。
  process.env.STRIPE_PRICE_ID_STAMP_FULL = "price_test_legacy_full";
  assert.equal(stamp.stampOptionPriceId("full"), "price_test_legacy_full");
  assert.equal(stamp.stampTierForPrice("price_test_legacy_full"), "full");
  process.env.STRIPE_PRICE_ID_FULL = "price_test_full";
  assert.equal(stamp.stampOptionPriceId("full"), "price_test_full");
  for (const env of ["STRIPE_PRICE_ID_STAMP", "STRIPE_PRICE_ID_CHAT",
    "STRIPE_PRICE_ID_FULL", "STRIPE_PRICE_ID_STAMP_FULL"]) delete process.env[env];
});

test("使える機能: 単体契約はその機能だけ効く。セットは全部。運営は全機能相当", () => {
  const owner = { billingStatus: "active" };
  const only = (id) => stamp.entitledFeatures({ options: { [id]: { status: "active" } } }, owner);
  assert.deepEqual(only("stamp"), { stamp: true, push: false, coupon: false, chat: false, menu: false, transfer: false });
  assert.deepEqual(only("push"), { stamp: false, push: true, coupon: false, chat: false, menu: false, transfer: false });
  assert.deepEqual(only("coupon"), { stamp: false, push: false, coupon: true, chat: false, menu: false, transfer: false });
  assert.deepEqual(only("chat"), { stamp: false, push: false, coupon: false, chat: true, menu: false, transfer: false });
  assert.deepEqual(only("full"), { stamp: true, push: true, coupon: true, chat: true, menu: false, transfer: false });
  // 複数バラ契約の組み合わせ
  const combo = stamp.entitledFeatures(
    { options: { stamp: { status: "active" }, chat: { status: "active" } } }, owner);
  assert.deepEqual(combo, { stamp: true, push: false, coupon: false, chat: true, menu: false, transfer: false });
  // 解約・支払い遅れは効かない。未契約は全部不可。
  assert.deepEqual(stamp.entitledFeatures(
    { options: { stamp: { status: "cancelled" }, chat: { status: "past_due" } } }, owner),
    { stamp: false, push: false, coupon: false, chat: false, menu: false, transfer: false });
  assert.deepEqual(stamp.entitledFeatures({}, owner),
    { stamp: false, push: false, coupon: false, chat: false, menu: false, transfer: false });
  // 課金ゲート対象外（運営者自身）は全機能相当＋メニューページも使える（ドッグフード）
  assert.deepEqual(stamp.entitledFeatures({}, {}),
    { stamp: true, push: true, coupon: true, chat: true, menu: true, transfer: true });
  assert.deepEqual(stamp.entitledFeatures({}, null),
    { stamp: false, push: false, coupon: false, chat: false, menu: false, transfer: false });
});

test("旧形式の移行読み: 旧stamp=stamp+push、旧full=full。新形式が優先", () => {
  const owner = { billingStatus: "active" };
  assert.deepEqual(
    stamp.entitledFeatures({ stampPlan: "stamp", stampPlanStatus: "active" }, owner),
    { stamp: true, push: true, coupon: false, chat: false, menu: false, transfer: false });
  assert.deepEqual(
    stamp.entitledFeatures({ stampPlan: "full", stampPlanStatus: "active" }, owner),
    { stamp: true, push: true, coupon: true, chat: true, menu: false, transfer: false });
  assert.deepEqual(
    stamp.entitledFeatures({ stampPlan: "full", stampPlanStatus: "cancelled" }, owner),
    { stamp: false, push: false, coupon: false, chat: false, menu: false, transfer: false });
  // 移行後に新形式で stamp を解約したら、旧形式の stamp は復活しない（pushは残る）
  assert.deepEqual(stamp.entitledFeatures({
    stampPlan: "stamp", stampPlanStatus: "active",
    options: { stamp: { status: "cancelled" } },
  }, owner), { stamp: false, push: true, coupon: false, chat: false, menu: false, transfer: false });
  // 不正な保存値は落とす
  assert.deepEqual(stamp.resolveOptions({ options: { bogus: { status: "active" }, stamp: { status: "x" } } }), {});
});

test("設定の検証: 集める数・特典・デザイン見本。種類はひとつ", () => {
  const v = stamp.validateStampSettingsPatch({
    stampEnabled: true, stampGoal: 12, stampRewardText: "好きな餃子1皿無料",
    stampDesign: { style: "cafe", color: "#C0392B", text: "餃", title: "餃子パスポート" },
  });
  assert.equal(v.ok, true);
  assert.equal(v.value.stampDesign.color, "#c0392b");
  assert.equal(v.value.stampDesign.style, "cafe");
  assert.deepEqual(v.value.stampDesign.kinds, []);
  assert.equal(stamp.validateStampSettingsPatch({ stampGoal: 1 }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampGoal: 61 }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampDesign: { color: "red" } }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampDesign: { text: "1234567" } }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampDesign: { style: "bogus" } }).ok, false);
  // 種類複数は受け付けない（種類はひとつ）
  const kinds = stamp.validateStampSettingsPatch(
    { stampDesign: { kinds: [{ id: "nepal", label: "ネパール モモ" }] } });
  assert.equal(kinds.ok, false);
  assert.match(kinds.errors.join(" "), /種類はひとつ/);
  // デザインは部分更新で今の値を残す。旧 kinds 保存分は無視される（データは消さない）
  const merged = stamp.validateStampDesign({ color: "#123456" },
    { style: "night", color: "#c0392b", text: "餃", title: "餃子パスポート",
      kinds: [{ id: "a", label: "A" }] });
  assert.equal(merged.ok, true);
  assert.equal(merged.value.text, "餃");
  assert.equal(merged.value.style, "night");
  assert.deepEqual(merged.value.kinds, []);
  assert.equal(stamp.STAMP_CARD_STYLES.length, 8);
});

test("設定検証（shop.validateSettings）にスタンプ分が入る", () => {
  const v = shop.validateSettings({ stampEnabled: true, stampGoal: 10 });
  assert.equal(v.ok, true);
  assert.equal(v.value.stampEnabled, true);
  assert.equal(shop.validateSettings({ stampGoal: 0 }).ok, false);
  // 契約集合は設定変更では書けない（サーバーだけ）
  const v2 = shop.validateSettings({ stampPlan: "full", stampPlanStatus: "active" });
  assert.equal(v2.ok, false);
  assert.equal(shop.validateSettings({ options: { full: { status: "active" } } }).ok, false);
  // チャットのオン/オフは設定で送れる（契約ゲートはHTTP層）
  assert.equal(shop.validateSettings({ chatEnabled: true }).value.chatEnabled, true);
  assert.equal(shop.validateSettings({ chatEnabled: "yes" }).ok, false);
});

test("種類はひとつ: 日替わり・種類指定は無い。見本は8種", () => {
  assert.equal(stamp.kindForDate({ kinds: [{ id: "a", label: "A" }] }, "2026-12-15"), null);
  assert.equal(stamp.kindForTrigger({}, {}, "visit", "2026-12-15"), null);
  assert.deepEqual(stamp.STAMP_CARD_STYLE_IDS,
    ["classic", "cafe", "night", "fresh", "minimal", "pop", "indigo", "photo"]);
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
    where: (field, op, value) => queryOf(path, [[field, op, value]], null, null),
    count: () => ({ get: async () => { const prefix = `${path}/`; const n = [...docs.keys()].filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes("/")).length; return { data: () => ({ count: n }) }; } }),
    orderBy: (field, dir) => queryOf(path, [], [field, dir], null),
  });
  // where / orderBy / limit / aggregate（sum）の最小再現。orderBy は
  // その項目が無いドキュメントを除く（Firestoreと同じ）。
  function queryOf(path, filters, order, lim) {
    const val = (d, f) => {
      const v = d.data()[f];
      return v && v.toDate ? v.toDate().getTime() : v;
    };
    const run = async () => {
      const all = await collection(path).get();
      let found = all.docs.filter(d => filters.every(([f, o, v]) =>
        o === "<=" ? val(d, f) <= v : o === "<" ? val(d, f) < v : o === ">" ? val(d, f) > v
          : o === "in" ? v.includes(val(d, f)) : val(d, f) === v));
      if (order) {
        found = found.filter(d => d.data()[order[0]] !== undefined)
          .sort((a, b) => (val(a, order[0]) < val(b, order[0]) ? -1 : 1) * (order[1] === "desc" ? -1 : 1));
      }
      if (lim != null) found = found.slice(0, lim);
      return found;
    };
    return {
      where: (f, o, v) => queryOf(path, [...filters, [f, o, v]], order, lim),
      orderBy: (f, dir) => queryOf(path, filters, [f, dir], lim),
      limit: (n) => queryOf(path, filters, order, n),
      count: () => ({ get: async () => { const found = await run(); return { data: () => ({ count: found.length }) }; } }),
      aggregate: (spec) => ({
        get: async () => {
          const found = await run();
          const out = {};
          for (const [k, agg] of Object.entries(spec)) {
            // AggregateField.sum(field) は内部に field を持つ。無ければ unreadForShop とみなす
            const f = agg && (agg.field || agg._field) || "unreadForShop";
            out[k] = found.reduce((a, d) => a + (Number(d.data()[f]) || 0), 0);
          }
          return { data: () => out };
        },
      }),
      get: async () => {
        const found = await run();
        return { docs: found, size: found.length, empty: !found.length };
      },
    };
  }
  return {
    doc: docRef,
    collection,
    collectionGroup: (name) => ({
      where: (field, op, value) => {
        const query = (filters) => ({
          limit: () => query(filters),
          where: (f2, o2, v2) => query([...filters, [f2, o2, v2]]),
          get: async () => {
            const found = [...docs.keys()]
              .filter(k => k.split("/").slice(-2)[0] === name)
              .map(k => ({ id: k.split("/").pop(),
                ref: { ...docRef(k), parent: { parent: { id: k.split("/")[1] } } },
                data: () => docs.get(k) }))
              .filter(d => filters.every(([f, o, v]) =>
                o === "<=" ? d.data()[f] <= v : d.data()[f] === v));
            return { docs: found, size: found.length, empty: !found.length };
          },
        });
        return query([[field, op, value]]);
      },
    }),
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

test("スタンプを押す: 1日1個、目標でクーポン発行（セット）", async () => {
  const db = fakeDb();
  const codes = await stampStore.stampCodes(db, "site1", "2026-12-15");
  const first = await stampStore.claimStamp(db, "site1", SETTINGS, "full",
    { code: codes.printCode }, "2026-12-15");
  assert.equal(first.status, 200);
  assert.equal(first.body.already, false);
  assert.ok(first.body.customerId && first.body.token);
  assert.equal(first.body.state.total, 1);
  assert.equal(first.body.kind, null);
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

test("スタンプのみ契約ではクーポンは発行されない（達成表示だけ）。偽コードは止まる", async () => {
  const db = fakeDb();
  const codes = await stampStore.stampCodes(db, "site1", "2026-12-15");
  const bad = await stampStore.claimStamp(db, "site1", SETTINGS, { stamp: true },
    { code: "forged-code-value-1234" }, "2026-12-15");
  assert.equal(bad.status, 403);
  const first = await stampStore.claimStamp(db, "site1", SETTINGS, { stamp: true },
    { code: codes.printCode }, "2026-12-15");
  const second = await stampStore.claimStamp(db, "site1", SETTINGS, { stamp: true },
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

test("画面と説明書にスタンプ・通知・クーポン・チャットが入っている", () => {
  const root = path.join(__dirname, "..", "..");
  const consoleHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.match(consoleHtml, /shopStampSection/);
  // 価格はサーバーの priceLabel から価格カードに出る形。静的文言の重複は置かない
  assert.match(consoleHtml, /option-cards/);
  assert.match(consoleHtml, /tile-nav/);
  const stampJs = fs.readFileSync(path.join(root, "functions/lib/stamp.js"), "utf8");
  assert.match(stampJs, /月額 700円（税別）/);
  assert.match(stampJs, /月額 1,800円（税別）/);
  assert.match(stampJs, /月額 3,000円（税別）/);
  assert.match(stampJs, /月額 1,500円（税別・料金は見直し中）/);
  assert.match(stampJs, /セット（スタンプ＋クーポン＋プッシュ通知＋チャット）/);
  assert.match(stampJs, /月額 5,000円（税別）/);
  assert.doesNotMatch(consoleHtml, /チャットとセットは準備中/);
  assert.doesNotMatch(consoleHtml, /バラ合計5,300円/);
  assert.match(consoleHtml, /customerDesignSaveBtn/);
  assert.match(consoleHtml, /data-stamp-option-cancel/);
  assert.match(consoleHtml, /chatToggle/);
  const stampHtml = fs.readFileSync(path.join(root, "public/stamp.html"), "utf8");
  assert.match(stampHtml, /ホーム画面に登録してください/);
  assert.match(stampHtml, /stamp-sw\.js/);
  const manual = fs.readFileSync(path.join(root, "public/ai-manual.html"), "utf8");
  assert.match(manual, /スタンプ・通知・クーポン・チャット（サイト毎の別料金オプション）/);
  assert.match(manual, /プッシュ通知 月額1,800円（申し込めます）/);
  assert.match(manual, /shop\/chat/);
  assert.match(manual, /shop\/push/);
  assert.match(manual, /stampTriggers/);
  assert.match(manual, /押されるきっかけは3つです/);
  assert.match(manual, /デザイン見本から選んで相談して決める/);
  assert.match(manual, /下にスクロールすると会員QR/);
  assert.match(consoleHtml, /stampTrigOrderItem/);
});

test("押印トリガー設定: きっかけ3つと限度。旧形式は来店に読み替え、部分更新で他を残す", () => {
  const v = stamp.validateStampSettingsPatch({
    stampDailyLimit: 3,
    stampTriggers: { visit: true, orderItem: true,
      amount: true, amountMode: "threshold", amountYen: 3000, amountCount: 2, amountSource: "checkout",
      limits: { visit: 1, orderItem: 3, amount: 2 } },
  });
  assert.equal(v.ok, true);
  assert.equal(v.value.stampTriggers.visit, true);
  assert.equal(v.value.stampTriggers.orderItem, true);
  assert.equal(v.value.stampTriggers.amountCount, 2);
  assert.deepEqual(v.value.stampTriggers.limits, { visit: 1, orderItem: 3, amount: 2 });
  // 部分更新: 今の組み合わせを残して1つだけ変える
  const v2 = stamp.validateStampSettingsPatch(
    { stampTriggers: { limits: { visit: 2 } } }, { stampTriggers: v.value.stampTriggers });
  assert.equal(v2.ok, true);
  assert.equal(v2.value.stampTriggers.limits.visit, 2);
  assert.equal(v2.value.stampTriggers.limits.orderItem, 3);
  assert.equal(v2.value.stampTriggers.amount, true);
  // 旧形式（qr/reservation/checkout）は来店に読み替える。既存店が止まらない
  const legacy = stamp.resolveStampTriggers({ qr: false, reservation: true });
  assert.equal(legacy.visit, true);
  const legacyOff = stamp.resolveStampTriggers({ qr: false, order: false, reservation: false, checkout: false });
  assert.equal(legacyOff.visit, false);
  const legacyPatch = stamp.validateStampSettingsPatch({ stampTriggers: { qr: false, checkout: true } });
  assert.equal(legacyPatch.ok, true);
  assert.equal(legacyPatch.value.stampTriggers.visit, true);
  assert.equal(stamp.validateStampSettingsPatch({ stampDailyLimit: 0 }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampTriggers: { amountYen: 0 } }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampTriggers: { limits: { visit: 0 } } }).ok, false);
  assert.equal(stamp.validateStampSettingsPatch({ stampTriggers: { limits: { bogus: 1 } } }).ok, false);
  // 旧設定（トリガー無し）は来店だけ・1日1個。限度は旧1日上限を引き継ぐ
  const resolved = stamp.resolveStampSettings({});
  assert.equal(resolved.stampDailyLimit, 1);
  assert.equal(resolved.stampTriggers.visit, true);
  assert.equal(resolved.stampTriggers.orderItem, false);
  assert.deepEqual(resolved.stampTriggers.limits, { visit: 1, orderItem: 1, amount: 1 });
  const resolved3 = stamp.resolveStampSettings({ stampDailyLimit: 3, stampTriggers: { qr: true } });
  assert.deepEqual(resolved3.stampTriggers.limits, { visit: 3, orderItem: 3, amount: 3 });
});

test("金額条件と案内文: きっかけ3つ・限度つき", () => {
  assert.equal(stamp.amountStampCount({ amount: true, amountYen: 3000, amountCount: 2 }, 2999), 0);
  assert.equal(stamp.amountStampCount({ amount: true, amountYen: 3000, amountCount: 2 }, 3000), 2);
  assert.equal(stamp.amountStampCount({ amount: true, amountMode: "per", amountYen: 500 }, 1600), 3);
  assert.equal(stamp.amountStampCount({ amount: false, amountYen: 500 }, 5000), 0);
  const guide = stamp.stampTriggerGuide(
    { ...SETTINGS, stampDailyLimit: 3,
      stampTriggers: { visit: true, orderItem: true, amount: true, amountYen: 3000,
        amountCount: 2, amountSource: "checkout", limits: { visit: 1, orderItem: 3, amount: 2 } } },
    ["モンゴル ボーズ"]);
  assert.ok(guide.some(g => g.includes("お会計の時に、この画面のQRコードをお店に見せる（1日1回まで）")));
  assert.ok(guide.some(g => g.includes("モンゴル ボーズ") && g.includes("1日3個まで")));
  assert.ok(guide.some(g => g.includes("お会計が3,000円以上で2個（1日2個まで）")));
  assert.ok(guide.some(g => g.includes("1日に押せるのは全部で3個まで")));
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

test("来店のきっかけがオフの店では店頭QRで押せない", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, stampTriggers: { visit: false, orderItem: true } };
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

test("対象商品の注文イベントは1つにまとまる（種類分けは無い）", () => {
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
  assert.equal(events.length, 1);
  assert.equal(events[0].trigger, "orderItem");
  assert.equal(events[0].count, 3);
  assert.equal(events[0].eventId, "order9");
  assert.equal(events[0].kindId, undefined);
  // 注文しただけでは押されない（注文トリガーは無い）
  const none = store.orderStampEvents(
    { stampTriggers: { visit: true } }, "order10",
    [{ itemId: "booz", qty: 1 }], itemsById, 3000);
  assert.equal(none.length, 0);
});

test("目標は個数だけ: 旧 kinds/both 保存分も個数目標で読む", () => {
  // 旧形式の保存値は受け付けて個数に寄せる（既存データが壊れない）
  const v = stamp.validateStampSettingsPatch({ stampGoalMode: "kinds", stampKindUnit: "か国" });
  assert.equal(v.ok, true);
  assert.equal(v.value.stampGoalMode, "count");
  assert.equal(stamp.validateStampSettingsPatch({ stampGoalMode: "all" }).ok, false);
  assert.equal(stamp.resolveStampSettings({ stampGoalMode: "both" }).stampGoalMode, "count");
  assert.equal(stamp.resolveStampSettings({}).stampGoalMode, "count");
  assert.equal(stamp.validateStampSettingsPatch({ stampDailyLimit: 20 }).ok, true);
  assert.equal(stamp.validateStampSettingsPatch({ stampDailyLimit: 1000 }).ok, false);
  // 旧 kinds 保存分はデザインから外れる
  const resolved = stamp.resolveStampSettings(SETTINGS);
  assert.deepEqual(resolved.stampDesign.kinds, []);
  assert.equal(resolved.stampDesign.style, "classic");
});

test("種類はひとつ: 旧制覇設定の店でも個数目標でクーポン発行・二重押印なし", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, stampGoalMode: "kinds", stampKindUnit: "か国",
    stampDailyLimit: 20, stampTriggers: { visit: true, orderItem: true,
      limits: { visit: 1, orderItem: 20, amount: 1 } } };
  const { customer } = await stampStore.ensureCustomer(db, "site1", null, null);
  const customerId = customer.id;
  const dup = await stampStore.awardStamps(db, "site1", settings, "full",
    { customerId, trigger: "orderItem", eventId: "o1", count: 2, kindId: "mongolia", today: "2026-12-15" });
  assert.equal(dup.awarded, 2);
  assert.equal(dup.conquered, 0);
  assert.equal(dup.kind, null);
  // 個数目標（2個）に届いたのでクーポン1枚
  assert.equal(dup.issuedCoupons.length, 1);
  const retry = await stampStore.awardStamps(db, "site1", settings, "full",
    { customerId, trigger: "orderItem", eventId: "o1", count: 2, today: "2026-12-15" });
  assert.equal(retry.already, true);
  assert.equal(retry.awarded, 0);
  const state = await stampStore.customerState(db, "site1", settings, customerId, "2026-12-15");
  assert.equal(state.goalMode, "count");
  assert.equal(state.total, 2);
  assert.equal(state.coupons.length, 1);
});

test("店がお客さんQRを読み取って押す: 限度・オフ・存在しない会員", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, stampGoal: 10, stampDailyLimit: 3,
    stampTriggers: { visit: true, limits: { visit: 1, orderItem: 1, amount: 1 } } };
  const { customer } = await stampStore.ensureCustomer(db, "site1", null, null);
  const first = await stampStore.awardVisitByShop(db, "site1", settings, { stamp: true },
    { customerId: customer.id }, "2026-12-15");
  assert.equal(first.status, 200);
  assert.equal(first.body.awarded, 1);
  assert.match(first.body.message, /スタンプを押しました。いま 1 \/ 10 個です。/);
  // 1日1回まで: 同じ日にもう一度読んでも増えない
  const again = await stampStore.awardVisitByShop(db, "site1", settings, { stamp: true },
    { customerId: customer.id }, "2026-12-15");
  assert.equal(again.body.awarded, 0);
  assert.equal(again.body.already, true);
  // 限度を2にすると同じ日に2個目まで押せる
  const settings2 = { ...settings, stampTriggers: { visit: true,
    limits: { visit: 2, orderItem: 1, amount: 1 } } };
  const second = await stampStore.awardVisitByShop(db, "site1", settings2, { stamp: true },
    { customerId: customer.id }, "2026-12-15");
  assert.equal(second.body.awarded, 1);
  assert.equal(second.body.total, 2);
  // 来店のきっかけがオフなら押せない
  const off = await stampStore.awardVisitByShop(db, "site1",
    { ...settings, stampTriggers: { visit: false } }, { stamp: true },
    { customerId: customer.id }, "2026-12-15");
  assert.equal(off.status, 409);
  // 存在しない会員コード
  const missing = await stampStore.awardVisitByShop(db, "site1", settings, { stamp: true },
    { customerId: "c_0000000000000000" }, "2026-12-15");
  assert.equal(missing.status, 404);
  // スタンプ未契約
  const noPlan = await stampStore.awardVisitByShop(db, "site1", settings, { stamp: false },
    { customerId: customer.id }, "2026-12-15");
  assert.equal(noPlan.status, 403);
});

test("説明書と画面に新しい形が入っている（種類複数・制覇は無い）", () => {
  const root = path.join(__dirname, "..", "..");
  const manual = fs.readFileSync(path.join(root, "public/ai-manual.html"), "utf8");
  assert.match(manual, /押されるきっかけは3つです/);
  assert.match(manual, /stampDesign\.style/);
  assert.match(manual, /種類はひとつです/);
  assert.match(manual, /limits/);
  const shopHtml = fs.readFileSync(path.join(root, "public/shop.html"), "utf8");
  assert.match(shopHtml, /スタンプを押す/);
  assert.match(shopHtml, /stamp\/award-visit/);
  assert.doesNotMatch(shopHtml, /制覇/);
  const stampHtml = fs.readFileSync(path.join(root, "public/stamp.html"), "utf8");
  assert.match(stampHtml, /お会計の時に、このQRをお店に見せてください/);
  assert.match(stampHtml, /memberQr/);
  assert.doesNotMatch(stampHtml, /制覇/);
  const consoleHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.match(consoleHtml, /stampStyleTiles/);
  assert.match(consoleHtml, /今の設定（確認用）/);
  assert.doesNotMatch(consoleHtml, /stampGoalMode/);
});

test("仮押印: 対象商品では仮、会計で確定。クーポンは確定で判定、二重確定なし", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, stampGoal: 3,
    stampDailyLimit: 20, stampTriggers: { visit: true, orderItem: true,
      limits: { visit: 1, orderItem: 20, amount: 1 } } };
  const codes = await stampStore.stampCodes(db, "site1", "2026-12-15");
  const first = await stampStore.claimStamp(db, "site1", settings, "full",
    { code: codes.printCode }, "2026-12-15");
  const customerId = first.body.customerId;
  // 対象商品2個分が仮押印されても、確定前は目標・クーポンにならない
  const store = require("../lib/shop-store");
  const events = store.orderStampEvents(settings, "orderA",
    [{ itemId: "booz", qty: 1 }, { itemId: "momo", qty: 1 }],
    new Map([["booz", { stampTarget: true }], ["momo", { stampTarget: true }]]),
    1360, "counter1");
  assert.equal(events.length, 1);
  assert.ok(events.every(e => e.provisional === true && e.orderId === "orderA"));
  for (const ev of events) {
    const r = await stampStore.awardStamps(db, "site1", settings, "full",
      { customerId, today: "2026-12-15", ...ev });
    assert.equal(r.provisional, 2);
    assert.equal(r.conquered, 0);
    assert.equal(r.issuedCoupons.length, 0);
  }
  let state = await stampStore.customerState(db, "site1", settings, customerId, "2026-12-15");
  assert.equal(state.provisionalCount, 2);
  assert.equal(state.total, 1);
  // 会計完了で確定 → 通算3個で目標達成＋クーポン
  const confirmed = await stampStore.confirmProvisional(db, "site1", settings, "full",
    { customerId, orderIds: ["orderA"], today: "2026-12-15" });
  assert.equal(confirmed.confirmed, 2);
  assert.equal(confirmed.issuedCoupons.length, 1);
  // 二重確定はしない
  const again = await stampStore.confirmProvisional(db, "site1", settings, "full",
    { customerId, orderIds: ["orderA"], today: "2026-12-15" });
  assert.equal(again.confirmed, 0);
  assert.equal(again.issuedCoupons.length, 0);
  state = await stampStore.customerState(db, "site1", settings, customerId, "2026-12-15");
  assert.equal(state.provisionalCount, 0);
  assert.equal(state.total, 3);
  assert.equal(state.coupons.length, 1);
});

test("仮押印: キャンセル・日付変更では確定しない。旧予約の仮押印は来店で確定", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, stampDailyLimit: 20,
    stampTriggers: { visit: true, orderItem: true,
      limits: { visit: 20, orderItem: 20, amount: 1 } } };
  const codes = await stampStore.stampCodes(db, "site1", "2026-12-15");
  const first = await stampStore.claimStamp(db, "site1", settings, "full",
    { code: codes.printCode }, "2026-12-15");
  const customerId = first.body.customerId;
  await stampStore.awardStamps(db, "site1", settings, "full",
    { customerId, trigger: "orderItem", eventId: "oX", count: 1,
      provisional: true, orderId: "oX", today: "2026-12-15" });
  // 翌日に会計しても確定しない
  const late = await stampStore.confirmProvisional(db, "site1", settings, "full",
    { customerId, orderIds: ["oX"], today: "2026-12-16" });
  assert.equal(late.confirmed, 0);
  let state = await stampStore.customerState(db, "site1", settings, customerId, "2026-12-16");
  assert.equal(state.provisionalCount, 0);
  assert.equal(state.stamps.find(x => x.trigger === "orderItem").status, "expired");
  // キャンセルで仮押印が消える
  await stampStore.awardStamps(db, "site1", settings, "full",
    { customerId, trigger: "orderItem", eventId: "oY", count: 1,
      provisional: true, orderId: "oY", today: "2026-12-16" });
  assert.equal(await stampStore.expireProvisional(db, "site1", { orderId: "oY" }), 1);
  const cancelled = await stampStore.confirmProvisional(db, "site1", settings, "full",
    { customerId, orderIds: ["oY"], today: "2026-12-16" });
  assert.equal(cancelled.confirmed, 0);
  // 旧形式の予約仮押印は、来店で確定する（既存分を壊さない）。予約日までは期限切れにならない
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

test("契約反映はオプション単位: 他のオプションを上書きしない。旧形式は移行される", async () => {
  const db = fakeDb();
  await stampStore.activateOption(db, "site1", "stamp", "sub_stamp");
  await stampStore.activateOption(db, "site1", "chat", "sub_chat");
  let settings = db._docs.get("sites/site1/shopSettings/current");
  assert.equal(settings.options.stamp.status, "active");
  assert.equal(settings.options.chat.status, "active");
  assert.equal(settings.options.stamp.subscriptionId, "sub_stamp");
  // スタンプだけ解約してもチャットは残る
  await stampStore.syncOptionStatus(db, "site1", "stamp", "cancelled");
  settings = db._docs.get("sites/site1/shopSettings/current");
  assert.equal(settings.options.stamp.status, "cancelled");
  assert.equal(settings.options.chat.status, "active");
  assert.deepEqual(stamp.entitledFeatures(settings, { billingStatus: "active" }),
    { stamp: false, push: false, coupon: false, chat: true, menu: false, transfer: false });
  // 旧形式（stamp=stamp+push）で契約中のサイトにチャットを足すと、旧権利も新形式へ移る
  const db2 = fakeDb();
  await db2.doc("sites/site2/shopSettings/current").set(
    { stampPlan: "stamp", stampPlanStatus: "active", stampSubscriptionId: "sub_old" });
  await stampStore.activateOption(db2, "site2", "chat", "sub_chat2");
  const migrated = db2._docs.get("sites/site2/shopSettings/current");
  assert.equal(migrated.stampPlan, null);
  assert.equal(migrated.options.stamp.status, "active");
  assert.equal(migrated.options.push.status, "active");
  assert.equal(migrated.options.chat.status, "active");
  // 不正なオプションIDは何も書かない
  assert.equal(await stampStore.activateOption(db, "site1", "bogus", "sub_x"), null);
});

test("クーポン単体契約でも達成クーポンが発行・消し込みできる（スタンプと組み合わせ）", async () => {
  const db = fakeDb();
  const codes = await stampStore.stampCodes(db, "site1", "2026-12-15");
  const features = { stamp: true, coupon: true }; // スタンプ＋クーポンのバラ契約
  const first = await stampStore.claimStamp(db, "site1", SETTINGS, features,
    { code: codes.printCode }, "2026-12-15");
  const second = await stampStore.claimStamp(db, "site1", SETTINGS, features,
    { code: codes.printCode, customerId: first.body.customerId, token: first.body.token }, "2026-12-16");
  assert.ok(second.body.issuedCoupon);
  const redeemed = await stampStore.redeemCoupon(db, "site1", second.body.issuedCoupon.code, "2026-12-16");
  assert.equal(redeemed.status, 200);
});

test("チャット: 送信・一覧・未読・既読・返信（お客さんと店で未読を分ける）", async () => {
  const db = fakeDb();
  assert.equal(stamp.validateChatMessage({ text: "こんにちは" }).ok, true);
  assert.equal(stamp.validateChatMessage({ text: "  " }).ok, false);
  assert.equal(stamp.validateChatMessage({ text: "あ".repeat(1001) }).ok, false);
  const { customer } = await stampStore.ensureCustomer(db, "site1", null, null);
  await stampStore.sendChatMessage(db, "site1", customer.id, "customer", "明日の夜、空いてますか？");
  await stampStore.sendChatMessage(db, "site1", customer.id, "customer", "2人です");
  let { threads, unreadCount } = await stampStore.listChatThreads(db, "site1");
  assert.equal(threads.length, 1);
  assert.equal(unreadCount, 2);
  assert.equal(threads[0].unreadForShop, 2);
  assert.equal(threads[0].lastMessageText, "2人です");
  // 店が開くと既読になる
  const messages = await stampStore.listChatMessages(db, "site1", customer.id);
  assert.deepEqual(messages.map(m => m.from), ["customer", "customer"]);
  await stampStore.markChatRead(db, "site1", customer.id, "shop");
  ({ threads, unreadCount } = await stampStore.listChatThreads(db, "site1"));
  assert.equal(unreadCount, 0);
  // 店の返信でお客さん側の未読が増える。お客さんが読むと消える。
  await stampStore.sendChatMessage(db, "site1", customer.id, "shop", "空いてます。何時頃ですか？");
  ({ threads } = await stampStore.listChatThreads(db, "site1"));
  assert.equal(threads[0].unreadForCustomer, 1);
  assert.equal(threads[0].unreadForShop, 0);
  await stampStore.markChatRead(db, "site1", customer.id, "customer");
  ({ threads } = await stampStore.listChatThreads(db, "site1"));
  assert.equal(threads[0].unreadForCustomer, 0);
  const all = await stampStore.listChatMessages(db, "site1", customer.id);
  assert.deepEqual(all.map(m => m.from), ["customer", "customer", "shop"]);
});

test("チャット返信のプッシュはそのお客さんの購読だけへ送る", async () => {
  const db = fakeDb();
  await stampStore.saveSubscription(db, "site1", "c_aaaaaaaaaaaa",
    { endpoint: "https://push.example/a", keys: { p256dh: "k1", auth: "a1" } });
  await stampStore.saveSubscription(db, "site1", "c_bbbbbbbbbbbb",
    { endpoint: "https://push.example/b", keys: { p256dh: "k2", auth: "a2" } });
  const sentTo = [];
  const sender = async (sub) => { sentTo.push(sub.endpoint); return { ok: true }; };
  const result = await stampStore.sendPushToCustomer(db, "site1", "c_aaaaaaaaaaaa",
    { title: "お店からメッセージ", body: "空いてます" }, sender);
  assert.equal(result.targetCount, 1);
  assert.equal(result.successCount, 1);
  assert.deepEqual(sentTo, ["https://push.example/a"]);
});

test("画面にチャットと単体契約の入口が入っている", () => {
  const root = path.join(__dirname, "..", "..");
  const stampHtml = fs.readFileSync(path.join(root, "public/stamp.html"), "utf8");
  assert.match(stampHtml, /お店とチャット/);
  assert.match(stampHtml, /stamp\/chat\/send/);
  assert.match(stampHtml, /stamp\/customer/); // 通知だけ・チャットだけでも控えを持てる
  const shopHtml = fs.readFileSync(path.join(root, "public/shop.html"), "utf8");
  assert.match(shopHtml, /chatCard/);
  assert.match(shopHtml, /chat\/threads/);
  const rules = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");
  assert.match(rules, /chatThreads/);
});

test("クーポン11: ルール検証（11種類＋予約配信＋ガチャ）と特別達成の既定・停止", () => {
  assert.equal(Object.keys(stamp.COUPON_KINDS).length, 14);
  const v = stamp.validateCouponRules([
    { id: "w1", kind: "welcome", text: "初回ドリンク無料", validDays: 30 },
    { kind: "stepup", every: 5 },
    { kind: "streak", days: 3 },
    { kind: "reservation", timing: "arrived" },
    { kind: "rainy" },
  ]);
  assert.equal(v.ok, true);
  assert.equal(v.value[1].id, "stepup2");
  assert.equal(stamp.validateCouponRules([{ kind: "bogus" }]).ok, false);
  assert.equal(stamp.validateCouponRules([{ kind: "stepup", every: 0 }]).ok, false);
  assert.equal(stamp.validateCouponRules([{ kind: "reservation", timing: "later" }]).ok, false);
  assert.equal(shop.validateSettings({ couponRules: [{ kind: "welcome" }] }).ok, true);
  assert.equal(shop.validateSettings({ weatherLat: 35.68, weatherLng: 139.77, weatherPlaceLabel: "東京都千代田区" }).ok, true);
  assert.equal(shop.validateSettings({ weatherLat: 999 }).ok, false);
  // 特別達成はルール未設定でも従来どおり。明示オフで止まる。
  const def = stamp.achievementCouponRule(SETTINGS);
  assert.equal(def.text, SETTINGS.stampRewardText);
  assert.equal(stamp.achievementCouponRule(
    { ...SETTINGS, couponRules: [{ kind: "achievement", enabled: false }] }), null);
  // 連続日数・ステップアップ到達点・休眠・雨判定の純粋関数
  assert.deepEqual(stamp.nextStreak({ lastDate: "2026-12-14", days: 2 }, "2026-12-15", "2026-12-14"),
    { lastDate: "2026-12-15", days: 3, advanced: true });
  assert.equal(stamp.nextStreak({ lastDate: "2026-12-15", days: 3 }, "2026-12-15", "2026-12-14").advanced, false);
  assert.equal(stamp.nextStreak({ lastDate: "2026-12-10", days: 5 }, "2026-12-15", "2026-12-14").days, 1);
  assert.deepEqual(stamp.stepupMilestones(4, 11, 5), [5, 10]);
  assert.equal(stamp.isDormant("2026-11-01", "2026-12-15", 30), true);
  assert.equal(stamp.isDormant("2026-12-10", "2026-12-15", 30), false);
  assert.equal(stamp.isRainyWeatherCode(61), true);
  assert.equal(stamp.isRainyWeatherCode(0), false);
  assert.deepEqual(stamp.parseOpenMeteoRainy({ current: { weather_code: 63 } }),
    { rainy: true, weatherCode: 63 });
  assert.equal(stamp.parseOpenMeteoRainy({}), null);
});

test("クーポン11: ウェルカム・ステップアップ・連続・毎日ログイン・誕生日", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, stampGoal: 12, stampDailyLimit: 20,
    couponRules: [
      { id: "w1", kind: "welcome", text: "初回ドリンク無料" },
      { id: "s5", kind: "stepup", every: 2, text: "2個ごとの特典" },
      { id: "st2", kind: "streak", days: 2, text: "2日連続の特典" },
      { id: "dl2", kind: "dailyLogin", days: 2, text: "2日連続ログインの特典" },
      { id: "bd", kind: "birthday", text: "誕生日特典" },
    ] };
  const features = { stamp: true, coupon: true };
  const codes = await stampStore.stampCodes(db, "site1", "2026-12-15");
  const first = await stampStore.claimStamp(db, "site1", settings, features,
    { code: codes.printCode }, "2026-12-15");
  assert.equal(first.body.issuedCoupons.length, 1);
  assert.equal(first.body.issuedCoupons[0].kind, "welcome");
  const customerId = first.body.customerId;
  // 2個目でステップアップ（every 2）、翌日来店で連続2日
  const second = await stampStore.claimStamp(db, "site1", settings, features,
    { code: codes.printCode, customerId, token: first.body.token }, "2026-12-16");
  const kinds2 = second.body.issuedCoupons.map(c => c.kind).sort();
  assert.deepEqual(kinds2, ["stepup", "streak"]);
  // 毎日ログイン: 12/15に開いて1日目、12/16に開いて2日目で発行（同日再オープンは二重なし）
  const noRain = async () => null;
  await stampStore.touchCustomerActivity(db, "site1", settings, features, customerId, "2026-12-15", noRain);
  const login2 = await stampStore.touchCustomerActivity(db, "site1", settings, features, customerId, "2026-12-16", noRain);
  assert.deepEqual(login2.issuedCoupons.map(c => c.kind), ["dailyLogin"]);
  const loginAgain = await stampStore.touchCustomerActivity(db, "site1", settings, features, customerId, "2026-12-16", noRain);
  assert.equal(loginAgain.issuedCoupons.length, 0);
  // 誕生日: 誕生月（12月）に開くと年1回
  await stampStore.setBirthMonth(db, "site1", customerId, 12);
  const bd = await stampStore.issueBirthdayCoupons(db, "site1", settings, features, customerId, "2026-12-20");
  assert.equal(bd.length, 1);
  assert.equal(bd[0].kind, "birthday");
  const bdAgain = await stampStore.issueBirthdayCoupons(db, "site1", settings, features, customerId, "2026-12-21");
  assert.equal(bdAgain.length, 0);
  // 誕生月でなければ出ない
  await stampStore.setBirthMonth(db, "site1", customerId, 6);
  const bdNo = await stampStore.issueBirthdayCoupons(db, "site1", settings, features, customerId, "2027-12-01");
  assert.equal(bdNo.length, 0);
  // クーポン未契約ではどれも出ない
  const db2 = fakeDb();
  const codes2 = await stampStore.stampCodes(db2, "site1", "2026-12-15");
  const noCoupon = await stampStore.claimStamp(db2, "site1", settings, { stamp: true },
    { code: codes2.printCode }, "2026-12-15");
  assert.equal(noCoupon.body.issuedCoupons.length, 0);
});

test("クーポン11: 紹介（両方に発行）・予約（仮発行→来店確定）・雨の日（キャッシュ）", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, weatherLat: 35.68, weatherLng: 139.77,
    couponRules: [
      { id: "ref1", kind: "referral", text: "紹介特典" },
      { id: "res1", kind: "reservation", timing: "booked", text: "予約特典", validDays: 30 },
      { id: "rain1", kind: "rainy", text: "雨の日特典" },
    ] };
  const features = { stamp: true, coupon: true };
  const { customer: referrer } = await stampStore.ensureCustomer(db, "site1", null, null);
  const { customer: newcomer } = await stampStore.ensureCustomer(db, "site1", null, null);
  const issued = await stampStore.issueReferralCoupons(
    db, "site1", settings, features, newcomer.id, referrer.id, "2026-12-15");
  assert.equal(issued.length, 1); // された人分が返る
  const referrerState = await stampStore.customerState(db, "site1", settings, referrer.id, "2026-12-15");
  assert.equal(referrerState.coupons.filter(c => c.kind === "referral").length, 1);
  // 同じ紹介の再処理で二重発行しない。自分紹介・存在しない紹介者は無効。
  assert.equal((await stampStore.issueReferralCoupons(
    db, "site1", settings, features, newcomer.id, referrer.id, "2026-12-15")).length, 0);
  assert.equal((await stampStore.issueReferralCoupons(
    db, "site1", settings, features, newcomer.id, newcomer.id, "2026-12-15")).length, 0);
  // 予約: 仮発行は消し込めず、来店で確定して使える。キャンセルで消える。
  const provisional = await stampStore.issueReservationCoupons(db, "site1", settings, features,
    { customerId: newcomer.id, reservationId: "resA", timing: "booked",
      reservationDate: "2026-12-20", today: "2026-12-15" });
  assert.equal(provisional.length, 1);
  assert.equal(provisional[0].status, "provisional");
  const redeemEarly = await stampStore.redeemCoupon(db, "site1", provisional[0].code, "2026-12-15");
  assert.equal(redeemEarly.status, 409);
  assert.equal(await stampStore.confirmReservationCoupons(db, "site1", "resA", "2026-12-20"), 1);
  const redeemOk = await stampStore.redeemCoupon(db, "site1", provisional[0].code, "2026-12-20");
  assert.equal(redeemOk.status, 200);
  await stampStore.issueReservationCoupons(db, "site1", settings, features,
    { customerId: newcomer.id, reservationId: "resB", timing: "booked",
      reservationDate: "2026-12-22", today: "2026-12-15" });
  assert.equal(await stampStore.expireReservationCoupons(db, "site1", "resB"), 1);
  // 雨の日: 天気APIは1日1回だけ叩いてキャッシュ。晴れ・失敗では出ない。
  let fetchCount = 0;
  const rainyFetch = async () => {
    fetchCount += 1;
    return { ok: true, json: async () => ({ current: { weather_code: 61 } }) };
  };
  const rainy1 = await stampStore.issueRainyCoupons(db, "site1", settings, features,
    newcomer.id, "2026-12-15", (d, s2, st, t) => stampStore.fetchRainyToday(d, s2, st, t, rainyFetch));
  assert.equal(rainy1.length, 1);
  assert.equal(rainy1[0].kind, "rainy");
  const rainy2 = await stampStore.issueRainyCoupons(db, "site1", settings, features,
    referrer.id, "2026-12-15", (d, s2, st, t) => stampStore.fetchRainyToday(d, s2, st, t, rainyFetch));
  assert.equal(rainy2.length, 1);
  assert.equal(fetchCount, 1); // 2人目はキャッシュ
  const failFetch = async () => { throw new Error("down"); };
  const rainyFail = await stampStore.issueRainyCoupons(db, "site1", settings, features,
    newcomer.id, "2026-12-16", (d, s2, st, t) => stampStore.fetchRainyToday(d, s2, st, t, failFetch));
  assert.equal(rainyFail.length, 0);
});

test("クーポン11: 通常・休眠復活の発行（店側・AI共通の入口）", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, couponRules: [
    { id: "n1", kind: "normal", text: "全員特典" },
    { id: "d1", kind: "dormant", days: 30, text: "お久しぶり特典" },
  ] };
  const features = { coupon: true };
  const { customer: a } = await stampStore.ensureCustomer(db, "site1", null, null);
  const { customer: b } = await stampStore.ensureCustomer(db, "site1", null, null);
  await db.doc(`sites/site1/stampCustomers/${a.id}`).set({ lastSeenDate: "2026-11-01" }, { merge: true });
  await db.doc(`sites/site1/stampCustomers/${b.id}`).set({ lastSeenDate: "2026-12-14" }, { merge: true });
  const normal = await stampStore.issueCouponsByRequest(db, "site1", settings, features,
    { kind: "normal" }, "2026-12-15");
  assert.equal(normal.status, 200);
  assert.equal(normal.body.issuedCount, 2);
  const dormant = await stampStore.issueCouponsByRequest(db, "site1", settings, features,
    { kind: "dormant" }, "2026-12-15");
  assert.equal(dormant.body.targetCount, 1);
  assert.equal(dormant.body.issuedCount, 1);
  // 同じ休眠期間の再スキャンでは二重発行しない
  const dormantAgain = await stampStore.issueCouponsByRequest(db, "site1", settings, features,
    { kind: "dormant" }, "2026-12-16");
  assert.equal(dormantAgain.body.issuedCount, 0);
  // クーポン未契約・不正なkindは止まる
  assert.equal((await stampStore.issueCouponsByRequest(db, "site1", settings, {},
    { kind: "normal" }, "2026-12-15")).status, 403);
  assert.equal((await stampStore.issueCouponsByRequest(db, "site1", settings, features,
    { kind: "welcome" }, "2026-12-15")).status, 422);
});

test("画面と説明書にクーポン11と予約配信・ガチャ・種類オン/オフが入っている", () => {
  const root = path.join(__dirname, "..", "..");
  const consoleHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.match(consoleHtml, /オプション紹介ページ/);
  assert.match(consoleHtml, /プッシュ通知1,800円/);
  assert.match(consoleHtml, /couponTileNav/);
  assert.match(consoleHtml, /couponKindPanels/);
  const manual = fs.readFileSync(path.join(root, "public/ai-manual.html"), "utf8");
  assert.match(manual, /クーポン11（11種類のクーポン＋クーポン予約配信＋ランダム登場ガチャ。月額3,000円・税別。申し込めます）/);
  assert.match(manual, /couponKinds/);
  assert.match(manual, /coupon-schedule/);
  assert.match(consoleHtml, /couponKindNames/);
  assert.match(consoleHtml, /使い方と詳しい説明を見る/);
  assert.match(consoleHtml, /options-help\.html/);
  assert.doesNotMatch(consoleHtml, /ここは設定とQRだけ/);
  assert.doesNotMatch(consoleHtml, /操作を選ぶと/);
  assert.match(consoleHtml, /coupon-schedule/);
  const helpHtml = fs.readFileSync(path.join(root, "public/options-help.html"), "utf8");
  for (const w of ["ウェルカム","ステップアップ","連続","特別達成","通常","休眠復活","毎日ログイン達成","誕生日","紹介","予約配信","雨の日","ランダム登場ガチャ","カメラ読み取り","転送クレジット","ポスターデザイン"]) assert.ok(helpHtml.includes(w), w);
  const shopHtml = fs.readFileSync(path.join(root, "public/shop.html"), "utf8");
  assert.match(shopHtml, /カメラでクーポンを読み込む/);
  assert.match(shopHtml, /jsQR/);
  assert.match(shopHtml, /stamp\/redeem/);
  assert.match(manual, /転送クレジット/);
  assert.match(manual, /couponRules/);
  assert.match(manual, /weatherLat/);
  assert.match(manual, /coupon-issue/);
  const stampHtml = fs.readFileSync(path.join(root, "public/stamp.html"), "utf8");
  assert.match(stampHtml, /マイページ/);
  assert.match(stampHtml, /記念日/);
  assert.match(stampHtml, /紹介リンクをコピー/);
  assert.match(stampHtml, /仮発行です。ご来店で確定します/);
});

test("通知画面デザイン: 文言・色・写真を編集でき、部分更新で他を残す", () => {
  const v = stamp.validateStampSettingsPatch({ pushDesign: {
    title: "まる八からのお知らせ", message: "今日の特売を送ります。",
    buttonLabel: "特売を受け取る", backgroundColor: "#FFF7E8",
    textColor: "#332211", accentColor: "#E4572E",
    imageUrl: "https://example.com/shop.jpg",
  }});
  assert.equal(v.ok, true);
  assert.equal(v.value.pushDesign.backgroundColor, "#fff7e8");
  assert.equal(v.value.pushDesign.accentColor, "#e4572e");
  const merged = stamp.validatePushDesign({ title: "新しい見出し" }, v.value.pushDesign);
  assert.equal(merged.ok, true);
  assert.equal(merged.value.title, "新しい見出し");
  assert.equal(merged.value.message, "今日の特売を送ります。");
  assert.equal(stamp.validatePushDesign({ backgroundColor: "red" }).ok, false);
  assert.equal(stamp.validatePushDesign({ imageUrl: "http://example.com/x.jpg" }).ok, false);
  assert.equal(stamp.resolveStampSettings({}).pushDesign.title, "お知らせ");
  // 設定検証（shop/settings）でも受け付ける
  const sv = shop.validateSettings({ pushDesign: { title: "お知らせ" } }, {});
  assert.equal(sv.ok, true);
  assert.equal(sv.value.pushDesign.title, "お知らせ");
});

test("VAPID: envが無ければ生成して保管し、次回は同じ鍵を使う", async () => {
  const { ensureVapid, _resetForTest } = require("../lib/vapid-store");
  _resetForTest();
  const saved = { pub: process.env.VAPID_PUBLIC_KEY, priv: process.env.VAPID_PRIVATE_KEY };
  delete process.env.VAPID_PUBLIC_KEY; delete process.env.VAPID_PRIVATE_KEY;
  const docs = new Map();
  const db = { doc: (path) => ({
    get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }),
    create: async (data) => { if (docs.has(path)) throw new Error("exists"); docs.set(path, data); },
    set: async (data) => docs.set(path, data),
  })};
  try {
    const cfg = await ensureVapid(db);
    assert.equal(cfg.configured, true);
    assert.ok(cfg.publicKey.length > 20);
    assert.ok(docs.get("settings/vapid").privateKey.length > 10);
    const again = await ensureVapid(db);
    assert.equal(again.publicKey, cfg.publicKey);
  } finally {
    if (saved.pub) process.env.VAPID_PUBLIC_KEY = saved.pub; else delete process.env.VAPID_PUBLIC_KEY;
    if (saved.priv) process.env.VAPID_PRIVATE_KEY = saved.priv; else delete process.env.VAPID_PRIVATE_KEY;
  }
});


test("クーポンの種類ごとのオン/オフ: オフは発行されず、部分更新で他を残す", async () => {
  const v = stamp.validateStampSettingsPatch({ couponKinds: { rainy: false } },
    { couponKinds: { gacha: false } });
  assert.equal(v.ok, true);
  assert.equal(v.value.couponKinds.rainy, false);
  assert.equal(v.value.couponKinds.gacha, false); // 前の設定が残る
  assert.equal(v.value.couponKinds.welcome, true);
  assert.equal(stamp.validateStampSettingsPatch({ couponKinds: { nope: true } }).ok, false);
  assert.equal(shop.validateSettings({ couponKinds: { rainy: false } }).ok, true);
  const settings = { ...SETTINGS,
    couponRules: [{ id: "w1", kind: "welcome", text: "初回無料" }],
    couponKinds: { welcome: false, achievement: false } };
  assert.deepEqual(stamp.couponRulesFor(settings, "welcome"), []);
  assert.equal(stamp.achievementCouponRule(settings), null);
  const db = fakeDb();
  const issued = await stampStore.issueWelcomeCoupons(db, "site1", settings,
    { coupon: true }, "c_abcdefghij", "2026-12-15");
  assert.equal(issued.length, 0);
  // 通常クーポンもオフなら発行リクエストが止まる
  const off = await stampStore.issueCouponsByRequest(db, "site1",
    { ...SETTINGS, couponKinds: { normal: false } }, { coupon: true },
    { kind: "normal" }, "2026-12-15");
  assert.equal(off.status, 409);
});

test("ランダム登場ガチャ: 平均間隔で登場し、上限で必ず登場。回すと当選でクーポン、オフでは登場しない", async () => {
  const settings = { ...SETTINGS, couponRules: [
    { id: "gacha1", kind: "gacha", text: "ドリンク無料", validDays: 30,
      everyDays: 5, maxGapDays: 3, winChance: 50 }] };
  // 上限は平均より大きくないと受け付けない（決まった間隔にしないため）
  assert.equal(stamp.validateCouponRules(settings.couponRules).ok, false);
  settings.couponRules[0].maxGapDays = 15;
  const v = stamp.validateCouponRules(settings.couponRules);
  assert.equal(v.ok, true);
  assert.equal(v.value[0].everyDays, 5);
  assert.equal(v.value[0].maxGapDays, 15);
  // 上限省略時は平均の3倍。確率変換は仕組み側（平均5日・上限15日で約19%）
  assert.equal(stamp.validateCouponRules([{ kind: "gacha", everyDays: 5 }]).value[0].maxGapDays, 15);
  const prob = stamp.gachaAppearProbability({ everyDays: 5, maxGapDays: 15 });
  assert.ok(prob > 0.18 && prob < 0.20, String(prob));
  assert.equal(stamp.validateCouponRules([{ kind: "gacha", everyDays: 0 }]).ok, false);
  assert.equal(stamp.validateCouponRules([{ kind: "gacha", winChance: 101 }]).ok, false);

  const db = fakeDb();
  const { customer } = await stampStore.ensureCustomer(db, "site1");
  // 登場する日（rand 0.1 < 約19%）
  const offers = await stampStore.rollGachaAppearance(db, "site1", settings,
    customer.id, "2026-12-15", () => 0.1);
  assert.equal(offers.length, 1);
  assert.equal(offers[0].text, "ドリンク無料");
  // 再読み込みしても引き直さず、登場したまま
  const again = await stampStore.rollGachaAppearance(db, "site1", settings,
    customer.id, "2026-12-15", () => 0.99);
  assert.equal(again.length, 1);
  // 回して当選（rand 0.1 < 50%）
  const played = await stampStore.playGacha(db, "site1", settings, { coupon: true },
    customer.id, "gacha1", "2026-12-15", () => 0.1);
  assert.equal(played.status, 200);
  assert.equal(played.body.won, true);
  assert.equal(played.body.coupon.kind, "gacha");
  // 2回目は回せない。登場も消える
  assert.equal((await stampStore.playGacha(db, "site1", settings, { coupon: true },
    customer.id, "gacha1", "2026-12-15", () => 0.1)).status, 409);
  assert.equal((await stampStore.rollGachaAppearance(db, "site1", settings,
    customer.id, "2026-12-15", () => 0.1)).length, 0);
  // 登場しない日が続いても、上限のログイン日で必ず登場する
  const capSettings = { ...SETTINGS, couponRules: [
    { id: "gacha1", kind: "gacha", text: "ドリンク無料", everyDays: 2, maxGapDays: 3, winChance: 50 }] };
  const db2 = fakeDb();
  const c2 = (await stampStore.ensureCustomer(db2, "site1")).customer;
  assert.equal((await stampStore.rollGachaAppearance(db2, "site1", capSettings,
    c2.id, "2026-12-15", () => 0.99)).length, 0);
  assert.equal((await stampStore.rollGachaAppearance(db2, "site1", capSettings,
    c2.id, "2026-12-16", () => 0.99)).length, 0);
  const guaranteed = await stampStore.rollGachaAppearance(db2, "site1", capSettings,
    c2.id, "2026-12-17", () => 0.99);
  assert.equal(guaranteed.length, 1); // 3ログイン日目で必ず登場
  // 種類オフでは登場しない
  assert.equal((await stampStore.rollGachaAppearance(db2, "site1",
    { ...capSettings, couponKinds: { gacha: false } },
    c2.id, "2026-12-18", () => 0.01)).length, 0);
});

test("毎日ログイン達成: 何日か続ける形と、何回かログインする形", async () => {
  const db = fakeDb();
  const { customer } = await stampStore.ensureCustomer(db, "site1");
  const settings = { ...SETTINGS, couponRules: [
    { id: "dlStreak", kind: "dailyLogin", mode: "streak", days: 2, text: "2日連続の特典" },
    { id: "dlCount", kind: "dailyLogin", mode: "count", days: 3, text: "通算3回ログインの特典" },
  ] };
  const noRain = async () => null;
  const d1 = await stampStore.touchCustomerActivity(db, "site1", settings,
    { coupon: true }, customer.id, "2026-12-15", noRain);
  assert.equal(d1.loginCount, 1);
  assert.equal(d1.issuedCoupons.length, 0);
  // 同じ日に何回開いてもログイン回数は増えない
  const d1again = await stampStore.touchCustomerActivity(db, "site1", settings,
    { coupon: true }, customer.id, "2026-12-15", noRain);
  assert.equal(d1again.loginCount, 1);
  // 翌日で2日連続達成
  const d2 = await stampStore.touchCustomerActivity(db, "site1", settings,
    { coupon: true }, customer.id, "2026-12-16", noRain);
  assert.deepEqual(d2.issuedCoupons.map(c => c.text), ["2日連続の特典"]);
  // 間が空いても通算3回目で回数達成（連続は1日に戻る）
  const d3 = await stampStore.touchCustomerActivity(db, "site1", settings,
    { coupon: true }, customer.id, "2026-12-20", noRain);
  assert.equal(d3.loginStreakDays, 1);
  assert.equal(d3.loginCount, 3);
  assert.deepEqual(d3.issuedCoupons.map(c => c.text), ["通算3回ログインの特典"]);
  assert.equal(stamp.validateCouponRules(
    [{ kind: "dailyLogin", mode: "sometimes", days: 3 }]).ok, false);
});

test("店舗ポスター: 文言・色・用紙・QR行き先をAI/コンソールで変えられる", () => {
  const v = stamp.validateStampSettingsPatch({ posterDesign: {
    target: "customer", size: "A4", orientation: "portrait", layout: "bold",
    headline: "ガチャが登場するお店", subheadline: "QRで登録してね",
    message: "毎日ログインで特典。たまにガチャも登場します。",
    benefits: ["初回特典クーポン", "たまにガチャが登場"],
    backgroundColor: "#FFF7E8", accentColor: "#E4572E",
    imageUrl: "https://example.com/shop.jpg",
  }});
  assert.equal(v.ok, true);
  assert.equal(v.value.posterDesign.backgroundColor, "#fff7e8");
  assert.equal(v.value.posterDesign.benefits.length, 2);
  const merged = stamp.validatePosterDesign({ headline: "新しい見出し" }, v.value.posterDesign);
  assert.equal(merged.ok, true);
  assert.equal(merged.value.size, "A4"); // 部分更新で他を残す
  assert.equal(stamp.validatePosterDesign({ size: "A2" }).ok, false);
  assert.equal(stamp.validatePosterDesign({ target: "nowhere" }).ok, false);
  assert.equal(shop.validateSettings({ posterDesign: { headline: "ポスター" } }).ok, true);
  const root = path.join(__dirname, "..", "..");
  const consoleHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.match(consoleHtml, /ポスターデザイン/);
  assert.match(consoleHtml, /posterPrintBtn/);
  assert.match(consoleHtml, /posterPreview/);
  assert.match(consoleHtml, /poster-layout-tile/); // 形はタイルで選ぶ
  assert.match(consoleHtml, /poster-steps/); // 手順帯
  assert.match(consoleHtml, /poster-benefits/); // 特典カード
  assert.match(consoleHtml, /POSTER_CSS/); // プレビューと印刷で同じCSS
  const manual = fs.readFileSync(path.join(root, "public/ai-manual.html"), "utf8");
  assert.match(manual, /posterDesign/);
  assert.match(manual, /everyDays/);
  assert.match(manual, /maxGapDays/);
});

test("クーポン予約配信: 予約→時刻で全員へ発行、取り消し、オフでは配信しない", async () => {
  const db = fakeDb();
  const settings = { ...SETTINGS, options: { coupon: { status: "active" } } };
  await db.doc("sites/site1").set({ ownerId: "owner1" });
  await db.doc("users/owner1").set({ billingStatus: "active" });
  await db.doc("sites/site1/shopSettings/current").set(settings);
  const a = await stampStore.ensureCustomer(db, "site1");
  const b = await stampStore.ensureCustomer(db, "site1");
  assert.ok(a.customer.id !== b.customer.id);
  // 過去日時は受け付けない
  assert.equal(stamp.validateCouponSchedule(
    { text: "x", sendAt: "2020-01-01T10:00" }).ok, false);
  const created = await stampStore.createCouponSchedule(db, "site1", settings,
    { coupon: true }, { text: "年末感謝クーポン", sendAt: "2999-01-01T10:00" });
  assert.equal(created.status, 422); // 1年より先は受け付けない
  const soon = new Date(Date.now() + 3600000).toISOString();
  const ok = await stampStore.createCouponSchedule(db, "site1", settings,
    { coupon: true }, { text: "年末感謝クーポン", sendAt: soon, validDays: 30 });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.schedule.status, "pending");
  // 時刻前は配信されない
  assert.deepEqual(await stampStore.runDueCouponSchedules(db, Date.now(), "2026-12-15"),
    { sent: 0, skipped: 0, failed: 0 });
  // 時刻が来たら全員へ
  const ran = await stampStore.runDueCouponSchedules(db, Date.now() + 7200000, "2026-12-15");
  assert.deepEqual(ran, { sent: 1, skipped: 0, failed: 0 });
  const state = await stampStore.customerState(db, "site1", settings, a.customer.id, "2026-12-15");
  assert.equal(state.coupons.length, 1);
  assert.equal(state.coupons[0].kind, "scheduled");
  assert.equal(state.coupons[0].text, "年末感謝クーポン");
  const list = await stampStore.listCouponSchedules(db, "site1");
  assert.equal(list[0].status, "sent");
  assert.equal(list[0].issuedCount, 2);
  // 二重配信しない
  assert.deepEqual(await stampStore.runDueCouponSchedules(db, Date.now() + 7200000, "2026-12-15"),
    { sent: 0, skipped: 0, failed: 0 });
  // 取り消し
  const ok2 = await stampStore.createCouponSchedule(db, "site1", settings,
    { coupon: true }, { text: "取り消す分", sendAt: soon });
  const cancelled = await stampStore.cancelCouponSchedule(db, "site1", ok2.body.schedule.id);
  assert.equal(cancelled.status, 200);
  assert.deepEqual(await stampStore.runDueCouponSchedules(db, Date.now() + 7200000, "2026-12-15"),
    { sent: 0, skipped: 0, failed: 0 });
  // 種類オフでは予約できない
  const offCreate = await stampStore.createCouponSchedule(db, "site1",
    { ...settings, couponKinds: { scheduled: false } }, { coupon: true },
    { text: "x", sendAt: soon });
  assert.equal(offCreate.status, 409);
});

test("チャット一覧: 表示分だけ読み、未読合計は表示外も含めて数える", async () => {
  const db = fakeDb();
  for (let i = 0; i < 150; i++) {
    await db.doc(`sites/site1/chatThreads/c_${String(i).padStart(4, "0")}`).set({
      customerId: `c_${i}`, lastMessageText: `m${i}`, lastMessageFrom: "customer",
      unreadForShop: 2, unreadForCustomer: 0,
      updatedAt: { toDate: () => new Date(Date.UTC(2026, 11, 28, 0, i)) },
    });
  }
  const { threads, unreadCount } = await stampStore.listChatThreads(db, "site1");
  assert.equal(threads.length, 100); // 上限まで
  assert.equal(threads[0].lastMessageText, "m149"); // 新しい順
  assert.equal(unreadCount, 300); // 表示外の50件分も含む
});
