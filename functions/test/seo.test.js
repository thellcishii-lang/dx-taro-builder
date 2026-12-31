// Google Search Console / GA4 連携（lib/seo.js）と readiness のSEO項目のテスト。
// 実Googleアカウントは使わず、fetchモックで応答パースを確かめる。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const seo = require("../lib/seo");
const { readinessCheck } = require("../lib/readiness");

const root = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const CONFIG = {
  clientId: "client-id",
  clientSecret: "client-secret",
  encryptionKey: "test-encryption-key",
  redirectUri: "https://dx-taro.web.app/api/v1/google/callback",
  configured: true,
};

function jsonResponse(data, ok = true, status = 200) {
  return { ok, status, text: async () => JSON.stringify(data) };
}

test("設定: 環境変数が揃わないと configured=false、既定リダイレクトURI", () => {
  assert.equal(seo.getConfig({}).configured, false);
  assert.equal(seo.getConfig({ GOOGLE_OAUTH_CLIENT_ID: "a" }).configured, false);
  const c = seo.getConfig({
    GOOGLE_OAUTH_CLIENT_ID: "a",
    GOOGLE_OAUTH_CLIENT_SECRET: "b",
    GOOGLE_TOKEN_ENCRYPTION_KEY: "c",
  });
  assert.equal(c.configured, true);
  assert.equal(c.redirectUri, "https://dx-taro.web.app/api/v1/google/callback");
});

test("暗号化往復: AES-256-GCM、平文が含まれず、違う鍵では復号できない", () => {
  const plain = "refresh-token-value";
  const enc = seo.encryptToken(plain, "key-1");
  assert.ok(!enc.includes(plain));
  assert.equal(seo.decryptToken(enc, "key-1"), plain);
  assert.throws(() => seo.decryptToken(enc, "key-2"));
  // IVが毎回変わるので同じ平文でも暗号文は変わる
  assert.notEqual(seo.encryptToken(plain, "key-1"), enc);
});

test("認可URL: offline・consent・読み取りスコープ・state", () => {
  const url = new URL(seo.buildAuthUrl(CONFIG, "state-123"));
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("prompt"), "consent");
  assert.equal(url.searchParams.get("state"), "state-123");
  assert.equal(url.searchParams.get("redirect_uri"), CONFIG.redirectUri);
  const scope = url.searchParams.get("scope");
  assert.match(scope, /webmasters\.readonly/);
  assert.match(scope, /analytics\.readonly/);
  assert.match(scope, /openid/);
  assert.match(scope, /email/);
});

test("期間計算: 終了日=3日前、直近28日 vs 前28日で隙間なし", () => {
  // 2026-12-27 12:00 JST
  const p = seo.computePeriods(new Date("2026-12-27T03:00:00Z"));
  assert.deepEqual(p.current, { start: "2026-11-27", end: "2026-12-24" });
  assert.deepEqual(p.previous, { start: "2026-10-30", end: "2026-11-26" });
});

