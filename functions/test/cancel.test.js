const { test } = require("node:test");
const assert = require("node:assert");
const cancel = require("../lib/cancel");
const mail = require("../lib/mail");

test("解約理由: 選択肢と検証（未知id除去・重複除去・自由記述の切り詰め）", () => {
  assert.deepStrictEqual(
    cancel.CANCEL_REASONS.map((r) => r.label),
    ["料金が高い", "使いこなせなかった", "サイトが不要になった", "他社へ移る", "その他"]
  );
  const v = cancel.validateCancelReasons({
    reasons: ["price", "price", "unknown", "other"],
    otherText: "  " + "あ".repeat(1200) + "  ",
  });
  assert.deepStrictEqual(v.reasons, ["price", "other"]);
  assert.strictEqual(v.otherText.length, 1000);
  assert.deepStrictEqual(cancel.validateCancelReasons({}), { reasons: [], otherText: "" });
  assert.deepStrictEqual(cancel.reasonLabels(["price", "switching"]), ["料金が高い", "他社へ移る"]);
});

test("解約トークン: 平文はランダム、保存用ハッシュは安定", () => {
  const t1 = cancel.newCancelToken();
  const t2 = cancel.newCancelToken();
  assert.notStrictEqual(t1, t2);
  assert.ok(t1.length >= 40);
  assert.strictEqual(cancel.hashCancelToken(t1), cancel.hashCancelToken(t1));
  assert.notStrictEqual(cancel.hashCancelToken(t1), cancel.hashCancelToken(t2));
  assert.strictEqual(cancel.CANCEL_TOKEN_TTL_HOURS, 72);
});

test("次回引落日: subscription 直下と items 側の両方から取る", () => {
  assert.strictEqual(cancel.subscriptionPeriodEnd({ current_period_end: 111 }), 111);
  assert.strictEqual(
    cancel.subscriptionPeriodEnd({ items: { data: [{ current_period_end: 222 }] } }),
    222
  );
  assert.strictEqual(cancel.subscriptionPeriodEnd({}), null);
  assert.strictEqual(cancel.subscriptionPeriodEnd(null), null);
});

test("日付表示: 日本時間で年月日", () => {
  // 2027-01-15T00:00:00+09:00
  assert.strictEqual(cancel.formatJstDate(Date.parse("2027-01-15T00:00:00+09:00")), "2027年1月15日");
  // UTC では前日でも日本時間の日付になる
  assert.strictEqual(cancel.formatJstDate(Date.parse("2027-01-14T20:00:00Z")), "2027年1月15日");
  assert.strictEqual(cancel.formatJstDate(null), null);
});

test("解約案内メール: 「解約はこちら」ボタンと期限・前日までの案内", () => {
  const m = mail.cancelRequestMail(
    { companyName: "テスト商店", email: "a@example.com" },
    "https://dx-taro.web.app/cancel.html?token=abc",
    72
  );
  assert.strictEqual(m.to, "a@example.com");
  assert.ok(m.html.includes("解約はこちら"));
  assert.ok(m.text.includes("https://dx-taro.web.app/cancel.html?token=abc"));
  assert.ok(m.text.includes("72時間"));
  assert.ok(m.text.includes("次回お支払い日の前日まで"));
});

test("解約完了メール: お礼文と利用期限（次回引落日）", () => {
  const m = mail.cancelCompletedMail(
    { companyName: "テスト商店", email: "a@example.com" },
    "2027年1月15日"
  );
  assert.ok(m.text.includes("今までご利用頂き誠に有難う御座いました。"));
  assert.ok(m.text.includes("今後ともDX-taroをよろしくお願いします。"));
  assert.ok(m.text.includes("ご利用は、2027年1月15日までご利用頂けます。"));
});

test("運営通知: 解約イベントに理由と期限が入る", () => {
  const m = mail.operatorSignupMail("cancelled", {
    companyName: "テスト商店",
    email: "a@example.com",
    planName: "ライト",
    usableUntilLabel: "2027年1月15日",
    cancelReasonLabels: ["料金が高い", "その他"],
    cancelOtherText: "移転のため",
  });
  assert.ok(m.subject.includes("解約"));
  assert.ok(m.text.includes("解約理由: 料金が高い、その他"));
  assert.ok(m.text.includes("解約理由（自由記述）: 移転のため"));
  assert.ok(m.text.includes("ご利用可能期限: 2027年1月15日"));
});
