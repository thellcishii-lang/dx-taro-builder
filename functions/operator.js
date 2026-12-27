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
const plans = require("./lib/plans");
const freeAccount = require("./lib/free-account");

const OPERATOR_SETUP_TOKEN = defineSecret("OPERATOR_SETUP_TOKEN");
// テスト通知メール送信用（billing と同じ Zoho SMTP 認証情報）
const INFOMAIL_USER = defineSecret("INFOMAIL_USER");
const INFOMAIL_PASS = defineSecret("INFOMAIL_PASS");
// 無課金枠へ切り替える時に Stripe 契約を止めるため（billing と同じ secret）
const STRIPE_SECRET_KEY = defineSecret("STRIPE_SECRET_KEY");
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
  for (const d of snap.docs) {
    const ownerId = d.data().ownerId;
    byOwner.set(ownerId, (byOwner.get(ownerId) || 0) + 1);
  }
  return { byOwner };
}

// 自社用（運営者自身のアカウント）判定。売上・契約数・顧客数の集計から除外する。
//   - users/{uid}.internal が明示されていればそれに従う（管理画面のトグルで切替）
//   - 未設定で billingStatus が無い「レガシー」（申し込み経由でない＝課金ゲート
//     対象外。運営者本人のコンソール登録アカウントを含む）は既定で集計対象外。
//     申し込み経由のアカウントは billing.js が internal:false を明示する。
function isInternalUser(d) {
  // 無課金枠は売上・契約数の集計に入れない（表示は「無課金枠」と別に出す）
  if (freeAccount.isFreeAccount(d)) return true;
  if (d.internal === true) return true;
  if (d.internal === false) return false;
  return !("billingStatus" in d);
}

async function internalUidSet() {
  const snap = await db().collection("users").get();
  const set = new Set();
  for (const d of snap.docs) if (isInternalUser(d.data())) set.add(d.id);
  return set;
}

// 集計。users/applications/sites/pages の各 total は「お客様分のみ」で、
// 自社用アカウント分は internal に別掲する（隠さず、売上には数えない）。
// users: [{id, data}], applications: [{id, data}], sites: [{id, data, pageCount}]
function computeStats(users, applications, sites) {
  const internalUids = new Set(users.filter((u) => isInternalUser(u.data)).map((u) => u.id));
  const byBilling = {};
  let customerUsers = 0;
  for (const u of users) {
    if (internalUids.has(u.id)) continue;
    customerUsers++;
    const key = "billingStatus" in u.data ? u.data.billingStatus : "legacy";
    byBilling[key] = (byBilling[key] || 0) + 1;
  }
  const byAppStatus = {};
  let customerApps = 0;
  let internalApps = 0;
  for (const a of applications) {
    if (a.data.uid && internalUids.has(a.data.uid)) { internalApps++; continue; }
    customerApps++;
    const key = a.data.status || "unknown";
    byAppStatus[key] = (byAppStatus[key] || 0) + 1;
  }
  let customerSites = 0, publishedSites = 0, customerPages = 0;
  let internalSites = 0, internalPublishedSites = 0, internalPages = 0;
  const freeUids = new Set(users.filter((u) => freeAccount.isFreeAccount(u.data)).map((u) => u.id));
  let freeSites = 0, freePublishedSites = 0, freePages = 0;
  for (const s of sites) {
    const pages = s.pageCount || 0;
    if (s.data.ownerId && freeUids.has(s.data.ownerId)) {
      freeSites++;
      if (s.data.status === "published") freePublishedSites++;
      freePages += pages;
    }
    if (s.data.ownerId && internalUids.has(s.data.ownerId)) {
      internalSites++;
      if (s.data.status === "published") internalPublishedSites++;
      internalPages += pages;
    } else {
      customerSites++;
      if (s.data.status === "published") publishedSites++;
      customerPages += pages;
    }
  }
  return {
    users: { total: customerUsers, byBillingStatus: byBilling },
    applications: { total: customerApps, byStatus: byAppStatus },
    sites: { total: customerSites, published: publishedSites },
    pages: { total: customerPages },
    // 無課金枠の内訳（internal の中の一部。売上には数えない）
    free: {
      users: freeUids.size,
      sites: freeSites,
      publishedSites: freePublishedSites,
      pages: freePages,
    },
    internal: {
      users: internalUids.size,
      applications: internalApps,
      sites: internalSites,
      publishedSites: internalPublishedSites,
      pages: internalPages,
    },
  };
}