test("findings: クリック急落・低CTR・あと少し・未インデックス・サイトマップエラー", () => {
  const findings = seo.buildFindings({
    gsc: {
      totals: { clicks: 40, impressions: 1000, ctr: 0.04, position: 8 },
      previousTotals: { clicks: 100, impressions: 1200, ctr: 0.08, position: 6 },
      queries: [
        { query: "ラーメン 川越", clicks: 1, impressions: 500, ctr: 0.002, position: 9 },
        { query: "麺屋 来訪軒", clicks: 5, impressions: 80, ctr: 0.06, position: 6.5 },
        { query: "小さいクエリ", clicks: 0, impressions: 10, ctr: 0, position: 5 },
      ],
      pages: [],
      sitemaps: [{ path: "https://example.com/sitemap.xml", errors: 2, warnings: 0 }],
      indexChecks: [
        { url: "https://example.com/menu", indexed: false, verdict: "NEUTRAL", coverageState: "検出 - インデックス未登録" },
        { url: "https://example.com/", indexed: true, verdict: "PASS", googleCanonical: "https://example.com/", userCanonical: "https://example.com/" },
      ],
    },
    ga: {
      totals: {}, previousTotals: {},
      channels: [{ channel: "Organic Search", sessions: 50, previousSessions: 100 }],
      landingPages: [{ landingPage: "/menu", sessions: 200, engagedSessions: 20 }],
    },
  });
  const ids = findings.map((f) => f.id);
  assert.ok(ids.includes("gsc-click-drop"));
  assert.ok(ids.some((i) => i.startsWith("gsc-low-ctr:")));
  assert.ok(ids.some((i) => i.startsWith("gsc-almost:")));
  assert.ok(!ids.some((i) => i.includes("小さいクエリ")));
  assert.ok(ids.some((i) => i.startsWith("gsc-not-indexed:")));
  assert.ok(ids.some((i) => i.startsWith("gsc-sitemap-error:")));
  assert.ok(ids.includes("ga-organic-drop"));
  assert.ok(ids.some((i) => i.startsWith("ga-weak-landing:")));
  for (const f of findings) {
    assert.ok(["high", "medium", "low"].includes(f.severity));
    assert.ok(f.title && f.evidence && f.suggestion);
  }
  // high が先頭に来る
  assert.equal(findings[0].severity, "high");
  // 問題が無ければ空
  assert.deepEqual(seo.buildFindings({ gsc: null, ga: null }), []);
  assert.deepEqual(seo.buildFindings({
    gsc: {
      totals: { clicks: 100 }, previousTotals: { clicks: 90 },
      queries: [], sitemaps: [], indexChecks: [],
    },
  }), []);
});

test("sitemap/robots生成: XMLエスケープ、noindex除外、重複除外", () => {
  const xml = seo.buildSitemapXml("https://dx-taro.web.app/s/abc/", [
    { path: "/", html: "<title>トップ</title>" },
    { path: "/menu?a=1&b=2", html: "" },
    { path: "/menu?a=1&b=2", html: "" },
    { path: "/secret", html: '<meta name="robots" content="noindex">' },
    { path: "access", html: "" },
  ]);
  assert.match(xml, /<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<loc>https:\/\/dx-taro\.web\.app\/s\/abc\/<\/loc>/);
  assert.match(xml, /menu\?a=1&amp;b=2/);
  assert.equal((xml.match(/menu\?a=1/g) || []).length, 1);
  assert.ok(!xml.includes("secret"));
  assert.match(xml, /<loc>https:\/\/dx-taro\.web\.app\/s\/abc\/access<\/loc>/);
  assert.equal(
    seo.buildRobotsTxt("https://dx-taro.web.app/s/abc/sitemap.xml"),
    "User-agent: *\nAllow: /\nSitemap: https://dx-taro.web.app/s/abc/sitemap.xml\n");
});

