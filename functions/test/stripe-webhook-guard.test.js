const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const guard = require("../lib/stripe-webhook-guard");

const billingJs = fs.readFileSync(path.join(__dirname, "../billing.js"), "utf8");
const shopJs = fs.readFileSync(path.join(__dirname, "../shop.js"), "utf8");

const SIG = `t=1766069516,v1=${"a".repeat(64)},v0=${"b".repeat(64)}`;
const EVENT_BODY = Buffer.from(JSON.stringify({
  id: "evt_1AbCdEfGhIjKlMnO",
  object: "event",
  type: "checkout.session.completed",
  livemode: true,
  api_version: "2024-06-20",
  data: { object: { id: "cs_1", customer_email: "someone@example.com" } },
}));

function req(headers, rawBody) {
  return { headers, rawBody, socket: { remoteAddress: "203.0.113.9" } };
}

test("webhook見分け: 正規Stripeらしいリクエストは通知対象", () => {
  const info = guard.inspectWebhookRequest(req({
    "stripe-signature": SIG,
    "user-agent": "Stripe/1.0 (+https://stripe.com/docs/webhooks)",
    "x-forwarded-for": "198.51.100.23, 10.0.0.1",
  }, EVENT_BODY));
  assert.equal(info.stripeLike, true);
  assert.deepEqual(info.reasons, []);
  assert.equal(info.ip, "198.51.100.23");
  assert.equal(info.event.type, "checkout.session.completed");
  assert.equal(info.event.livemode, true);
  assert.equal(info.signatureTimestamp, 1766069516);
});

test("webhook見分け: 署名ヘッダーなしのスキャンは静かに落とす対象", () => {
  const info = guard.inspectWebhookRequest(req({
    "user-agent": "Mozilla/5.0 (compatible; scanner)",
  }, Buffer.from("<html>hello</html>")));
  assert.equal(info.stripeLike, false);
  assert.ok(info.reasons.some(r => r.includes("Stripe-Signature")));
  assert.ok(info.reasons.some(r => r.includes("User-Agent")));
  assert.ok(info.reasons.some(r => r.includes("JSON")));
});

test("webhook見分け: 署名の形式が違うものはStripeでない", () => {
  const info = guard.inspectWebhookRequest(req({
    "stripe-signature": "t=123,v1=xyz",
    "user-agent": "Stripe/1.0 (+https://stripe.com/docs/webhooks)",
  }, EVENT_BODY));
  assert.equal(info.stripeLike, false);
  assert.ok(info.reasons.some(r => r.includes("形式")));
});

test("webhook見分け: curl等からの偽装イベントはStripeでない", () => {
  const info = guard.inspectWebhookRequest(req({
    "stripe-signature": SIG,
    "user-agent": "curl/8.7.1",
  }, EVENT_BODY));
  assert.equal(info.stripeLike, false);
  assert.ok(info.reasons.some(r => r.includes("User-Agent")));
});

test("webhook見分け: イベントの形をしていないJSONはStripeでない", () => {
  const info = guard.inspectWebhookRequest(req({
    "stripe-signature": SIG,
    "user-agent": "Stripe/1.0 (+https://stripe.com/docs/webhooks)",
  }, Buffer.from(JSON.stringify({ hello: "world" }))));
  assert.equal(info.stripeLike, false);
  assert.ok(info.reasons.some(r => r.includes("evt_")));
});

test("webhook見分け: 説明文にIP・UA・種別が入り、本文や署名値は出ない", () => {
  const info = guard.inspectWebhookRequest(req({
    "stripe-signature": SIG,
    "user-agent": "Stripe/1.0 (+https://stripe.com/docs/webhooks)",
    "x-forwarded-for": "198.51.100.23",
  }, EVENT_BODY));
  const text = guard.describeWebhookRequest(info, 1766069516 * 1000 + 60 * 1000);
  assert.ok(text.includes("198.51.100.23"));
  assert.ok(text.includes("Stripe/1.0"));
  assert.ok(text.includes("checkout.session.completed"));
  assert.ok(text.includes("evt_1AbCdEfGhIjKlMnO"));
  assert.ok(text.includes("60秒前"));
  assert.ok(!text.includes("someone@example.com"));
  assert.ok(!text.includes("a".repeat(64)));
});

test("webhook見分け: 課金・Connect両方で、非Stripeは通知せず400", () => {
  for (const src of [billingJs, shopJs]) {
    assert.ok(src.includes('require("./lib/stripe-webhook-guard")'));
    assert.ok(src.includes("inspectWebhookRequest(req)"));
    assert.ok(src.includes("if (!requestInfo.stripeLike)"));
    assert.ok(src.includes("describeWebhookRequest(requestInfo)"));
    // Stripeらしい失敗の通知は残っている
    assert.ok(src.includes("署名検証に失敗しました"));
  }
});
