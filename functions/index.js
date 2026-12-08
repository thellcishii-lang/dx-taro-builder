// DX-taro じぶんでサイト作成 — AI窓口（AGNOSTIC AI）
// Bearer dxk_ キーで認証。キーは SHA-256 ダイジェストのみを apiKeys/{digest} に保存。
// 申し込み・課金は ./billing.js、運営用窓口は ./operator.js を参照。
const { onRequest } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");
const crypto = require("crypto");

admin.initializeApp();
const db = admin.firestore();

const MAX_SITES = 5;
const MAX_PAGES = 200;

function sha256(s) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

async function authenticate(req) {
  const m = (req.headers.authorization || "").match(/^Bearer\s+(dxk_[A-Za-z0-9]+)$/);
  if (!m) return null;
  const keySnap = await db.doc(`apiKeys/${sha256(m[1])}`).get();
  if (!keySnap.exists || keySnap.data().revoked) return null;
  const uid = keySnap.data().uid;
  const userSnap = await db.doc(`users/${uid}`).get();
  if (!userSnap.exists || userSnap.data().apiEnabled !== true) return null;
  keySnap.ref.update({ lastUsedAt: admin.firestore.FieldValue.serverTimestamp() }).catch(() => {});
  return uid;
}

// 課金ゲート: users/{uid}.billingStatus が存在し "active" でないアカウントは
// サイト作成・公開などの書き込み操作を止める。
// billingStatus 自体が無いアカウントはレガシー（申し込み経由でない）として対象外。
async function billingBlockedStatus(uid) {
  const userSnap = await db.doc(`users/${uid}`).get();
  if (!userSnap.exists) return null;
  const d = userSnap.data();
  if (!("billingStatus" in d)) return null;
  return d.billingStatus === "active" ? null : d.billingStatus;
}

async function totalPages(uid) {
  const sites = await db.collection("sites").where("ownerId", "==", uid).get();
  let n = 0;
  for (const s of sites.docs) {
    const c = await db.collection(`sites/${s.id}/pages`).count().get();
    n += c.data().count;
  }
  return { sites, total: n };
}