test("llms.txt生成: ページ毎のtitle/description、noindex除外、重複除外", () => {
  const txt = seo.buildLlmsTxt("https://dx-taro.web.app/s/abc/", "まる八", [
    { path: "/", html: "<title>まる八トップ</title><meta name=\"description\" content=\"今日の特売\">" },
    { path: "/menu", html: "<title>メニュー</title><h1>お品書き</h1>" },
    { path: "/menu", html: "<title>重複</title>" },
    { path: "/secret", html: '<meta name="robots" content="noindex"><title>秘密</title>' },
    { path: "access", html: "" },
  ]);
  assert.match(txt, /^# まる八\n/);
  assert.match(txt, /- \[まる八トップ\]\(https:\/\/dx-taro\.web\.app\/s\/abc\/\)\: 今日の特売/);
  assert.match(txt, /- \[メニュー\]\(https:\/\/dx-taro\.web\.app\/s\/abc\/menu\)\: お品書き/);
  assert.ok(!txt.includes("重複"));
  assert.ok(!txt.includes("秘密"));
  assert.match(txt, /Sitemap: https:\/\/dx-taro\.web\.app\/s\/abc\/sitemap\.xml/);
});

test("自動選択: 公開URL一致のGSC、測定ID一致のGA", () => {
  assert.equal(seo.matchGscProperty([
    { siteUrl: "https://example.com/" },
    { siteUrl: "https://dx-taro.web.app/s/abc/" },
  ], "https://dx-taro.web.app/s/abc/"), "https://dx-taro.web.app/s/abc/");
  assert.equal(seo.matchGscProperty([
    { siteUrl: "https://dx-taro.web.app/" },
  ], "https://dx-taro.web.app/s/abc/"), "https://dx-taro.web.app/");
  assert.equal(seo.matchGscProperty([{ siteUrl: "sc-domain:example.com" }],
    "https://dx-taro.web.app/s/abc/"), null);
  assert.equal(seo.matchGaProperty([
    { propertyId: "111", measurementIds: ["G-OTHER"] },
    { propertyId: "222", measurementIds: ["G-ABC123"] },
  ], "G-ABC123"), "222");
  assert.equal(seo.matchGaProperty([], "G-ABC123"), null);
});

test("fetchモック: GSC/GA応答パースとレポート組み立て", async () => {
  const calls = [];
  const fetchFn = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url.includes("/webmasters/v3/sites") && url.endsWith("/sites")) {
      return jsonResponse({ siteEntry: [{ siteUrl: "https://dx-taro.web.app/s/abc/", permissionLevel: "siteOwner" }] });
    }
    if (url.includes("searchAnalytics/query")) {
      const body = JSON.parse(opts.body);
      if (!body.dimensions) {
        const prev = body.startDate < "2026-11-01";
        return jsonResponse({ rows: [{ clicks: prev ? 100 : 40, impressions: 1000, ctr: 0.04, position: 8 }] });
      }
      if (body.dimensions.length === 2) {
        return jsonResponse({ rows: [{ keys: ["ラーメン", "https://dx-taro.web.app/s/abc/menu"], clicks: 1, impressions: 500, ctr: 0.002, position: 9 }] });
      }
      if (body.dimensions[0] === "query") {
        return jsonResponse({ rows: [{ keys: ["ラーメン"], clicks: 1, impressions: 500, ctr: 0.002, position: 9 }] });
      }
      return jsonResponse({ rows: [{ keys: ["https://dx-taro.web.app/s/abc/"], clicks: 40, impressions: 900, ctr: 0.04, position: 7 }] });
    }
    if (url.includes("/sitemaps")) {
      return jsonResponse({ sitemap: [{ path: "https://dx-taro.web.app/s/abc/sitemap.xml", errors: "0", warnings: "1" }] });
    }
    if (url.includes("urlInspection")) {
      return jsonResponse({ inspectionResult: { indexStatusResult: {
        verdict: "PASS", coverageState: "送信して登録されました",
        googleCanonical: "https://dx-taro.web.app/s/abc/",
        userCanonical: "https://dx-taro.web.app/s/abc/",
      } } });
    }
    if (url.includes("accountSummaries")) {
      return jsonResponse({ accountSummaries: [{
        displayName: "店のアカウント",
        propertySummaries: [{ property: "properties/222", displayName: "店のサイト" }],
      }] });
    }
    if (url.includes("dataStreams")) {
      return jsonResponse({ dataStreams: [{ webStreamData: { measurementId: "G-ABC123" } }] });
    }
    if (url.includes(":runReport")) {
      const body = JSON.parse(opts.body);
      const dims = (body.dimensions || []).map((d) => d.name);
      if (dims.includes("sessionDefaultChannelGroup")) {
        return jsonResponse({ rows: [
          { dimensionValues: [{ value: "current" }, { value: "Organic Search" }],
            metricValues: [{ value: "50" }, { value: "45" }, { value: "120" }, { value: "30" }] },
          { dimensionValues: [{ value: "previous" }, { value: "Organic Search" }],
            metricValues: [{ value: "100" }, { value: "90" }, { value: "240" }, { value: "60" }] },
        ] });
      }
      if (dims.includes("landingPagePlusQueryString")) {
        return jsonResponse({ rows: [
          { dimensionValues: [{ value: "/" }],
            metricValues: [{ value: "80" }, { value: "70" }, { value: "200" }, { value: "50" }] },
        ] });
      }
      if (dims.length === 1 && dims[0] === "pagePath") {
        return jsonResponse({ rows: [
          { dimensionValues: [{ value: "/contact" }],
            metricValues: [{ value: "30" }, { value: "25" }, { value: "40" }, { value: "20" }] },
          { dimensionValues: [{ value: "/menu" }],
            metricValues: [{ value: "90" }, { value: "80" }, { value: "150" }, { value: "40" }] },
          { dimensionValues: [{ value: "/" }],
            metricValues: [{ value: "70" }, { value: "65" }, { value: "90" }, { value: "50" }] },
        ] });
      }
      if (dims.length === 1 && dims[0] === "eventName") {
        return jsonResponse({ rows: [
          ["dx_goal_page_view", "12", "10"],
          ["dx_goal_inquiry", "12", "10"],
          ["dx_scroll_25", "100", "80"],
          ["dx_scroll_90", "10", "9"],
          ["dx_visit_1", "70", "70"],
          ["dx_visit_4_5", "8", "8"],
        ].map(([name, count, users]) => ({
          dimensionValues: [{ value: name }],
          metricValues: [{ value: count }, { value: users }],
        })) });
      }
      if (dims.includes("eventName") && dims.includes("pagePath")) {
        const matchType = body.dimensionFilter && body.dimensionFilter.filter
          && body.dimensionFilter.filter.stringFilter
          && body.dimensionFilter.filter.stringFilter.matchType;
        if (matchType === "BEGINS_WITH") {
          return jsonResponse({ rows: [
            ["dx_goal_page_view", "/contact", "12", "10"],
            ["dx_goal_inquiry", "/contact", "12", "10"],
            ["dx_form_submit", "/contact", "3", "3"],
            ["dx_scroll_25", "/menu", "100", "80"],
            ["dx_scroll_90", "/menu", "10", "9"],
            ["dx_cta_click", "/", "7", "7"],
            ["dx_visit_1", "/", "70", "70"],
            ["dx_visit_4_5", "/", "8", "8"],
          ].map(([name, pagePath, count, users]) => ({
            dimensionValues: [{ value: name }, { value: pagePath }],
            metricValues: [{ value: count }, { value: users }],
          })) });
        }
        return jsonResponse({ rows: [
          { dimensionValues: [{ value: "dx_goal_page_view" }, { value: "/contact" }],
            metricValues: [{ value: "12" }, { value: "10" }] },
        ] });
      }
      if (dims.includes("newVsReturning")) {
        return jsonResponse({ rows: [
          { dimensionValues: [{ value: "new" }],
            metricValues: [{ value: "80" }, { value: "75" }, { value: "180" }, { value: "50" }] },
          { dimensionValues: [{ value: "returning" }],
            metricValues: [{ value: "40" }, { value: "25" }, { value: "120" }, { value: "30" }] },
        ] });
      }
      return jsonResponse({ rows: [
        { dimensionValues: [{ value: "current" }],
          metricValues: [{ value: "120" }, { value: "100" }, { value: "300" }, { value: "80" }] },
        { dimensionValues: [{ value: "previous" }],
          metricValues: [{ value: "200" }, { value: "170" }, { value: "500" }, { value: "140" }] },
      ] });
    }
    throw new Error(`unexpected url: ${url}`);
  };

  const gscProps = await seo.listGscProperties(fetchFn, "token");
  assert.deepEqual(gscProps, [{ siteUrl: "https://dx-taro.web.app/s/abc/", permissionLevel: "siteOwner" }]);
  const gaProps = await seo.listGaProperties(fetchFn, "token");
  assert.deepEqual(gaProps, [{
    propertyId: "222", displayName: "店のサイト",
    accountName: "店のアカウント", measurementIds: ["G-ABC123"],
  }]);

  const periods = seo.computePeriods(new Date("2026-12-27T03:00:00Z"));
  const report = await seo.buildReport({
    fetchFn,
    accessToken: "token",
    gscSiteUrl: "https://dx-taro.web.app/s/abc/",
    gaPropertyId: "222",
    periods,
    inspectionUrls: ["https://dx-taro.web.app/s/abc/"],
    now: new Date("2026-12-27T03:00:00Z"),
  });
  assert.equal(report.gsc.totals.clicks, 40);
  assert.equal(report.gsc.previousTotals.clicks, 100);
  assert.equal(report.gsc.queries[0].query, "ラーメン");
  assert.equal(report.gsc.indexChecks[0].indexed, true);
  assert.equal(report.ga.totals.sessions, 120);
  assert.equal(report.ga.previousTotals.sessions, 200);
  assert.equal(report.ga.channels[0].previousSessions, 100);
  assert.equal(report.ga.landingPages[0].landingPage, "/");
  assert.equal(report.ga.pages[0].pagePath, "/contact");
  assert.deepEqual(report.gsc.queryPages[0], {
    query: "ラーメン", page: "https://dx-taro.web.app/s/abc/menu",
    clicks: 1, impressions: 500, ctr: 0.002, position: 9,
  });
  const menu = report.ga.pageBreakdown.find((x) => x.pagePath === "/menu");
  assert.equal(menu.screenPageViews, 150);
  assert.equal(menu.scrollDepths.find((x) => x.depth === 25).eventCount, 100);
  assert.equal(menu.scroll90Rate, 0.1);
  const contact = report.ga.pageBreakdown.find((x) => x.pagePath === "/contact");
  assert.equal(contact.goalArrivals, 12);
  assert.equal(contact.goalByType.inquiry, 12);
  assert.equal(contact.formSubmits, 3);
  const home = report.ga.pageBreakdown.find((x) => x.pagePath === "/");
  assert.equal(home.ctaClicks, 7);
  assert.equal(home.firstVisits, 70);
  assert.equal(home.returningVisits, 8);
  assert.ok(report.findings.some((f) => f.id === "ga-scroll-drop:/menu"));
  assert.ok(report.findings.some((f) => f.id === "ga-page-no-action:/menu"));
  assert.equal(report.ga.goalPages[0].eventCount, 12);
  assert.equal(report.ga.scrollDepths.find((x) => x.depth === 90).eventCount, 10);
  assert.equal(report.ga.visitBuckets.find((x) => x.bucket === "4_5").eventCount, 8);
  assert.equal(report.ga.visitorTypes.find((x) => x.type === "returning").sessions, 40);
  assert.ok(!report.findings.some((f) => f.id === "ga-scroll-drop"));
  assert.deepEqual(report.errors, []);
  assert.ok(report.findings.some((f) => f.id === "gsc-click-drop"));
  assert.ok(report.findings.some((f) => f.id === "ga-organic-drop"));
  // Authorizationヘッダーが付いている
  assert.ok(calls.every((c) => !c.opts.headers || c.opts.headers.Authorization === "Bearer token"));
});