function userView(doc, siteCount) {
  const d = doc.data();
  return {
    uid: doc.id,
    email: d.email || null,
    companyName: d.companyName || null,
    contactName: d.contactName || null,
    plan: d.plan || null,
    industry: d.industry || null,
    // billingStatus が無いアカウントはレガシー（申し込み経由でない）扱い
    billingStatus: "billingStatus" in d ? d.billingStatus : "legacy",
    applicationId: d.applicationId || null,
    stripeCustomerId: d.stripeCustomerId || null,
    stripeSubscriptionId: d.stripeSubscriptionId || null,
    apiEnabled: d.apiEnabled === true,
    // 自社用（集計対象外）かどうか。internalExplicit はフラグが明示設定済みか
    // （未設定のレガシーは既定で自社用扱い）。
    internal: isInternalUser(d),
    internalExplicit: d.internal === true || d.internal === false,
    // 無課金枠（ライト相当・Stripe請求なし・集計対象外）
    accountType: d.accountType || null,
    freeAccount: freeAccount.isFreeAccount(d),
    freeEnabled: freeAccount.isFreeEnabled(d),
    sites: siteCount,
    createdAt: d.createdAt ? d.createdAt.toDate().toISOString() : null,
  };
}

function applicationView(doc, internalUids) {
  const d = doc.data();
  return {
    id: doc.id,
    uid: d.uid || null,
    // 自社用アカウントの申し込み（集計対象外）かどうか
    internal: !!(d.uid && internalUids && internalUids.has(d.uid)),
    companyName: d.companyName || null,
    contactName: d.contactName || null,
    email: d.email || null,
    plan: d.plan || null,
    industry: d.industry || null,
    status: d.status || null,
    stripeCheckoutSessionId: d.stripeCheckoutSessionId || null,
    stripeCustomerId: d.stripeCustomerId || null,
    stripeSubscriptionId: d.stripeSubscriptionId || null,
    createdAt: d.createdAt ? d.createdAt.toDate().toISOString() : null,
    updatedAt: d.updatedAt ? d.updatedAt.toDate().toISOString() : null,
  };
}

// ---- 問い合わせへの返信（運営画面から） ----
// 宛先は保存済み問い合わせの email のみ。任意アドレスへの送信にはしない。
const INQUIRY_COLLECTIONS = { site: "siteInquiries", help: "helpInquiries" };
const REPLY_LOCK_MS = 5 * 60 * 1000;

function validateInquiryReply(body) {
  const subject = String((body && body.subject) || "").trim();
  const text = String((body && body.text) || "").trim();
  const clientRequestId = String((body && body.clientRequestId) || "").trim();
  if (!subject) return { error: "件名を入力してください。" };
  if (subject.length > 200 || /[\r\n]/.test(subject)) return { error: "件名は200文字以内・改行なしで入力してください。" };
  if (!text) return { error: "本文を入力してください。" };
  if (text.length > 10000) return { error: "本文は10000文字以内で入力してください。" };
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(clientRequestId)) return { error: "送信リクエストIDが不正です。画面を再読み込みしてください。" };
  return { subject, text, clientRequestId };
}

function timestampMs(v) {
  if (!v) return null;
  if (typeof v.toDate === "function") return v.toDate().getTime();
  if (v instanceof Date) return v.getTime();
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
}

function isoOf(v) {
  const ms = timestampMs(v);
  return ms == null ? null : new Date(ms).toISOString();
}

// 一覧表示用の返信記録（本文は含めない。件名・日時・宛先だけ）
function inquiryReplyView(x) {
  const replies = Array.isArray(x.replies) ? x.replies : [];
  return {
    replyCount: typeof x.replyCount === "number" ? x.replyCount : replies.length,
    lastReplyAt: isoOf(x.lastReplyAt) || (replies.length ? replies[replies.length - 1].sentAt || null : null),
    lastReplySubject: x.lastReplySubject || (replies.length ? replies[replies.length - 1].subject || null : null),
    replies: replies.map((r) => ({ to: r.to || null, subject: r.subject || null, sentAt: r.sentAt || null })),
    replyError: x.replyError || null,
    replyFailedAt: isoOf(x.replyFailedAt),
  };
}

