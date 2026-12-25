const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  sessionPaid, subscriptionActive, subscriptionBelongsTo, activationNeeded,
} = require("../lib/billing-reconcile");

test("支払い済みで完了したCheckoutだけ有効化できる", () => {
  assert.equal(sessionPaid({ status: "complete", payment_status: "paid" }), true);
  assert.equal(sessionPaid({ status: "complete", payment_status: "no_payment_required" }), true);
  assert.equal(sessionPaid({ status: "complete", payment_status: "unpaid" }), false);
  assert.equal(sessionPaid({ status: "open", payment_status: "paid" }), false);
  assert.equal(sessionPaid({ status: "expired", payment_status: "unpaid" }), false);
  assert.equal(sessionPaid(null), false);
});

test("利用可能な契約状態だけ有効化できる", () => {
  assert.equal(subscriptionActive({ status: "active" }), true);
  assert.equal(subscriptionActive({ status: "trialing" }), true);
  assert.equal(subscriptionActive({ status: "incomplete" }), false);
  assert.equal(subscriptionActive({ status: "canceled" }), false);
  assert.equal(subscriptionActive(null), false);
});

test("照合で拾う契約は本人の申込（metadata一致）だけ", () => {
  assert.equal(subscriptionBelongsTo({ metadata: { uid: "u1" } }, "u1", "a1"), true);
  assert.equal(subscriptionBelongsTo({ metadata: { applicationId: "a1" } }, "u1", "a1"), true);
  assert.equal(subscriptionBelongsTo({ metadata: { uid: "other" } }, "u1", "a1"), false);
  assert.equal(subscriptionBelongsTo({ metadata: {} }, "u1", "a1"), false);
  assert.equal(subscriptionBelongsTo({}, "u1", "a1"), false);
});

test("途中失敗（申込completed・users未有効化）は再処理し、完了済みは再送として止める", () => {
  assert.equal(activationNeeded({ status: "pending" }, { billingStatus: "pending" }), true);
  // 以前はここで早期returnして pending のまま詰んだ
  assert.equal(activationNeeded({ status: "completed" }, { billingStatus: "pending" }), true);
  assert.equal(activationNeeded({ status: "completed" }, null), true);
  assert.equal(activationNeeded({ status: "completed", activationMailSentAt: {} }, { billingStatus: "active" }), false);
  assert.equal(activationNeeded(null, { billingStatus: "pending" }), false);
  // 利用開始メール未送信（送信失敗で旗が立っていない）なら送り直すため再処理する
  assert.equal(activationNeeded({ status: "completed" }, { billingStatus: "active" }), true);
});

test("照合エンドポイントとコンソール側の呼び出しがある", () => {
  const billing = fs.readFileSync(path.join(__dirname, "../billing.js"), "utf8");
  assert.ok(billing.includes('req.path.endsWith("/reconcile")'));
  assert.ok(billing.includes("async function handleReconcile"));
  assert.ok(billing.includes("activateApplication(appRef, app, payment)"));
  // 早期returnの詰み窓が消えている
  assert.ok(!billing.includes('if (app.status === "completed") return;'));
  // 利用開始メールの二重送信防止
  assert.ok(billing.includes("activationMailSentAt"));
  const html = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
  assert.ok(html.includes('fetch("/billing/reconcile"'));
  assert.ok(html.includes('snap.data().billingStatus === "pending"'));
});

test("SMSデポジットは送信事業者未設定の間は購入できない（準備中）", () => {
  const shop = fs.readFileSync(path.join(__dirname, "../shop.js"), "utf8");
  assert.ok(shop.includes('error: "sms_provider_not_configured"'));
  assert.ok(shop.includes("SMS認証は準備中です"));
  const html = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
  assert.ok(html.includes('$("shopSmsDepositBtn").disabled = !smsAuth.providerConfigured;'));
  assert.ok(html.includes('"準備中"'));
});