test("fetchモック: 片方の取得失敗はerrorsに入り、もう片方は返る", async () => {
  const fetchFn = async (url) => {
    if (url.includes("searchAnalytics")) return jsonResponse({ error: { message: "nope" } }, false, 403);
    if (url.includes(":runReport")) return jsonResponse({ rows: [] });
    return jsonResponse({});
  };
  const report = await seo.buildReport({
    fetchFn, accessToken: "t", gscSiteUrl: "https://example.com/", gaPropertyId: "1",
    periods: seo.computePeriods(),
  });
  assert.equal(report.gsc, null);
  assert.ok(report.ga);
  assert.equal(report.errors.length, 1);
});

test("readiness: 公開済みで未連携なら seo-connection（ask）、連携済みなら出ない", () => {
  const pages = [{ title: "トップ", path: "/", html: "<title>店</title><h1>店</h1>営業時間 住所 〒123-4567" }];
  const base = { name: "店", kind: "production", industry: "restaurant", gaMeasurementId: "G-ABC123", gscVerificationCode: "code", googleConfigured: true };
  const notConnected = readinessCheck({ site: { ...base, status: "published", googleConnected: false }, pages });
  const item = notConnected.missing.find((m) => m.id === "seo-connection");
  assert.ok(item);
  assert.equal(item.severity, "ask");
  const connected = readinessCheck({ site: { ...base, status: "published", googleConnected: true, gscSiteUrl: "https://example.com/", gaPropertyId: "222" }, pages });
  assert.ok(!connected.missing.some((m) => m.id === "seo-connection"));
  const draft = readinessCheck({ site: { ...base, status: "draft", googleConnected: false }, pages });
  assert.ok(!draft.missing.some((m) => m.id === "seo-connection"));
});