exports.api = onRequest({ region: "asia-northeast1" }, async (req, res) => {
  res.set("Content-Type", "application/json");
  const send = (code, obj) => res.status(code).send(JSON.stringify(obj));
  const uid = await authenticate(req);
  if (!uid) return send(401, { error: "unauthorized", message: "APIキーが無効か、AI窓口がOFFです。" });

  const seg = req.path.split("/").filter(Boolean); // api v1 ...
  if (seg[0] !== "api" || seg[1] !== "v1") return send(404, { error: "not_found" });
  const r = seg.slice(2);
  const body = req.body || {};

  try {
    // GET /api/v1/ping
    if (req.method === "GET" && r.length === 1 && r[0] === "ping") {
      return send(200, { ok: true, service: "DX-taro じぶんでサイト作成 AI窓口" });
    }

    // /api/v1/sites
    if (r[0] === "sites" && r.length === 1) {
      if (req.method === "GET") {
        const snap = await db.collection("sites").where("ownerId", "==", uid).get();
        const list = [];
        for (const d of snap.docs) {
          const c = await db.collection(`sites/${d.id}/pages`).count().get();
          list.push({ id: d.id, name: d.data().name, status: d.data().status, pages: c.data().count, publicUrl: `https://dx-taro.web.app/s/${d.id}/` });
        }
        return send(200, { sites: list });
      }
      if (req.method === "POST") {
        const blocked = await billingBlockedStatus(uid);
        if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、サイトを作成できません。" });
        const { sites } = await totalPages(uid);
        if (sites.size >= MAX_SITES) return send(409, { error: "site_limit", message: `サイトは最大${MAX_SITES}件です。` });
        if (!body.name) return send(400, { error: "name_required" });
        const ref = await db.collection("sites").add({ ownerId: uid, name: body.name, status: "draft", createdAt: admin.firestore.FieldValue.serverTimestamp(), updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        return send(201, { id: ref.id, name: body.name, status: "draft" });
      }
    }

    // /api/v1/sites/:id/...
    if (r[0] === "sites" && r.length >= 2) {
      const siteRef = db.doc(`sites/${r[1]}`);
      const siteSnap = await siteRef.get();
      if (!siteSnap.exists || siteSnap.data().ownerId !== uid) return send(404, { error: "site_not_found" });

      if (r.length === 2 && req.method === "DELETE") {
        await db.recursiveDelete(siteRef);
        return send(200, { ok: true });
      }

      // GET /api/v1/sites/:id/preview-state
      // ユーザーがコンソールのプレビューで指定した場所・試しの色・テーマカラーを読む。
      // これは「ここ」「この感じで」を伝えるための共有状態で、サイトの内容ではない。
      if (r[2] === "preview-state" && r.length === 3 && req.method === "GET") {
        const snap = await db.doc(`sites/${r[1]}/previewState/current`).get();
        if (!snap.exists) {
          return send(200, { siteId: r[1], pageId: null, pageTitle: null, pagePath: null, elements: [], range: null, trialColors: [], rangeTrialColor: null, themeColor: null, colorMode: null, updatedAt: null });
        }
        const d = snap.data();
        return send(200, {
          siteId: r[1],
          pageId: d.pageId ?? null,
          pageTitle: d.pageTitle ?? null,
          pagePath: d.pagePath ?? null,
          elements: Array.isArray(d.elements) ? d.elements : [],
          range: d.range ?? null,
          trialColors: Array.isArray(d.trialColors) ? d.trialColors : [],
          rangeTrialColor: d.rangeTrialColor ?? null,
          themeColor: d.themeColor ?? null,
          colorMode: d.colorMode ?? null,
          updatedAt: d.updatedAt && d.updatedAt.toDate ? d.updatedAt.toDate().toISOString() : null,
        });
      }

      // GET / PUT /api/v1/sites/:id/memo
      // マイ書庫のメモ。進捗・次にやること・決めたこと・決めてないことを
      // AIが書き、再接続したときに読み直して続きから作業するための引き継ぎ。
      // サイトの内容ではないので課金ゲート対象外（preview-state と同じ扱い）。
      if (r[2] === "memo" && r.length === 3 && (req.method === "GET" || req.method === "PUT")) {
        const MEMO_FIELDS = ["progress", "nextSteps", "decided", "undecided"];
        const memoRef = db.doc(`sites/${r[1]}/memo/current`);
        const shape = (d) => ({
          siteId: r[1],
          progress: typeof d.progress === "string" ? d.progress : "",
          nextSteps: typeof d.nextSteps === "string" ? d.nextSteps : "",
          decided: typeof d.decided === "string" ? d.decided : "",
          undecided: typeof d.undecided === "string" ? d.undecided : "",
          updatedAt: d.updatedAt && d.updatedAt.toDate ? d.updatedAt.toDate().toISOString() : null,
          updatedBy: d.updatedBy ?? null,
        });
        if (req.method === "GET") {
          const snap = await memoRef.get();
          return send(200, shape(snap.exists ? snap.data() : {}));
        }
        // PUT: 渡された項目だけ更新する（部分更新可）
        const patch = {};
        for (const f of MEMO_FIELDS) {
          if (body[f] === undefined) continue;
          if (typeof body[f] !== "string") return send(400, { error: "memo_field_not_string", message: `${f} は文字列で送ってください。` });
          if (body[f].length > 20000) return send(400, { error: "memo_field_too_long", message: `${f} が長すぎます（20000字まで）。` });
          patch[f] = body[f];
        }
        if (!Object.keys(patch).length) return send(400, { error: "memo_empty", message: "progress / nextSteps / decided / undecided のどれかを送ってください。" });
        patch.updatedAt = admin.firestore.FieldValue.serverTimestamp();
        patch.updatedBy = "ai";
        await memoRef.set(patch, { merge: true });
        const snap = await memoRef.get();
        return send(200, shape(snap.exists ? snap.data() : patch));
      }

      if (r[2] === "pages" && r.length === 3) {
        if (req.method === "GET") {
          const snap = await db.collection(`sites/${r[1]}/pages`).get();
          return send(200, { pages: snap.docs.map(d => ({ id: d.id, title: d.data().title, path: d.data().path, html: d.data().html })) });
        }
        if (req.method === "POST") {
          const blocked = await billingBlockedStatus(uid);
          if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、ページを作成できません。" });
          const { total } = await totalPages(uid);
          if (total >= MAX_PAGES) return send(409, { error: "page_limit", message: `全サイト合計で最大${MAX_PAGES}ページです。` });
          if (!body.html) return send(400, { error: "html_required" });
          const ref = await db.collection(`sites/${r[1]}/pages`).add({ title: body.title || "", path: body.path || "/", html: body.html, createdAt: admin.firestore.FieldValue.serverTimestamp(), updatedAt: admin.firestore.FieldValue.serverTimestamp() });
          return send(201, { id: ref.id });
        }
      }
      if (r[2] === "pages" && r.length === 4 && req.method === "PATCH") {
        const blocked = await billingBlockedStatus(uid);
        if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、ページを編集できません。" });
        const pageRef = db.doc(`sites/${r[1]}/pages/${r[3]}`);
        if (!(await pageRef.get()).exists) return send(404, { error: "page_not_found" });
        const patch = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
        if (body.title !== undefined) patch.title = body.title;
        if (body.path !== undefined) patch.path = body.path;
        if (body.html !== undefined) patch.html = body.html;
        await pageRef.update(patch);
        return send(200, { ok: true });
      }
      if (r[2] === "publish" && r.length === 3 && req.method === "POST") {
        const blocked = await billingBlockedStatus(uid);
        if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、公開できません。" });
        const snap = await db.collection(`sites/${r[1]}/pages`).get();
        if (snap.empty) return send(409, { error: "no_pages", message: "ページがありません。" });
        const pages = snap.docs.map(d => ({ title: d.data().title, path: d.data().path, html: d.data().html }));
        await db.collection(`sites/${r[1]}/versions`).add({ pages, publishedAt: admin.firestore.FieldValue.serverTimestamp() });
        await siteRef.update({ status: "published", updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        return send(200, { ok: true, publicUrl: `https://dx-taro.web.app/s/${r[1]}/` });
      }
    }

    return send(404, { error: "not_found" });
  } catch (e) {
    console.error(e);
    return send(500, { error: "internal", message: String(e && e.message || e) });
  }
});

// 申し込み・課金（/billing/**）と運営用窓口（/operator-api/**）
exports.billing = require("./billing").billing;
exports.operatorApi = require("./operator").operatorApi;
