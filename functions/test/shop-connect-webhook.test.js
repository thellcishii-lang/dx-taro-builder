const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const connectWebhook = require("../lib/connect-webhook");
const shop = require("../lib/shop");

const shopJs = fs.readFileSync(path.join(__dirname, "../shop.js"), "utf8");
const storeJs = fs.readFileSync(path.join(__dirname, "../lib/shop-store.js"), "utf8");
const rules = fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8");
const indexes = JSON.parse(fs.readFileSync(path.join(__dirname, "../../firestore.indexes.json"), "utf8"));
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("連結webhook: 受けるイベントは3つだけ", () => {
  assert.deepEqual(connectWebhook.CONNECT_WEBHOOK_EVENTS,
    ["checkout.session.completed", "payment_intent.amount_capturable_updated", "account.updated"]);
});

test("連結webhook: タッチ決済の承認完了から確定情報を取り出す", () => {
  const event = {
    id: "evt_2", type: "payment_intent.amount_capturable_updated", account: "acct_shop1",
    data: { object: {
      id: "pi_1", status: "requires_capture", amount: 2400,
      metadata: { kind: "terminal_seat", siteId: "s1", seatId: "counter1", orderIds: "o1,o2" },
    } },
  };
  assert.deepEqual(connectWebhook.terminalSeatFromEvent(event), {
    accountId: "acct_shop1", paymentIntentId: "pi_1", siteId: "s1",
    seatId: "counter1", orderIds: ["o1", "o2"], status: "requires_capture", amount: 2400,
  });
  // タッチ決済でない PaymentIntent は確定対象にしない
  assert.equal(connectWebhook.terminalSeatFromEvent({
    type: "payment_intent.amount_capturable_updated",
    data: { object: { id: "pi_2", metadata: { siteId: "s1", orderIds: "o1" } } },
  }), null);
  assert.equal(connectWebhook.terminalSeatFromEvent({ type: "checkout.session.completed", data: { object: {} } }), null);
  // 受信口: capture してから確定、金額不一致では capture しない
  assert.ok(shopJs.includes('"payment_intent.amount_capturable_updated"'));
  assert.ok(shopJs.includes("stripe.paymentIntents.capture(info.paymentIntentId"));
  assert.ok(shopJs.includes('"amount_mismatch"'));
});

test("連結webhook: 席会計のCheckout完了から確定情報を取り出す", () => {
  const event = {
    id: "evt_1", type: "checkout.session.completed", account: "acct_shop1",
    data: { object: {
      id: "cs_1", mode: "payment", payment_status: "paid", amount_total: 2400,
      metadata: { siteId: "s1", seatId: "counter1", orderIds: "o1,o2" },
    } },
  };
  assert.deepEqual(connectWebhook.seatCheckoutFromEvent(event), {
    accountId: "acct_shop1", sessionId: "cs_1", siteId: "s1",
    seatId: "counter1", orderIds: ["o1", "o2"],
    paymentStatus: "paid", amountTotal: 2400,
  });
  // 席会計でないものは確定対象にしない
  assert.equal(connectWebhook.seatCheckoutFromEvent({ type: "checkout.session.completed", data: { object: { mode: "subscription", metadata: { siteId: "s1", orderIds: "o1" } } } }), null);
  assert.equal(connectWebhook.seatCheckoutFromEvent({ type: "checkout.session.completed", data: { object: { mode: "payment", metadata: {} } } }), null);
  assert.equal(connectWebhook.seatCheckoutFromEvent({ type: "account.updated", data: { object: {} } }), null);
  // 席なし（テイクアウト等）は seatId null
  const noSeat = connectWebhook.seatCheckoutFromEvent({
    type: "checkout.session.completed", account: "acct_shop1",
    data: { object: { mode: "payment", payment_status: "paid", metadata: { siteId: "s1", seatId: "", orderIds: "o1" } } },
  });
  assert.equal(noSeat.seatId, null);
});

test("連結webhook: account.updated から連携状態を取り出す", () => {
  const active = connectWebhook.accountStateFromEvent({
    type: "account.updated", account: "acct_shop1",
    data: { object: { id: "acct_shop1", charges_enabled: true, requirements: {} } },
  });
  assert.deepEqual(active, { accountId: "acct_shop1", connectStatus: "active", tapToPayEnabled: true });
  // 不足書類が期限付きで出たら追加確認が必要な状態
  const due = connectWebhook.accountStateFromEvent({
    type: "account.updated", account: "acct_shop1",
    data: { object: { id: "acct_shop1", charges_enabled: false, requirements: { currently_due: ["individual.id_number"] } } },
  });
  assert.equal(due.connectStatus, "restricted");
  assert.equal(due.tapToPayEnabled, false);
  const pending = connectWebhook.accountStateFromEvent({
    type: "account.updated", account: "acct_shop1",
    data: { object: { id: "acct_shop1", charges_enabled: false, requirements: {} } },
  });
  assert.equal(pending.connectStatus, "pending");
  assert.equal(connectWebhook.accountStateFromEvent({ type: "checkout.session.completed", data: { object: {} } }), null);
  // 既存の状態判定も V1 の currently_due を拾う
  assert.equal(shop.connectStateFromAccount({ charges_enabled: false, requirements: { past_due: ["x"] } }).connectStatus, "restricted");
});

test("連結webhook: 署名検証は課金側と同じ constructEvent（別シークレット）", () => {
  const stripe = require("stripe")("sk_test_dummy");
  const payload = JSON.stringify({ id: "evt_1", type: "account.updated", account: "acct_shop1", data: { object: { id: "acct_shop1" } } });
  const secret = "whsec_test_connect";
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
  const event = stripe.webhooks.constructEvent(payload, header, secret);
  assert.equal(event.type, "account.updated");
  assert.equal(event.account, "acct_shop1");
  // 別のシークレット（課金側）では検証を通らない
  assert.throws(() => stripe.webhooks.constructEvent(payload, header, "whsec_test_billing"));
});

test("連結webhook: 受信口・冪等・索引・ルール・説明書の存在", () => {
  // 受信口と署名シークレット（課金側とは別）
  assert.ok(shopJs.includes('r[0] === "connect-webhook"'));
  assert.ok(shopJs.includes('defineSecret("STRIPE_CONNECT_WEBHOOK_SECRET")'));
  assert.ok(shopJs.includes("stripe.webhooks.constructEvent(req.rawBody"));
  // お店の特定は event.account と連携アカウントの一致
  assert.ok(shopJs.includes("settings.connectAccountId !== info.accountId"));
  // 冪等: 受付記録と、確定済みでも成功扱い
  assert.ok(shopJs.includes("claimStripeEvent"));
  assert.ok(shopJs.includes('"already_paid"'));
  assert.ok(storeJs.includes("stripeConnectEvents"));
  assert.ok(storeJs.includes('collectionGroup("shopSettings")'));
  // クライアント直接アクセス不可＋コレクショングループ索引
  assert.ok(rules.includes("match /stripeConnectEvents/{docId}"));
  const override = indexes.fieldOverrides.find(o => o.collectionGroup === "shopSettings" && o.fieldPath === "connectAccountId");
  assert.ok(override, "connectAccountId の索引");
  assert.equal(override.indexes[0].queryScope, "COLLECTION_GROUP");
  // 説明書: 画面を閉じても確定すること、状態が自動同期されること
  assert.ok(manual.includes("決済後にお客さんが画面を閉じても会計済みに反映されます"));
  assert.ok(manual.includes("Stripe連携・審査の状態も自動で同期されるので"));
});
