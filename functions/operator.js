// 運営用 AI 窓口（AGNOSTIC AI CONSOLE が上に乗る前提の運営側 API）。
// 利用者向けの dxk_ 窓口とは完全に分離:
//   - キーのプレフィックスは opk_、保存先は operatorKeys/{sha256ダイジェスト}
//   - マスタースイッチ settings/operatorApi.enabled が true でないと一切応答しない
//   - 最初のキーは OPERATOR_SETUP_TOKEN（Firebase シークレット）での bootstrap でのみ発行
//   - 以後のキー発行・無効化は運営キー自身で行う
// 作法は他の AI-DX 窓口（ivk_/hmk_/agk_/dxk_）に揃える: Bearer 認証、
// ダイジェストのみ保存、キーの平文表示は発行時の1回だけ、レート制限 120回/分/キー。
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const crypto = require("crypto");
const mail = require("./lib/mail");

const OPERATOR_SETUP_TOKEN = defineSecret("OPERATOR_SETUP_TOKEN");
// テスト通知メール送信用（billing と同じ Zoho SMTP 認証情報）
const INFOMAIL_USER = defineSecret("INFOMAIL_USER");
const INFOMAIL_PASS = defineSecret("INFOMAIL_PASS");
const KEY_PREFIX = "opk_";
const RATE_LIMIT_PER_MIN = 120;

function db() {
  return admin.firestore();
}

function sha256(s) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

function newToken() {
  return KEY_PREFIX + crypto.randomBytes(24).toString("hex");
}

// 簡易レート制限（インスタンス単位のベストエフォート。他窓口と同じ考え方）
const rateBuckets = new Map();
function rateLimited(bucketKey) {
  const now = Date.now();
  const windowStart = now - 60 * 1000;
  const arr = (rateBuckets.get(bucketKey) || []).filter((t) => t > windowStart);
  arr.push(now);
  rateBuckets.set(bucketKey, arr);
  return arr.length > RATE_LIMIT_PER_MIN;
}

async function operatorApiEnabled() {
  const snap = await db().doc("settings/operatorApi").get();
  return snap.exists && snap.data().enabled === true;
}

async function authenticate(req) {
  const m = (req.headers.authorization || "").match(/^Bearer\s+(opk_[A-Za-z0-9]+)$/);
  if (!m) return null;
  if (!(await operatorApiEnabled())) return null;
  const digest = sha256(m[1]);
  const keySnap = await db().doc(`operatorKeys/${digest}`).get();
  if (!keySnap.exists || keySnap.data().revoked) return null;
  if (rateLimited(digest)) return "rate_limited";
  keySnap.ref.update({ lastUsedAt: admin.firestore.FieldValue.serverTimestamp() }).catch(() => {});
  return { digest, label: keySnap.data().label || "" };
}

async function issueKey(label) {
  const token = newToken();
  const digest = sha256(token);
  await db().doc(`operatorKeys/${digest}`).set({
    label: label || "運営キー",
    revoked: false,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    lastUsedAt: null,
  });
  return { token, digest };
}

async function siteCountsByOwner() {
  const snap = await db().collection("sites").get();
  const byOwner = new Map();
  let published = 0;
  for (const d of snap.docs) {
    const ownerId = d.data().ownerId;
    byOwner.set(ownerId, (byOwner.get(ownerId) || 0) + 1);
    if (d.data().status === "published") published++;
  }
  return { byOwner, totalSites: snap.size, publishedSites: published };
}

async function totalPageCount() {
  const snap = await db().collection("sites").get();
  let total = 0;
  for (const d of snap.docs) {
    const c = await db().collection(`sites/${d.id}/pages`).count().get();
    total += c.data().count;
  }
  return total;
}

function userView(doc, siteCount) {
  const d = doc.data();
  return {
    uid: doc.id,
    email: d.email || null,
    companyName: d.companyName || null,
    contactName: d.contactName || null,
    plan: d.plan || null,
    // billingStatus が無いアカウントはレガシー（申し込み経由でない）扱い
    billingStatus: "billingStatus" in d ? d.billingStatus : "legacy",
    applicationId: d.applicationId || null,
    stripeCustomerId: d.stripeCustomerId || null,
    stripeSubscriptionId: d.stripeSubscriptionId || null,
    apiEnabled: d.apiEnabled === true,
    sites: siteCount,
    createdAt: d.createdAt ? d.createdAt.toDate().toISOString() : null,
  };
}

function applicationView(doc) {
  const d = doc.data();
  return {
    id: doc.id,
    uid: d.uid || null,
    companyName: d.companyName || null,
    contactName: d.contactName || null,
    email: d.email || null,
    plan: d.plan || null,
    status: d.status || null,
    stripeCheckoutSessionId: d.stripeCheckoutSessionId || null,
    stripeCustomerId: d.stripeCustomerId || null,
    stripeSubscriptionId: d.stripeSubscriptionId || null,
    createdAt: d.createdAt ? d.createdAt.toDate().toISOString() : null,
    updatedAt: d.updatedAt ? d.updatedAt.toDate().toISOString() : null,
  };
}

