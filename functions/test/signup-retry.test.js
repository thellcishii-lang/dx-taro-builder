const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PENDING_RETRY_MESSAGE, classifyExistingUser } = require("../lib/signup-retry");

test("未決済（pending・契約なし）だけ再申込を誘導できる", () => {
  assert.equal(classifyExistingUser({ billingStatus: "pending", stripeSubscriptionId: null }), "pending_retry");
  assert.equal(classifyExistingUser({ billingStatus: "pending" }), "pending_retry");
});

test("決済済み・停止・解約・レガシーは従来通り弾く", () => {
  assert.equal(classifyExistingUser({ billingStatus: "active", stripeSubscriptionId: "sub_1" }), "in_use");
  assert.equal(classifyExistingUser({ billingStatus: "suspended", stripeSubscriptionId: "sub_1" }), "in_use");
  assert.equal(classifyExistingUser({ billingStatus: "cancelled", stripeSubscriptionId: "sub_1" }), "in_use");
  assert.equal(classifyExistingUser({}), "in_use"); // レガシー（billingStatus無し）
  assert.equal(classifyExistingUser(null), "in_use"); // usersが無い場合は安全側
  // pendingでも契約IDが付いていたら再申込させない
  assert.equal(classifyExistingUser({ billingStatus: "pending", stripeSubscriptionId: "sub_1" }), "in_use");
});

test("誘導文面はユーザーの文面そのまま", () => {
  assert.equal(
    PENDING_RETRY_MESSAGE,
    "以前このアドレスから申し込みがあり、重複しないようになっております。再度申し込みし直しますか？"
  );
});

test("申込画面に誘導UIがあり、承諾で retryPending を送る", () => {
  const html = fs.readFileSync(path.join(__dirname, "../../public/signup.html"), "utf8");
  assert.ok(html.includes('id="retryNotice"'));
  assert.ok(html.includes('id="retryBtn"'));
  assert.ok(html.includes("再度申し込みし直す"));
  assert.ok(html.includes("pending_application"));
  assert.ok(html.includes("retryPending: retryPending === true"));
  // パスワードは前回のままであることを画面で伝える
  assert.ok(html.includes("パスワードは前回お申し込み時のものがそのまま有効です"));
});

test("サーバーは pending のみ誘導し、再申込でパスワードを変更しない", () => {
  const src = fs.readFileSync(path.join(__dirname, "../billing.js"), "utf8");
  assert.ok(src.includes('error: "pending_application", canRetry: true'));
  assert.ok(src.includes('error: "email_in_use"'));
  // Authユーザーの作成は新規申込の時だけ（再申込では既存uidを使い回す）
  assert.ok(src.includes("if (!retrying) {"));
  assert.ok(!src.includes("updateUser("));
});
