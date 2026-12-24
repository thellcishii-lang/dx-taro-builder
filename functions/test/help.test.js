const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const help = require("../lib/help");
const mail = require("../lib/mail");

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", "..", rel), "utf8");

test("ヘルプ問い合わせ: 種別と内容の検証", () => {
  assert.deepStrictEqual(
    help.HELP_CATEGORIES.map((c) => c.id),
    ["howto", "billing", "payment", "trouble", "other"]
  );
  const ok = help.validateHelpInquiry({ category: "billing", message: " 解約したい " });
  assert.strictEqual(ok.categoryLabel, "料金・契約・解約");
  assert.strictEqual(ok.message, "解約したい");
  assert.ok(help.validateHelpInquiry({ category: "unknown", message: "x" }).error);
  assert.ok(help.validateHelpInquiry({ category: "howto", message: "  " }).error);
  assert.ok(help.validateHelpInquiry({ category: "howto", message: "あ".repeat(2001) }).error);
});

test("ヘルプ問い合わせメール: 運営宛て・返信先は送信者・内容入り", () => {
  const m = mail.helpInquiryMail({
    email: "shop@example.jp",
    companyName: "テスト商店",
    planName: "ライト",
    category: "trouble",
    categoryLabel: "不具合・うまくいかない",
    message: "画像が上がりません\nよろしくお願いします",
  });
  assert.ok(m.to.includes("info@dx-taro.com"));
  assert.strictEqual(m.replyTo, "shop@example.jp");
  assert.ok(m.subject.includes("ヘルプ問い合わせ"));
  assert.ok(m.text.includes("画像が上がりません"));
  assert.ok(m.html.includes("画像が上がりません"));
  // 自動返信は送信者宛て
  const ar = mail.helpInquiryAutoReplyMail({
    email: "shop@example.jp", contactName: "山田",
    categoryLabel: "不具合・うまくいかない", message: "画像が上がりません",
  });
  assert.strictEqual(ar.to, "shop@example.jp");
  assert.strictEqual(ar.replyTo, "info@dx-taro.com");
  assert.ok(ar.subject.includes("受け付けました"));
  assert.ok(ar.text.includes("画像が上がりません"));
  const billing = read("functions/billing.js");
  assert.ok(billing.includes("helpInquiryAutoReplyMail"));
});

test("コンソール: ヘルプ入口・AI接続案内・FAQ・問い合わせフォームがある", () => {
  const html = read("public/index.html");
  assert.ok(html.includes('id="helpBtn"'));
  assert.ok(html.includes('id="helpModal"'));
  assert.ok(html.includes("まずは、あなたのAIに聞いてください"));
  assert.ok(html.includes("よくある質問"));
  assert.ok(html.includes('id="helpSendBtn"'));
  assert.ok(html.includes("/billing/help-inquiry"));
  // システムがAI APIを呼ぶ形ではない（案内は接続一式の受け渡し）
  assert.ok(html.includes("接続用URLをそのままコピーして"));
});

test("退会: 期間末解約の明記と取り消しボタン", () => {
  const html = read("public/index.html");
  assert.ok(html.includes("退会してもすぐには止まりません"));
  assert.ok(html.includes("次の支払い日で課金が止まり"));
  assert.ok(html.includes("契約終了後30日間データを保持し、その後削除します"));
  assert.ok(html.includes('id="cancelUndoBtn"'));
  assert.ok(html.includes("/billing/cancel-undo"));
  const cancelHtml = read("public/cancel.html");
  assert.ok(cancelHtml.includes("次の支払い日で課金が止まります"));
  assert.ok(cancelHtml.includes("契約終了後30日間データを保持し、その後削除します"));
});

test("フルコンシェルジュ: open-help は開いて見せるだけ", () => {
  const index = read("functions/index.js");
  assert.ok(index.includes('"open-help": {}'));
  assert.ok(index.includes('"close-help": {}'));
  const manual = read("public/ai-manual.html");
  assert.ok(manual.includes("ヘルプと解約の案内"));
  assert.ok(manual.includes("open-help"));
});