// ---- 無課金枠への切替（運営画面の「無課金枠」ボタン） ----
// 登録は通常のメール＋パスワード。ここでは登録済みアカウントを無課金枠にし、
// Stripe 契約があればその場で止める（即時解約。次回請求は発生しない）。
// 止められなかった場合は無課金枠にしない（請求が続いたまま「無課金」と
// 表示される形を防ぐ）。オフにしても止めた契約は自動で戻らない。
function stripeClient() {
  const key = plans.stripeSecretKey();
  if (!key) return null;
  return require("stripe")(key);
}

// Stripe 契約を止める。戻り値: { stopped:true } / { stopped:false, reason }
// 既に解約済み・存在しない契約は「止まっている」として扱う。
async function stopStripeSubscription(subscriptionId) {
  if (!subscriptionId) return { stopped: true, hadSubscription: false };
  const stripe = stripeClient();
  if (!stripe) return { stopped: false, reason: "stripe_not_configured" };
  try {
    await stripe.subscriptions.cancel(subscriptionId);
    return { stopped: true, hadSubscription: true };
  } catch (e) {
    const msg = String((e && e.message) || e);
    if ((e && e.code === "resource_missing") || /already canceled|already cancelled/i.test(msg)) {
      return { stopped: true, hadSubscription: true, alreadyStopped: true };
    }
    console.error("[operator] stripe subscription cancel failed", subscriptionId, msg);
    return { stopped: false, reason: msg.slice(0, 200) };
  }
}

