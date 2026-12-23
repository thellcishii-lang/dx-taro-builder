const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const mail = require("../lib/mail");

const app = { companyName: "テスト商店", email: "a@example.com", plan: "light", planName: "ライト" };

test("決済未完了の催促メール: 再申し込み導線とパスワード不変の案内", () => {
  const m = mail.checkoutReminderMail(app, "https://dx-taro.web.app/signup.html");
  assert.strictEqual(m.to, "a@example.com");
  assert.ok(m.text.includes("https://dx-taro.web.app/signup.html"));
  assert.ok(m.text.includes("同じメールアドレス"));
  assert.ok(m.text.includes("パスワードは最初に設定したもののまま変わりません"));
  assert.ok(m.html.includes("申し込みページを開く"));
});

test("支払い失敗メール: 更新導線と停止・回復の案内", () => {
  const m = mail.paymentFailedMail(app, {
    amountLabel: "￥4,180",
    hostedInvoiceUrl: "https://invoice.stripe.com/i/test",
    nextAttemptLabel: "2026年12月27日",
  });
  assert.ok(m.text.includes("https://invoice.stripe.com/i/test"));
  assert.ok(m.text.includes("停止状態"));
  assert.ok(m.text.includes("自動で通常の状態に戻ります"));
  assert.ok(m.html.includes("お支払い方法を更新する"));
  // URLが無くても壊れない
  const m2 = mail.paymentFailedMail(app, {});
  assert.ok(m2.text.includes("お問い合わせください"));
});

test("領収書メール: 金額・請求書番号・PDFリンク", () => {
  const m = mail.receiptMail(app, {
    amountLabel: "￥4,180",
    invoiceNumber: "INV-0001",
    hostedInvoiceUrl: "https://invoice.stripe.com/i/test",
    invoicePdfUrl: "https://pay.stripe.com/invoice/test/pdf",
    paidLabel: "2026年12月23日",
  });
  assert.ok(m.subject.includes("領収書"));
  assert.ok(m.text.includes("INV-0001"));
  assert.ok(m.text.includes("https://pay.stripe.com/invoice/test/pdf"));
});

test("契約終了メール: 30日保持と削除時期", () => {
  const m = mail.contractEndedMail(app, { endedLabel: "2027年1月15日", deleteLabel: "2027年2月14日" });
  assert.ok(m.text.includes("2027年1月15日をもって終了"));
  assert.ok(m.text.includes("契約終了後30日間保持"));
  assert.ok(m.text.includes("2027年2月14日頃に削除"));
});

test("解約取り消しメール: 継続と次回支払い日", () => {
  const m = mail.cancelUndoneMail(app, "2027年1月15日");
  assert.ok(m.text.includes("解約予約を取り消しました"));
  assert.ok(m.text.includes("次回のお支払いは2027年1月15日"));
});

test("独自ドメイン受付・完了メール", () => {
  const req = { email: "a@example.com", companyName: "テスト商店", domain: "example.com", desired: "example", siteName: "テスト" };
  const r = mail.domainReceivedMail(req);
  assert.strictEqual(r.to, "a@example.com");
  assert.ok(r.text.includes("example.com"));
  assert.ok(r.text.includes("完了しましたら、改めてメール"));
  const c = mail.domainCompletedMail(req);
  assert.ok(c.text.includes("https://example.com/"));
  assert.ok(c.subject.includes("設定が完了"));
});

test("先着URL引き継ぎ: 受付・決済案内・利用開始・運営通知に希望URLが入る", () => {
  const claimApp = { ...app, claimUrl: "https://dx-taro.com/maruhachi/saitama/hanno/" };
  assert.ok(mail.receivedMail(claimApp).text.includes("引き継ぎ希望: https://dx-taro.com/maruhachi/saitama/hanno/"));
  assert.ok(mail.checkoutMail(claimApp, "https://checkout.stripe.com/test").text.includes("引き継ぎ希望:"));
  const act = mail.activatedMail(claimApp);
  assert.ok(act.text.includes("引き継ぎ希望のページ"));
  assert.ok(act.text.includes("改めてご連絡"));
  assert.ok(mail.operatorSignupMail("activated", claimApp).text.includes("引き継ぎ希望: https://dx-taro.com/maruhachi/saitama/hanno/"));
  // 希望なしでは出ない
  assert.ok(!mail.activatedMail(app).text.includes("引き継ぎ希望"));
});

test("配線: webhook・解約取り消し・ドメイン完了でメールが送られる", () => {
  const billing = fs.readFileSync(path.join(__dirname, "../billing.js"), "utf8");
  assert.ok(billing.includes('"checkout.session.expired"'));
  assert.ok(billing.includes("checkoutReminderMail"));
  assert.ok(billing.includes("reminderMailSentAt"));
  assert.ok(billing.includes("paymentFailedMail"));
  assert.ok(billing.includes("lastPaymentFailedInvoiceId"));
  assert.ok(billing.includes("receiptMail"));
  assert.ok(billing.includes("lastReceiptInvoiceId"));
  assert.ok(billing.includes("contractEndedMail"));
  assert.ok(billing.includes("contractEndedMailSentAt"));
  assert.ok(billing.includes("cancelUndoneMail"));
  const index = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
  assert.ok(index.includes("domainReceivedMail"));
  const operator = fs.readFileSync(path.join(__dirname, "../operator.js"), "utf8");
  assert.ok(operator.includes("domainCompletedMail"));
  assert.ok(operator.includes("completedMailSentAt"));
});
