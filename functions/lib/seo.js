// Google Search Console / GA4 連携（読み取り専用）の純粋ロジック＋API呼び出し。
// OAuth設定は環境変数 GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET /
// GOOGLE_TOKEN_ENCRYPTION_KEY（任意 GOOGLE_OAUTH_REDIRECT_URI）。
// 未設定なら configured=false で全機能が安全に無効になる（デプロイを壊さない。
// defineSecret は使わない）。refresh token は AES-256-GCM で暗号化して保存し、
// 平文トークンはログ・応答に出さない。fetch は注入可能（テスト用モック）。
const crypto = require("crypto");

const SCOPES = [
  "https://www.googleapis.com/auth/webmasters.readonly",
  "https://www.googleapis.com/auth/analytics.readonly",
  "openid",
  "email",
];
const DEFAULT_REDIRECT_URI = "https://dx-taro.web.app/api/v1/google/callback";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

function getConfig(env = process.env) {
  const clientId = (env.GOOGLE_OAUTH_CLIENT_ID || "").trim();
  const clientSecret = (env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
  const encryptionKey = (env.GOOGLE_TOKEN_ENCRYPTION_KEY || "").trim();
  const redirectUri = (env.GOOGLE_OAUTH_REDIRECT_URI || "").trim() || DEFAULT_REDIRECT_URI;
  return {
    clientId,
    clientSecret,
    encryptionKey,
    redirectUri,
    configured: !!(clientId && clientSecret && encryptionKey),
  };
}

// ---- refresh token の暗号化（AES-256-GCM。鍵は文字列をSHA-256で32byte化） ----
function deriveKey(keyString) {
  return crypto.createHash("sha256").update(String(keyString), "utf8").digest();
}
function encryptToken(plain, keyString) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveKey(keyString), iv);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), data.toString("base64url")].join(":");
}
function decryptToken(encrypted, keyString) {
  const parts = String(encrypted || "").split(":");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("暗号化トークンの形式が違います。");
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm", deriveKey(keyString), Buffer.from(parts[1], "base64url"));
  decipher.setAuthTag(Buffer.from(parts[2], "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(parts[3], "base64url")), decipher.final(),
  ]).toString("utf8");
}

// ---- OAuth ----
function buildAuthUrl(config, state) {
  const q = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return `${AUTH_URL}?${q.toString()}`;
}

async function readJson(res) {
  const text = await res.text();
  if (!text) return {};
  try { return JSON.parse(text); } catch { return {}; }
}
function googleError(status, data, fallback) {
  const detail = (data && data.error && (data.error.message || data.error_description || data.error))
    || (data && data.error_description) || "";
  const err = new Error(detail ? `${fallback}（${String(detail).slice(0, 200)}）` : fallback);
  err.status = status;
  err.code = "google_api_error";
  return err;
}

async function tokenRequest(fetchFn, params, fallback) {
  const res = await fetchFn(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const data = await readJson(res);
  if (!res.ok || !data.access_token) throw googleError(res.status, data, fallback);
  return data; // { access_token, refresh_token?, expires_in, scope, id_token? }
}
function exchangeCode(fetchFn, config, code) {
  return tokenRequest(fetchFn, {
    code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    grant_type: "authorization_code",
  }, "Googleとの接続に失敗しました。もう一度お試しください。");
}
function refreshAccessToken(fetchFn, config, refreshToken) {
  return tokenRequest(fetchFn, {
    refresh_token: refreshToken,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    grant_type: "refresh_token",
  }, "Google接続の更新に失敗しました。再連携が必要かもしれません。");
}
async function revokeToken(fetchFn, token) {
  const res = await fetchFn(REVOKE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }).toString(),
  });
  return res.ok;
}
function emailFromIdToken(idToken) {
  try {
    const payload = JSON.parse(Buffer.from(String(idToken).split(".")[1], "base64url").toString("utf8"));
    return typeof payload.email === "string" ? payload.email : null;
  } catch { return null; }
}
async function fetchGoogleEmail(fetchFn, accessToken) {
  const res = await fetchFn(USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await readJson(res);
  if (!res.ok) throw googleError(res.status, data, "Googleアカウント情報の取得に失敗しました。");
  return typeof data.email === "string" ? data.email : null;
}

async function googleFetch(fetchFn, url, accessToken, { method = "GET", body = null } = {}) {
  const res = await fetchFn(url, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await readJson(res);
  if (!res.ok) throw googleError(res.status, data, "Googleのデータ取得に失敗しました。");
  return data;
}

// ---- 期間計算（直近28日 vs 前28日。GSCのデータ遅延を考慮し終了日=3日前） ----
function formatDate(d) {
  return d.toISOString().slice(0, 10);
}
function computePeriods(now = new Date()) {
  // 日本時間の「今日」を基準にする。
  const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const day = (offset) => {
    const d = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() + offset));
    return formatDate(d);
  };
  return {
    current: { start: day(-30), end: day(-3) },
    previous: { start: day(-58), end: day(-31) },
  };
}