exports.operatorApi = onRequest(
  { region: "asia-northeast1", secrets: [OPERATOR_SETUP_TOKEN, INFOMAIL_USER, INFOMAIL_PASS, STRIPE_SECRET_KEY] },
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
        const internalUids = await internalUidSet();
        const list = snap.docs
          .map((d) => applicationView(d, internalUids))
          .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
          .slice(0, 200);
        return send(200, { applications: list });
      }
      if (req.method === "GET" && r.length === 2) {
        const snap = await db().doc(`applications/${r[1]}`).get();
        if (!snap.exists) return send(404, { error: "application_not_found" });
        return send(200, { application: applicationView(snap, await internalUidSet()) });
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
        // POST /operator-api/v1/users/:uid/free — 無課金枠のオン／オフ。
        // body: { enabled: true|false }。オンでライト相当・集計対象外になり、
        // Stripe 契約があればその場で止める。オフで使えなくなる
        // （止めた Stripe 契約は自動で戻らない。有料に戻る場合は通常申し込み）。
        if (req.method === "POST" && r.length === 3 && r[2] === "free") {
          if (body.enabled !== true && body.enabled !== false) {
            return send(422, { error: "validation", message: "enabled は true か false で指定してください。" });
          }
          const current = userSnap.data();
          if (body.enabled === false && !freeAccount.isFreeAccount(current)) {
            return send(409, { error: "not_free_account", message: "このアカウントは無課金枠ではありません。" });
          }
          if (body.enabled === true) {
            if (freeAccount.isFreeEnabled(current)) {
              return send(200, { ok: true, uid: r[1], freeAccount: true, freeEnabled: true, alreadyFree: true });
            }
            const stopped = await stopStripeSubscription(
              current.stripeSubscriptionStoppedAt ? null : (current.stripeSubscriptionId || null));
            if (!stopped.stopped) {
              return send(502, {
                error: "stripe_stop_failed",
                message: "Stripe契約を止められなかったため、無課金枠にしていません。請求が続いていないか確認してください。",
                reason: stopped.reason || "unknown",
              });
            }
            await userRef.update({
              ...freeAccount.freeOnFields(current),
              ...(stopped.hadSubscription
                ? { stripeSubscriptionStoppedAt: admin.firestore.FieldValue.serverTimestamp() }
                : {}),
              freeUpdatedBy: "operator-api",
              freeUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            console.log(`[operator] user ${r[1]} -> free account ON (stripe stopped: ${stopped.hadSubscription === true}, by key: ${auth.label})`);
            return send(200, {
              ok: true, uid: r[1], freeAccount: true, freeEnabled: true,
              plan: "light", stripeStopped: stopped.hadSubscription === true,
            });
          }
          await userRef.update({
            ...freeAccount.freeOffFields(),
            freeUpdatedBy: "operator-api",
            freeUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
          console.log(`[operator] user ${r[1]} -> free account OFF (by key: ${auth.label})`);
          return send(200, { ok: true, uid: r[1], freeAccount: true, freeEnabled: false });
        }
        if (req.method === "POST" && r.length === 3 && (r[2] === "activate" || r[2] === "suspend")) {
          // 無課金枠のオン／オフは専用ボタン（/free）でだけ切り替える
          if (freeAccount.isFreeAccount(userSnap.data())) {
            return send(409, { error: "free_account", message: "無課金枠アカウントです。「無課金枠」ボタンでオン／オフしてください。" });
          }
          const next = r[2] === "activate" ? "active" : "suspended";
          await userRef.update({
            billingStatus: next,
            billingUpdatedBy: "operator-api",
            billingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
          console.log(`[operator] user ${r[1]} billingStatus -> ${next} (by key: ${auth.label})`);
          return send(200, { ok: true, uid: r[1], billingStatus: next });
        }
        // POST /operator-api/v1/users/:uid/internal — 自社用フラグの切替。
        // body: { internal: true|false }。true のアカウントは売上・契約数・
        // 申し込み・サイト・ページの集計から除外される（契約状態は変えない）。
        if (req.method === "POST" && r.length === 3 && r[2] === "internal") {
          // 無課金枠は常に集計対象外（自社用トグルでは変えられない）
          if (freeAccount.isFreeAccount(userSnap.data())) {
            return send(409, { error: "free_account", message: "無課金枠アカウントは常に集計対象外です。" });
          }
          if (body.internal !== true && body.internal !== false) {
            return send(422, { error: "validation", message: "internal は true か false で指定してください。" });
          }
          await userRef.update({
            internal: body.internal,
            internalUpdatedBy: "operator-api",
            internalUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
          console.log(`[operator] user ${r[1]} internal -> ${body.internal} (by key: ${auth.label})`);
          return send(200, { ok: true, uid: r[1], internal: body.internal });
        }
      }
    }

    // 独自ドメイン申し込み一覧・状態更新（pending/processing/done/cancelled）
    if (r[0] === "domain-requests") {
      if (req.method === "GET" && r.length === 1) {
        const snap = await db().collection("domainRequests").get();
        const list = snap.docs.map((d) => {
          const x = d.data();
          return {
            id: d.id, uid: x.ownerId || null, email: x.email || null,
            siteId: x.siteId || null, siteName: x.siteName || "",
            desired: x.desired || "", domain: x.domain || "",
            status: x.status || "pending", source: x.source || null,
            createdAt: x.createdAt ? x.createdAt.toDate().toISOString() : null,
            updatedAt: x.updatedAt ? x.updatedAt.toDate().toISOString() : null,
          };
        }).sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
        return send(200, { domainRequests: list });
      }
      if (req.method === "PATCH" && r.length === 2) {
        if (!["pending", "processing", "done", "cancelled"].includes(body.status)) {
          return send(422, { error: "validation", message: "status は pending/processing/done/cancelled で指定してください。" });
        }
        const ref = db().doc(`domainRequests/${r[1]}`);
        const reqSnap = await ref.get();
        if (!reqSnap.exists) return send(404, { error: "domain_request_not_found" });
        const reqData = reqSnap.data();
        const patch = { status: body.status, updatedAt: admin.firestore.FieldValue.serverTimestamp() };
        // 設定完了（done）で本人へ完了メールを1回だけ送る。
        // 「送信済み」旗は送信できた時だけ立てる。失敗したら旗が立たないので、
        // もう一度 done に設定し直せば送り直せる。
        const sendCompletedMail = body.status === "done" && !reqData.completedMailSentAt;
        await ref.update(patch);
        let completedMailSent = false;
        if (sendCompletedMail) {
          let email = reqData.email || null;
          let companyName = null;
          let contactName = null;
          if (reqData.ownerId) {
            const userSnap = await db().doc(`users/${reqData.ownerId}`).get();
            if (userSnap.exists) {
              email = email || userSnap.data().email || null;
              companyName = userSnap.data().companyName || null;
              contactName = userSnap.data().contactName || null;
            }
          }
          if (email) {
            const r2 = await mail.sendMail(mail.domainCompletedMail({
              email, companyName, contactName,
              domain: reqData.domain || "",
              siteName: reqData.siteName || "",
            }));
            completedMailSent = r2.sent === true;
            if (completedMailSent) {
              await ref.update({ completedMailSentAt: admin.firestore.FieldValue.serverTimestamp() });
            }
          }
        }
        return send(200, { ok: true, id: r[1], status: body.status, completedMailSent });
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
          ownerInternal: ownerSnap.exists ? isInternalUser(ownerSnap.data()) : false,
          ownerFree: ownerSnap.exists ? freeAccount.isFreeAccount(ownerSnap.data()) : false,
          publicUrl: `https://dx-taro.web.app/s/${d.id}/`,
        });
      }
      return send(200, { sites: list });
    }

    // 集計（自社用アカウント分は除外し、internal に別掲する）
    if (req.method === "GET" && r.length === 1 && r[0] === "stats") {
      const usersSnap = await db().collection("users").get();
      const appsSnap = await db().collection("applications").get();
      const sitesSnap = await db().collection("sites").get();
      const sites = [];
      for (const d of sitesSnap.docs) {
        const c = await db().collection(`sites/${d.id}/pages`).count().get();
        sites.push({ id: d.id, data: d.data(), pageCount: c.data().count });
      }
      return send(200, computeStats(
        usersSnap.docs.map((d) => ({ id: d.id, data: d.data() })),
        appsSnap.docs.map((d) => ({ id: d.id, data: d.data() })),
        sites
      ));
    }

    // 自社問い合わせの一覧（新しい順）。
    //   siteInquiries … dx-taro.com 等の公開フォームから（source で入口が分かる）
    //   helpInquiries … コンソールのヘルプ入口から
    // 通知メール未送信（mailSent が true でない）件数を unnotifiedCount で返す。
    // 定期見張りはこの件数を見れば、メール経路が死んで埋もれた問い合わせを拾える。
    if (req.method === "GET" && r.length === 1 && r[0] === "inquiries") {
      const [siteSnap, helpSnap] = await Promise.all([
        db().collection("siteInquiries").orderBy("createdAt", "desc").limit(100).get(),
        db().collection("helpInquiries").orderBy("createdAt", "desc").limit(100).get(),
      ]);
      const shape = (kind) => (d) => {
        const x = d.data();
        return {
          id: d.id,
          kind,
          source: x.source || null,
          categoryLabel: x.categoryLabel || null,
          name: x.name || x.contactName || x.companyName || null,
          email: x.email || null,
          subject: x.subject || null,
          message: x.message || "",
          mailSent: x.mailSent === true,
          mailError: x.mailError || null,
          autoReplySent: x.autoReplySent === true,
          ...inquiryReplyView(x),
          createdAt: x.createdAt ? x.createdAt.toDate().toISOString() : null,
        };
      };
      const inquiries = [
        ...siteSnap.docs.map(shape("site")),
        ...helpSnap.docs.map(shape("help")),
      ].sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
      // 未通知件数は直近100件の窓の外も含めて数える（mailSent:false の件数）。
      // 旧 helpInquiries には mailSent が無い分があるため、その分は一覧側の
      // 表示（未通知バッジ）で拾う。新しい記録は必ず mailSent を持つ。
      const [siteUnnotified, helpUnnotified] = await Promise.all([
        db().collection("siteInquiries").where("mailSent", "==", false).count().get(),
        db().collection("helpInquiries").where("mailSent", "==", false).count().get(),
      ]);
      return send(200, {
        inquiries,
        unnotifiedCount: siteUnnotified.data().count + helpUnnotified.data().count,
      });
    }

    // POST /operator-api/v1/inquiries/:kind/:id/reply — 問い合わせ者へ返信メール
    // 運営キー認証済みのみ。宛先は保存済み問い合わせの email 固定で、
    // 差出人・Reply-To は lib/mail.js の固定（info@dx-taro.com）。
    // 二重送信防止: clientRequestId を送信済みとして記録し、同じIDの再送は
    // 送り直さず alreadySent を返す。送信中はロックし、同時送信は 409。
    if (req.method === "POST" && r.length === 4 && r[0] === "inquiries" && r[3] === "reply") {
      const collection = INQUIRY_COLLECTIONS[r[1]];
      if (!collection || !/^[A-Za-z0-9_-]+$/.test(r[2])) return send(404, { error: "inquiry_not_found" });
      const v = validateInquiryReply(body);
      if (v.error) return send(422, { error: "validation", message: v.error });
      const ref = db().doc(`${collection}/${r[2]}`);
      const claim = await db().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return { status: "not_found" };
        const x = snap.data();
        const email = String(x.email || "").trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { status: "no_email" };
        const sentIds = Array.isArray(x.sentReplyRequestIds) ? x.sentReplyRequestIds : [];
        if (sentIds.includes(v.clientRequestId)) return { status: "already_sent", email };
        const lockMs = timestampMs(x.replySendingAt);
        if (x.replySendingRequestId && lockMs && Date.now() - lockMs < REPLY_LOCK_MS) {
          return { status: "sending", email };
        }
        tx.update(ref, {
          replySendingRequestId: v.clientRequestId,
          replySendingAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return { status: "claimed", email };
      });
      if (claim.status === "not_found") return send(404, { error: "inquiry_not_found", message: "問い合わせが見つかりません。" });
      if (claim.status === "no_email") return send(409, { error: "no_email", message: "この問い合わせには返信先メールアドレスがありません。" });
      if (claim.status === "already_sent") {
        return send(200, { ok: true, sent: true, alreadySent: true, to: claim.email, subject: v.subject });
      }
      if (claim.status === "sending") {
        return send(409, { error: "sending_in_progress", message: "この問い合わせへの返信を送信中です。少し待ってから画面を再読み込みしてください。" });
      }
      const result = await mail.sendMail({
        to: claim.email,
        subject: v.subject,
        text: v.text,
        replyTo: mail.MAIL_FROM_ADDRESS,
      });
      if (!result.sent) {
        const reason = String(result.reason || "unknown").slice(0, 200);
        await ref.update({
          replySendingRequestId: null,
          replySendingAt: null,
          replyError: reason,
          replyFailedAt: admin.firestore.FieldValue.serverTimestamp(),
          lastReplyFailedSubject: v.subject,
        }).catch((e) => console.error("[operator] reply failure record failed", e));
        const code = result.reason === "not_configured" ? 503 : 502;
        return send(code, {
          ok: false,
          error: "mail_send_failed",
          message: "返信メールの送信に失敗しました。記録にも残しました。",
          reason,
          to: claim.email,
        });
      }
      const sentAt = new Date().toISOString();
      let recordWarning = null;
      try {
        await ref.update({
          replies: admin.firestore.FieldValue.arrayUnion({
            requestId: v.clientRequestId,
            to: claim.email,
            subject: v.subject,
            text: v.text,
            sentAt,
            sentBy: auth.label || "",
            ...(result.fallbackFrom ? { fallbackFrom: result.fallbackFrom } : {}),
          }),
          sentReplyRequestIds: admin.firestore.FieldValue.arrayUnion(v.clientRequestId),
          replyCount: admin.firestore.FieldValue.increment(1),
          lastReplyAt: admin.firestore.FieldValue.serverTimestamp(),
          lastReplySubject: v.subject,
          replySendingRequestId: null,
          replySendingAt: null,
          replyError: null,
        });
      } catch (e) {
        // メール自体は送信済み。記録失敗を隠さず画面へ返す。
        console.error("[operator] reply sent but record failed", e);
        recordWarning = "メールは送信しましたが、送信記録の保存に失敗しました。";
      }
      console.log(`[operator] inquiry reply sent: ${r[1]}/${r[2]} to=${claim.email} subject=${v.subject} (by key: ${auth.label})`);
      return send(200, {
        ok: true,
        sent: true,
        to: claim.email,
        subject: v.subject,
        sentAt,
        ...(result.fallbackFrom ? { fallbackFrom: result.fallbackFrom } : {}),
        ...(recordWarning ? { recordWarning } : {}),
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

// スタブテスト用（本番経路では使わない）
exports._test = { isInternalUser, computeStats, validateInquiryReply, inquiryReplyView, stopStripeSubscription };
