// アクセス解析・検索の設定（GA測定ID／Search Console所有権確認コード）のテスト。
// コンソールで保存 → sites ドキュメント → 公開ページ配信時（view.html）だけ
// head にタグ注入。保存HTML・プレビューには出ない。AI窓口 PATCH でも受け付ける。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const analytics = require("../lib/analytics");

const root = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const consoleHtml = read("public/index.html");
const view = read("public/view.html");
const manual = read("public/ai-manual.html");
const api = read("functions/index.js");

const GA = "G-ABC123XYZ9";
const GSC = "abcDEF123_-xyzABC456_-defGHI789jklMNOpqr";

test("GA測定ID: G-形式だけ受け、小文字は大文字化、空・nullは解除", () => {
  assert.deepEqual(analytics.normalizeGaMeasurementId(GA), { ok: true, value: GA });
  assert.deepEqual(analytics.normalizeGaMeasurementId("  g-abc123xyz9 "), { ok: true, value: GA });
  assert.deepEqual(analytics.normalizeGaMeasurementId(""), { ok: true, value: null });
  assert.deepEqual(analytics.normalizeGaMeasurementId(null), { ok: true, value: null });
  for (const bad of ["UA-123456-1", "ABC123XYZ9", "G-", "G-AB", "<script>gtag</script>", 123, {}]) {
    const v = analytics.normalizeGaMeasurementId(bad);
    assert.equal(v.ok, false, String(bad));
    assert.equal(v.code, "ga_measurement_id_invalid");
    assert.match(v.message, /G-/);
  }
});

test("GSC確認コード: コードだけでもmetaタグ全体でも受け、contentだけ抜き出す", () => {
  assert.deepEqual(analytics.normalizeGscVerificationCode(GSC), { ok: true, value: GSC });
  assert.deepEqual(
    analytics.normalizeGscVerificationCode(`<meta name="google-site-verification" content="${GSC}" />`),
    { ok: true, value: GSC });
  // 属性の順番・引用符が違っても読める
  assert.deepEqual(
    analytics.normalizeGscVerificationCode(`<meta content='${GSC}' name='google-site-verification'>`),
    { ok: true, value: GSC });
  assert.deepEqual(analytics.normalizeGscVerificationCode(""), { ok: true, value: null });
  assert.deepEqual(analytics.normalizeGscVerificationCode(null), { ok: true, value: null });
  for (const bad of ["short", "has space in it ok?", `<meta name="description" content="${GSC}">`,
                     `<meta name="google-site-verification">`, 123]) {
    const v = analytics.normalizeGscVerificationCode(bad);
    assert.equal(v.ok, false, String(bad));
    assert.equal(v.code, "gsc_verification_code_invalid");
  }
});