// ---- Search Console ----
async function listGscProperties(fetchFn, accessToken) {
  const data = await googleFetch(
    fetchFn, "https://www.googleapis.com/webmasters/v3/sites", accessToken);
  return (data.siteEntry || []).map((s) => ({
    siteUrl: s.siteUrl || "",
    permissionLevel: s.permissionLevel || "",
  })).filter((s) => s.siteUrl);
}

function gscTotals(row) {
  if (!row) return { clicks: 0, impressions: 0, ctr: 0, position: 0 };
  return {
    clicks: row.clicks || 0,
    impressions: row.impressions || 0,
    ctr: row.ctr || 0,
    position: row.position || 0,
  };
}
async function searchAnalytics(fetchFn, accessToken, siteUrl, period, dimensions, rowLimit = 50) {
  const data = await googleFetch(
    fetchFn,
    `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
    accessToken,
    {
      method: "POST",
      body: {
        startDate: period.start,
        endDate: period.end,
        ...(dimensions && dimensions.length ? { dimensions } : {}),
        rowLimit,
      },
    });
  return data.rows || [];
}

async function listSitemaps(fetchFn, accessToken, siteUrl) {
  const data = await googleFetch(
    fetchFn,
    `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/sitemaps`,
    accessToken);
  return (data.sitemap || []).map((s) => ({
    path: s.path || "",
    errors: Number(s.errors || 0),
    warnings: Number(s.warnings || 0),
    isPending: !!s.isPending,
    lastDownloaded: s.lastDownloaded || null,
    lastSubmitted: s.lastSubmitted || null,
  }));
}

async function inspectUrl(fetchFn, accessToken, siteUrl, inspectionUrl) {
  const data = await googleFetch(
    fetchFn,
    "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect",
    accessToken,
    { method: "POST", body: { inspectionUrl, siteUrl, languageCode: "ja" } });
  const r = (data.inspectionResult && data.inspectionResult.indexStatusResult) || {};
  return {
    url: inspectionUrl,
    verdict: r.verdict || null,
    coverageState: r.coverageState || null,
    indexingState: r.indexingState || null,
    googleCanonical: r.googleCanonical || null,
    userCanonical: r.userCanonical || null,
    lastCrawlTime: r.lastCrawlTime || null,
    indexed: r.verdict === "PASS",
  };
}

// GSCレポート。サイトマップ・URL検査の失敗は errors に入れて本体は返す。
async function fetchGscReport(fetchFn, accessToken, siteUrl, periods, inspectionUrls = []) {
  const errors = [];
  const [curRows, prevRows, queryRows, pageRows, queryPageRows] = await Promise.all([
    searchAnalytics(fetchFn, accessToken, siteUrl, periods.current, [], 1),
    searchAnalytics(fetchFn, accessToken, siteUrl, periods.previous, [], 1),
    searchAnalytics(fetchFn, accessToken, siteUrl, periods.current, ["query"], 50),
    searchAnalytics(fetchFn, accessToken, siteUrl, periods.current, ["page"], 50),
    // ページ毎に、どの検索語で表示・クリックされているか（query × page）。
    searchAnalytics(fetchFn, accessToken, siteUrl, periods.current, ["query", "page"], 50),
  ]);
  let sitemaps = [];
  try {
    sitemaps = await listSitemaps(fetchFn, accessToken, siteUrl);
  } catch (e) {
    errors.push(`サイトマップ一覧を取得できませんでした: ${e.message}`);
  }
  const indexChecks = [];
  for (const url of (inspectionUrls || []).slice(0, 10)) {
    try {
      indexChecks.push(await inspectUrl(fetchFn, accessToken, siteUrl, url));
    } catch (e) {
      errors.push(`URL検査に失敗しました（${url}）: ${e.message}`);
    }
  }
  const mapRow = (keyName) => (row) => ({
    [keyName]: (row.keys && row.keys[0]) || "",
    clicks: row.clicks || 0,
    impressions: row.impressions || 0,
    ctr: row.ctr || 0,
    position: row.position || 0,
  });
  return {
    gsc: {
      totals: gscTotals(curRows[0]),
      previousTotals: gscTotals(prevRows[0]),
      queries: queryRows.map(mapRow("query")),
      pages: pageRows.map(mapRow("page")),
      queryPages: queryPageRows.map((row) => ({
        query: (row.keys && row.keys[0]) || "",
        page: (row.keys && row.keys[1]) || "",
        clicks: row.clicks || 0,
        impressions: row.impressions || 0,
        ctr: row.ctr || 0,
        position: row.position || 0,
      })),
      sitemaps,
      indexChecks,
    },
    errors,
  };
}

// ---- GA4 ----
async function listGaProperties(fetchFn, accessToken, { withMeasurementIds = true } = {}) {
  const data = await googleFetch(
    fetchFn,
    "https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200",
    accessToken);
  const properties = [];
  for (const account of data.accountSummaries || []) {
    for (const p of account.propertySummaries || []) {
      const propertyId = String(p.property || "").replace(/^properties\//, "");
      if (!propertyId) continue;
      properties.push({
        propertyId,
        displayName: p.displayName || "",
        accountName: account.displayName || "",
        measurementIds: [],
      });
    }
  }
  if (withMeasurementIds) {
    // 測定IDは自動選択に使う。プロパティ数が多い場合は先頭50件まで。
    for (const prop of properties.slice(0, 50)) {
      try {
        const streams = await googleFetch(
          fetchFn,
          `https://analyticsadmin.googleapis.com/v1beta/properties/${prop.propertyId}/dataStreams`,
          accessToken);
        prop.measurementIds = (streams.dataStreams || [])
          .map((s) => s.webStreamData && s.webStreamData.measurementId)
          .filter(Boolean);
      } catch { /* 測定IDが取れなくても候補一覧は出す */ }
    }
  }
  return properties;
}