exports.operatorApi = onRequest(
  { region: "asia-northeast1", secrets: [OPERATOR_SETUP_TOKEN, INFOMAIL_USER, INFOMAIL_PASS] },
  async (req, res) => {
  res.set("Content-Type", "application/json");
  const send = (code, obj) => res.status(code).send(JSON.stringify(obj));
  const seg = req.path.split("/").filter(Boolean); // operator-api v1 ...
  if (seg[0] !== "operator-api" || seg[1] !== "v1") return send(404, { error: "not_found" });
  const r = seg.slice(2);
  const body = req.body || {};

  try {
    // POST /operator-api/v1/bootstrap — キー発行（セットアップトークン必須）
    // 通常は運営キーが1つも無いときだけ発行する。reissue:true のときは、
    // キーを紛失した場合の再発行として、既存キーがあっても新しいキーを発行する
    // （セットアップトークンを持っている＝運営者本人。既存キーは無効化しない）。
    // マスタースイッチはここで ON になる。
    if (req.method === "POST" && r.length === 1 && r[0] === "bootstrap") {
      if (rateLimited(`bootstrap:${req.ip || ""}`)) return send(429, { error: "rate_limited", message: "リクエストが多すぎます。少し待ってから再試行してください。" });
      const setupToken = process.env.OPERATOR_SETUP_TOKEN;
      if (!setupToken) return send(503, { error: "setup_token_not_configured", message: "OPERATOR_SETUP_TOKEN が設定されていません。" });
      if (!body.setupToken || body.setupToken !== setupToken) return send(401, { error: "unauthorized" });
      await db().doc("settings/operatorApi").set({ enabled: true }, { merge: true });
      if (body.reissue !== true) {
        const existing = await db().collection("operatorKeys").where("revoked", "==", false).limit(1).get();
        if (!existing.empty) return send(200, { ok: true, enabled: true, keyIssued: false, message: "運営キーは発行済みです。追加発行は POST /operator-api/v1/keys で行ってください。" });
      }
      const { token } = await issueKey(body.label || (body.reissue === true ? "運営キー（再発行）" : "運営キー（初回）"));
      return send(201, { ok: true, enabled: true, keyIssued: true, apiKey: token, note: "このキーはこの画面でしか表示されません。大切に保管してください。" });
    }

    const auth = await authenticate(req);
    if (auth === "rate_limited") return send(429, { error: "rate_limited", message: "リクエストが多すぎます。少し待ってから再試行してください。" });
    if (!auth) return send(401, { error: "unauthorized", message: "運営キーが無効か、運営窓口がOFFです。" });

    // GET /operator-api/v1/ping
    if (req.method === "GET" && r.length === 1 && r[0] === "ping") {
      return send(200, { ok: true, service: "DX-taro じぶんでサイト作成 運営窓口" });
    }

    // POST /operator-api/v1/test-notification — 運営通知メールのテスト送信
    // 申し込み通知と同じ宛先・経路で送り、結果をそのまま返す（失敗を握りつぶさない）。
    if (req.method === "POST" && r.length === 1 && r[0] === "test-notification") {
      const result = await mail.sendOperatorTestNotification();
      if (!result.sent) {
        const code = result.reason === "not_configured" ? 503 : 502;
        return send(code, {
          ok: false,
          error: "mail_send_failed",
          message: "テスト通知メールの送信に失敗しました。",
          reason: result.reason || "unknown",
          to: result.to,
        });
      }
      console.log(`[operator] test notification sent to ${result.to.join(", ")} (by key: ${auth.label})`);
      return send(200, { ok: true, sent: true, to: result.to, subject: result.subject, sentAt: result.sentAt });
    }

    // 申し込み一覧・詳細
    if (r[0] === "applications") {
      if (req.method === "GET" && r.length === 1) {
        let q = db().collection("applications");
        if (req.query.status) q = q.where("status", "==", String(req.query.status));
        const snap = await q.get();
        const list = snap.docs
          .map((d) => applicationView(d))
          .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
          .slice(0, 200);
        return send(200, { applications: list });
      }
      if (req.method === "GET" && r.length === 2) {
        const snap = await db().doc(`applications/${r[1]}`).get();
        if (!snap.exists) return send(404, { error: "application_not_found" });
        return send(200, { application: applicationView(snap) });
      }
    }

    // ユーザー（契約）一覧・詳細・有効化/停止
    if (r[0] === "users") {
      if (req.method === "GET" && r.length === 1) {
        const { byOwner } = await siteCountsByOwner();
        const snap = await db().collection("users").get();
        let list = snap.docs.map((d) => userView(d, byOwner.get(d.id) || 0));
        if (req.query.billingStatus) list = list.filter((u) => u.billingStatus === String(req.query.billingStatus));
        return send(200, { users: list });
      }
      if (r.length >= 2) {
        const userRef = db().doc(`users/${r[1]}`);
        const userSnap = await userRef.get();
        if (!userSnap.exists) return send(404, { error: "user_not_found" });
        if (req.method === "GET" && r.length === 2) {
          const sitesSnap = await db().collection("sites").where("ownerId", "==", r[1]).get();
          const sites = sitesSnap.docs.map((d) => ({ id: d.id, name: d.data().name, status: d.data().status }));
          return send(200, { user: userView(userSnap, sites.length), sites });
        }
        if (req.method === "POST" && r.length === 3 && (r[2] === "activate" || r[2] === "suspend")) {
          const next = r[2] === "activate" ? "active" : "suspended";
          await userRef.update({
            billingStatus: next,
            billingUpdatedBy: "operator-api",
            billingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
          console.log(`[operator] user ${r[1]} billingStatus -> ${next} (by key: ${auth.label})`);
          return send(200, { ok: true, uid: r[1], billingStatus: next });
        }
      }
    }

    // 全サイト一覧
    if (req.method === "GET" && r.length === 1 && r[0] === "sites") {
      const snap = await db().collection("sites").get();
      const list = [];
      for (const d of snap.docs) {
        const c = await db().collection(`sites/${d.id}/pages`).count().get();
        const ownerSnap = await db().doc(`users/${d.data().ownerId}`).get();
        list.push({
          id: d.id,
          name: d.data().name,
          status: d.data().status,
          pages: c.data().count,
          ownerId: d.data().ownerId,
          ownerEmail: ownerSnap.exists ? ownerSnap.data().email || null : null,
          publicUrl: `https://dx-taro.web.app/s/${d.id}/`,
        });
      }
      return send(200, { sites: list });
    }

    // 集計
    if (req.method === "GET" && r.length === 1 && r[0] === "stats") {
      const usersSnap = await db().collection("users").get();
      const byBilling = {};
      for (const d of usersSnap.docs) {
        const key = "billingStatus" in d.data() ? d.data().billingStatus : "legacy";
        byBilling[key] = (byBilling[key] || 0) + 1;
      }
      const appsSnap = await db().collection("applications").get();
      const byAppStatus = {};
      for (const d of appsSnap.docs) {
        const key = d.data().status || "unknown";
        byAppStatus[key] = (byAppStatus[key] || 0) + 1;
      }
      const { totalSites, publishedSites } = await siteCountsByOwner();
      const totalPages = await totalPageCount();
      return send(200, {
        users: { total: usersSnap.size, byBillingStatus: byBilling },
        applications: { total: appsSnap.size, byStatus: byAppStatus },
        sites: { total: totalSites, published: publishedSites },
        pages: { total: totalPages },
      });
    }

    // エラー記録の一覧（新しい順。lib/errorlog.js が errorLogs に記録する）
    if (req.method === "GET" && r.length === 1 && r[0] === "errors") {
      let q = db().collection("errorLogs");
      if (req.query.type) q = q.where("type", "==", String(req.query.type));
      const snap = await q.get();
      const list = snap.docs
        .map((d) => {
          const x = d.data();
          return {
            id: d.id,
            type: x.type || "internal",
            source: x.source || null,
            summary: x.summary || "",
            detail: x.detail || null,
            applicationId: x.applicationId || null,
            uid: x.uid || null,
            email: x.email || null,
            stripeEventType: x.stripeEventType || null,
            alertSent: x.alertSent === true,
            createdAt: x.createdAt ? x.createdAt.toDate().toISOString() : null,
          };
        })
        .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
        .slice(0, 100);
      return send(200, { errors: list });
    }

    // 運営キーの発行・一覧・無効化
    if (r[0] === "keys") {
      if (req.method === "POST" && r.length === 1) {
        const { token, digest } = await issueKey(body.label || "運営キー");
        return send(201, { ok: true, apiKey: token, digest, note: "このキーはこの画面でしか表示されません。大切に保管してください。" });
      }
      if (req.method === "GET" && r.length === 1) {
        const snap = await db().collection("operatorKeys").get();
        const list = snap.docs.map((d) => ({
          digest: d.id,
          label: d.data().label || "",
          revoked: d.data().revoked === true,
          createdAt: d.data().createdAt ? d.data().createdAt.toDate().toISOString() : null,
          lastUsedAt: d.data().lastUsedAt ? d.data().lastUsedAt.toDate().toISOString() : null,
        }));
        return send(200, { keys: list });
      }
      if (req.method === "POST" && r.length === 3 && r[2] === "revoke") {
        const ref = db().doc(`operatorKeys/${r[1]}`);
        if (!(await ref.get()).exists) return send(404, { error: "key_not_found" });
        await ref.update({ revoked: true });
        return send(200, { ok: true, digest: r[1], revoked: true });
      }
    }

    return send(404, { error: "not_found" });
  } catch (e) {
    console.error(e);
    return send(500, { error: "internal", message: String((e && e.message) || e) });
  }
  }
);
