// 差出人・返信先が info@dx-taro.com に揃っていることのテスト。
// nodemailer の transport をスタブに差し替え、実メールは一切送らない。
process.env.INFOMAIL_USER = "admin@agent-partners.space";
process.env.INFOMAIL_PASS = "stub-password";
// MAIL_FROM が残っていても差出人が戻らないこと
process.env.MAIL_FROM = "admin@agent-partners.space";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const nodemailer = require("nodemailer");

const sent = [];
let rejectSenderOnce = false;
nodemailer.createTransport = () => ({
  async sendMail(message) {
    if (rejectSenderOnce) {
      rejectSenderOnce = false;
      throw new Error("553 Sender address rejected: not allowed");
    }
    sent.push(message);
    return { messageId: "stub" };
  },
});

const mail = require("../lib/mail");

test("差出人は info@dx-taro.com、返信先未指定も info@dx-taro.com", async () => {
  sent.length = 0;
  const r = await mail.sendMail(mail.receivedMail({
    companyName: "テスト商店",
    contactName: "山田 太郎",
    email: "yamada@example.com",
    planName: "ライトプラン",
  }));
  assert.equal(r.sent, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].from, /<info@dx-taro\.com>$/);
  assert.equal(sent[0].replyTo, "info@dx-taro.com");
});

test("問い合わせ自動返信も差出人・返信先とも info@dx-taro.com", async () => {
  sent.length = 0;
  const r = await mail.sendMail(mail.siteContactAutoReplyMail({
    sourceLabel: "じぶんでサイト作成",
    inquiry: { name: "山田 太郎", email: "yamada@example.com", message: "質問です" },
  }));
  assert.equal(r.sent, true);
  assert.match(sent[0].from, /<info@dx-taro\.com>$/);
  assert.equal(sent[0].replyTo, "info@dx-taro.com");
});

test("返信先＝送信者本人と指定された転送メールは返信先を変えない", async () => {
  sent.length = 0;
  const r = await mail.sendMail(mail.siteContactMail({
    sourceLabel: "じぶんでサイト作成",
    to: "info@dx-taro.com",
    inquiry: { name: "山田 太郎", email: "yamada@example.com", message: "質問です" },
  }));
  assert.equal(r.sent, true);
  assert.match(sent[0].from, /<info@dx-taro\.com>$/);
  assert.equal(sent[0].replyTo, "yamada@example.com");
});

test("Zohoに差出人を弾かれたら認証アドレスで再送して届ける", async () => {
  sent.length = 0;
  rejectSenderOnce = true;
  const r = await mail.sendMail(
    { to: "yamada@example.com", subject: "テスト", text: "x" },
    { skipErrorLog: true }
  );
  assert.equal(r.sent, true);
  assert.equal(r.fallbackFrom, "admin@agent-partners.space");
  assert.equal(sent.length, 1);
  assert.match(sent[0].from, /<admin@agent-partners\.space>$/);
  assert.equal(sent[0].replyTo, "info@dx-taro.com");
});
