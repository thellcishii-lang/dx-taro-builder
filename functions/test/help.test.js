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
  assert.ok(html.includes("AI連携URLを発行"));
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

test("コンソール: 言語切替はヘッダー、ヘルプは操作ページ右下でプレビューでは出ない", () => {
  const html = read("public/index.html");
  const i18n = read("public/i18n.js");
  // 言語切替の置き場所はヘッダーの中（ヘルプがあった場所）
  assert.ok(html.indexOf('id="langSwitcherSlot"') < html.indexOf("</header>"));
  assert.ok(i18n.includes('getElementById("langSwitcherSlot")'));
  // 言語ボタンは現在の言語名だけの小さいボタン（selectは最長選択肢の幅で広がる）
  assert.ok(!i18n.includes('createElement("select")'));
  assert.ok(i18n.includes("height:26px"));
  assert.ok(i18n.includes("height:24px!important"));
  // 古いi18n.jsがキャッシュに残っても、ヘッダー側CSSで小さく抑える
  assert.ok(html.includes("#langSwitcherSlot [data-dx-lang-switcher]{ height:26px !important;"));
  // 古いi18n.jsがブラウザキャッシュに残ると直らないので、版付きURL＋no-cacheにする
  assert.ok(html.includes('/i18n.js?v='));
  assert.ok(read("firebase.json").includes('"/i18n.js"'));
  // ヘルプボタンはヘッダーの外・右下固定。大きいプレビューとログインでは出さない
  assert.ok(html.indexOf('id="helpBtn"') > html.indexOf("</header>"));
  assert.ok(html.includes("#helpBtn{ position:fixed; right:16px;"));
  assert.ok(html.includes("body.large-preview-open #helpBtn, body.auth-view #helpBtn{ display:none; }"));
  assert.ok(html.includes('document.body.classList.add("large-preview-open")'));
  assert.ok(html.includes('document.body.classList.remove("large-preview-open")'));
  // ヘルプモーダルは画面切替で隠れる場所（sitesViewの中）に置かない。
  // 編集画面でヘルプを押しても何も出なかった原因はこれ。
  assert.ok(html.indexOf('id="helpModal"') > html.indexOf("</main>"));
  // 「AI窓口を開く」はサイト一覧側へ切り替えてからスクロールする
  assert.ok(html.includes('show("sitesView"); // AI窓口カードはサイト一覧側にある'));
});