const GA_METRICS = ["sessions", "totalUsers", "screenPageViews", "engagedSessions"];
function gaMetricValues(row) {
  const v = (row && row.metricValues) || [];
  const num = (i) => Number((v[i] && v[i].value) || 0);
  return {
    sessions: num(0),
    totalUsers: num(1),
    screenPageViews: num(2),
    engagedSessions: num(3),
  };
}
async function runGaReport(fetchFn, accessToken, propertyId, body) {
  return googleFetch(
    fetchFn,
    `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`,
    accessToken,
    { method: "POST", body });
}

async function fetchGaReport(fetchFn, accessToken, propertyId, periods) {
  const dateRanges = [
    { startDate: periods.current.start, endDate: periods.current.end, name: "current" },
    { startDate: periods.previous.start, endDate: periods.previous.end, name: "previous" },
  ];
  const metrics = GA_METRICS.map((name) => ({ name }));
  const [totalsData, channelsData, landingData] = await Promise.all([
    runGaReport(fetchFn, accessToken, propertyId, { dateRanges, metrics }),
    runGaReport(fetchFn, accessToken, propertyId, {
      dateRanges,
      dimensions: [{ name: "sessionDefaultChannelGroup" }],
      metrics,
      limit: 50,
    }),
    runGaReport(fetchFn, accessToken, propertyId, {
      dateRanges: [dateRanges[0]],
      dimensions: [{ name: "landingPagePlusQueryString" }],
      metrics,
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
      limit: 50,
    }),
  ]);
  // dateRanges を2つ渡すと dateRange ディメンションが先頭に付く。
  const dimOf = (row, i) => (row.dimensionValues && row.dimensionValues[i] && row.dimensionValues[i].value) || "";
  let totals = gaMetricValues(null);
  let previousTotals = gaMetricValues(null);
  for (const row of totalsData.rows || []) {
    if (dimOf(row, 0) === "previous") previousTotals = gaMetricValues(row);
    else totals = gaMetricValues(row);
  }
  const channelMap = new Map();
  for (const row of channelsData.rows || []) {
    const range = dimOf(row, 0);
    const channel = dimOf(row, 1);
    if (!channel) continue;
    const entry = channelMap.get(channel) || {
      channel, sessions: 0, previousSessions: 0,
      totalUsers: 0, screenPageViews: 0, engagedSessions: 0,
    };
    const m = gaMetricValues(row);
    if (range === "previous") entry.previousSessions = m.sessions;
    else Object.assign(entry, m);
    channelMap.set(channel, entry);
  }
  const channels = [...channelMap.values()].sort((a, b) => b.sessions - a.sessions);
  const landingPages = (landingData.rows || []).map((row) => ({
    landingPage: dimOf(row, 0),
    ...gaMetricValues(row),
  }));

  // おすすめ計測仕様の読み取り。追加レポートが失敗しても基本レポートは返す。
  // カスタムディメンション登録が要る項目は使わず、イベント名で読める形にしている
  // （dx_goal_inquiry / dx_scroll_75 / dx_visit_4_5 など）。
  const optional = async (body) => {
    try {
      return await runGaReport(fetchFn, accessToken, propertyId, body);
    } catch {
      return { rows: [] };
    }
  };
  const eventMetrics = [{ name: "eventCount" }, { name: "totalUsers" }];
  const eventValue = (row, i) => Number((row.metricValues && row.metricValues[i] && row.metricValues[i].value) || 0);
  const [pagesData, eventsData, goalPagesData, visitorData, pageEventsData] = await Promise.all([
    optional({
      dateRanges: [dateRanges[0]],
      dimensions: [{ name: "pagePath" }],
      metrics,
      orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }],
      limit: 50,
    }),
    optional({
      dateRanges: [dateRanges[0]],
      dimensions: [{ name: "eventName" }],
      metrics: eventMetrics,
      orderBys: [{ metric: { metricName: "eventCount" }, desc: true }],
      limit: 100,
    }),
    optional({
      dateRanges: [dateRanges[0]],
      dimensions: [{ name: "eventName" }, { name: "pagePath" }],
      metrics: eventMetrics,
      dimensionFilter: {
        filter: {
          fieldName: "eventName",
          stringFilter: { matchType: "EXACT", value: "dx_goal_page_view" },
        },
      },
      orderBys: [{ metric: { metricName: "eventCount" }, desc: true }],
      limit: 50,
    }),
    optional({
      dateRanges: [dateRanges[0]],
      dimensions: [{ name: "newVsReturning" }],
      metrics,
      limit: 10,
    }),
    // ページ毎の内訳: dx_* イベント（到達・スクロール・訪問回数・CTA・
    // フォーム）を pagePath 別に取る。全体集計だけでは、どのページで
    // 読まれていない／押されていないか分からないため。
    optional({
      dateRanges: [dateRanges[0]],
      dimensions: [{ name: "eventName" }, { name: "pagePath" }],
      metrics: eventMetrics,
      dimensionFilter: {
        filter: {
          fieldName: "eventName",
          stringFilter: { matchType: "BEGINS_WITH", value: "dx_" },
        },
      },
      orderBys: [{ metric: { metricName: "eventCount" }, desc: true }],
      limit: 500,
    }),
  ]);
  const pages = (pagesData.rows || []).map((row) => ({
    pagePath: dimOf(row, 0),
    ...gaMetricValues(row),
  }));
  const events = (eventsData.rows || []).map((row) => ({
    eventName: dimOf(row, 0),
    eventCount: eventValue(row, 0),
    totalUsers: eventValue(row, 1),
  })).filter((e) => e.eventName);
  const eventMap = new Map(events.map((e) => [e.eventName, e]));
  const goalEvents = events.filter((e) => e.eventName.startsWith("dx_goal_"));
  const goalPages = (goalPagesData.rows || []).map((row) => ({
    eventName: dimOf(row, 0),
    pagePath: dimOf(row, 1),
    eventCount: eventValue(row, 0),
    totalUsers: eventValue(row, 1),
  }));
  const scrollDepths = [25, 50, 75, 90].map((depth) => ({
    depth,
    eventCount: (eventMap.get(`dx_scroll_${depth}`) || {}).eventCount || 0,
    totalUsers: (eventMap.get(`dx_scroll_${depth}`) || {}).totalUsers || 0,
  }));
  const visitBuckets = ["1", "2", "3", "4_5", "6_10", "11_plus"].map((bucket) => ({
    bucket,
    eventCount: (eventMap.get(`dx_visit_${bucket}`) || {}).eventCount || 0,
    totalUsers: (eventMap.get(`dx_visit_${bucket}`) || {}).totalUsers || 0,
  }));
  const visitorTypes = (visitorData.rows || []).map((row) => ({
    type: dimOf(row, 0),
    ...gaMetricValues(row),
  }));
  const pageEvents = (pageEventsData.rows || []).map((row) => ({
    eventName: dimOf(row, 0),
    pagePath: dimOf(row, 1),
    eventCount: eventValue(row, 0),
    totalUsers: eventValue(row, 1),
  })).filter((e) => e.eventName && e.pagePath);
  // ページ毎に1行へ束ねる: 表示回数・ユーザーに、そのページでの到達・
  // どこまで見たか・CTA・フォーム・何回目の訪問で来たかを付ける。
  // dx_visit_* はセッション開始ページで1回だけ送られるので、訪問回数は
  // 「そのページから始まった訪問」の内訳として読む。
  const breakdownMap = new Map();
  const breakdownOf = (pagePath) => {
    if (!breakdownMap.has(pagePath)) {
      breakdownMap.set(pagePath, {
        pagePath,
        sessions: 0,
        totalUsers: 0,
        screenPageViews: 0,
        engagedSessions: 0,
        goalArrivals: 0,
        goalUsers: 0,
        goalByType: {},
        scrollDepths: [25, 50, 75, 90].map((depth) => ({ depth, eventCount: 0, totalUsers: 0 })),
        scroll90Rate: null,
        ctaClicks: 0,
        formSubmits: 0,
        visitBuckets: ["1", "2", "3", "4_5", "6_10", "11_plus"]
          .map((bucket) => ({ bucket, eventCount: 0, totalUsers: 0 })),
        firstVisits: 0,
        returningVisits: 0,
      });
    }
    return breakdownMap.get(pagePath);
  };
  for (const page of pages) {
    if (!page.pagePath) continue;
    Object.assign(breakdownOf(page.pagePath), {
      sessions: page.sessions,
      totalUsers: page.totalUsers,
      screenPageViews: page.screenPageViews,
      engagedSessions: page.engagedSessions,
    });
  }
  for (const e of pageEvents) {
    const row = breakdownOf(e.pagePath);
    if (e.eventName === "dx_goal_page_view") {
      row.goalArrivals += e.eventCount;
      row.goalUsers += e.totalUsers;
    } else if (e.eventName.startsWith("dx_goal_")) {
      const type = e.eventName.slice("dx_goal_".length);
      row.goalByType[type] = (row.goalByType[type] || 0) + e.eventCount;
    } else if (e.eventName.startsWith("dx_scroll_")) {
      const depth = Number(e.eventName.slice("dx_scroll_".length));
      const slot = row.scrollDepths.find((x) => x.depth === depth);
      if (slot) {
        slot.eventCount += e.eventCount;
        slot.totalUsers += e.totalUsers;
      }
    } else if (e.eventName === "dx_cta_click") {
      row.ctaClicks += e.eventCount;
    } else if (e.eventName === "dx_form_submit") {
      row.formSubmits += e.eventCount;
    } else if (e.eventName.startsWith("dx_visit_")) {
      const bucket = e.eventName.slice("dx_visit_".length);
      const slot = row.visitBuckets.find((x) => x.bucket === bucket);
      if (slot) {
        slot.eventCount += e.eventCount;
        slot.totalUsers += e.totalUsers;
        if (bucket === "1") row.firstVisits += e.eventCount;
        else row.returningVisits += e.eventCount;
      }
    }
  }
  const pageBreakdown = [...breakdownMap.values()]
    .map((row) => {
      const at25 = (row.scrollDepths.find((x) => x.depth === 25) || {}).eventCount || 0;
      const at90 = (row.scrollDepths.find((x) => x.depth === 90) || {}).eventCount || 0;
      return { ...row, scroll90Rate: at25 ? at90 / at25 : null };
    })
    .sort((a, b) => (b.screenPageViews - a.screenPageViews)
      || (b.goalArrivals - a.goalArrivals)
      || (b.ctaClicks - a.ctaClicks));
  return {
    totals,
    previousTotals,
    channels,
    landingPages,
    pages,
    pageBreakdown,
    pageEvents,
    events,
    goalEvents,
    goalPages,
    scrollDepths,
    visitBuckets,
    visitorTypes,
  };
}

