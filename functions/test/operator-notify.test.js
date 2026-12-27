// 運営者への申し込み通知メールのテスト。
// nodemailer の transport をスタブに差し替え、実メールは一切送らない。
process.env.INFOMAIL_USER = "stub@example.com";
process.env.INFOMAIL_PASS = "stub-password";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const nodemailer = require("nodemailer");

const sent = [];
let failNext = false;
nodemailer.createTransport = () => ({
  async sendMail(message) {
    if (failNext) {
      failNext = false;
      throw new Error("stub transport failure");
    }
    sent.push(message);
    return { messageId: "stub" };
  },
});

const mail = require("../lib/mail");

const app = {
  companyName: "テスト商店",
  contactName: "山田 太郎",
  email: "yamada@example.com",
  plan: "standard",
  planName: "通常プラン",
  applicationId: "app-test-1",
  occurredAt: new Date("2026-12-09T03:14:16Z"), // JST 12:14:16
};

test("申し込み受付の通知が両宛先に送られる", async () => {
  sent.length = 0;
  const r = await mail.notifyOperator("received", { ...app, amountLabel: "¥12,800/月（税別）" });
  assert.equal(r.sent, true);
  assert.equal(sent.length, 1);
  const msg = sent[0];
  assert.deepEqual(msg.to, ["info@dx-taro.com", "everyone.s.ishii@gmail.com", "dxtaro90@gmail.com"]);
  assert.match(msg.subject, /\[じぶんでサイト作成\] 申し込み受付: テスト商店/);
  for (const needle of [
    "じぶんでサイト作成",
    "申し込み受付",
    "テスト商店",
    "山田 太郎",
    "yamada@example.com",
    "通常プラン",
    "¥12,800/月（税別）",
    "2026/12/9 12:14:16（日本時間）",
  ]) {
    assert.ok(msg.text.includes(needle), `text should include: ${needle}`);
    assert.ok(msg.html.includes(needle.replace("（日本時間）", "（日本時間）")), `html should include: ${needle}`);
  }
});

test("決済完了・利用開始の通知が両宛先に送られ、金額が入る", async () => {
  sent.length = 0;
  const amountLabel = mail.formatAmount(14080, "jpy");
  const r = await mail.notifyOperator("activated", { ...app, amountLabel });
  assert.equal(r.sent, true);
  assert.equal(sent.length, 1);
  const msg = sent[0];
  assert.deepEqual(msg.to, ["info@dx-taro.com", "everyone.s.ishii@gmail.com", "dxtaro90@gmail.com"]);
  assert.match(msg.subject, /\[じぶんでサイト作成\] 決済完了・利用開始: テスト商店/);
  for (const needle of ["じぶんでサイト作成", "決済完了・利用開始", "テスト商店", "yamada@example.com", "通常プラン", "14,080"]) {
    assert.ok(msg.text.includes(needle), `text should include: ${needle}`);
  }
});

test("送信失敗でも notifyOperator は throw しない", async () => {
  failNext = true;
  const r = await mail.notifyOperator("received", app);
  assert.equal(r.sent, false);
});

test("formatAmount: JPY は円そのまま、不明なら null", () => {
  assert.match(mail.formatAmount(12800, "jpy"), /12,800/);
  assert.equal(mail.formatAmount(null, "jpy"), null);
  assert.equal(mail.formatAmount(undefined, undefined), null);
});