test("コンソール: お問い合わせカードの次にアクセス解析・検索の設定カード、保存先はsitesの2フィールド", () => {
  const at = (id) => consoleHtml.indexOf(`id="${id}"`);
  assert.ok(at("contactCard") < at("analyticsCard"));
  assert.ok(at("analyticsCard") < at("shopToggleCard"));
  const card = consoleHtml.slice(at("analyticsCard"), at("shopToggleCard"));
  assert.match(card, /アクセス解析・検索の設定/);
  assert.match(card, /id="gaMeasurementId"/);
  assert.match(card, /id="gscVerificationCode"/);
  assert.match(card, /id="analyticsSaveBtn"/);
  assert.match(card, /空欄で保存すると解除/);
  // 保存は updateDoc で sites ドキュメントの gaMeasurementId / gscVerificationCode
  assert.match(consoleHtml, /updateDoc\(doc\(db, "sites", currentSite\.id\), \{\s*\n\s*gaMeasurementId: ga\.value,\s*\n\s*gscVerificationCode: gsc\.value,/);
  // サイトを開いたら現在値を出す
  assert.match(consoleHtml, /renderAnalyticsSettings\(\);/);
  // プレビュー（コンソール）には gtag を入れない
  assert.doesNotMatch(consoleHtml, /googletagmanager/);
});

test("コンソールの判定はlibと同じ（形式違いは保存せず、metaタグは抜き出す）", () => {
  const src = consoleHtml.slice(
    consoleHtml.indexOf("function normalizeGaMeasurementId"),
    consoleHtml.indexOf("function renderAnalyticsSettings"));
  const ctx = {};
  vm.runInNewContext(src + "\nthis.ga = normalizeGaMeasurementId; this.gsc = normalizeGscVerificationCode;", ctx);
  assert.deepEqual({ ...ctx.ga(GA) }, { ok: true, value: GA });
  assert.equal(ctx.ga("UA-1").ok, false);
  assert.match(ctx.ga("UA-1").message, /保存していません/);
  assert.deepEqual({ ...ctx.ga("") }, { ok: true, value: null });
  assert.deepEqual({ ...ctx.gsc(`<meta name="google-site-verification" content="${GSC}" />`) },
    { ok: true, value: GSC });
  assert.equal(ctx.gsc("short").ok, false);
  assert.deepEqual({ ...ctx.gsc("") }, { ok: true, value: null });
});

function analyticsInject() {
  const src = view.slice(
    view.indexOf("const analyticsInject = "),
    view.indexOf("const html = analyticsInject"));
  const ctx = {};
  vm.runInNewContext(src + "\nthis.fn = analyticsInject;", ctx);
  return ctx.fn;
}

test("配信時注入: headにgtagと確認metaが入り、保存HTML自体は変えない作法", () => {
  const inject = analyticsInject();
  const page = "<!DOCTYPE html><html><head><title>t</title></head><body>本文</body></html>";
  const out = inject(page, { gaMeasurementId: GA, gscVerificationCode: GSC }, "/contact");
  const head = out.slice(out.indexOf("<head>"), out.indexOf("</head>"));
  assert.ok(head.includes(`<meta name="google-site-verification" content="${GSC}">`));
  assert.ok(head.includes(`<script async src="https://www.googletagmanager.com/gtag/js?id=${GA}"></script>`));
  assert.ok(head.includes(`gtag('config','${GA}',{page_path:"/contact",page_title:"t"})`));
  assert.ok(out.includes("本文"));
  assert.ok(out.includes('data-dx-taro-ga-measurement="1"'));
  assert.ok(out.includes("dx_goal_page_view"));
  assert.ok(out.includes('"dx_goal_"+goalType'));
  assert.ok(out.includes("dx_scroll_"));
  assert.ok(out.includes("dx_visit_"));
  assert.ok(out.includes("dx_cta_click"));
  assert.ok(out.includes("dx_form_submit"));
  assert.ok(out.includes('var pagePath="/contact"'));
  assert.ok(out.includes("p.dx_page_path=pagePath"));
  assert.ok(out.includes("p.page_title="));
  // 未設定・不正な保存値はそのまま（タグなし）
  assert.equal(inject(page, {}), page);
  assert.equal(inject(page, { gaMeasurementId: null, gscVerificationCode: null }), page);
  assert.equal(inject(page, { gaMeasurementId: '"><script>alert(1)</script>', gscVerificationCode: 'x" onload="y' }), page);
  // headが無いページでも落ちない
  const noHead = inject("<html><body>x</body></html>", { gaMeasurementId: GA });
  assert.ok(noHead.includes("<head>") && noHead.includes(GA));
  // view.html は siteSnap から読む
  assert.match(view, /analyticsInject\(pageHtml, siteSnap\.data\(\), pagePath\)/);
});

test("配信時注入: ページ側に既に同じID・同じ確認コードがあれば二重に入れない", () => {
  const inject = analyticsInject();
  const withGa = `<html><head><script async src="https://www.googletagmanager.com/gtag/js?id=${GA}"></script></head><body>x</body></html>`;
  const withGaOut = inject(withGa, { gaMeasurementId: GA }, "/");
  assert.equal((withGaOut.match(/googletagmanager\.com\/gtag\/js/g) || []).length, 1);
  assert.ok(withGaOut.includes('data-dx-taro-ga-measurement="1"'));
  const withGsc = `<html><head><meta name="google-site-verification" content="${GSC}"></head><body>x</body></html>`;
  assert.equal(inject(withGsc, { gscVerificationCode: GSC }), withGsc);
  // 別の確認コードが既にある場合は、設定したコードも入れる（所有権は複数持てる）
  const other = `<html><head><meta name="google-site-verification" content="otherCode1234567890abc"></head><body>x</body></html>`;
  assert.ok(inject(other, { gscVerificationCode: GSC }).includes(`content="${GSC}"`));
});

test("AI窓口: PATCH /sites/:id で2フィールドを受け、形式検証と解除がある", () => {
  assert.match(api, /require\("\.\/lib\/analytics"\)/);
  assert.match(api, /!\("gaMeasurementId" in body\) && !\("gscVerificationCode" in body\)/);
  assert.match(api, /analyticsLib\.normalizeGaMeasurementId\(body\.gaMeasurementId\)/);
  assert.match(api, /analyticsLib\.normalizeGscVerificationCode\(body\.gscVerificationCode\)/);
  assert.match(api, /patch\.gaMeasurementId = v\.value;/);
  assert.match(api, /patch\.gscVerificationCode = v\.value;/);
  // 現在値はサイト一覧でも返る（AIが確認できる）
  assert.match(api, /gaMeasurementId: d\.data\(\)\.gaMeasurementId \|\| null/);
  assert.match(api, /gscVerificationCode: d\.data\(\)\.gscVerificationCode \|\| null/);
});

test("AI説明書: 渡されたら設定・勝手に作らない・設定場所の案内がある", () => {
  assert.match(manual, /"gaMeasurementId": "G-XXXXXXXXXX"/);
  assert.match(manual, /"gscVerificationCode"/);
  assert.match(manual, /勝手に作ったり推測したりしないでください/);
  assert.match(manual, /サイト設定の「アクセス解析・検索の設定」カード/);
  assert.match(manual, /ページHTMLに gtag や確認用metaタグを直接書く必要はありません/);
});
