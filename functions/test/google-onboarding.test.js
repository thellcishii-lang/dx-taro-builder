// 公開後のGSC・GA4登録をAIが一緒に進める案内と、おすすめ計測仕様の配線テスト。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { googleOnboarding } = require("../lib/google-onboarding");
const { readinessCheck } = require("../lib/readiness");

const root = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

test("公開直後・未登録: 決めた声かけと一緒に登録する手順を返す", () => {
  const o = googleOnboarding({
    siteId: "abc",
    publicUrl: "https://dx-taro.web.app/s/abc/",
    status: "published",
    configured: false,
  });
  assert.equal(o.stage, "needs_registration");
  assert.deepEqual(o.missing, ["GSC登録と所有権確認コード設定", "GA4登録と測定ID設定"]);
  assert.match(o.prompt, /まずGoogleに見つけてもらうためGSCの登録が必要です/);
  assert.match(o.prompt, /訪問者の動向を掴むためにGA4も一緒に登録/);
  assert.match(o.prompt, /やり方を説明しますので、一緒に登録していきましょう/);
  assert.match(o.prompt, /ページ毎に、申し込み・問い合わせページへの到達、どこまで見たか、何回目の訪問か/);
  assert.match(o.prompt, /オススメの仕様を提案しましょうか/);
  assert.doesNotMatch(o.prompt, /連携/);
  assert.ok(o.steps.some((s) => s.includes("https://dx-taro.web.app/s/abc/sitemap.xml")));
  assert.ok(o.steps.some((s) => s.includes("gscVerificationCode")));
  assert.ok(o.steps.some((s) => s.includes("gaMeasurementId")));
  assert.ok(o.steps.some((s) => s.includes("常に監視できます」とは言わない")));
  const events = o.measurementSpec.automatic.map((x) => x.event).join(" ");
  assert.match(events, /dx_goal_page_view/);
  assert.match(events, /dx_scroll_25/);
  assert.match(events, /dx_visit_11_plus/);
  assert.match(events, /dx_cta_click/);
  assert.match(events, /dx_form_submit/);
  assert.match(o.measurementSpec.perPage.label, /ページ毎/);
  assert.match(o.measurementSpec.perPage.detail, /検索側も、GSCの画面や書き出しでページ毎にどの検索語/);
  assert.ok(o.measurementSpec.automatic.every((x) => /ページ毎|どのページ/.test(x.detail)));
  assert.ok(o.measurementSpec.ga4Side.some((s) => s.includes("キーイベント")));
  assert.ok(o.measurementSpec.ga4Side.some((s) => s.includes("入力内容はGA4へ送りません")));
});

test("登録済みは registration_ready、連携の段階は無い", () => {
  const base = {
    siteId: "abc",
    publicUrl: "https://dx-taro.web.app/s/abc/",
    status: "published",
    gaMeasurementId: "G-ABC123XYZ9",
    gscVerificationCode: "code",
  };
  const ready = googleOnboarding(base);
  assert.equal(ready.stage, "registration_ready");
  assert.deepEqual(ready.missing, []);
  assert.match(ready.prompt, /登録と計測は始まっています/);
  assert.match(ready.prompt, /画面や書き出しを見せてください/);
  assert.match(ready.prompt, /ページ毎の到達・どこまで見たか・再訪/);
  assert.ok(!("readConnection" in ready));
  assert.ok(ready.steps.every((x) => !x.includes("Google連携ボタン")));
});

test("readiness: 片方だけ未登録でも公開後の登録を促す", () => {
  const pages = [{ title: "トップ", path: "/", html: "<title>店</title><h1>店</h1>営業時間 住所" }];
  const result = readinessCheck({
    site: {
      siteId: "abc",
      name: "店",
      status: "published",
      kind: "production",
      industry: "restaurant",
      publicUrl: "https://dx-taro.web.app/s/abc/",
      gaMeasurementId: "G-ABC123XYZ9",
      gscVerificationCode: null,
      googleConfigured: false,
      googleConnected: false,
    },
    pages,
  });
  const item = result.missing.find((m) => m.id === "analytics");
  assert.ok(item);
  assert.match(item.title, /GSCの登録がまだ/);
  assert.match(item.suggestion, /一緒に登録していきましょう/);
  assert.match(item.suggestion, /sitemap\.xml/);
});

test("配線: 公開・再接続・seo-report・コンソール・説明書が同じ案内を使う", () => {
  const api = read("functions/index.js");
  assert.match(api, /require\("\.\/lib\/google-onboarding"\)/);
  assert.match(api, /googleOnboarding: onboarding/);
  assert.match(api, /nextSteps: \[onboarding\.prompt, \.\.\.onboarding\.steps\]/);
  assert.match(api, /公開済みです。次にGSC・GA4登録を一緒に進めてください/);
  assert.match(api, /result\.googleOnboarding = googleOnboardingLib\.googleOnboarding/);

  const manual = read("public/ai-manual.html");
  assert.match(manual, /まずGoogleに見つけてもらうためGSCの登録が必要です/);
  assert.match(manual, /一緒に登録していきましょう/);
  assert.match(manual, /dx_goal_page_view/);
  assert.match(manual, /dx_scroll_25／50／75／90/);
  assert.match(manual, /dx_visit_1／2／3／4_5／6_10／11_plus/);
  assert.match(manual, /キーイベントに印付ける/);
  assert.match(manual, /googleOnboarding\.prompt／steps/);
  assert.match(manual, /画面や書き出しを見せてもらって/);
  assert.match(manual, /ページ毎に「どのページが、どの検索語で/);
  assert.doesNotMatch(manual, /Google連携ボタン/);

  const consoleHtml = read("public/index.html");
  assert.match(consoleHtml, /wasPublished/);
  assert.match(consoleHtml, /アクセス解析・検索の設定を開きますか/);
  assert.match(consoleHtml, /GSC・GA4を一緒に登録する/);
  assert.match(consoleHtml, /申し込み・問い合わせページへの到達/);
  assert.match(consoleHtml, /どこまで見たか/);
  assert.match(consoleHtml, /何回目の訪問か/);
  assert.match(consoleHtml, /公開後の流れ：GSC・GA4を一緒に登録する/);
  assert.match(consoleHtml, /画面や書き出しをAIに見せてください/);
  assert.doesNotMatch(consoleHtml, /seoGoogleBox/);
  assert.doesNotMatch(consoleHtml, /Google連携で検索・流入を見守る/);

  const view = read("public/view.html");
  assert.match(view, /dx-taro-ga-measurement/);
  assert.match(view, /dx_goal_page_view/);
  assert.match(view, /dx_scroll_/);
  assert.match(view, /dx_visit_/);
  assert.match(view, /dx_cta_click/);
  assert.match(view, /dx_form_submit/);
  assert.match(view, /dx_page_path/);
  assert.match(view, /const seoInject/);
  assert.match(view, /analyticsInject\(pageHtml, siteSnap\.data\(\), pagePath\)/);
});