// ---- 自動選択 ----
function normalizeUrlForMatch(u) {
  return String(u || "").trim().replace(/\/?$/, "/");
}
function matchGscProperty(properties, publicUrl) {
  const target = normalizeUrlForMatch(publicUrl);
  const exact = (properties || []).find((p) => normalizeUrlForMatch(p.siteUrl) === target);
  if (exact) return exact.siteUrl;
  // URLプレフィックス型で公開URLを包含するもの（ドメイン全体のプロパティ等）は
  // 最も長く一致するものを選ぶ。sc-domain: 形式は対象外（手動選択）。
  const covering = (properties || [])
    .filter((p) => /^https?:\/\//.test(p.siteUrl) && target.startsWith(normalizeUrlForMatch(p.siteUrl)))
    .sort((a, b) => b.siteUrl.length - a.siteUrl.length);
  return covering.length ? covering[0].siteUrl : null;
}
function matchGaProperty(properties, measurementId) {
  if (!measurementId) return null;
  const hit = (properties || []).find(
    (p) => (p.measurementIds || []).includes(measurementId));
  return hit ? hit.propertyId : null;
}

// ---- findings（決定的な指摘生成） ----
function pctChange(current, previous) {
  if (!previous) return null;
  return (current - previous) / previous;
}
function buildFindings({ gsc = null, ga = null } = {}) {
  const findings = [];
  const add = (severity, id, title, evidence, suggestion) =>
    findings.push({ severity, id, title, evidence, suggestion });

  if (gsc) {
    const cur = gsc.totals || {};
    const prev = gsc.previousTotals || {};
    const drop = pctChange(cur.clicks || 0, prev.clicks || 0);
    if ((prev.clicks || 0) >= 10 && drop !== null && drop <= -0.3) {
      add(drop <= -0.5 ? "high" : "medium", "gsc-click-drop",
        "検索からのクリックが大きく減っています",
        `直近28日のクリック ${cur.clicks}件（前28日 ${prev.clicks}件、${Math.round(drop * 100)}%）`,
        "順位が落ちたクエリ・ページを確認し、titleや本文の鮮度、営業時間・メニュー等の最新化を検討しましょう。季節要因の可能性もあるので断定はしません。");
    }
    const lowCtr = (gsc.queries || [])
      .filter((q) => q.impressions >= 100 && q.ctr < 0.01)
      .sort((a, b) => b.impressions - a.impressions).slice(0, 5);
    for (const q of lowCtr) {
      add("medium", `gsc-low-ctr:${q.query}`,
        `「${q.query}」は表示が多いのにクリックされていません`,
        `表示 ${q.impressions}回、クリック ${q.clicks}件、CTR ${(q.ctr * 100).toFixed(2)}%、平均順位 ${q.position.toFixed(1)}位`,
        "検索結果で目に留まるtitle・meta descriptionに直す余地があります。本人の同意の上で書き換え案を出しましょう。");
    }
    const almost = (gsc.queries || [])
      .filter((q) => q.position >= 4 && q.position <= 20 && q.impressions >= 20)
      .sort((a, b) => b.impressions - a.impressions).slice(0, 5);
    for (const q of almost) {
      add("low", `gsc-almost:${q.query}`,
        `「${q.query}」はあと少しで上位に届く位置です`,
        `平均順位 ${q.position.toFixed(1)}位、表示 ${q.impressions}回、クリック ${q.clicks}件`,
        "対応ページの見出し・本文にこの言葉の答えを足す、内部リンクを増やす等で押し上げられる可能性があります。順位の保証はしません。");
    }
    for (const check of gsc.indexChecks || []) {
      if (!check.indexed) {
        add("high", `gsc-not-indexed:${check.url}`,
          "Googleにインデックスされていないページがあります",
          `${check.url}（${check.coverageState || check.verdict || "状態不明"}）`,
          "noindexが付いていないか、公開されているか、サイトマップに入っているかを確認しましょう。");
      } else if (check.googleCanonical && check.userCanonical
          && normalizeUrlForMatch(check.googleCanonical) !== normalizeUrlForMatch(check.userCanonical)) {
        add("medium", `gsc-canonical-mismatch:${check.url}`,
          "Googleが選んだ正規URLが指定と違います",
          `${check.url}：指定 ${check.userCanonical} ／ Google選択 ${check.googleCanonical}`,
          "重複ページやURLの揺れが無いか確認し、内部リンクのURLを正規URLに揃えましょう。");
      }
    }
    for (const sm of gsc.sitemaps || []) {
      if (sm.errors > 0) {
        add("high", `gsc-sitemap-error:${sm.path}`,
          "サイトマップにエラーがあります",
          `${sm.path}：エラー ${sm.errors}件、警告 ${sm.warnings}件`,
          "Search Consoleでエラー内容を確認し、サイトマップのURLが開けるか確かめましょう。");
      }
    }
  }

  if (ga) {
    const organic = (ga.channels || []).find((c) => c.channel === "Organic Search");
    if (organic && organic.previousSessions >= 10) {
      const drop = pctChange(organic.sessions, organic.previousSessions);
      if (drop !== null && drop <= -0.3) {
        add(drop <= -0.5 ? "high" : "medium", "ga-organic-drop",
          "自然検索からの訪問が大きく減っています",
          `直近28日の自然検索セッション ${organic.sessions}件（前28日 ${organic.previousSessions}件、${Math.round(drop * 100)}%）`,
          "Search Console側のクリック・順位と合わせて確認し、落ちたページの内容更新を検討しましょう。");
      }
    }
    const goalArrivals = (ga.goalEvents || [])
      .filter((e) => e.eventName === "dx_goal_page_view")
      .reduce((sum, e) => sum + (e.eventCount || 0), 0);
    if ((ga.totals && ga.totals.sessions >= 50) && !goalArrivals) {
      add("medium", "ga-no-goal-arrival",
        "申し込み・問い合わせ等のページ到達が記録されていません",
        `直近28日のセッション ${ga.totals.sessions}件、dx_goal_page_view 0件`,
        "問い合わせ・申し込み・予約・注文ページのパスが計測対象になっているか、ページにdata-dx-goalを付ける必要があるか確認しましょう。GA4側でdx_goal_page_viewをキーイベントに印付ける案内も一緒に進めてください。到達が本当に無い可能性もあるので、断定はしません。");
    }
    // ページ毎のスクロール: どのページで読まれていないかを名指しする。
    // ページ別で出せる時は全体集計の指摘と重ねない。
    const scrollDropPages = (ga.pageBreakdown || [])
      .map((p) => ({
        page: p,
        at25: ((p.scrollDepths || []).find((x) => x.depth === 25) || {}).eventCount || 0,
        at90: ((p.scrollDepths || []).find((x) => x.depth === 90) || {}).eventCount || 0,
      }))
      .filter((x) => x.at25 >= 50 && x.at90 / x.at25 < 0.2)
      .sort((a, b) => b.at25 - a.at25)
      .slice(0, 3);
    for (const { page, at25, at90 } of scrollDropPages) {
      add("low", `ga-scroll-drop:${page.pagePath}`,
        `${page.pagePath} は下まで読まれていない可能性があります`,
        `${page.pagePath}：表示 ${page.screenPageViews || 0}回、25%到達 ${at25}回、90%到達 ${at90}回（${Math.round((at90 / at25) * 100)}%）`,
        "大事な案内や問い合わせ・予約への導線を、このページの上の方にも置くか、見出しで読み進めやすくする余地があります。");
    }
    if (!scrollDropPages.length) {
      const scroll25 = (ga.scrollDepths || []).find((x) => x.depth === 25);
      const scroll90 = (ga.scrollDepths || []).find((x) => x.depth === 90);
      if (scroll25 && scroll90 && scroll25.eventCount >= 50
          && scroll90.eventCount / scroll25.eventCount < 0.2) {
        add("low", "ga-scroll-drop",
          "ページの下まで読まれていない可能性があります",
          `25%到達 ${scroll25.eventCount}回、90%到達 ${scroll90.eventCount}回（${Math.round((scroll90.eventCount / scroll25.eventCount) * 100)}%）`,
          "大事な案内や問い合わせ・予約への導線を、ページの上の方にも置くか、見出しで読み進めやすくする余地があります。");
      }
    }
    // ページ毎の次の行動: よく見られているのに、そのページから問い合わせ・
    // 予約等へのクリックもフォーム送信も到達も記録されていないページ。
    const noActionPages = (ga.pageBreakdown || [])
      .filter((p) => (p.screenPageViews || 0) >= 100
        && !(p.ctaClicks || 0) && !(p.formSubmits || 0) && !(p.goalArrivals || 0))
      .sort((a, b) => b.screenPageViews - a.screenPageViews)
      .slice(0, 3);
    for (const page of noActionPages) {
      add("low", `ga-page-no-action:${page.pagePath}`,
        `${page.pagePath} はよく見られているのに次の行動が記録されていません`,
        `${page.pagePath}：表示 ${page.screenPageViews}回、ユーザー ${page.totalUsers || 0}人、CTAクリック 0回、フォーム送信 0回、到達 0回`,
        "問い合わせ・予約・電話への導線がこのページで分かりやすいか、上の方にも置く余地があるか確認しましょう。読むだけのページなら問題とは限りません。");
    }
    const weakLanding = (ga.landingPages || [])
      .filter((p) => p.sessions >= 50 && p.engagedSessions / p.sessions < 0.3)
      .sort((a, b) => b.sessions - a.sessions).slice(0, 5);
    for (const p of weakLanding) {
      add("medium", `ga-weak-landing:${p.landingPage}`,
        `流入が多いのにすぐ離れられているページがあります`,
        `${p.landingPage}：セッション ${p.sessions}件、エンゲージメント率 ${Math.round((p.engagedSessions / p.sessions) * 100)}%`,
        "検索や広告の期待とページ冒頭の内容が合っているか、問い合わせ・予約への導線が分かりやすいか見直しましょう。");
    }
  }

  const order = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return findings;
}

// ---- レポート組み立て（片方が失敗してももう片方は返す） ----
async function buildReport({ fetchFn, accessToken, gscSiteUrl, gaPropertyId, periods, inspectionUrls = [], now = new Date() }) {
  const errors = [];
  let gsc = null;
  let ga = null;
  if (gscSiteUrl) {
    try {
      const r = await fetchGscReport(fetchFn, accessToken, gscSiteUrl, periods, inspectionUrls);
      gsc = r.gsc;
      errors.push(...r.errors);
    } catch (e) {
      errors.push(`Search Consoleの取得に失敗しました: ${e.message}`);
    }
  }
  if (gaPropertyId) {
    try {
      ga = await fetchGaReport(fetchFn, accessToken, gaPropertyId, periods);
    } catch (e) {
      errors.push(`Google Analyticsの取得に失敗しました: ${e.message}`);
    }
  }
  return {
    generatedAt: now.toISOString(),
    period: periods,
    gsc,
    ga,
    findings: buildFindings({ gsc, ga }),
    errors,
  };
}

// ---- sitemap.xml / robots.txt ----
function escapeXml(s) {
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function hasNoindex(html) {
  const tags = String(html || "").match(/<meta\b[^>]*>/gi) || [];
  return tags.some((tag) => {
    const name = (tag.match(/\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i) || []).slice(1).find(Boolean);
    if (!name || name.toLowerCase() !== "robots") return false;
    const content = (tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i) || []).slice(1).find(Boolean) || "";
    return /\bnoindex\b/i.test(content);
  });
}
// publicUrl: "https://dx-taro.web.app/s/{siteId}/" 形式（末尾スラッシュあり）
// pages: [{ path, html?, noindex? }]
function buildSitemapXml(publicUrl, pages) {
  const base = String(publicUrl || "").replace(/\/?$/, "/");
  const seen = new Set();
  const urls = [];
  for (const page of pages || []) {
    if (page.noindex || hasNoindex(page.html)) continue;
    let p = typeof page.path === "string" && page.path ? page.path : "/";
    if (!p.startsWith("/")) p = "/" + p;
    if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
    if (seen.has(p)) continue;
    seen.add(p);
    urls.push(p === "/" ? base : base.replace(/\/$/, "") + p);
  }
  const body = urls.map((u) => `  <url><loc>${escapeXml(u)}</loc></url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}${body ? "\n" : ""}</urlset>\n`;
}
function buildRobotsTxt(sitemapUrl) {
  return `User-agent: *\nAllow: /\nSitemap: ${sitemapUrl}\n`;
}
// llms.txt（AIO対策）: AI検索・AIアシスタントがサイトの構成を読み取るための
// 一覧。公開ページごとに title・meta description・最初の見出しを拾う。
// 推測で文は作らない（ページに書いてあるものだけ）。noindex は除く。
function stripTags(s) {
  return String(s || "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'").replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ").trim();
}
function metaContent(html, name) {
  const tags = String(html || "").match(/<meta\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const n = (tag.match(/\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i) || []).slice(1).find(Boolean);
    if (n && n.toLowerCase() === name) {
      return stripTags((tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i) || []).slice(1).find(Boolean) || "");
    }
  }
  return "";
}
function buildLlmsTxt(publicUrl, siteName, pages) {
  const base = String(publicUrl || "").replace(/\/?$/, "/");
  const seen = new Set();
  const lines = [`# ${stripTags(siteName) || base}`, ""];
  for (const page of pages || []) {
    if (page.noindex || hasNoindex(page.html)) continue;
    let p = typeof page.path === "string" && page.path ? page.path : "/";
    if (!p.startsWith("/")) p = "/" + p;
    if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
    if (seen.has(p)) continue;
    seen.add(p);
    const url = p === "/" ? base : base.replace(/\/$/, "") + p;
    const html = String(page.html || "");
    const title = stripTags((html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || [])[1])
      || stripTags(page.title) || p;
    const desc = metaContent(html, "description")
      || stripTags((html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1]);
    lines.push(desc ? `- [${title}](${url}): ${desc}` : `- [${title}](${url})`);
  }
  lines.push("", `Sitemap: ${base}sitemap.xml`, "");
  return lines.join("\n");
}

module.exports = {
  SCOPES,
  DEFAULT_REDIRECT_URI,
  getConfig,
  encryptToken,
  decryptToken,
  buildAuthUrl,
  exchangeCode,
  refreshAccessToken,
  revokeToken,
  emailFromIdToken,
  fetchGoogleEmail,
  computePeriods,
  formatDate,
  listGscProperties,
  searchAnalytics,
  listSitemaps,
  inspectUrl,
  fetchGscReport,
  listGaProperties,
  fetchGaReport,
  matchGscProperty,
  matchGaProperty,
  buildFindings,
  buildReport,
  escapeXml,
  hasNoindex,
  buildSitemapXml,
  buildRobotsTxt,
  buildLlmsTxt,
};
