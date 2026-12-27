// 言語切替（ja/en/de/fr/it/ko/zh）のテスト。
// 日本語デフォルトは従来文面のまま、他言語は辞書で出し分ける。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const front = require("../../public/i18n.js");
const back = require("../lib/i18n");
const mail = require("../lib/mail");
const connect = require("../lib/connect-link");

const read = (p) => fs.readFileSync(path.join(__dirname, p), "utf8");

test("言語決定は ?lang= → 保存値 → ブラウザ言語 → ja の順", () => {
  assert.equal(front.resolveLang("?lang=de", "en", "ja-JP"), "de");
  assert.equal(front.resolveLang("", "ko", "en-US"), "ko");
  assert.equal(front.resolveLang("", "", "fr-FR"), "fr");
  assert.equal(front.resolveLang("?lang=xx", "", "xx-YY"), "ja");
  assert.equal(front.resolveLang("", "", "zh-TW"), "zh");
  assert.equal(back.langFromAcceptLanguage("de-DE,de;q=0.9,en;q=0.8"), "de");
  assert.equal(back.langFromAcceptLanguage("xx, it;q=0.5"), "it");
  assert.equal(back.normalizeLang("EN-us"), "en");
  assert.equal(back.normalizeLang("pt"), null);
});

test("製品名は言語ごとの統一案（日本語は従来のまま）", () => {
  const expected = {
    ja: "じぶんでサイト作成",
    en: "BUiLD YOUR SiTE YOURSELF",
    de: "Mach deine Website selbst",
    fr: "Crée ton site toi-même",
    it: "Crea il tuo sito da te",
    ko: "내 사이트 직접 만들기",
    zh: "自己做网站",
  };
  assert.deepEqual(front.PRODUCT_NAMES, expected);
  assert.deepEqual(back.PRODUCT_NAMES, expected);
  assert.equal(back.productName("en"), "DX-taro BUiLD YOUR SiTE YOURSELF");
  assert.equal(back.productName("ja"), "DX-taro じぶんでサイト作成");
  assert.equal(front.translateString("fr", "じぶんでサイト作成"), "Crée ton site toi-même");
  assert.equal(front.translateString("ja", "じぶんでサイト作成"), "じぶんでサイト作成");
});

test("フロント辞書は全行7言語そろい、重複キーが無い", () => {
  assert.ok(front.ENTRIES.length >= 300, `entries=${front.ENTRIES.length}`);
  const seen = new Set();
  for (const row of front.ENTRIES) {
    assert.equal(row.length, 7, row[0]);
    assert.ok(row.every((v) => typeof v === "string" && v.length > 0), row[0]);
    assert.ok(!seen.has(row[0]), `dup: ${row[0]}`);
    seen.add(row[0]);
  }
  assert.equal(front.translateString("en", "ログイン"), "Log in");
  assert.equal(front.translateString("ko", "注文する"), "주문하기");
  assert.equal(front.translateString("zh", "未読 3件"), "未读 3 条");
  assert.equal(front.translateString("ja", "ログイン"), "ログイン");
});

test("対象画面すべてに共通 i18n スクリプトが入っている", () => {
  for (const f of ["index.html", "signup.html", "signup-complete.html", "shop.html", "ai-connect.html"]) {
    assert.ok(/<script src="\/i18n\.js(\?v=[^"]+)?" defer><\/script>/.test(read(`../../public/${f}`)), f);
  }
  // ai-manual は日本語のまま
  assert.ok(!read("../../public/ai-manual.html").includes("/i18n.js"));
  // 申込み時に言語を送り、サーバーが保存してメールに出し分ける
  assert.ok(read("../../public/signup.html").includes("window.DXI18N.lang"));
  const billing = read("../billing.js");
  assert.ok(billing.includes("lang: i18n.normalizeLang(body.lang)"));
  assert.ok(billing.includes("lang: data.lang"));
});

test("主要メールは言語で出し分け、日本語は従来文面", () => {
  const app = { companyName: "Acme", contactName: "Ann", email: "a@example.com", planName: "Light" };
  assert.equal(mail.receivedMail({ ...app, lang: "ja" }).subject, "お申し込みを受け付けました");
  assert.equal(mail.receivedMail(app).subject, "お申し込みを受け付けました");
  const en = mail.activatedMail({ ...app, lang: "en" });
  assert.ok(en.subject.includes("getting started"));
  assert.ok(en.text.includes("DX-taro BUiLD YOUR SiTE YOURSELF"));
  assert.ok(en.html.includes('lang="en"'));
  const zh = mail.checkoutMail({ ...app, lang: "zh" }, "https://checkout.example/x");
  assert.equal(zh.subject, "付款说明");
  assert.ok(zh.text.includes("自己做网站"));
  for (const lang of ["de", "fr", "it", "ko"]) {
    const m = mail.receivedMail({ ...app, lang });
    assert.ok(!m.subject.includes("お申し込み"), lang);
    assert.ok(m.text.includes(back.productName(lang)), lang);
  }
  assert.ok(mail.cancelRequestMail({ ...app, lang: "fr" }, "https://example/c", 72).subject.includes("résiliation"));
  assert.ok(mail.receiptMail({ ...app, lang: "ko" }, { amountLabel: "¥3,800" }).subject.includes("영수증"));
});

test("AI連携URL表示は言語で出し分け、日本語は従来文面", () => {
  const token = "a".repeat(64);
  const ja = connect.connectLinkBody("dxk_x", token, { connected: true, sites: [], lang: "ja" });
  assert.ok(ja.includes("接続できています。DX-taro じぶんでサイト作成 AI窓口につながりました。"));
  const en = connect.connectLinkBody("dxk_x", token, { connected: true, sites: [], lang: "en" });
  assert.ok(en.includes("Connected."));
  assert.ok(en.includes("DX-taro BUiLD YOUR SiTE YOURSELF"));
  assert.ok(en.includes("GET https://dx-taro.web.app/connect/" + token + "/setup-status"));
  assert.ok(connect.connectLinkGoneBody("expired", "de").includes("abgelaufen"));
  assert.ok(connect.connectLinkGoneBody("expired").includes("期限切れ"));
  // 呼び出し側は保存言語 → ?lang= → Accept-Language の順で決める
  const index = read("../index.js");
  assert.ok(index.includes("langFromAcceptLanguage"));
  assert.ok(index.includes("lang: userLang || connectLang"));
});

test("管理画面・申込み画面の静的な説明文は全言語に訳がある", () => {
  // 説明文が辞書に無く日本語のまま出る、を再発させない。
  // ai-connect.html はAI向け案内なので対象外。
  const keys = new Set(front.ENTRIES.map((r) => r[0]));
  const unescape = (t) => t.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  for (const f of ["index.html", "signup.html", "signup-complete.html", "shop.html"]) {
    const body = read(`../../public/${f}`)
      .replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "");
    const vals = [...body.matchAll(/>([^<]+)</g)].map((m) => m[1])
      .concat([...body.matchAll(/(?:placeholder|title|aria-label)="([^"]+)"/g)].map((m) => m[1]));
    const missing = [...new Set(vals.map((t) => unescape(t).trim())
      .filter((t) => t && /[ぁ-んァ-ヶ一-龠]/.test(t) && !keys.has(t)))];
    assert.deepEqual(missing, [], `${f}: ${missing.slice(0, 5).join(" / ")}`);
  }
});