test("readiness: SEO土台チェックは集計件数で指摘する", () => {
  const imgs = Array.from({ length: 6 }, () => '<img src="a.jpg">').join("");
  const pages = [
    { title: "", path: "/", html: `<html><head></head><body>${imgs}営業時間 住所</body></html>` },
    { title: "メニュー", path: "/menu", html: '<title>メニュー</title><meta name="robots" content="noindex"><h1>メニュー</h1>' },
  ];
  const { missing } = readinessCheck({
    site: { name: "店", status: "published", kind: "production", industry: "restaurant", googleConnected: true },
    pages,
  });
  const byId = Object.fromEntries(missing.map((m) => [m.id, m]));
  assert.match(byId["seo-title"].title, /1件/);
  assert.match(byId["seo-description"].title, /2件/);
  assert.ok(byId["seo-og"]);
  assert.match(byId["seo-h1"].title, /1件/);
  assert.match(byId["seo-img-alt"].title, /6件/);
  assert.equal(byId["seo-noindex"].severity, "should");
  assert.match(byId["seo-noindex"].why, /\/menu/);
});

test("配線: ルート・スケジュール・rewrites・rulesが入っている", () => {
  const api = read("functions/index.js");
  assert.match(api, /api\/v1\/google\/callback/);
  assert.match(api, /seg0\[5\] === "seo"/);
  assert.match(api, /"seo-report"/);
  assert.match(api, /"seo-sync"/);
  assert.match(api, /exports\.seoWeeklySync = onSchedule/);
  assert.match(api, /collectionGroup\("googleConnection"\)/);
  assert.match(api, /googleConnected:/);
  const firebaseJson = JSON.parse(read("firebase.json"));
  const sources = firebaseJson.hosting.rewrites.map((r) => r.source);
  assert.ok(sources.indexOf("/s/*/sitemap.xml") < sources.indexOf("/s/**"));
  assert.ok(sources.indexOf("/s/*/robots.txt") < sources.indexOf("/s/**"));
  const rules = read("firestore.rules");
  assert.match(rules, /match \/googleConnection\/\{docId\} \{\s*allow read, write: if false;/);
  assert.match(rules, /match \/seoReports\/\{docId\} \{\s*allow read, write: if false;/);
  assert.match(rules, /match \/googleOAuthStates\/\{stateId\} \{\s*allow read, write: if false;/);
});

test("readiness: SEOの中身（重複・長さ・構造化データ）も指摘する", () => {
  const longDesc = "あ".repeat(200);
  const pages = [
    { title: "飯能店", path: "/", html: `<title>飯能市の八百屋</title><meta name="description" content="${longDesc}"><h1>野菜は飯能で</h1>営業時間 住所` },
    { title: "飯能店2", path: "/menu", html: `<title>飯能市の八百屋</title><meta name="description" content="${longDesc}"><h1>品ぞろえ</h1>` },
  ];
  const { missing } = readinessCheck({
    site: { name: "店", status: "published", kind: "production", industry: "restaurant", googleConnected: true },
    pages,
  });
  const byId = Object.fromEntries(missing.map((m) => [m.id, m]));
  assert.match(byId["seo-title-duplicate"].title, /2件/);
  assert.match(byId["seo-description-length"].title, /2件/);
  assert.match(byId["seo-description-duplicate"].title, /2件/);
  assert.ok(byId["seo-structured-data"]);
  assert.match(byId["seo-structured-data"].suggestion, /でっち上げない/);
});

test("書いた事と実装: 未設定時に「常に監視できます」と言わせない／llms rewrite順", () => {
  const api = read("functions/index.js");
  const notConfigured = api.slice(api.indexOf("if (!status.configured)"), api.indexOf("} else if (!status.connected)"));
  assert.match(notConfigured, /「常に監視できます」とは言わず/);
  assert.doesNotMatch(notConfigured, /常に監視して、状況把握から改善案まで出せますよ」と示唆/);
  const manual = read("public/ai-manual.html");
  assert.match(manual, /青果店・果物屋・近くの八百屋/);
  assert.match(manual, /110〜130文字目安/);
  const firebaseJson = JSON.parse(read("firebase.json"));
  const sources = firebaseJson.hosting.rewrites.map((r) => r.source);
  assert.ok(sources.indexOf("/s/*/llms.txt") >= 0);
  assert.ok(sources.indexOf("/s/*/llms.txt") < sources.indexOf("/s/**"));
});
