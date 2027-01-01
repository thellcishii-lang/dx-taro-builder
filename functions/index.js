// DX-taro じぶんでサイト作成 — AI窓口（AGNOSTIC AI）
// Bearer dxk_ キーで認証。キーは SHA-256 ダイジェストのみを apiKeys/{digest} に保存。
// 申し込み・課金は ./billing.js、運営用窓口は ./operator.js を参照。
const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const crypto = require("crypto");
const mail = require("./lib/mail");
const i18nLib = require("./lib/i18n");
const shopLib = require("./lib/shop");
const shopStore = require("./lib/shop-store");
const { limitsForUser } = require("./lib/plans");
const trialLib = require("./lib/trial");
const industries = require("./lib/industries");
const { validateDomainRequest, domainRequestShape } = require("./lib/domain-requests");
const imagesLib = require("./lib/images");
const imageEditLib = require("./lib/image-edit");
const imageStore = require("./lib/image-store");
const pdfsLib = require("./lib/pdfs");
const pdfStore = require("./lib/pdf-store");
const videosLib = require("./lib/videos");
const videoEditLib = require("./lib/video-edit");
const videoStore = require("./lib/video-store");
const menuSheetLib = require("./lib/menu-sheet");
const contactLib = require("./lib/contact");
const analyticsLib = require("./lib/analytics");
const contactStore = require("./lib/contact-store");
const readinessLib = require("./lib/readiness");
const seoLib = require("./lib/seo");
const googleOnboardingLib = require("./lib/google-onboarding");
const previewEventsLib = require("./lib/preview-events");
const imapTest = require("./lib/imap-test");
const stampLib = require("./lib/stamp");
const stampStore = require("./lib/stamp-store");
const posApi = require("./lib/pos-api");
const tcStore = require("./lib/transfer-credit-store");
const { ensureVapid } = require("./lib/vapid-store");
const mediaLib = require("./lib/media-usage");
const mediaUsageStore = require("./lib/media-usage-store");
const connectLinkLib = require("./lib/connect-link");
const publishStore = require("./lib/publish-store");
const accountGate = require("./lib/account-gate");
const freeAccount = require("./lib/free-account");
const INFOMAIL_USER = defineSecret("INFOMAIL_USER");
const INFOMAIL_PASS = defineSecret("INFOMAIL_PASS");

admin.initializeApp();
const db = admin.firestore();

// サイト/ページ上限はプラン別（lib/plans.js の limitsForUser）。
// users ドキュメントが無いアカウントは未決済扱いで上限0（レガシーは
// ドキュメントを持つので影響しない）。
async function planLimits(uid) {
  const userSnap = await db.doc(`users/${uid}`).get();
  if (!userSnap.exists) return { maxSites: 0, maxPages: 0, trialSites: 0 };
  return limitsForUser(userSnap.data());
}

// 業種まわりの判定に使うアカウント情報（実効プランと固定済みの業種）。
// ライトは最初の本番サイト作成時に業種を決めて固定する（申し込み時は未固定）。
// スタンダード以上はサイトごとに選べる。
async function industryContext(uid) {
  const userSnap = await db.doc(`users/${uid}`).get();
  const d = userSnap.exists ? userSnap.data() : {};
  // 旧10業種のidで保存されていても新7業種へ読み替える。
  return { planId: industries.effectivePlanId(d), userIndustry: industries.migrateIndustryId(d.industry) };
}

function sha256(s) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

// 認証失敗の理由は401の応答にも載せる。functions:log では console.warn の
// 本文が空行になって読めないため、ログを見なくてもAI側で原因が分かる形にする。
// キー値・ハッシュ・uidは理由にもログにも出さない。
async function authenticate(req) {
  const fail = (reason, message) => {
    console.warn(`api auth failed: ${reason}`);
    return { uid: null, reason, message };
  };
  const bearer = (req.headers.authorization || "").match(/^Bearer\s+(dxk_[A-Za-z0-9]+)$/);
  const headerKey = typeof req.headers["x-api-key"] === "string"
    ? req.headers["x-api-key"].trim().match(/^(dxk_[A-Za-z0-9]+)$/)
    : null;
  // 町おこし側と同じ単一ヘッダー形式。Dola等、Authorizationを落とす／
  // 付けられないAIでもそのまま繋がるよう X-AI-Key を正の形式にする。
  const aiKey = typeof req.headers["x-ai-key"] === "string"
    ? req.headers["x-ai-key"].trim().match(/^(dxk_[A-Za-z0-9]+)$/)
    : null;
  // キー値そのものが途中で落とされる環境向けに、base64化したキーも受ける。
  let b64Key = null;
  if (typeof req.headers["x-dx-key-b64"] === "string") {
    try {
      b64Key = Buffer.from(req.headers["x-dx-key-b64"].trim(), "base64")
        .toString("utf8").trim().match(/^(dxk_[A-Za-z0-9]+)$/);
    } catch { b64Key = null; }
  }
  const m = bearer || headerKey || aiKey || b64Key;
  // AI連携URLの続きにパスを付ける形（/connect/{token}/setup-status 等）。
  // Dola等、認証ヘッダーを付けられないAIでも繋がるよう、URL自体を鍵にする。
  // トークンはハッシュで connectLinks を引き、紐づくキーが無効化されていないか確認する。
  let keyDigest = m ? sha256(m[1]) : null;
  if (!keyDigest && req.connectToken && connectLinkLib.isConnectLinkToken(req.connectToken)) {
    const linkSnap = await db.doc(`connectLinks/${sha256(req.connectToken)}`).get();
    if (!linkSnap.exists) return fail("key_not_found", "このAI連携URLは見つかりません。管理画面でAI連携URLを新しく発行して渡してください。");
    const link = linkSnap.data();
    keyDigest = typeof link.keyDigest === "string" && link.keyDigest
      ? link.keyDigest
      : (typeof link.apiKey === "string" && link.apiKey ? sha256(link.apiKey) : null);
    if (!keyDigest) return fail("key_not_found", "このAI連携URLは古い形式です。管理画面でAI連携URLを新しく発行して渡してください。");
  }
  if (!keyDigest) return fail("bad_format", "認証ヘッダーがありません。X-AI-Key: dxk_… の形でAPIキーを付けてください（Authorization: Bearer dxk_…／x-api-key／x-dx-key-b64でも可）。ヘッダーを付けられない場合は、AI連携URLの続きにパスを付けて叩いてください（例: /connect/{token}/setup-status）。");
  const keySnap = await db.doc(`apiKeys/${keyDigest}`).get();
  if (!keySnap.exists) return fail("key_not_found", "このAPIキーは登録されていません。発行したアカウント／プロジェクトが違う可能性があります。");
  if (keySnap.data().revoked) return fail("key_revoked", "このAPIキーは無効化されています。新しいキーを発行してください。");
  const uid = keySnap.data().uid;
  const userSnap = await db.doc(`users/${uid}`).get();
  if (!userSnap.exists) return fail("user_not_found", "APIキーの持ち主のアカウントが見つかりません。");
  if (userSnap.data().apiEnabled !== true) {
    return fail("api_disabled", "AI窓口がOFFです。管理画面でAI窓口をONにしてください。");
  }
  // 無課金枠オフの間はAI連携も止める（読み取りも含む）
  if (freeAccount.isFreeAccount(userSnap.data()) && !freeAccount.isFreeEnabled(userSnap.data())) {
    return fail("free_disabled", "無課金枠が停止中のため、AI連携は使えません。運営にお問い合わせください。");
  }
  keySnap.ref.update({ lastUsedAt: admin.firestore.FieldValue.serverTimestamp() }).catch(() => {});
  return { uid };
}

// 課金ゲート: users/{uid}.billingStatus が存在し "active" でないアカウントは
// サイト作成・公開などの書き込み操作を止める。
// billingStatus が無いアカウントは、Auth 作成日時が2026-12-26より前なら
// レガシー（申し込み経由でない既存アカウント）として対象外。以後に直接
// 作られた未決済アカウントは pending の刻みを入れて止める
// （lib/account-gate.js）。users ドキュメント自体が無い場合も未決済扱い。
async function billingBlockedStatus(uid) {
  const { status } = await accountGate.ensureAccountMark(db, admin, uid);
  if (status === "legacy" || status === "active") return null;
  return status;
}

function isoTime(value) {
  return value && value.toDate ? value.toDate().toISOString() : null;
}

// ページの並び順: sortOrder（小さい順）→ createdAt → id。コンソールと同じ規則。
// ユーザーがページ一覧のつまみで並び替えた順が、APIでも公開でも同じになる。
function sortPageDocs(docs) {
  const millis = (d) => {
    const c = d.data().createdAt;
    return c && c.toMillis ? c.toMillis() : 0;
  };
  return [...docs].sort((a, b) => {
    const ao = typeof a.data().sortOrder === "number" ? a.data().sortOrder : Infinity;
    const bo = typeof b.data().sortOrder === "number" ? b.data().sortOrder : Infinity;
    if (ao !== bo) return ao - bo;
    if (millis(a) !== millis(b)) return millis(a) - millis(b);
    return a.id.localeCompare(b.id);
  });
}

// setup-status の内容。GET /setup-status の応答と、AI連携URLを開いた
// 本文の冒頭（接続確認・サイト一覧・現状）で同じものを使う。
// Dola等は連携URL本文は読めるが続きパスで止まることがあるため、
// 開いた時点で現状が分かる形にする。
async function buildSetupStatus(uid) {
  const sites = await db.collection("sites").where("ownerId", "==", uid).get();
  const configured = seoLib.getConfig().configured;
  const list = await Promise.all(sites.docs.map(async (d) => {
    const data = d.data();
    const published = data.status === "published";
    const conn = published ? await getGoogleConnection(d.id).catch(() => null) : null;
    const onboarding = googleOnboardingLib.googleOnboarding({
      siteId: d.id,
      publicUrl: seoPublicUrl(d.id),
      status: data.status,
      gaMeasurementId: data.gaMeasurementId || null,
      gscVerificationCode: data.gscVerificationCode || null,
      configured,
      connected: !!(conn && conn.connected),
      gscSiteUrl: conn && conn.connected ? conn.gscSiteUrl || null : null,
      gaPropertyId: conn && conn.connected ? conn.gaPropertyId || null : null,
    });
    return {
      siteId: d.id,
      name: data.name || "",
      kind: data.kind || "production",
      published,
      googleOnboarding: onboarding,
    };
  }));
  const remaining = list.length === 0
    ? ["まだサイトがありません。業種と店名を聞いて、試作（POST /sites kind:\"trial\"）から作る提案をしてください"]
    : [
      ...list.filter(x => !x.published).map(x => `「${x.name}」は未公開です。GET /sites/${x.siteId}/readiness で公開前の不足を確認してください`),
      ...list.filter(x => x.published && x.googleOnboarding.missing.length)
        .map(x => `「${x.name}」は公開済みです。次にGSC・GA4登録を一緒に進めてください（不足: ${x.googleOnboarding.missing.join("、")}）。本人へは次の形で促してください: ${x.googleOnboarding.prompt} 手順はGET /sites/${x.siteId}/seo-reportのgoogleOnboarding.stepsにあります。`),
    ];
  return {
    ok: true,
    service: "DX-taro じぶんでサイト作成 AI窓口",
    connected: true,
    sites: list,
    siteCount: list.length,
    remaining,
    next: list.length === 0
      ? "ユーザーに業種と店名を聞いて、試作作りを提案してください。詳しい手順は https://dx-taro.web.app/ai-manual.html"
      : "GET /sites でサイト一覧を読み、各サイトの GET /sites/{siteId}/memo で進捗メモを確認してから迎えてください。詳しい手順は https://dx-taro.web.app/ai-manual.html",
  };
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

// 独自ドメイン申し込みの受付（アカウントで1件、特典で1つ無料）。
// 実際の取得・DNS設定は運営が行う。ここでは受付と運営通知だけ。
async function createDomainRequest(uid, body, source, email) {
  // 独自ドメイン特典は有料契約の特典。無課金枠では受け付けない。
  const domainUserSnap = await db.doc(`users/${uid}`).get();
  if (domainUserSnap.exists && freeAccount.isFreeAccount(domainUserSnap.data())) {
    return { status: 403, body: { error: "free_account", message: "無課金枠では独自ドメイン特典は対象外です。" } };
  }
  const v = validateDomainRequest(body);
  if (!v.ok) return { status: 400, body: { error: v.code, message: v.message } };
  const blocked = await billingBlockedStatus(uid);
  if (blocked) return { status: 403, body: { error: "billing_inactive", message: "ご契約が有効でないため、ドメインを申し込めません。" } };
  const siteSnap = await db.doc(`sites/${v.siteId}`).get();
  if (!siteSnap.exists || siteSnap.data().ownerId !== uid) {
    return { status: 404, body: { error: "site_not_found", message: "サイトが見つかりません。" } };
  }
  const existing = await db.collection("domainRequests")
    .where("ownerId", "==", uid).get();
  const active = existing.docs.find(d => ["pending", "processing", "done"].includes(d.data().status || "pending"));
  if (active) {
    return { status: 409, body: { error: "domain_already_requested", message: "独自ドメインは申し込み済みです（1アカウントに1つまで）。", domainRequest: domainRequestShape(active.id, active.data(), isoTime) } };
  }
  const ref = await db.collection("domainRequests").add({
    ownerId: uid,
    siteId: v.siteId,
    siteName: siteSnap.data().name || "",
    desired: v.desired,
    domain: v.domain,
    status: "pending",
    source,
    email: email || null,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await mail.notifyDomainRequest({ id: ref.id, uid, email, siteId: v.siteId, siteName: siteSnap.data().name || "", desired: v.desired, domain: v.domain });
  // 本人への受付メール（失敗しても受付は止めない）
  if (email) {
    const userSnap = await db.doc(`users/${uid}`).get();
    const user = userSnap.exists ? userSnap.data() : {};
    await mail.sendMail(mail.domainReceivedMail({
      email,
      companyName: user.companyName || null,
      contactName: user.contactName || null,
      domain: v.domain,
      desired: v.desired,
      siteName: siteSnap.data().name || "",
    }));
  }
  const snap = await ref.get();
  return { status: 201, body: domainRequestShape(ref.id, snap.exists ? snap.data() : { ...v, status: "pending", source }, isoTime) };
}

// 画像アップロード（サイトの素材・商品写真）。実体は Firebase Storage、
// 控えは sites/{siteId}/images。コンソール（IDトークン）とAI窓口（dxk_）で共通。
async function handleImageUpload(uid, siteId, body, uploadedBy) {
  const siteSnap = await db.doc(`sites/${siteId}`).get();
  if (!siteSnap.exists || siteSnap.data().ownerId !== uid) {
    return { status: 404, body: { error: "site_not_found", message: "サイトが見つかりません。" } };
  }
  const blocked = await billingBlockedStatus(uid);
  if (blocked) return { status: 403, body: { error: "billing_inactive", message: "ご契約が有効でないため、画像をアップロードできません。" } };
  const v = imagesLib.validateUpload(body);
  if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
  return imageStore.uploadImage(admin, db, siteId, v.value, uploadedBy, isoTime, siteSnap.data());
}

// 画像編集の保存。編集そのものはコンソールの編集画面（ブラウザ）かAI自身の道具で行い、
// こちらは編集済みデータを受け取って新しい画像／上書きで保存する道具を持つ。
async function handleImageEdit(uid, siteId, imageId, body, editedBy) {
  const siteSnap = await db.doc(`sites/${siteId}`).get();
  if (!siteSnap.exists || siteSnap.data().ownerId !== uid) {
    return { status: 404, body: { error: "site_not_found", message: "サイトが見つかりません。" } };
  }
  const blocked = await billingBlockedStatus(uid);
  if (blocked) return { status: 403, body: { error: "billing_inactive", message: "ご契約が有効でないため、編集した画像を保存できません。" } };
  const v = imageEditLib.validateEdit(body);
  if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
  return imageStore.saveEditedImage(admin, db, siteId, imageId, v.value, editedBy, isoTime, siteSnap.data());
}

// PDF読み込み（サイト用・店舗用、画像一覧とは別）。実体は Firebase Storage、
// 控えは sites/{siteId}/pdfs。コンソール（IDトークン）とAI窓口（dxk_）で共通。
async function handlePdfUpload(uid, siteId, body, uploadedBy) {
  const siteSnap = await db.doc(`sites/${siteId}`).get();
  if (!siteSnap.exists || siteSnap.data().ownerId !== uid) {
    return { status: 404, body: { error: "site_not_found", message: "サイトが見つかりません。" } };
  }
  const blocked = await billingBlockedStatus(uid);
  if (blocked) return { status: 403, body: { error: "billing_inactive", message: "ご契約が有効でないため、PDFをアップロードできません。" } };
  const v = pdfsLib.validateUpload(body);
  if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
  return pdfStore.uploadPdf(admin, db, siteId, v.value, uploadedBy, isoTime);
}

// 動画アップロード（サイト用・店舗用、画像・PDFとは別）。実体は Firebase Storage、
// 控えは sites/{siteId}/videos。コンソール（IDトークン）とAI窓口（dxk_）で共通。
async function handleVideoUpload(uid, siteId, body, uploadedBy) {
  const siteSnap = await db.doc(`sites/${siteId}`).get();
  if (!siteSnap.exists || siteSnap.data().ownerId !== uid) {
    return { status: 404, body: { error: "site_not_found", message: "サイトが見つかりません。" } };
  }
  const blocked = await billingBlockedStatus(uid);
  if (blocked) return { status: 403, body: { error: "billing_inactive", message: "ご契約が有効でないため、動画をアップロードできません。" } };
  const v = videosLib.validateUpload(body);
  if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
  return videoStore.uploadVideo(admin, db, siteId, v.value, uploadedBy, isoTime, siteSnap.data());
}

// 動画編集の保存。編集そのものはAI自身の道具で行い、
// こちらは編集済みデータを受け取って新しい動画／上書きで保存する道具を持つ。
async function handleVideoEdit(uid, siteId, videoId, body, editedBy) {
  const siteSnap = await db.doc(`sites/${siteId}`).get();
  if (!siteSnap.exists || siteSnap.data().ownerId !== uid) {
    return { status: 404, body: { error: "site_not_found", message: "サイトが見つかりません。" } };
  }
  const blocked = await billingBlockedStatus(uid);
  if (blocked) return { status: 403, body: { error: "billing_inactive", message: "ご契約が有効でないため、編集した動画を保存できません。" } };
  const v = videoEditLib.validateEdit(body);
  if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
  return videoStore.saveEditedVideo(admin, db, siteId, videoId, v.value, editedBy, isoTime, siteSnap.data());
}

// 動画一覧・フォルダの経路。コンソール（IDトークン）とAI窓口（dxk_）で共通で、
// rest は ["videos", ...] か ["video-folders", ...]。合わなければ null。
// フォルダ作成の課金ゲートはAI窓口だけ（画像・PDFと同じ）。
async function routeVideos(uid, siteId, rest, method, body, uploadedBy, siteData) {
  if (rest[0] === "videos") {
    if (rest.length === 1 && method === "GET") {
      return { status: 200, body: await videoStore.listVideosAndFolders(db, siteId, isoTime, admin) };
    }
    if (rest.length === 1 && method === "POST") {
      return handleVideoUpload(uid, siteId, body, uploadedBy);
    }
    if (rest.length === 2 && method === "PATCH") {
      const v = videosLib.validateVideoPatch(body);
      if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
      return videoStore.patchVideo(admin, db, siteId, rest[1], v.value, isoTime, siteData);
    }
    if (rest.length === 2 && method === "DELETE") {
      const ok = await videoStore.deleteVideo(admin, db, siteId, rest[1]);
      return ok ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "video_not_found", message: "動画が見つかりません。" } };
    }
    // AIが編集のために元動画を取り出す（url から直接ダウンロードしても同じ実体が取れる）
    if (rest.length === 3 && rest[2] === "data" && method === "GET") {
      return videoStore.getVideoData(admin, db, siteId, rest[1]);
    }
    // 編集済み動画の保存 { mode: "new"|"overwrite", name?, contentType, dataBase64, edit? }
    if (rest.length === 3 && rest[2] === "edit" && method === "POST") {
      return handleVideoEdit(uid, siteId, rest[1], body, uploadedBy);
    }
  }
  if (rest[0] === "video-folders") {
    if (rest.length === 1 && method === "GET") {
      const list = await videoStore.listVideos(db, siteId, isoTime);
      return { status: 200, body: { folders: await videoStore.listFolders(db, siteId, isoTime, list) } };
    }
    if (rest.length === 1 && method === "POST") {
      if (uploadedBy === "ai") {
        const blocked = await billingBlockedStatus(uid);
        if (blocked) return { status: 403, body: { error: "billing_inactive", message: "ご契約が有効でないため、フォルダを作れません。" } };
      }
      const v = videosLib.validateFolder(body);
      if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
      return videoStore.createFolder(admin, db, siteId, v.value, isoTime);
    }
    if (rest.length === 2 && method === "PATCH") {
      const v = videosLib.validateFolder(body, { partial: true });
      if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
      const folder = await videoStore.renameFolder(admin, db, siteId, rest[1], v.value.name, isoTime);
      return folder ? { status: 200, body: folder } : { status: 404, body: { error: "folder_not_found", message: "フォルダが見つかりません。" } };
    }
    if (rest.length === 2 && method === "DELETE") {
      const ok = await videoStore.deleteFolder(db, siteId, rest[1], admin, isoTime);
      return ok ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "folder_not_found", message: "フォルダが見つかりません。" } };
    }
  }
  return null;
}

// お問い合わせフォームの受付（公開）。公開中サイト＋お問い合わせONのみ。
// 送信先メールアドレス（未設定なら所有者のメール）へメールで届けるのが主。
// 内部保存はスパム対策（連続送信制限）と、POSレジ画面の受信一覧・着信確認のために残す。
async function handleContactSubmit(req, siteId) {
  const siteSnap = await db.doc(`sites/${siteId}`).get();
  if (!siteSnap.exists || siteSnap.data().status !== "published"
      || (siteSnap.data().kind || "production") === "trial") {
    return { status: 404, body: { error: "contact_not_available", message: "このサイトではお問い合わせを受け付けていません。" } };
  }
  const settings = await contactStore.getSettings(db, siteId);
  if (!settings.enabled) {
    return { status: 409, body: { error: "contact_not_available", message: "このサイトではお問い合わせを受け付けていません。" } };
  }
  const v = contactLib.validateSubmission(req.body || {});
  if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
  // honeypot に値が入っていたら bot。成功したふりをして保存も送信もしない。
  if (v.honeypot) return { status: 200, body: { ok: true } };
  const ip = String(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim();
  const hash = contactStore.senderHash(siteId, ip);
  const recent = await contactStore.recentTimestamps(db, siteId, hash);
  if (contactLib.rateLimited({ ...recent, nowMs: Date.now() })) {
    return { status: 429, body: { error: "rate_limited", message: "送信が続いています。少し時間をおいてからもう一度お試しください。" } };
  }
  const inquiryId = await contactStore.createInquiry(db, siteId, v.value, hash);
  let to = settings.notifyEmail;
  if (!to && siteSnap.data().ownerId) {
    const userSnap = await db.doc(`users/${siteSnap.data().ownerId}`).get();
    to = (userSnap.exists && userSnap.data().email) || "";
  }
  if (to) {
    const r = await mail.sendMail(mail.contactInquiryMail({
      siteName: siteSnap.data().name || "", to, inquiry: v.value,
    }));
    if (r.sent) await contactStore.markMailSent(db, siteId, inquiryId);
    else await contactStore.markMailFailed(db, siteId, inquiryId, r.reason);
  } else {
    // 通知先が無いまま成功表示で埋もれないよう、未通知として理由を残す
    await contactStore.markMailFailed(db, siteId, inquiryId, "no_notify_email");
  }
  // 自動返信（サイト設定でONの時だけ、送信者へその場で返す）
  if (settings.autoReply && settings.autoReply.enabled) {
    const r = await mail.sendMail(mail.contactAutoReplyMail({
      siteName: siteSnap.data().name || "", to: v.value.email, replyTo: to || undefined,
      autoReply: settings.autoReply, inquiry: v.value,
    }));
    if (r.sent) await contactStore.markAutoReplySent(db, siteId, inquiryId);
  }
  return { status: 201, body: { ok: true, message: "お問い合わせを受け付けました。" } };
}

// 自社サイト（DX-taroトップ／じぶんでサイト作成）のお問い合わせ受付（公開）。
// info@dx-taro.com へメールで届ける。保存分は運営画面の問い合わせ一覧でも
// 見られ、通知メール未送信は mailSent:false で見張りが数えられる。
async function handleSiteContactSubmit(req) {
  const body = req.body || {};
  const sourceLabel = contactLib.siteContactSourceLabel(body.source);
  if (!sourceLabel) {
    return { status: 422, body: { error: "validation", messages: ["送信元が正しくありません。"] } };
  }
  const v = contactLib.validateSubmission(body);
  if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
  if (v.honeypot) return { status: 200, body: { ok: true } };
  const ip = String(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim();
  const hash = contactStore.senderHash("site-contact", ip);
  const recent = await contactStore.recentSiteContactTimestamps(db, hash);
  if (contactLib.rateLimited({ ...recent, nowMs: Date.now() })) {
    return { status: 429, body: { error: "rate_limited", message: "送信が続いています。少し時間をおいてからもう一度お試しください。" } };
  }
  const inquiryId = await contactStore.createSiteInquiry(db, body.source, v.value, hash);
  const r = await mail.sendMail(mail.siteContactMail({
    sourceLabel, to: contactLib.SITE_CONTACT_TO, inquiry: v.value,
  }));
  if (r.sent) await contactStore.markSiteInquiryMailSent(db, inquiryId);
  else await contactStore.markSiteInquiryMailFailed(db, inquiryId, r.reason);
  // 自動返信（送信者へ）。失敗しても受付自体は止めない。
  const ar = await mail.sendMail(mail.siteContactAutoReplyMail({ sourceLabel, inquiry: v.value }));
  if (ar.sent) await contactStore.markSiteInquiryAutoReplySent(db, inquiryId);
  return { status: 201, body: { ok: true, message: "お問い合わせを受け付けました。" } };
}

// ---- Google Search Console / GA4 連携（読み取り専用） ----
// 設定は環境変数（GOOGLE_OAUTH_CLIENT_ID 等）。未設定なら configured=false で
// 安全に無効。refresh token は暗号化して sites/{siteId}/googleConnection/current
// に保存し、クライアントからは直接読めない（firestore.rules）。
function seoPublicUrl(siteId) {
  return `https://dx-taro.web.app/s/${siteId}/`;
}
async function getGoogleConnection(siteId) {
  const snap = await db.doc(`sites/${siteId}/googleConnection/current`).get();
  return snap.exists ? snap.data() : null;
}
async function getLatestSeoReport(siteId) {
  const snap = await db.doc(`sites/${siteId}/seoReports/latest`).get();
  return snap.exists ? snap.data() : null;
}
async function seoStatus(siteId, siteData = null) {
  const config = seoLib.getConfig();
  const [conn, report, siteSnap] = await Promise.all([
    getGoogleConnection(siteId), getLatestSeoReport(siteId),
    siteData ? Promise.resolve(null) : db.doc(`sites/${siteId}`).get(),
  ]);
  const site = siteData || (siteSnap && siteSnap.exists ? siteSnap.data() : {});
  const connected = !!(conn && conn.connected);
  const onboarding = googleOnboardingLib.googleOnboarding({
    siteId,
    publicUrl: seoPublicUrl(siteId),
    status: site.status,
    gaMeasurementId: site.gaMeasurementId || null,
    gscVerificationCode: site.gscVerificationCode || null,
    configured: config.configured,
    connected,
    gscSiteUrl: connected ? conn.gscSiteUrl || null : null,
    gaPropertyId: connected ? conn.gaPropertyId || null : null,
  });
  return {
    configured: config.configured,
    connected,
    googleEmail: connected ? (conn.googleEmail || null) : null,
    gscSiteUrl: connected ? (conn.gscSiteUrl || null) : null,
    gaPropertyId: connected ? (conn.gaPropertyId || null) : null,
    gaPropertyName: connected ? (conn.gaPropertyName || null) : null,
    gscProperties: connected && Array.isArray(conn.gscProperties) ? conn.gscProperties : [],
    gaProperties: connected && Array.isArray(conn.gaProperties) ? conn.gaProperties : [],
    lastSyncAt: conn ? isoTime(conn.lastSyncAt) : null,
    lastError: conn ? (conn.lastError || null) : null,
    report: report || null,
    sitemapUrl: `${seoPublicUrl(siteId)}sitemap.xml`,
    robotsUrl: `${seoPublicUrl(siteId)}robots.txt`,
    llmsUrl: `${seoPublicUrl(siteId)}llms.txt`,
    publicUrl: seoPublicUrl(siteId),
    googleOnboarding: onboarding,
  };
}
// 公開中の最新版の全ページ（旧形式 pages 配列・format2 両対応）。
async function readPublishedPages(siteId) {
  const vSnap = await db.collection(`sites/${siteId}/versions`)
    .orderBy("publishedAt", "desc").limit(1).get();
  if (vSnap.empty) return [];
  const version = vSnap.docs[0];
  const vData = version.data();
  if (Array.isArray(vData.pages)) {
    return vData.pages.map((p) => ({ title: p.title || "", path: p.path || "/", html: p.html || "" }));
  }
  const pagesSnap = await version.ref.collection("pages").get();
  const pages = [];
  for (const doc of pagesSnap.docs) pages.push(await publishStore.decodeStoredPage(doc));
  return pages.filter(Boolean)
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
}
// 接続済みサイトのレポート取得・保存。失敗は lastError に記録して投げる
// （buildReport 内の片側失敗は report.errors に入って正常終了する）。
async function syncSeoReport(siteId, siteData) {
  const config = seoLib.getConfig();
  if (!config.configured) {
    const err = new Error("Google連携の読み取りはまだ使えません。GA測定ID・Search Console確認コードの設定とサイトマップ登録は各自で進められます。");
    err.code = "google_oauth_not_configured";
    throw err;
  }
  const conn = await getGoogleConnection(siteId);
  if (!conn || !conn.connected || !conn.encryptedRefreshToken) {
    const err = new Error("Google連携がまだ済んでいません。コンソールのサイト設定「アクセス解析・検索の設定」から連携してください。");
    err.code = "google_not_connected";
    throw err;
  }
  const connRef = db.doc(`sites/${siteId}/googleConnection/current`);
  try {
    const refreshToken = seoLib.decryptToken(conn.encryptedRefreshToken, config.encryptionKey);
    const token = await seoLib.refreshAccessToken(fetch, config, refreshToken);
    // 候補が未取得ならここで取り、自動選択も試みる。
    let { gscProperties, gaProperties, gscSiteUrl, gaPropertyId, gaPropertyName } = conn;
    if (!Array.isArray(gscProperties) || !Array.isArray(gaProperties)) {
      [gscProperties, gaProperties] = await Promise.all([
        seoLib.listGscProperties(fetch, token.access_token).catch(() => []),
        seoLib.listGaProperties(fetch, token.access_token).catch(() => []),
      ]);
      if (!gscSiteUrl) gscSiteUrl = seoLib.matchGscProperty(gscProperties, seoPublicUrl(siteId));
      if (!gaPropertyId) {
        gaPropertyId = seoLib.matchGaProperty(gaProperties, siteData && siteData.gaMeasurementId);
      }
      const gaHit = (gaProperties || []).find((p) => p.propertyId === gaPropertyId);
      gaPropertyName = gaHit ? gaHit.displayName : (gaPropertyName || null);
      await connRef.update({
        gscProperties, gaProperties,
        gscSiteUrl: gscSiteUrl || null,
        gaPropertyId: gaPropertyId || null,
        gaPropertyName: gaPropertyName || null,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    const pages = await readPublishedPages(siteId).catch(() => []);
    const base = seoPublicUrl(siteId).replace(/\/$/, "");
    const inspectionUrls = pages.slice(0, 10).map((p) => {
      const path = publishStore.normalizePath(p.path);
      return path === "/" ? `${base}/` : base + path;
    });
    const report = await seoLib.buildReport({
      fetchFn: fetch,
      accessToken: token.access_token,
      gscSiteUrl: gscSiteUrl || null,
      gaPropertyId: gaPropertyId || null,
      periods: seoLib.computePeriods(),
      inspectionUrls,
    });
    const dateId = seoLib.formatDate(new Date(Date.now() + 9 * 60 * 60 * 1000));
    await Promise.all([
      db.doc(`sites/${siteId}/seoReports/latest`).set(report),
      db.doc(`sites/${siteId}/seoReports/${dateId}`).set(report),
    ]);
    await connRef.update({
      lastSyncAt: admin.firestore.FieldValue.serverTimestamp(),
      lastError: report.errors.length ? report.errors.join("\n").slice(0, 1000) : null,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return report;
  } catch (e) {
    await connRef.update({
      lastError: String((e && e.message) || e).slice(0, 1000),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }).catch(() => {});
    throw e;
  }
}

// memory 512MiB: 画像5MB・動画20MBのbase64受け取り＋sharp配信版生成で
// 既定256MiBだと大きいファイルで落ちうるため。
exports.api = onRequest({ region: "asia-northeast1", memory: "512MiB", secrets: [INFOMAIL_USER, INFOMAIL_PASS] }, async (req, res) => {
  res.set("Content-Type", "application/json");
  const send = (code, obj) => res.status(code).send(JSON.stringify(obj));
  let seg0 = req.path.split("/").filter(Boolean);
  // AI連携URL（公開・認証なし、期限付きリンク）。
  // GET /connect/{linkToken}（/api/v1/connect/{linkToken} でも同じ）
  // AI連携URL発行時に出るURLをAIに渡すと、開いた先に接続一式が全部入っている。
  // キーそのものはURLに入れず、リンクトークンのハッシュで探す。Dola等が
  // URLを事前取得／複数回開いても消費されないよう、最初に開いてから30分は
  // 再表示でき、猶予を過ぎたら平文キーを消す。プレーンテキストで返す。
  const connectToken = (seg0.length === 2 && seg0[0] === "connect") ? seg0[1]
    : (seg0.length === 4 && seg0[0] === "api" && seg0[1] === "v1" && seg0[2] === "connect") ? seg0[3]
    : null;
  // AI連携URLの続きにパスを付けたAPI呼び出し（/connect/{token}/setup-status 等）は
  // /api/v1/{rest} に読み替えて通常のAPI処理へ回す。認証は authenticate が
  // req.connectToken で行う（ヘッダー不要）。
  // Express の req.path は読み取り専用で代入しても変わらないため、
  // 読み替えはルーティングに使う seg0 側で行う（req.path 代入だと404になる）。
  const connectApi = connectLinkLib.rewriteConnectApiSegments(seg0);
  if (connectApi !== null) {
    req.connectToken = connectApi.connectToken;
    seg0 = connectApi.seg;
    res.set("Cache-Control", "no-store");
    res.set("X-Robots-Tag", "noindex");
  }
  if (connectToken !== null) {
    const connectLang = i18nLib.normalizeLang(req.query && req.query.lang)
      || i18nLib.langFromAcceptLanguage(req.headers && req.headers["accept-language"]) || "ja";
    res.set("Content-Type", "text/plain; charset=utf-8");
    res.set("Cache-Control", "no-store");
    res.set("X-Robots-Tag", "noindex");
    if (req.method !== "GET") return res.status(404).send(connectLinkLib.connectLinkGoneBody("not_found", connectLang));
    if (!connectLinkLib.isConnectLinkToken(connectToken)) {
      return res.status(410).send(connectLinkLib.connectLinkGoneBody("not_found", connectLang));
    }
    try {
      const ref = db.doc(`connectLinks/${sha256(connectToken)}`);
      const result = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.exists ? snap.data() : null;
        const state = connectLinkLib.connectLinkState(data, Date.now());
        if (state !== "ok") {
          // 猶予・期限を過ぎたら平文キーを消して残さない
          if (data && data.apiKey) tx.update(ref, { apiKey: admin.firestore.FieldValue.delete() });
          return { state };
        }
        if (!data.usedAt) {
          tx.update(ref, { usedAt: admin.firestore.FieldValue.serverTimestamp() });
        }
        return { state, apiKey: data.apiKey };
      });
      if (result.state !== "ok") return res.status(410).send(connectLinkLib.connectLinkGoneBody(result.state, connectLang));
      // 本文の冒頭に setup-status の内容（接続確認・サイト一覧・現状）を
      // そのまま含める。続きパスを叩けないAIでも、開いた時点で現状が分かる。
      // キーが無効化・AI窓口OFF等なら現状は載せず、従来の本文だけ返す。
      let status = null;
      let userLang = null;
      try {
        const keySnap = await db.doc(`apiKeys/${sha256(result.apiKey)}`).get();
        if (keySnap.exists && !keySnap.data().revoked) {
          const uid = keySnap.data().uid;
          const userSnap = await db.doc(`users/${uid}`).get();
          if (userSnap.exists) userLang = i18nLib.normalizeLang(userSnap.data().lang);
          if (userSnap.exists && userSnap.data().apiEnabled === true
              && !(freeAccount.isFreeAccount(userSnap.data()) && !freeAccount.isFreeEnabled(userSnap.data()))) {
            status = await buildSetupStatus(uid);
          }
        }
      } catch (e) {
        console.error(e);
      }
      status = { ...(status || {}), lang: userLang || connectLang };
      return res.status(200).send(connectLinkLib.connectLinkBody(result.apiKey, connectToken, status));
    } catch (e) {
      console.error(e);
      return res.status(500).send("AI連携URLを開けませんでした。時間をおいてもう一度開くか、管理画面でAI連携URLを新しく発行してください。\n");
    }
  }
  // コンソール（Firebaseログイン）からのドメイン申し込み。dxk_ ではなくIDトークンで認証。
  if (req.method === "POST" && seg0.join("/") === "api/v1/domain-requests-console") {
    try {
      const m = (req.headers.authorization || "").match(/^Bearer\s+(.+)$/);
      if (!m) return send(401, { error: "unauthorized", message: "ログインが必要です。" });
      const decoded = await admin.auth().verifyIdToken(m[1]);
      const result = await createDomainRequest(decoded.uid, req.body || {}, "console", decoded.email || null);
      return send(result.status, result.body);
    } catch (e) {
      console.error(e);
      return send(401, { error: "unauthorized", message: "ログインを確認できませんでした。" });
    }
  }
  // 公開ページ表示の転送量計上（公開・認証なし）。view.html が描画前に呼ぶ。
  // POST /api/v1/public/sites/{siteId}/media-transfer { path }
  // ページに使われているサイト用画像・動画の合計サイズを近似で月次計上し、
  // 枠（1サイト30GB/月×サイト数＋追加分、アカウント合算）を超えていたら stopped: true を返す
  // （view.html はその場合、画像・動画URLを外して描画する）。
  if (seg0[0] === "api" && seg0[1] === "v1" && seg0[2] === "public" && seg0[3] === "sites"
      && seg0.length === 6 && seg0[5] === "media-transfer") {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return send(404, { error: "not_found" });
    try {
      const siteId = seg0[4];
      const siteSnap = await db.doc(`sites/${siteId}`).get();
      if (!siteSnap.exists || siteSnap.data().status !== "published"
          || (siteSnap.data().kind || "production") === "trial") {
        return send(404, { error: "site_not_found" });
      }
      const pagePath = typeof (req.body || {}).path === "string" ? req.body.path : "/";
      const page = await publishStore.readPublishedPage(db, siteId, pagePath);
      const norm = publishStore.normalizePath;
      const ip = String(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim();
      const result = await mediaUsageStore.recordPublicView(
        admin, db, siteId, siteSnap.data(), page ? (page.html || "") : "", norm(pagePath), ip);
      return send(200, result);
    } catch (e) {
      console.error(e);
      return send(500, { error: "internal", message: "転送量の計上に失敗しました。" });
    }
  }
  // お問い合わせフォームの受付（公開・認証なし）。
  // POST /api/v1/public/sites/{siteId}/contact { name, email, subject?, message, website?（honeypot） }
  // 独自ドメインのサイトからも送れるよう CORS を開ける。
  if (seg0[0] === "api" && seg0[1] === "v1" && seg0[2] === "public" && seg0[3] === "sites"
      && seg0.length === 6 && seg0[5] === "contact") {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return send(404, { error: "not_found" });
    try {
      const result = await handleContactSubmit(req, seg0[4]);
      return send(result.status, result.body);
    } catch (e) {
      console.error(e);
      return send(500, { error: "internal", message: "送信に失敗しました。時間をおいてもう一度お試しください。" });
    }
  }
  // 自社サイトのお問い合わせ受付（公開・認証なし）。
  // POST /api/v1/public/site-contact { source: "dx-taro"|"builder"|"maruhachi"|"curry"|"gyoza"|"kushiyaki", name, email, message, website?（honeypot） }
  if (seg0.join("/") === "api/v1/public/site-contact") {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return send(404, { error: "not_found" });
    try {
      const result = await handleSiteContactSubmit(req);
      return send(result.status, result.body);
    } catch (e) {
      console.error(e);
      return send(500, { error: "internal", message: "送信に失敗しました。時間をおいてもう一度お試しください。" });
    }
  }
  // コンソール（Firebaseログイン）のお問い合わせ設定。受信一覧はPOSレジ画面に置く。
  // GET/PUT .../console/sites/{siteId}/contact-settings
  if (seg0[0] === "api" && seg0[1] === "v1" && seg0[2] === "console" && seg0[3] === "sites"
      && seg0[5] === "contact-settings" && (seg0.length === 6 || (seg0.length === 7 && seg0[6] === "imap-test"))) {
    try {
      const m = (req.headers.authorization || "").match(/^Bearer\s+(.+)$/);
      if (!m) return send(401, { error: "unauthorized", message: "ログインが必要です。" });
      const decoded = await admin.auth().verifyIdToken(m[1]);
      const siteId = seg0[4];
      const siteSnap = await db.doc(`sites/${siteId}`).get();
      if (!siteSnap.exists || siteSnap.data().ownerId !== decoded.uid) {
        return send(404, { error: "site_not_found", message: "サイトが見つかりません。" });
      }
      const body0 = req.body || {};
      if (seg0[5] === "contact-settings") {
        if (req.method === "GET") {
          return send(200, {
            settings: await contactStore.getSettings(db, siteId),
            ownerEmail: decoded.email || null,
          });
        }
        if (req.method === "PUT") {
          const v = contactLib.validateSettings(body0, { allowImapPassword: true });
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          return send(200, { settings: await contactStore.updateSettings(db, siteId, v.value) });
        }
        // IMAP接続確認（所有者だけ）。入力中の値、無ければ保存済みの設定＋パスワードで
        // ログインして受信箱の件数だけ確かめる。本文は読まない。
        if (seg0.length === 7 && seg0[6] === "imap-test" && req.method === "POST") {
          const saved = await contactStore.getSettings(db, siteId);
          const v = contactLib.validateImap(body0.imap || saved.imap);
          if (!v.ok || !v.value) return send(422, { error: "validation", messages: v.errors || ["IMAP設定を入れてください。"] });
          const password = typeof body0.imapPassword === "string" && body0.imapPassword
            ? body0.imapPassword : await contactStore.getImapPassword(db, siteId);
          if (!password) return send(422, { error: "validation", messages: ["IMAPパスワードを入れてください。"] });
          const result = await imapTest.testImap({ ...v.value, password });
          return send(result.ok ? 200 : 422, { ok: result.ok, exists: result.exists ?? null, message: result.message });
        }
      }
      return send(404, { error: "not_found" });
    } catch (e) {
      console.error(e);
      return send(500, { error: "internal", message: "お問い合わせの操作に失敗しました。" });
    }
  }
  // コンソール（Firebaseログイン）からの画像・PDF・動画のアップロード・一覧・フォルダ・削除。
  // 画像一覧はサイト用（purpose: site）と店舗用（purpose: shop / shop-item）の2つ、
  // PDF一覧・動画一覧も画像とは別にサイト用・店舗用の2つずつ
  // （pdfs / pdf-folders、videos / video-folders）。
  // フォルダは scope でどちらの一覧のものかを持つ。
  if (seg0[0] === "api" && seg0[1] === "v1" && seg0[2] === "console" && seg0[3] === "sites"
      && (seg0[5] === "images" || seg0[5] === "image-folders" || seg0[5] === "pdfs" || seg0[5] === "pdf-folders"
        || seg0[5] === "videos" || seg0[5] === "video-folders" || seg0[5] === "media-usage")
      && (seg0.length === 6 || seg0.length === 7
        || (seg0.length === 8 && (seg0[5] === "images" || seg0[5] === "videos") && (seg0[7] === "edit" || seg0[7] === "data")))) {
    try {
      const m = (req.headers.authorization || "").match(/^Bearer\s+(.+)$/);
      if (!m) return send(401, { error: "unauthorized", message: "ログインが必要です。" });
      const decoded = await admin.auth().verifyIdToken(m[1]);
      const siteId = seg0[4];
      const siteSnap = await db.doc(`sites/${siteId}`).get();
      if (!siteSnap.exists || siteSnap.data().ownerId !== decoded.uid) {
        return send(404, { error: "site_not_found", message: "サイトが見つかりません。" });
      }
      const body0 = req.body || {};
      if (seg0[5] === "media-usage" && seg0.length === 6 && req.method === "GET") {
        return send(200, await mediaUsageStore.getUsage(db, siteId, siteSnap.data()));
      }
      if (seg0[5] === "images") {
        if (seg0.length === 6 && req.method === "GET") {
          return send(200, await imageStore.listImagesAndFolders(db, siteId, isoTime, admin));
        }
        if (seg0.length === 6 && req.method === "POST") {
          const result = await handleImageUpload(decoded.uid, siteId, body0, "console");
          return send(result.status, result.body);
        }
        if (seg0.length === 7 && req.method === "PATCH") {
          const v = imagesLib.validateImagePatch(body0);
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          const result = await imageStore.patchImage(admin, db, siteId, seg0[6], v.value, isoTime, siteSnap.data());
          return send(result.status, result.body);
        }
        if (seg0.length === 7 && req.method === "DELETE") {
          const ok = await imageStore.deleteImage(admin, db, siteId, seg0[6]);
          return ok ? send(200, { ok: true }) : send(404, { error: "image_not_found", message: "画像が見つかりません。" });
        }
        // 編集画面が元画像を取り出す（公開URLはCORSで読めないことがあるため）
        if (seg0.length === 8 && seg0[7] === "data" && req.method === "GET") {
          const result = await imageStore.getImageData(admin, db, siteId, seg0[6]);
          return send(result.status, result.body);
        }
        // 編集済み画像の保存 { mode: "new"|"overwrite", name?, contentType, dataBase64, edit? }
        if (seg0.length === 8 && seg0[7] === "edit" && req.method === "POST") {
          const result = await handleImageEdit(decoded.uid, siteId, seg0[6], body0, "console");
          return send(result.status, result.body);
        }
      }
      if (seg0[5] === "image-folders") {
        if (seg0.length === 6 && req.method === "GET") {
          const list = await imageStore.listImages(db, siteId, isoTime);
          return send(200, { folders: await imageStore.listFolders(db, siteId, isoTime, list) });
        }
        if (seg0.length === 6 && req.method === "POST") {
          const v = imagesLib.validateFolder(body0);
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          const result = await imageStore.createFolder(admin, db, siteId, v.value, isoTime);
          return send(result.status, result.body);
        }
        if (seg0.length === 7 && req.method === "PATCH") {
          const v = imagesLib.validateFolder(body0, { partial: true });
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          const folder = await imageStore.renameFolder(admin, db, siteId, seg0[6], v.value.name, isoTime);
          return folder ? send(200, folder) : send(404, { error: "folder_not_found", message: "フォルダが見つかりません。" });
        }
        if (seg0.length === 7 && req.method === "DELETE") {
          const ok = await imageStore.deleteFolder(db, siteId, seg0[6], admin, isoTime);
          return ok ? send(200, { ok: true }) : send(404, { error: "folder_not_found", message: "フォルダが見つかりません。" });
        }
      }
      if (seg0[5] === "pdfs") {
        if (seg0.length === 6 && req.method === "GET") {
          return send(200, await pdfStore.listPdfsAndFolders(db, siteId, isoTime));
        }
        if (seg0.length === 6 && req.method === "POST") {
          const result = await handlePdfUpload(decoded.uid, siteId, body0, "console");
          return send(result.status, result.body);
        }
        if (seg0.length === 7 && req.method === "PATCH") {
          const v = pdfsLib.validatePdfPatch(body0);
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          const result = await pdfStore.patchPdf(admin, db, siteId, seg0[6], v.value, isoTime);
          return send(result.status, result.body);
        }
        if (seg0.length === 7 && req.method === "DELETE") {
          const ok = await pdfStore.deletePdf(admin, db, siteId, seg0[6]);
          return ok ? send(200, { ok: true }) : send(404, { error: "pdf_not_found", message: "PDFが見つかりません。" });
        }
      }
      if (seg0[5] === "pdf-folders") {
        if (seg0.length === 6 && req.method === "GET") {
          const list = await pdfStore.listPdfs(db, siteId, isoTime);
          return send(200, { folders: await pdfStore.listFolders(db, siteId, isoTime, list) });
        }
        if (seg0.length === 6 && req.method === "POST") {
          const v = pdfsLib.validateFolder(body0);
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          const result = await pdfStore.createFolder(admin, db, siteId, v.value, isoTime);
          return send(result.status, result.body);
        }
        if (seg0.length === 7 && req.method === "PATCH") {
          const v = pdfsLib.validateFolder(body0, { partial: true });
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          const folder = await pdfStore.renameFolder(admin, db, siteId, seg0[6], v.value.name, isoTime);
          return folder ? send(200, folder) : send(404, { error: "folder_not_found", message: "フォルダが見つかりません。" });
        }
        if (seg0.length === 7 && req.method === "DELETE") {
          const ok = await pdfStore.deleteFolder(db, siteId, seg0[6]);
          return ok ? send(200, { ok: true }) : send(404, { error: "folder_not_found", message: "フォルダが見つかりません。" });
        }
      }
      if (seg0[5] === "videos" || seg0[5] === "video-folders") {
        const result = await routeVideos(decoded.uid, siteId, seg0.slice(5), req.method, body0, "console", siteSnap.data());
        if (result) return send(result.status, result.body);
      }
      return send(404, { error: "not_found" });
    } catch (e) {
      console.error(e);
      // 理由をそのままコンソールに出す（汎用文言だけだと原因が分からない。
      // 例: Storageバケット未作成）。認証済みの所有者向けなので詳細を返してよい。
      const reason = String((e && e.message) || e || "").slice(0, 500);
      return send(500, {
        error: (e && e.code) || "internal",
        message: e && e.expose ? reason : `画像・PDF・動画の操作に失敗しました。（理由: ${reason}）`,
      });
    }
  }
  // Google連携のOAuthコールバック（公開・stateで検証）。
  // GET /api/v1/google/callback?code&state → コンソールへ302リダイレクト。
  if (seg0.join("/") === "api/v1/google/callback") {
    const redirectError = (message) => {
      res.set("Content-Type", "text/html; charset=utf-8");
      return res.redirect(302, `/?google=error&message=${encodeURIComponent(message)}`);
    };
    // Google OAuth連携は外したため、戻り先も無効（コードは残すが到達させない）。
    return redirectError("Google連携は終了しました。GSC・GA4の登録案内と計測設定はそのまま使えます。");
    try {
      if (req.method !== "GET") return redirectError("Google連携の戻り先が正しくありません。");
      const config = seoLib.getConfig();
      if (!config.configured) return redirectError("Google連携の読み取りはまだ使えません。");
      const code = typeof req.query.code === "string" ? req.query.code : "";
      const state = typeof req.query.state === "string" ? req.query.state : "";
      if (req.query.error) return redirectError("Google連携がキャンセルされました。");
      if (!code || !state) return redirectError("Google連携の情報が不足しています。もう一度お試しください。");
      const stateRef = db.doc(`googleOAuthStates/${sha256(state)}`);
      const stateSnap = await stateRef.get();
      await stateRef.delete().catch(() => {}); // stateは一度だけ使う
      if (!stateSnap.exists) return redirectError("連携の有効期限が切れています。もう一度お試しください。");
      const stateData = stateSnap.data();
      const expiresAtMillis = stateData.expiresAt && stateData.expiresAt.toMillis
        ? stateData.expiresAt.toMillis() : (stateData.expiresAtMillis || 0);
      if (!expiresAtMillis || expiresAtMillis < Date.now()) {
        return redirectError("連携の有効期限が切れています。もう一度お試しください。");
      }
      const { uid: ownerUid, siteId } = stateData;
      const siteSnap = await db.doc(`sites/${siteId}`).get();
      if (!siteSnap.exists || siteSnap.data().ownerId !== ownerUid) {
        return redirectError("サイトが見つかりませんでした。");
      }
      const token = await seoLib.exchangeCode(fetch, config, code);
      const existing = await getGoogleConnection(siteId);
      const refreshToken = token.refresh_token
        || (existing && existing.encryptedRefreshToken
          ? seoLib.decryptToken(existing.encryptedRefreshToken, config.encryptionKey) : null);
      if (!refreshToken) {
        return redirectError("Google連携の許可が完了しませんでした。もう一度お試しください。");
      }
      let googleEmail = seoLib.emailFromIdToken(token.id_token);
      if (!googleEmail) {
        googleEmail = await seoLib.fetchGoogleEmail(fetch, token.access_token).catch(() => null);
      }
      // 候補取得と自動選択（失敗しても接続自体は成功扱い）。
      let gscProperties = [];
      let gaProperties = [];
      let lastError = null;
      try {
        [gscProperties, gaProperties] = await Promise.all([
          seoLib.listGscProperties(fetch, token.access_token),
          seoLib.listGaProperties(fetch, token.access_token),
        ]);
      } catch (e) {
        lastError = `連携先の候補を取得できませんでした: ${e.message}`.slice(0, 1000);
      }
      const keepGsc = existing && gscProperties.some((p) => p.siteUrl === existing.gscSiteUrl)
        ? existing.gscSiteUrl : null;
      const keepGa = existing && gaProperties.some((p) => p.propertyId === existing.gaPropertyId)
        ? existing.gaPropertyId : null;
      const gscSiteUrl = keepGsc || seoLib.matchGscProperty(gscProperties, seoPublicUrl(siteId));
      const gaPropertyId = keepGa
        || seoLib.matchGaProperty(gaProperties, siteSnap.data().gaMeasurementId);
      const gaHit = gaProperties.find((p) => p.propertyId === gaPropertyId);
      await db.doc(`sites/${siteId}/googleConnection/current`).set({
        connected: true,
        ownerId: ownerUid,
        encryptedRefreshToken: seoLib.encryptToken(refreshToken, config.encryptionKey),
        scopes: seoLib.SCOPES,
        googleEmail: googleEmail || null,
        gscProperties,
        gaProperties,
        gscSiteUrl: gscSiteUrl || null,
        gaPropertyId: gaPropertyId || null,
        gaPropertyName: gaHit ? gaHit.displayName : null,
        lastError,
        connectedAt: existing && existing.connectedAt
          ? existing.connectedAt : admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
      // 初回sync（失敗しても接続は成功扱い。lastErrorはsync側で記録）。
      await syncSeoReport(siteId, siteSnap.data()).catch(() => {});
      res.set("Content-Type", "text/html; charset=utf-8");
      return res.redirect(302, `/?google=connected&siteId=${encodeURIComponent(siteId)}`);
    } catch (e) {
      console.error(e);
      return redirectError("Google連携に失敗しました。時間をおいてもう一度お試しください。");
    }
  }
  // 公開サイトの sitemap.xml / robots.txt（公開・認証なし）。
  // GET /s/{siteId}/sitemap.xml | robots.txt（firebase.json の rewrites でここへ）
  // GET /api/v1/public/sites/{siteId}/sitemap.xml | robots.txt
  const seoPublicFile = (seg0.length === 3 && seg0[0] === "s"
      && (seg0[2] === "sitemap.xml" || seg0[2] === "robots.txt" || seg0[2] === "llms.txt"))
    ? { siteId: seg0[1], file: seg0[2] }
    : (seg0.length === 6 && seg0[0] === "api" && seg0[1] === "v1" && seg0[2] === "public"
      && seg0[3] === "sites" && (seg0[5] === "sitemap.xml" || seg0[5] === "robots.txt" || seg0[5] === "llms.txt"))
      ? { siteId: seg0[4], file: seg0[5] } : null;
  if (seoPublicFile) {
    try {
      if (req.method !== "GET") return send(404, { error: "not_found" });
      const { siteId, file } = seoPublicFile;
      const siteSnap = await db.doc(`sites/${siteId}`).get();
      if (!siteSnap.exists || siteSnap.data().status !== "published"
          || (siteSnap.data().kind || "production") === "trial") {
        res.set("Content-Type", "text/plain; charset=utf-8");
        return res.status(404).send("not found\n");
      }
      if (file === "robots.txt") {
        res.set("Content-Type", "text/plain; charset=utf-8");
        res.set("Cache-Control", "public, max-age=3600");
        return res.status(200).send(seoLib.buildRobotsTxt(`${seoPublicUrl(siteId)}sitemap.xml`));
      }
      const pages = await readPublishedPages(siteId);
      if (file === "llms.txt") {
        res.set("Content-Type", "text/plain; charset=utf-8");
        res.set("Cache-Control", "public, max-age=3600");
        return res.status(200).send(
          seoLib.buildLlmsTxt(seoPublicUrl(siteId), siteSnap.data().name, pages));
      }
      res.set("Content-Type", "application/xml; charset=utf-8");
      res.set("Cache-Control", "public, max-age=3600");
      return res.status(200).send(seoLib.buildSitemapXml(seoPublicUrl(siteId), pages));
    } catch (e) {
      console.error(e);
      res.set("Content-Type", "text/plain; charset=utf-8");
      return res.status(500).send("error\n");
    }
  }
  // コンソール（Firebaseログイン）のGoogle連携（Search Console / GA4）。
  // GET/PUT/DELETE /api/v1/console/sites/{siteId}/seo
  // POST .../seo/connect（認可URL発行）／ POST .../seo/sync（今すぐ取得）
  if (seg0[0] === "api" && seg0[1] === "v1" && seg0[2] === "console" && seg0[3] === "sites"
      && seg0[5] === "seo"
      && (seg0.length === 6 || (seg0.length === 7 && (seg0[6] === "connect" || seg0[6] === "sync")))) {
    try {
      const m = (req.headers.authorization || "").match(/^Bearer\s+(.+)$/);
      if (!m) return send(401, { error: "unauthorized", message: "ログインが必要です。" });
      let decoded;
      try {
        decoded = await admin.auth().verifyIdToken(m[1]);
      } catch {
        return send(401, { error: "unauthorized", message: "ログインを確認できませんでした。" });
      }
      const siteId = seg0[4];
      const siteSnap = await db.doc(`sites/${siteId}`).get();
      if (!siteSnap.exists || siteSnap.data().ownerId !== decoded.uid) {
        return send(404, { error: "site_not_found", message: "サイトが見つかりません。" });
      }
      const config = seoLib.getConfig();
      if (seg0.length === 7 && seg0[6] === "connect") {
        // Google OAuth連携は外した（登録案内と2種類あると困惑するため）。
        // 開始口は無効。GSC・GA4登録案内と計測設定だけが残る形。
        return send(410, {
          error: "google_oauth_removed",
          message: "Google連携は終了しました。GSC・GA4の登録と、確認コード・測定IDの設定、計測設定はそのまま使えます。数字はGSC・GA4の画面や書き出しをAIに見せてください。",
        });
      }
      if (seg0.length === 7 && seg0[6] === "sync") {
        if (req.method !== "POST") return send(404, { error: "not_found" });
        try {
          const report = await syncSeoReport(siteId, siteSnap.data());
          return send(200, { ok: true, report });
        } catch (e) {
          if (e.code === "google_oauth_not_configured") {
            return send(503, { error: e.code, message: "Google連携の読み取りはまだ使えません。GA測定ID・Search Console確認コードの設定とサイトマップ登録は各自で進められます。" });
          }
          if (e.code === "google_not_connected") return send(409, { error: e.code, message: e.message });
          console.error(e);
          return send(502, { error: "google_sync_failed", message: `Googleのデータ取得に失敗しました。${e.message}` });
        }
      }
      if (req.method === "GET") return send(200, await seoStatus(siteId, siteSnap.data()));
      if (req.method === "PUT") {
        const conn = await getGoogleConnection(siteId);
        if (!conn || !conn.connected) {
          return send(409, { error: "google_not_connected", message: "Google連携がまだ済んでいません。先に連携してください。" });
        }
        const body0 = req.body || {};
        const patch = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
        if ("gscSiteUrl" in body0) {
          if (body0.gscSiteUrl === null || body0.gscSiteUrl === "") {
            patch.gscSiteUrl = null;
          } else if ((conn.gscProperties || []).some((p) => p.siteUrl === body0.gscSiteUrl)) {
            patch.gscSiteUrl = body0.gscSiteUrl;
          } else {
            return send(400, { error: "gsc_property_not_found", message: "選んだSearch Consoleプロパティが候補にありません。" });
          }
        }
        if ("gaPropertyId" in body0) {
          if (body0.gaPropertyId === null || body0.gaPropertyId === "") {
            patch.gaPropertyId = null;
            patch.gaPropertyName = null;
          } else {
            const hit = (conn.gaProperties || [])
              .find((p) => p.propertyId === String(body0.gaPropertyId));
            if (!hit) {
              return send(400, { error: "ga_property_not_found", message: "選んだGoogle Analyticsプロパティが候補にありません。" });
            }
            patch.gaPropertyId = hit.propertyId;
            patch.gaPropertyName = hit.displayName || null;
          }
        }
        await db.doc(`sites/${siteId}/googleConnection/current`).update(patch);
        return send(200, await seoStatus(siteId, siteSnap.data()));
      }
      if (req.method === "DELETE") {
        const conn = await getGoogleConnection(siteId);
        if (conn && conn.encryptedRefreshToken && config.configured) {
          try {
            const refreshToken = seoLib.decryptToken(conn.encryptedRefreshToken, config.encryptionKey);
            await seoLib.revokeToken(fetch, refreshToken);
          } catch { /* 失効はベストエフォート。接続削除は必ず行う */ }
        }
        await db.doc(`sites/${siteId}/googleConnection/current`).delete();
        return send(200, { ok: true });
      }
      return send(404, { error: "not_found" });
    } catch (e) {
      console.error(e);
      return send(500, { error: "internal", message: "Google連携の操作に失敗しました。" });
    }
  }
  const auth = await authenticate(req);
  if (!auth.uid) return send(401, { error: "unauthorized", reason: auth.reason, message: auth.message });
  const uid = auth.uid;

  const seg = seg0; // api v1 ...（AI連携URLの続きパスは読み替え済み）
  if (seg[0] !== "api" || seg[1] !== "v1") return send(404, { error: "not_found" });
  const r = seg.slice(2);
  const body = req.body || {};

  try {
    // GET /api/v1/ping ／ GET /api/v1/setup-status（接続直後に最初に叩く先）
    // 町おこし側と同じく、ここで「どこまで出来ていて何が残っているか」が分かる応答を返す。
    if (req.method === "GET" && r.length === 1 && (r[0] === "ping" || r[0] === "setup-status")) {
      return send(200, await buildSetupStatus(uid));
    }

    // GET /api/v1/industries — 業種一覧。サイト作成・業種変更で使う id と表示名。
    if (req.method === "GET" && r.length === 1 && r[0] === "industries") {
      const ctx = await industryContext(uid);
      return send(200, {
        industries: industries.INDUSTRIES.map((ind) => ({
          id: ind.id,
          name: ind.name,
          note: ind.note,
          // 機能プリセット。status "coming" は近日（未実装）で、まだ使えない。
          features: industries.industryPreset(ind.id),
          presetLabel: industries.industryPresetLabel(ind.id),
        })),
        plan: ctx.planId,
        contractIndustry: ctx.userIndustry,
        contractIndustryName: industries.industryName(ctx.userIndustry),
        // ライトで未固定なら、最初の本番サイト作成時に業種を決めて固定する。
        // 試作サイトでは固定しないので、業種を試してから決められる。
        industryFixed: ctx.planId !== "light" || !!ctx.userIndustry,
        canChooseSiteIndustry: industries.canChooseSiteIndustry(ctx.planId),
      });
    }

    // /api/v1/domain-requests — 独自ドメイン申し込み（アカウントで1つ無料）。
    // AIは空きを調べて候補を出し、ユーザーの明示の「申し込んで」でのみ POST する。
    if (r[0] === "domain-requests" && r.length === 1) {
      if (req.method === "GET") {
        const snap = await db.collection("domainRequests").where("ownerId", "==", uid).get();
        const list = snap.docs.map(d => domainRequestShape(d.id, d.data(), isoTime));
        list.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
        return send(200, { domainRequests: list });
      }
      if (req.method === "POST") {
        const userSnap = await db.doc(`users/${uid}`).get();
        const result = await createDomainRequest(uid, body, "ai", userSnap.exists ? userSnap.data().email || null : null);
        return send(result.status, result.body);
      }
    }

    // MY書庫のフォルダ。サイト単位（unit:"site"）とページ単位（unit:"page"）で別々に持ち、
    // アイテム側の folderId（null は未分類）で分ける。
    const archiveFolderShape = (id, d, count) => ({
      id,
      unit: d.unit,
      name: d.name || "",
      count: count ?? null,
      createdAt: isoTime(d.createdAt),
      updatedAt: isoTime(d.updatedAt),
      updatedBy: d.updatedBy ?? null,
    });
    // folderId の検証: null（未分類）か、自分のその単位のフォルダだけ受け付ける
    const resolveFolderId = async (unit, folderId) => {
      if (folderId === undefined || folderId === null || folderId === "") return { ok: true, folderId: null };
      if (typeof folderId !== "string") return { ok: false };
      const snap = await db.doc(`archiveFolders/${folderId}`).get();
      if (!snap.exists || snap.data().ownerId !== uid || snap.data().unit !== unit) return { ok: false };
      return { ok: true, folderId };
    };
    const archiveQueryFilter = (list, fields) => {
      const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
      const folderId = typeof req.query.folderId === "string" ? req.query.folderId : null;
      return list.filter(item => {
        if (folderId === "none" && item.folderId) return false;
        if (folderId && folderId !== "none" && item.folderId !== folderId) return false;
        if (q && !fields(item).filter(Boolean).join(" ").toLowerCase().includes(q)) return false;
        return true;
      });
    };

    // /api/v1/archive-folders — MY書庫のフォルダ（サイト単位・ページ単位で別々）。
    if (r[0] === "archive-folders" && (r.length === 1 || r.length === 2)) {
      if (r.length === 1 && req.method === "GET") {
        const unit = typeof req.query.unit === "string" ? req.query.unit : null;
        if (unit !== null && unit !== "site" && unit !== "page") {
          return send(400, { error: "archive_folder_unit_invalid", message: "unit は site か page で送ってください。" });
        }
        const snap = await db.collection("archiveFolders").where("ownerId", "==", uid).get();
        const [sitesSnap, pagesSnap] = await Promise.all([
          db.collection("archivedSites").where("ownerId", "==", uid).get(),
          db.collection("archivedPages").where("ownerId", "==", uid).get(),
        ]);
        const counts = {};
        for (const d of [...sitesSnap.docs, ...pagesSnap.docs]) {
          const fid = d.data().folderId;
          if (fid) counts[fid] = (counts[fid] || 0) + 1;
        }
        let list = snap.docs.map(d => archiveFolderShape(d.id, d.data(), counts[d.id] || 0));
        if (unit) list = list.filter(f => f.unit === unit);
        list.sort((a, b) => a.unit.localeCompare(b.unit) || a.name.localeCompare(b.name, "ja"));
        return send(200, { folders: list });
      }
      if (r.length === 1 && req.method === "POST") {
        if (body.unit !== "site" && body.unit !== "page") {
          return send(400, { error: "archive_folder_unit_invalid", message: "unit は site か page で送ってください。" });
        }
        if (typeof body.name !== "string" || !body.name.trim()) {
          return send(400, { error: "archive_folder_name_required", message: "フォルダ名（name）を送ってください。" });
        }
        if (body.name.length > 100) return send(400, { error: "archive_folder_name_too_long", message: "フォルダ名が長すぎます（100字まで）。" });
        const ref = await db.collection("archiveFolders").add({
          ownerId: uid,
          unit: body.unit,
          name: body.name.trim(),
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedBy: "ai",
        });
        const snap = await ref.get();
        return send(201, archiveFolderShape(ref.id, snap.exists ? snap.data() : body, 0));
      }
      if (r.length === 2 && (req.method === "PATCH" || req.method === "DELETE")) {
        const folderRef = db.doc(`archiveFolders/${r[1]}`);
        const folderSnap = await folderRef.get();
        if (!folderSnap.exists || folderSnap.data().ownerId !== uid) {
          return send(404, { error: "archive_folder_not_found", message: "フォルダが見つかりません。" });
        }
        if (req.method === "PATCH") {
          if (typeof body.name !== "string" || !body.name.trim()) {
            return send(400, { error: "archive_folder_name_required", message: "フォルダ名（name）を送ってください。" });
          }
          if (body.name.length > 100) return send(400, { error: "archive_folder_name_too_long", message: "フォルダ名が長すぎます（100字まで）。" });
          await folderRef.update({ name: body.name.trim(), updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedBy: "ai" });
          const snap = await folderRef.get();
          return send(200, archiveFolderShape(r[1], snap.exists ? snap.data() : { ...folderSnap.data(), name: body.name.trim() }, null));
        }
        // フォルダ削除: 中身は消さず未分類（folderId: null）へ移す
        const unit = folderSnap.data().unit;
        const itemsSnap = await db.collection(unit === "site" ? "archivedSites" : "archivedPages")
          .where("ownerId", "==", uid).where("folderId", "==", r[1]).get();
        for (const d of itemsSnap.docs) {
          await d.ref.update({ folderId: null, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        }
        await folderRef.delete();
        return send(200, { ok: true, movedToUncategorized: itemsSnap.size });
      }
    }

    // GET /api/v1/archive — MY書庫に保管中のサイト一覧（サイト単位）。
    // 保管中はプランのサイト・ページ上限に数えず、公開もされない。
    // ?q=名前・メモ、?folderId=フォルダID（none は未分類）で絞れる。
    // PATCH /api/v1/archive/{id} { "folderId"?, "note"? } でフォルダ移動・メモ付け。
    // サイトを書庫へ入れる／取り出す自体はコンソールの操作。
    if (r[0] === "archive" && (r.length === 1 || r.length === 2)) {
      if (r.length === 1 && req.method === "GET") {
        const snap = await db.collection("archivedSites").where("ownerId", "==", uid).get();
        const list = [];
        for (const d of snap.docs) {
          const data = d.data();
          let pages = Number.isFinite(data.pageCount) ? data.pageCount : null;
          if (pages === null) {
            const c = await db.collection(`archivedSites/${d.id}/pages`).count().get();
            pages = c.data().count;
          }
          list.push({
            id: d.id,
            name: data.name || "",
            note: data.note || "",
            folderId: data.folderId ?? null,
            pages,
            statusBeforeArchive: data.statusBeforeArchive || "draft",
            kindBeforeArchive: trialLib.kindOf({ kind: data.kindBeforeArchive }),
            archivedAt: isoTime(data.archivedAt),
          });
        }
        list.sort((a, b) => String(b.archivedAt || "").localeCompare(String(a.archivedAt || "")));
        return send(200, { archivedSites: archiveQueryFilter(list, i => [i.name, i.note]) });
      }
      if (r.length === 2 && req.method === "PATCH") {
        const siteRef = db.doc(`archivedSites/${r[1]}`);
        const siteSnap = await siteRef.get();
        if (!siteSnap.exists || siteSnap.data().ownerId !== uid) {
          return send(404, { error: "archived_site_not_found", message: "保管中のサイトが見つかりません。" });
        }
        const patch = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
        if (body.folderId !== undefined) {
          const resolved = await resolveFolderId("site", body.folderId);
          if (!resolved.ok) return send(400, { error: "archive_folder_invalid", message: "folderId はサイト単位のフォルダIDか null（未分類）で送ってください。" });
          patch.folderId = resolved.folderId;
        }
        if (body.note !== undefined) {
          if (typeof body.note !== "string") return send(400, { error: "archived_site_note_not_string", message: "note は文字列で送ってください。" });
          if (body.note.length > 5000) return send(400, { error: "archived_site_note_too_long", message: "note が長すぎます（5000字まで）。" });
          patch.note = body.note;
        }
        if (Object.keys(patch).length === 1) {
          return send(400, { error: "archived_site_patch_empty", message: "folderId か note を送ってください。" });
        }
        await siteRef.update(patch);
        const data = { ...siteSnap.data(), ...patch };
        return send(200, {
          id: r[1],
          name: data.name || "",
          note: data.note || "",
          folderId: data.folderId ?? null,
          pages: Number.isFinite(data.pageCount) ? data.pageCount : null,
          statusBeforeArchive: data.statusBeforeArchive || "draft",
          archivedAt: isoTime(data.archivedAt),
        });
      }
    }

    // /api/v1/parts — MY書庫のパーツ保管。
    // 他のサイトを見て作った機能など、また使いたい部分を名前付きで残し、次に取り出して使う。
    if (r[0] === "parts" && (r.length === 1 || r.length === 2)) {
      const partShape = (id, d, includeHtml) => {
        const shaped = {
          id,
          name: d.name || "",
          note: d.note || "",
          createdAt: isoTime(d.createdAt),
          updatedAt: isoTime(d.updatedAt),
          updatedBy: d.updatedBy ?? null,
        };
        if (includeHtml) shaped.html = d.html || "";
        return shaped;
      };

      if (r.length === 1 && req.method === "GET") {
        const snap = await db.collection("parts").where("ownerId", "==", uid).get();
        const list = snap.docs.map(d => partShape(d.id, d.data(), false));
        list.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
        return send(200, { parts: list });
      }

      if (r.length === 1 && req.method === "POST") {
        const blocked = await billingBlockedStatus(uid);
        if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、パーツを保管できません。" });
        if (typeof body.name !== "string" || !body.name.trim()) {
          return send(400, { error: "part_name_required", message: "パーツの名前（name）を送ってください。" });
        }
        if (typeof body.html !== "string" || !body.html) {
          return send(400, { error: "part_html_required", message: "パーツのHTML（html）を送ってください。" });
        }
        if (body.note !== undefined && typeof body.note !== "string") {
          return send(400, { error: "part_note_not_string", message: "note は文字列で送ってください。" });
        }
        if (body.name.length > 200) return send(400, { error: "part_name_too_long", message: "名前が長すぎます（200字まで）。" });
        if ((body.note || "").length > 5000) return send(400, { error: "part_note_too_long", message: "note が長すぎます（5000字まで）。" });
        if (body.html.length > 500000) return send(400, { error: "part_html_too_long", message: "HTMLが長すぎます（500000字まで）。" });
        const ref = await db.collection("parts").add({
          ownerId: uid,
          name: body.name.trim(),
          html: body.html,
          note: body.note || "",
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedBy: "ai",
        });
        const snap = await ref.get();
        return send(201, partShape(ref.id, snap.exists ? snap.data() : body, true));
      }

      if (r.length === 2 && (req.method === "GET" || req.method === "DELETE")) {
        const partRef = db.doc(`parts/${r[1]}`);
        const partSnap = await partRef.get();
        if (!partSnap.exists || partSnap.data().ownerId !== uid) {
          return send(404, { error: "part_not_found", message: "パーツが見つかりません。" });
        }
        if (req.method === "GET") return send(200, partShape(r[1], partSnap.data(), true));
        await partRef.delete();
        return send(200, { ok: true });
      }
    }

    // /api/v1/archived-pages — MY書庫のページ単位保管。
    // 保管中はプランのページ上限に数えない。取り出しは GET でHTMLを読んで
    // 対象サイトへ POST /sites/{siteId}/pages する（上限・課金ゲートはそちらで効く）。
    // 取り出した後も書庫の保管は残る。
    if (r[0] === "archived-pages" && (r.length === 1 || r.length === 2)) {
      const pageShape = (id, d, includeHtml) => {
        const shaped = {
          id,
          name: d.name || "",
          note: d.note || "",
          title: d.title || "",
          path: d.path || "/",
          originSiteId: d.originSiteId ?? null,
          originSiteName: d.originSiteName || "",
          originPageId: d.originPageId ?? null,
          folderId: d.folderId ?? null,
          archivedAt: isoTime(d.archivedAt || d.createdAt),
          createdAt: isoTime(d.createdAt),
          updatedAt: isoTime(d.updatedAt),
          updatedBy: d.updatedBy ?? null,
        };
        if (includeHtml) shaped.html = d.html || "";
        return shaped;
      };

      if (r.length === 1 && req.method === "GET") {
        const snap = await db.collection("archivedPages").where("ownerId", "==", uid).get();
        const list = snap.docs.map(d => pageShape(d.id, d.data(), false));
        list.sort((a, b) => String(b.archivedAt || "").localeCompare(String(a.archivedAt || "")));
        // ?q=名前・メモ・元のサイト、?folderId=フォルダID（none は未分類）で絞れる
        return send(200, { archivedPages: archiveQueryFilter(list, i => [i.name, i.note, i.title, i.path, i.originSiteName]) });
      }

      if (r.length === 1 && req.method === "POST") {
        const blocked = await billingBlockedStatus(uid);
        if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、ページを保管できません。" });
        if (typeof body.html !== "string" || !body.html) {
          return send(400, { error: "archived_page_html_required", message: "ページのHTML（html）を送ってください。" });
        }
        for (const f of ["name", "note", "title", "path", "originSiteId", "originSiteName", "originPageId"]) {
          if (body[f] !== undefined && body[f] !== null && typeof body[f] !== "string") {
            return send(400, { error: "archived_page_field_not_string", message: `${f} は文字列で送ってください。` });
          }
        }
        if ((body.name || "").length > 200) return send(400, { error: "archived_page_name_too_long", message: "名前が長すぎます（200字まで）。" });
        if ((body.note || "").length > 5000) return send(400, { error: "archived_page_note_too_long", message: "note が長すぎます（5000字まで）。" });
        if (body.html.length > 500000) return send(400, { error: "archived_page_html_too_long", message: "HTMLが長すぎます（500000字まで）。" });
        const resolvedFolder = await resolveFolderId("page", body.folderId);
        if (!resolvedFolder.ok) return send(400, { error: "archive_folder_invalid", message: "folderId はページ単位のフォルダIDか null（未分類）で送ってください。" });
        const ref = await db.collection("archivedPages").add({
          ownerId: uid,
          name: (body.name || body.title || body.path || "無題のページ").trim(),
          note: body.note || "",
          title: body.title || "",
          path: body.path || "/",
          html: body.html,
          originSiteId: body.originSiteId || null,
          originSiteName: body.originSiteName || "",
          originPageId: body.originPageId || null,
          folderId: resolvedFolder.folderId,
          archivedAt: admin.firestore.FieldValue.serverTimestamp(),
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedBy: "ai",
        });
        const snap = await ref.get();
        return send(201, pageShape(ref.id, snap.exists ? snap.data() : body, true));
      }

      if (r.length === 2 && (req.method === "GET" || req.method === "DELETE" || req.method === "PATCH")) {
        const pageRef = db.doc(`archivedPages/${r[1]}`);
        const pageSnap = await pageRef.get();
        if (!pageSnap.exists || pageSnap.data().ownerId !== uid) {
          return send(404, { error: "archived_page_not_found", message: "保管中のページが見つかりません。" });
        }
        if (req.method === "GET") return send(200, pageShape(r[1], pageSnap.data(), true));
        if (req.method === "PATCH") {
          // フォルダ移動・名前・メモの整理
          const patch = { updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedBy: "ai" };
          if (body.folderId !== undefined) {
            const resolved = await resolveFolderId("page", body.folderId);
            if (!resolved.ok) return send(400, { error: "archive_folder_invalid", message: "folderId はページ単位のフォルダIDか null（未分類）で送ってください。" });
            patch.folderId = resolved.folderId;
          }
          for (const f of ["name", "note"]) {
            if (body[f] === undefined) continue;
            if (typeof body[f] !== "string") return send(400, { error: "archived_page_field_not_string", message: `${f} は文字列で送ってください。` });
            if (f === "name" && body.name.length > 200) return send(400, { error: "archived_page_name_too_long", message: "名前が長すぎます（200字まで）。" });
            if (f === "note" && body.note.length > 5000) return send(400, { error: "archived_page_note_too_long", message: "note が長すぎます（5000字まで）。" });
            patch[f] = f === "name" ? body.name.trim() : body.note;
          }
          if (Object.keys(patch).length === 2) {
            return send(400, { error: "archived_page_patch_empty", message: "folderId / name / note のどれかを送ってください。" });
          }
          await pageRef.update(patch);
          return send(200, pageShape(r[1], { ...pageSnap.data(), ...patch }, false));
        }
        await pageRef.delete();
        return send(200, { ok: true });
      }
    }

    // /api/v1/sites
    if (r[0] === "sites" && r.length === 1) {
      if (req.method === "GET") {
        const snap = await db.collection("sites").where("ownerId", "==", uid).get();
        const list = [];
        for (const d of snap.docs) {
          const c = await db.collection(`sites/${d.id}/pages`).count().get();
          const kind = trialLib.kindOf(d.data());
          list.push({ id: d.id, name: d.data().name, status: d.data().status, kind, industry: industries.migrateIndustryId(d.data().industry), industryName: industries.industryName(d.data().industry), industryPreset: industries.industryPresetLabel(d.data().industry), videoEnabled: mediaLib.videoEnabledOf(d.data()), gaMeasurementId: d.data().gaMeasurementId || null, gscVerificationCode: d.data().gscVerificationCode || null, pages: c.data().count, publicUrl: kind === "trial" ? null : `https://dx-taro.web.app/s/${d.id}/` });
        }
        const limits = await planLimits(uid);
        return send(200, { sites: list, usage: trialLib.usage(list), limits: { maxSites: limits.maxSites, trialSites: limits.trialSites, maxPages: limits.maxPages } });
      }
      if (req.method === "POST") {
        const blocked = await billingBlockedStatus(uid);
        if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、サイトを作成できません。" });
        const kindV = trialLib.validateKind(body.kind);
        if (!kindV.ok) return send(400, { error: kindV.code, message: kindV.message });
        const limits = await planLimits(uid);
        const { sites } = await totalPages(uid);
        const existing = sites.docs.map(d => ({ id: d.id, ...d.data() }));
        if (!trialLib.canCreate(existing, limits, kindV.kind)) {
          return send(409, { error: kindV.kind === "trial" ? "trial_limit" : "site_limit", message: trialLib.limitMessage(limits, kindV.kind) });
        }
        if (!body.name) return send(400, { error: "name_required" });
        // 業種: ライトは最初の本番サイト作成時に決めてアカウントに固定する。
        // 試作では固定しない。スタンダード以上はサイトごとに指定可。
        const ctx = await industryContext(uid);
        const resolved = industries.resolveSiteIndustry({ planId: ctx.planId, userIndustry: ctx.userIndustry, requested: body.industry, kind: kindV.kind });
        if (!resolved.ok) return send(422, { error: resolved.code, message: resolved.message });
        const ref = db.collection("sites").doc();
        const batch = db.batch();
        batch.set(ref, { ownerId: uid, name: body.name, status: "draft", kind: kindV.kind, industry: resolved.industry, createdAt: admin.firestore.FieldValue.serverTimestamp(), updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        if (resolved.fixIndustry) {
          batch.update(db.doc(`users/${uid}`), { industry: resolved.industry, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        }
        await batch.commit();
        return send(201, { id: ref.id, name: body.name, status: "draft", kind: kindV.kind, industry: resolved.industry, industryName: industries.industryName(resolved.industry), industryFixed: ctx.planId !== "light" || !!ctx.userIndustry || resolved.fixIndustry });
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

      // PATCH /api/v1/sites/:id { "industry"?, "kind"?, "gaMeasurementId"?, "gscVerificationCode"? }
      // 業種の変更（ライトは最初の本番で固定。試作では自由）と、
      // 本番⇄試作の切り替え（試作→本番は昇格。本番枠に空きが要る。
      // 本番→試作は公開が止まり下書きに戻る）と、
      // アクセス解析・検索の設定（GA測定ID／Search Console所有権確認コード。
      // ユーザーが渡した値だけ設定する。null・空文字で解除。公開ページの
      // head へは配信時だけタグが入る）。
      if (r.length === 2 && req.method === "PATCH") {
        if (!("industry" in body) && !("kind" in body) && !("gaMeasurementId" in body) && !("gscVerificationCode" in body) && !("videoEnabled" in body)) return send(400, { error: "patch_empty", message: "industry / kind / gaMeasurementId / gscVerificationCode / videoEnabled のどれかを送ってください。" });
        const blocked = await billingBlockedStatus(uid);
        if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、変更できません。" });
        const patch = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
        const result = { id: r[1] };
        // 業種と本番⇄試作は一緒に判定する（ライトは最初の本番で業種が固定されるため）。
        let industryFix = null;
        if ("industry" in body || "kind" in body) {
          let toKind;
          if ("kind" in body) {
            const kindV = trialLib.validateKind(body.kind);
            if (!kindV.ok || !body.kind) return send(400, { error: "kind_invalid", message: "kind は production（本番）か trial（試作）で送ってください。" });
            toKind = kindV.kind;
            const limits = await planLimits(uid);
            const { sites } = await totalPages(uid);
            const existing = sites.docs.map(d => ({ id: d.id, ...d.data() }));
            const me = existing.find(x => x.id === r[1]) || { id: r[1], ...siteSnap.data() };
            const check = trialLib.canChangeKind(existing, me, limits, toKind);
            if (!check.ok) return send(409, { error: check.code, message: check.message });
            patch.kind = toKind;
            if (toKind === "trial") patch.status = "draft";
            result.kind = toKind;
            result.status = patch.status || siteSnap.data().status;
          }
          const ctx = await industryContext(uid);
          const v = industries.validateSiteIndustryChange({
            planId: ctx.planId,
            userIndustry: ctx.userIndustry,
            requested: "industry" in body ? body.industry : undefined,
            siteKind: trialLib.kindOf(siteSnap.data()),
            currentIndustry: siteSnap.data().industry,
            toKind,
          });
          if (!v.ok) return send(422, { error: v.code, message: v.message });
          patch.industry = v.industry;
          result.industry = v.industry;
          result.industryName = industries.industryName(v.industry);
          if (v.fixIndustry) industryFix = v.industry;
        }
        if ("gaMeasurementId" in body) {
          const v = analyticsLib.normalizeGaMeasurementId(body.gaMeasurementId);
          if (!v.ok) return send(400, { error: v.code, message: v.message });
          patch.gaMeasurementId = v.value;
          result.gaMeasurementId = v.value;
        }
        if ("videoEnabled" in body) {
          // 互換で受けるだけ。枠は画像・動画合計300MB/サイトで、オン/オフで変わらない。
          if (typeof body.videoEnabled !== "boolean") return send(400, { error: "video_enabled_invalid", message: "videoEnabled は true か false で送ってください（容量枠には影響しません）。" });
          patch.videoEnabled = body.videoEnabled;
          result.videoEnabled = body.videoEnabled;
        }
        if ("gscVerificationCode" in body) {
          const v = analyticsLib.normalizeGscVerificationCode(body.gscVerificationCode);
          if (!v.ok) return send(400, { error: v.code, message: v.message });
          patch.gscVerificationCode = v.value;
          result.gscVerificationCode = v.value;
        }
        if (industryFix) {
          const batch = db.batch();
          batch.update(siteRef, patch);
          batch.update(db.doc(`users/${uid}`), { industry: industryFix, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
          await batch.commit();
          result.industryFixed = true;
        } else {
          await siteRef.update(patch);
        }
        if ("gaMeasurementId" in body || "gscVerificationCode" in body) {
          const conn = await getGoogleConnection(r[1]).catch(() => null);
          result.googleOnboarding = googleOnboardingLib.googleOnboarding({
            siteId: r[1],
            publicUrl: seoPublicUrl(r[1]),
            status: patch.status || siteSnap.data().status,
            gaMeasurementId: "gaMeasurementId" in patch ? patch.gaMeasurementId : siteSnap.data().gaMeasurementId || null,
            gscVerificationCode: "gscVerificationCode" in patch ? patch.gscVerificationCode : siteSnap.data().gscVerificationCode || null,
            configured: seoLib.getConfig().configured,
            connected: !!(conn && conn.connected),
            gscSiteUrl: conn && conn.connected ? conn.gscSiteUrl || null : null,
            gaPropertyId: conn && conn.connected ? conn.gaPropertyId || null : null,
          });
          result.nextSteps = [result.googleOnboarding.prompt, ...result.googleOnboarding.steps];
        }
        return send(200, result);
      }

      // GET /api/v1/sites/:id/media-usage — サイト側の画像・動画容量と転送量。
      if (r.length === 3 && r[2] === "media-usage" && req.method === "GET") {
        return send(200, await mediaUsageStore.getUsage(db, r[1], siteSnap.data()));
      }

      // 画像（サイト用一覧・店舗用一覧・商品写真）とフォルダ。
      // コンソールでアップロードされた画像をAIが読んで、ページの img や
      // 商品 imageUrl に url を使う。フォルダ分けもAIに頼める。
      // GET 一覧（images + folders）/ POST アップロード
      // { name?, contentType, dataBase64, purpose?, itemId?, folderId? } /
      // PATCH .../images/{imageId} { folderId?, name?, purpose? }（移動・名前変更）/
      // DELETE .../images/{imageId}
      // GET .../images/{imageId}/data（元画像データ。AIが自分の道具で編集するために取り出す）/
      // POST .../images/{imageId}/edit { mode: "new"|"overwrite", name?, contentType, dataBase64, edit? }
      // （編集済みデータの保存。編集・生成そのものはAI側の仕事で、こちらは道具を持つ）
      // GET/POST .../image-folders { name, scope } / PATCH・DELETE .../image-folders/{folderId}
      // （フォルダ削除で中身は未分類に戻る。画像は消えない）
      if ((r[2] === "images" || r[2] === "image-folders")
          && (r.length === 3 || r.length === 4
            || (r.length === 5 && r[2] === "images" && (r[4] === "edit" || r[4] === "data")))) {
        if (r[2] === "images") {
          if (r.length === 3 && req.method === "GET") {
            return send(200, await imageStore.listImagesAndFolders(db, r[1], isoTime, admin));
          }
          if (r.length === 3 && req.method === "POST") {
            const result = await handleImageUpload(uid, r[1], body, "ai");
            return send(result.status, result.body);
          }
          if (r.length === 4 && req.method === "PATCH") {
            const v = imagesLib.validateImagePatch(body);
            if (!v.ok) return send(422, { error: "validation", messages: v.errors });
            const result = await imageStore.patchImage(admin, db, r[1], r[3], v.value, isoTime, siteSnap.data());
            return send(result.status, result.body);
          }
          if (r.length === 4 && req.method === "DELETE") {
            const ok = await imageStore.deleteImage(admin, db, r[1], r[3]);
            return ok ? send(200, { ok: true }) : send(404, { error: "image_not_found", message: "画像が見つかりません。" });
          }
          if (r.length === 5 && r[4] === "data" && req.method === "GET") {
            const result = await imageStore.getImageData(admin, db, r[1], r[3]);
            return send(result.status, result.body);
          }
          if (r.length === 5 && r[4] === "edit" && req.method === "POST") {
            const result = await handleImageEdit(uid, r[1], r[3], body, "ai");
            return send(result.status, result.body);
          }
        }
        if (r[2] === "image-folders") {
          if (r.length === 3 && req.method === "GET") {
            const list = await imageStore.listImages(db, r[1], isoTime);
            return send(200, { folders: await imageStore.listFolders(db, r[1], isoTime, list) });
          }
          if (r.length === 3 && req.method === "POST") {
            const blocked = await billingBlockedStatus(uid);
            if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、フォルダを作れません。" });
            const v = imagesLib.validateFolder(body);
            if (!v.ok) return send(422, { error: "validation", messages: v.errors });
            const result = await imageStore.createFolder(admin, db, r[1], v.value, isoTime);
            return send(result.status, result.body);
          }
          if (r.length === 4 && req.method === "PATCH") {
            const v = imagesLib.validateFolder(body, { partial: true });
            if (!v.ok) return send(422, { error: "validation", messages: v.errors });
            const folder = await imageStore.renameFolder(admin, db, r[1], r[3], v.value.name, isoTime);
            return folder ? send(200, folder) : send(404, { error: "folder_not_found", message: "フォルダが見つかりません。" });
          }
          if (r.length === 4 && req.method === "DELETE") {
            const ok = await imageStore.deleteFolder(db, r[1], r[3], admin, isoTime);
            return ok ? send(200, { ok: true }) : send(404, { error: "folder_not_found", message: "フォルダが見つかりません。" });
          }
        }
        return send(404, { error: "not_found" });
      }

      // PDF（サイト用一覧・店舗用一覧、画像とは別）とフォルダ。
      // コンソールで読み込まれたPDFをAIが資料として読む（url を開いて読む）。
      // GET 一覧（pdfs + folders）/ POST アップロード
      // { name?, contentType: "application/pdf", dataBase64, scope?, folderId? } /
      // PATCH .../pdfs/{pdfId} { folderId?, name?, scope? }（移動・名前変更）/
      // DELETE .../pdfs/{pdfId}
      // GET/POST .../pdf-folders { name, scope } / PATCH・DELETE .../pdf-folders/{folderId}
      // （フォルダ削除で中身は未分類に戻る。PDFは消えない）
      if ((r[2] === "pdfs" || r[2] === "pdf-folders") && (r.length === 3 || r.length === 4)) {
        if (r[2] === "pdfs") {
          if (r.length === 3 && req.method === "GET") {
            return send(200, await pdfStore.listPdfsAndFolders(db, r[1], isoTime));
          }
          if (r.length === 3 && req.method === "POST") {
            const result = await handlePdfUpload(uid, r[1], body, "ai");
            return send(result.status, result.body);
          }
          if (r.length === 4 && req.method === "PATCH") {
            const v = pdfsLib.validatePdfPatch(body);
            if (!v.ok) return send(422, { error: "validation", messages: v.errors });
            const result = await pdfStore.patchPdf(admin, db, r[1], r[3], v.value, isoTime);
            return send(result.status, result.body);
          }
          if (r.length === 4 && req.method === "DELETE") {
            const ok = await pdfStore.deletePdf(admin, db, r[1], r[3]);
            return ok ? send(200, { ok: true }) : send(404, { error: "pdf_not_found", message: "PDFが見つかりません。" });
          }
        }
        if (r[2] === "pdf-folders") {
          if (r.length === 3 && req.method === "GET") {
            const list = await pdfStore.listPdfs(db, r[1], isoTime);
            return send(200, { folders: await pdfStore.listFolders(db, r[1], isoTime, list) });
          }
          if (r.length === 3 && req.method === "POST") {
            const blocked = await billingBlockedStatus(uid);
            if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、フォルダを作れません。" });
            const v = pdfsLib.validateFolder(body);
            if (!v.ok) return send(422, { error: "validation", messages: v.errors });
            const result = await pdfStore.createFolder(admin, db, r[1], v.value, isoTime);
            return send(result.status, result.body);
          }
          if (r.length === 4 && req.method === "PATCH") {
            const v = pdfsLib.validateFolder(body, { partial: true });
            if (!v.ok) return send(422, { error: "validation", messages: v.errors });
            const folder = await pdfStore.renameFolder(admin, db, r[1], r[3], v.value.name, isoTime);
            return folder ? send(200, folder) : send(404, { error: "folder_not_found", message: "フォルダが見つかりません。" });
          }
          if (r.length === 4 && req.method === "DELETE") {
            const ok = await pdfStore.deleteFolder(db, r[1], r[3]);
            return ok ? send(200, { ok: true }) : send(404, { error: "folder_not_found", message: "フォルダが見つかりません。" });
          }
        }
        return send(404, { error: "not_found" });
      }

      // 動画（サイト用一覧・店舗用一覧、画像・PDFとは別）とフォルダ。
      // コンソールでアップロードされた動画をAIが取り出して編集し、編集済みを保存できる。
      // GET 一覧（videos + folders）/ POST アップロード
      // { name?, contentType, dataBase64, scope?, folderId?, durationSec?, width?, height? } /
      // PATCH .../videos/{videoId} { folderId?, name?, scope? }（移動・名前変更）/
      // DELETE .../videos/{videoId}
      // GET .../videos/{videoId}/data（元動画データ。AIが自分の道具で編集するために取り出す。
      //   一覧の url から直接ダウンロードしても同じ実体が取れる）/
      // POST .../videos/{videoId}/edit { mode: "new"|"overwrite", name?, contentType, dataBase64, edit? }
      // （編集済みデータの保存。編集・生成そのものはAI側の仕事で、こちらは道具を持つ）
      // GET/POST .../video-folders { name, scope } / PATCH・DELETE .../video-folders/{folderId}
      // （フォルダ削除で中身は未分類に戻る。動画は消えない）
      if ((r[2] === "videos" || r[2] === "video-folders")
          && (r.length === 3 || r.length === 4
            || (r.length === 5 && r[2] === "videos" && (r[4] === "edit" || r[4] === "data")))) {
        const result = await routeVideos(uid, r[1], r.slice(2), req.method, body, "ai", siteSnap.data());
        if (result) return send(result.status, result.body);
        return send(404, { error: "not_found" });
      }

      // お店機能（予約・POSレジ・モバイルオーダー）。サイトごと、全プラン共通。
      // メニュー登録はAIの仕事（「ラーメン800円」→ POST items）。予約・注文・売上は読み取り。
      // GET/POST /api/v1/sites/:id/shop/items, PATCH/DELETE .../shop/items/:itemId
      // GET .../shop/reservations?date=YYYY-MM-DD, GET .../shop/orders?date=&status=,
      // PATCH .../shop/orders/:orderId（提供状態）, GET .../shop/summary?date=
      // POS連携API: 既存POS側から叩く口（認証はAI連携と同じ接続キー dxk_）。
      // POST pos/member { customerId } / pos/purchase { customerId, amountYen, receiptId, items? }
      // POST pos/stamp { customerId, count, eventId } / pos/coupon/redeem { code }
      // POST pos/coupon/issue { customerId, text?, validDays? }
      if (r[2] === "pos" && r.length >= 4 && req.method === "POST") {
        const siteId = r[1];
        const settings = await shopStore.getSettings(db, siteId);
        const userSnap = await db.doc(`users/${uid}`).get();
        const features = stampLib.entitledFeatures(settings, userSnap.exists ? userSnap.data() : { billingStatus: "pending" });
        const creditGate = async (action) => {
          const g = await tcStore.consume(db, siteId, settings, null, action).catch(() => ({ ok: true }));
          return g.ok ? null : { error: "credit_exhausted", message: "ただいま混み合ってます。時間をおいてもう一度お試しください。" };
        };
        if (r[3] === "member" && r.length === 4) {
          const v = posApi.validateMember(body);
          if (!v.ok) return send(422, { error: "validation", messages: v.messages });
          const custSnap = await db.doc(`sites/${siteId}/stampCustomers/${v.value.customerId}`).get();
          if (!custSnap.exists) return send(404, { error: "member_not_found", message: "その会員コードのお客さんは見つかりません。" });
          const state = await stampStore.customerState(db, siteId, settings, v.value.customerId);
          return send(200, { ok: true, customerId: v.value.customerId, features,
            stampCount: state.total, provisionalCount: state.provisionalCount,
            coupons: (state.coupons || []).filter(c => c.status === "issued")
              .map(c => ({ code: c.code, text: c.text, validUntil: c.validUntil })) });
        }
        if (r[3] === "purchase" && r.length === 4) {
          const v = posApi.validatePurchase(body);
          if (!v.ok) return send(422, { error: "validation", messages: v.messages });
          const gate = await creditGate("stampClaim");
          if (gate) return send(503, gate);
          const purchaseRef = db.doc(`sites/${siteId}/posPurchases/${v.value.receiptId}`);
          const existing = await purchaseRef.get();
          if (existing.exists) return send(200, { ok: true, already: true, receiptId: v.value.receiptId });
          const custSnap = await db.doc(`sites/${siteId}/stampCustomers/${v.value.customerId}`).get();
          if (!custSnap.exists) return send(404, { error: "member_not_found", message: "その会員コードのお客さんは見つかりません。" });
          await purchaseRef.set({ customerId: v.value.customerId, amountYen: v.value.amountYen,
            items: v.value.items, createdAt: admin.firestore.FieldValue.serverTimestamp() });
          let awarded = null;
          const count = features.stamp ? posApi.stampsForAmount(settings, v.value.amountYen) : 0;
          if (count > 0) {
            awarded = await stampStore.awardStamps(db, siteId, settings, features, {
              customerId: v.value.customerId, trigger: "pos", eventId: v.value.receiptId, count });
          }
          return send(200, { ok: true, receiptId: v.value.receiptId, amountYen: v.value.amountYen,
            stampsAwarded: awarded ? awarded.awarded : 0,
            issuedCoupons: awarded ? awarded.issuedCoupons : [] });
        }
        if (r[3] === "stamp" && r.length === 4) {
          if (!features.stamp) return send(403, { error: "stamp_option_required", message: "スタンプは別料金オプション（月額700円・税別／セット月額5,000円・税別）です。" });
          const v = posApi.validateStampAward(body);
          if (!v.ok) return send(422, { error: "validation", messages: v.messages });
          const gate = await creditGate("stampClaim");
          if (gate) return send(503, gate);
          const result = await stampStore.awardStamps(db, siteId, settings, features, {
            customerId: v.value.customerId, trigger: "pos", eventId: v.value.eventId, count: v.value.count });
          return send(200, { ok: true, ...result });
        }
        if (r[3] === "coupon" && r.length === 5 && r[4] === "redeem") {
          if (!features.coupon) return send(403, { error: "coupon_option_required", message: "クーポンの消し込みはクーポン11（月額3,000円・税別）かセット（月額5,000円・税別）の機能です。" });
          const gate = await creditGate("couponRedeem");
          if (gate) return send(503, gate);
          const result = await stampStore.redeemCoupon(db, siteId, body && body.code);
          return send(result.status, result.body);
        }
        if (r[3] === "coupon" && r.length === 5 && r[4] === "issue") {
          const v = posApi.validateMember(body);
          if (!v.ok) return send(422, { error: "validation", messages: v.messages });
          const gate = await creditGate("couponIssue");
          if (gate) return send(503, gate);
          const result = await stampStore.issueCouponsByRequest(db, siteId, settings, features,
            { kind: "normal", customerId: v.value.customerId, text: body.text, validDays: body.validDays });
          return send(result.status, result.body);
        }
        return send(404, { error: "not_found" });
      }
      if (r[2] === "shop" && r.length >= 4) {
        const siteId = r[1];
        if (r[3] === "items" && r.length === 4) {
          if (req.method === "GET") return send(200, { items: await shopStore.listItems(db, siteId) });
          if (req.method === "POST") {
            const blocked = await billingBlockedStatus(uid);
            if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、メニューを登録できません。" });
            const v = shopLib.validateItem(body);
            if (!v.ok) return send(422, { error: "validation", messages: v.errors });
            return send(201, await shopStore.createItem(db, siteId, v.value));
          }
        }
        if (r[3] === "items" && r.length === 5 && (req.method === "PATCH" || req.method === "DELETE")) {
          const blocked = await billingBlockedStatus(uid);
          if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、メニューを変更できません。" });
          if (req.method === "DELETE") {
            const ok = await shopStore.deleteItem(db, siteId, r[4]);
            return ok ? send(200, { ok: true }) : send(404, { error: "item_not_found", message: "商品が見つかりません。" });
          }
          const v = shopLib.validateItem(body, { partial: true });
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          const item = await shopStore.updateItem(db, siteId, r[4], v.value);
          return item ? send(200, item) : send(404, { error: "item_not_found", message: "商品が見つかりません。" });
        }
        // GET .../shop/menu-sheet — メニュー表（印刷用）の組み立て。
        // 商品一覧をカテゴリごとにまとめた形。印刷はコンソールの
        // 「メニュー表を作る」ボタンで、AIは中身（商品・カテゴリ・写真）を整える。
        if (r[3] === "menu-sheet" && r.length === 4 && req.method === "GET") {
          const items = await shopStore.listItems(db, siteId);
          return send(200, menuSheetLib.buildMenuSheet(siteSnap.data().name || "", items));
        }
        if (r[3] === "settings" && r.length === 4) {
          if (req.method === "GET") return send(200, { settings: await shopStore.getSettings(db, siteId) });
          if (req.method === "PUT") {
            const blocked = await billingBlockedStatus(uid);
            if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、お店機能の設定を変更できません。" });
            const current = await shopStore.getSettings(db, siteId);
            const v = shopLib.validateSettings(body, current);
            if (!v.ok) return send(422, { error: "validation", messages: v.errors });
            if (v.value.stampEnabled === true || v.value.chatEnabled === true
                || v.value.chatSiteWidgetEnabled === true
                || v.value.menuPages !== undefined || v.value.menuPagesEnabled === true
              || v.value.pushDesign !== undefined) {
              const userSnap = await db.doc(`users/${uid}`).get();
              const features = stampLib.entitledFeatures(current, userSnap.exists ? userSnap.data() : { billingStatus: "pending" });
              if (v.value.stampEnabled === true && !features.stamp) {
                return send(403, { error: "stamp_option_required", message: "スタンプは別料金オプション（月額700円・税別／セット月額5,000円・税別）です。管理画面のサイト設定「お店機能」→「スタンプ・通知・クーポン・チャット」からお申し込みください。" });
              }
              if ((v.value.chatEnabled === true || v.value.chatSiteWidgetEnabled === true) && !features.chat) {
                return send(403, { error: "chat_option_required", message: "チャット（問い合わせチャット・AI連携のチャット対応を含む）は別料金オプション（月額1,500円・税別・料金は見直し中）です。管理画面のサイト設定「お店機能」→「スタンプ・通知・クーポン・チャット」からお申し込みください。" });
              }
              if ((v.value.menuPages !== undefined || v.value.menuPagesEnabled === true) && !features.menu) {
                return send(403, { error: "menu_option_required", message: "メニューページは別料金オプションです（現在準備中・価格未定）。開始後に申し込めるようになります。" });
              }
            if (v.value.pushDesign !== undefined && !features.push) {
              return send(403, { error: "push_option_required", message: "通知画面の編集はプッシュ通知オプション（月額1,800円・税別）の機能です。管理画面からお申し込みください。" });
            }
            }
            return send(200, { settings: await shopStore.updateSettings(db, siteId, v.value) });
          }
        }
        if (r[3] === "reservations" && r.length === 4 && req.method === "GET") {
          const date = typeof req.query.date === "string" ? req.query.date : shopLib.todayJst();
          // AIには名前・時間・人数だけ。電話番号と備考（連絡先が入りうる）は渡さない。
          const reservations = (await shopStore.listReservations(db, siteId, { date }))
            .map(({ phone, note, ...rest }) => rest);
          return send(200, { date, reservations });
        }
        if (r[3] === "orders" && r.length === 4 && req.method === "GET") {
          // AI分析・「未対応の注文ある？」用。備考と領収書の宛名は渡さない。
          // status: new=注文入ったよ / preparing=準備中だよ / ready=提供可 / served=提供済み / paid=会計済み / cancelled=取消。
          // kitchenCounts は厨房に出ている分（注文入ったよ・準備中・提供可）の件数。
          const all = await shopStore.listOrders(db, siteId, { date: req.query.date, status: req.query.status });
          const orders = all.map(({ note, receipt, ...rest }) => rest);
          const kitchenSource = req.query.date || req.query.status
            ? await shopStore.listOrders(db, siteId, {}) : all;
          const kitchen = shopLib.kitchenOrders(kitchenSource, shopLib.todayJst());
          // 店員呼び出しの対応待ち（客席モバイルオーダーの呼び出しボタン分）
          const staffCalls = await shopStore.listStaffCalls(db, siteId).catch(() => []);
          return send(200, { orders, kitchenCounts: shopLib.kitchenCounts(kitchen), staffCalls });
        }
        if (r[3] === "orders" && r.length === 5 && req.method === "PATCH") {
          // 提供状態の変更: { status: "preparing"|"ready"|"served" } か
          // 明細ごとの段階 { lineIndex, stage: "ready"|"served"|"none" }（旧形 served: true|false も可）。
          // 会計・取消はお店の画面（POSレジ）の仕事なので、AI窓口では受け付けない。
          const blocked = await billingBlockedStatus(uid);
          if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、注文の状態を変更できません。" });
          if (body && body.status !== undefined && !["preparing", "ready", "served"].includes(body.status)) {
            return send(422, { error: "validation", messages: ["AI窓口で変えられるのは status: preparing（準備中）/ ready（提供可）/ served（提供済み）だけです。会計・取消はPOSレジ画面でお願いします。"] });
          }
          const result = await shopStore.updateOrder(db, siteId, r[4], body);
          if (result.status === 200) { const { note, receipt, ...rest } = result.body; return send(200, rest); }
          return send(result.status, result.body);
        }
        if (r[3] === "summary" && r.length === 4 && req.method === "GET") {
          // AI分析のベース集計: ?range=today|week|month / ?from=&to= / ?date=
          return send(200, await shopStore.summary(db, siteId, req.query));
        }
        // サイト毎オプション（スタンプ・通知・クーポン・チャット）。設定は shop/settings
        // （stampEnabled / chatEnabled / stampGoal / stampRewardText / stampDesign）。
        // ここは状態確認と通知送信。お客さんの個人情報・購読先はAIに出さない（人数と送信履歴だけ）。
        if (r[3] === "stamp" && r.length === 4 && req.method === "GET") {
          await ensureVapid(db).catch(() => null);
          const settings = await shopStore.getSettings(db, siteId);
          const userSnap = await db.doc(`users/${uid}`).get();
          const features = stampLib.entitledFeatures(settings, userSnap.exists ? userSnap.data() : { billingStatus: "pending" });
          const contracted = stampLib.resolveOptions(settings);
          const [summary, messages, chat] = await Promise.all([
            stampStore.ownerSummary(db, siteId),
            stampStore.listPushMessages(db, siteId, 20),
            stampStore.listChatThreads(db, siteId, 1).catch(() => ({ unreadCount: 0 })),
          ]);
          return send(200, {
            features,
            options: Object.values(stampLib.STAMP_OPTIONS).map(o => ({
              id: o.id, name: o.name, priceLabel: o.priceLabel,
              priceYenExTax: o.priceYenExTax, optionFeatures: o.features, comingSoon: o.comingSoon === true,
              status: contracted[o.id] ? contracted[o.id].status : null })),
            settings: stampLib.resolveStampSettings(settings),
            summary, messages,
            chatUnreadCount: chat.unreadCount || 0,
            pushConfigured: stampLib.vapidConfig().configured,
          });
        }
        // チャットの確認とAI連携の返信。チャットオプション（月額1,500円・税別／
        // チャット）契約時のみ使える。未契約では読めない・付けられない・返せない。
        // お客さんは匿名で個人情報は持っていない。本文に書かれた連絡先らしいものは
        // AIへ渡す前に伏せる（店の画面では原文）。AIが読んでも店側の既読にはしない
        // （店の人がPOS／コンソールで開いて初めて既読。AIが auto で送信した分は
        // 店側の未読が解け、draft の下書きは確認が要るので未読のまま残る）。
        if (r[3] === "chat" && (r.length === 4 || r.length === 5) && req.method === "GET") {
          const settings = await shopStore.getSettings(db, siteId);
          const userSnap = await db.doc(`users/${uid}`).get();
          const features = stampLib.entitledFeatures(settings, userSnap.exists ? userSnap.data() : { billingStatus: "pending" });
          const resolved = stampLib.resolveStampSettings(settings);
          if (!features.chat) {
            return send(200, { entitled: false, chatEnabled: settings.chatEnabled === true,
              chatSiteWidget: false, chatAiMode: resolved.chatAiMode, unreadCount: 0, threads: [],
              message: "チャット（問い合わせチャット・AI連携のチャット対応を含む）は別料金オプション（月額1,500円・税別・料金は見直し中）です。未契約のため使えません。" });
          }
          if (r.length === 5) {
            if (!stampLib.isCustomerId(r[4])) return send(404, { error: "thread_not_found", message: "スレッドが見つかりません。" });
            const messages = await stampStore.listChatMessages(db, siteId, r[4]);
            const thread = await stampStore.getChatThread(db, siteId, r[4]);
            return send(200, { entitled: true, customerId: r[4],
              chatEnabled: settings.chatEnabled === true, chatAiMode: resolved.chatAiMode,
              messages: stampLib.maskChatMessagesForAi(messages),
              aiDraft: thread && thread.aiDraft
                ? { ...thread.aiDraft, text: stampLib.maskPersonalText(thread.aiDraft.text) } : null });
          }
          const { threads, unreadCount } = await stampStore.listChatThreads(db, siteId);
          return send(200, { entitled: true, chatEnabled: settings.chatEnabled === true,
            chatSiteWidget: !!(settings.chatEnabled && resolved.chatSiteWidgetEnabled),
            chatAiMode: resolved.chatAiMode, unreadCount,
            threads: stampLib.maskChatThreadsForAi(threads) });
        }
        // AI連携の返信: POST .../shop/chat/{customerId}/reply { text }
        // 店の設定 chatAiMode で行き先が決まる（AI側では選べない）:
        //   auto  … そのまま送信（一次対応を任せる。via:"ai" が付く）
        //   draft … 下書きとして置く（店がPOS／コンソールで確認して送る）
        //   off   … 拒否（AIは読むだけ）
        if (r[3] === "chat" && r.length === 6 && r[5] === "reply" && req.method === "POST") {
          const blocked = await billingBlockedStatus(uid);
          if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、チャットに返信できません。" });
          const settings = await shopStore.getSettings(db, siteId);
          const userSnap = await db.doc(`users/${uid}`).get();
          const features = stampLib.entitledFeatures(settings, userSnap.exists ? userSnap.data() : { billingStatus: "pending" });
          if (!features.chat) {
            return send(403, { error: "chat_option_required", message: "チャット（AI連携のチャット対応を含む）は別料金オプション（月額1,500円・税別・料金は見直し中）です。未契約のため返信できません。管理画面のサイト設定「お店機能」→「スタンプ・通知・クーポン・チャット」からお申し込みください。" });
          }
          if (settings.chatEnabled !== true) {
            return send(409, { error: "chat_not_active", message: "このサイトではチャットがオフです。先に chatEnabled をオンにしてください。" });
          }
          if (!stampLib.isCustomerId(r[4])) return send(404, { error: "thread_not_found", message: "スレッドが見つかりません。" });
          const v = stampLib.validateChatMessage(body);
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          const mode = stampLib.resolveStampSettings(settings).chatAiMode;
          if (mode === "off") {
            return send(403, { error: "chat_ai_off", message: "このサイトはAI返信モードが off（AIは読むだけ）です。返信は店の人がPOSレジ／管理画面で行います。モードは管理画面か PUT shop/settings の chatAiMode で変えられます。" });
          }
          if (mode === "draft") {
            const draft = await stampStore.saveChatDraft(db, siteId, r[4], v.value.text);
            return send(200, { ok: true, sent: false, draft: true, chatAiMode: mode,
              customerId: r[4], aiDraft: draft,
              message: "下書きとして置きました。店の人がPOSレジ／管理画面で確認して送ります（まだお客さんには届いていません）。" });
          }
          const result = await stampStore.sendChatMessage(db, siteId, r[4], "shop", v.value.text, { via: "ai" });
          await stampStore.clearChatDraft(db, siteId, r[4]).catch(() => {});
          let pushResult = null;
          if (features.push && stampLib.vapidConfig().configured) {
            pushResult = await stampStore.sendPushToCustomer(db, siteId, r[4], {
              title: `${siteSnap.data().name || "お店"}からメッセージ`,
              body: v.value.text.slice(0, 100),
            }).catch(() => null);
          }
          return send(200, { ok: true, sent: true, draft: false, chatAiMode: mode,
            customerId: r[4], message: result.message, push: pushResult });
        }
        // 通常／休眠復活クーポンの発行（他の5種類は couponRules で自動発行）。
        // ユーザーに内容と対象を読み上げて確認してから送ること（説明書参照）。
        if (r[3] === "coupon-issue" && r.length === 4 && req.method === "POST") {
          const blocked = await billingBlockedStatus(uid);
          if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、クーポンを発行できません。" });
          const settings = await shopStore.getSettings(db, siteId);
          const userSnap = await db.doc(`users/${uid}`).get();
          const features = stampLib.entitledFeatures(settings, userSnap.exists ? userSnap.data() : { billingStatus: "pending" });
          const result = await stampStore.issueCouponsByRequest(db, siteId, settings, features, body);
          return send(result.status, result.body);
        }
        if (r[3] === "push" && r.length === 4 && req.method === "POST") {
          const blocked = await billingBlockedStatus(uid);
          if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、プッシュ通知を送れません。" });
          const settings = await shopStore.getSettings(db, siteId);
          const userSnap = await db.doc(`users/${uid}`).get();
          const features = stampLib.entitledFeatures(settings, userSnap.exists ? userSnap.data() : { billingStatus: "pending" });
          if (!features.push) return send(403, { error: "push_option_required", message: "プッシュ通知は別料金オプション（月額1,800円・税別）です。管理画面からお申し込みください。" });
          await ensureVapid(db).catch(() => null);
          if (!stampLib.vapidConfig().configured) {
            return send(503, { error: "push_not_configured", message: "プッシュ通知の鍵（VAPID）がまだ設定されていません。運営側の設定後に使えます。" });
          }
          const v = stampLib.validatePushMessage(body);
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          const result = await stampStore.sendPushToAll(db, siteId, v.value, "ai");
          return send(200, { ok: true, message: result });
        }
        return send(404, { error: "not_found" });
      }

      // お問い合わせ（フォーム受付・メール転送）。サイトごと、全プラン共通。
      // GET/PUT .../contact/settings { enabled?, notifyEmail? }
      // GET .../contact/inquiries — AIには名前・件名・日時・未読/既読だけ。
      // メールアドレスと本文は渡さない（中身は所有者がPOSレジ画面／メールで読む）。
      if (r[2] === "contact" && r.length === 4) {
        const siteId = r[1];
        if (r[3] === "settings") {
          if (req.method === "GET") return send(200, { settings: await contactStore.getSettings(db, siteId) });
          if (req.method === "PUT") {
            const blocked = await billingBlockedStatus(uid);
            if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、お問い合わせの設定を変更できません。" });
            const v = contactLib.validateSettings(body);
            if (!v.ok) return send(422, { error: "validation", messages: v.errors });
            return send(200, { settings: await contactStore.updateSettings(db, siteId, v.value) });
          }
        }
        if (r[3] === "inquiries" && req.method === "GET") {
          const inquiries = (await contactStore.listInquiries(db, siteId, { limit: req.query.limit, isoTime }))
            .map((i) => ({ id: i.id, name: i.name, subject: i.subject, status: i.status, createdAt: i.createdAt }));
          return send(200, { inquiries, unreadCount: await contactStore.unreadCount(db, siteId) });
        }
        return send(404, { error: "not_found" });
      }

      // GET /api/v1/sites/:id/preview-state
      // ユーザーが今見ている画面そのもの（開いているページ・スクロール位置・
      // 見えている見出しと文字・書庫／色の窓の開閉）と、指定した場所・試しの色を読む。
      // 閉じた参照は reference にも windows にも残らない。capturedAt / ageSec で鮮度が分かる。
      if (r[2] === "preview-state" && r.length === 3 && req.method === "GET") {
        const snap = await db.doc(`sites/${r[1]}/previewState/current`).get();
        if (!snap.exists) {
          return send(200, { siteId: r[1], siteName: null, pageId: null, pageTitle: null, pagePath: null, view: null, windows: null, capturedAt: null, ageSec: null, elements: [], range: null, trialColors: [], rangeTrialColor: null, themeColor: null, colorMode: null, device: null, orientation: null, selectedPart: null, reference: null, imageEdit: null, messages: [], lastMessage: null, dragResult: null, shapeEdit: null, threeDEdit: null, confirmedSelection: null, updatedAt: null, cursor: null, sketch: null });
        }
        const cursorSnap = await db.doc(`sites/${r[1]}/previewState/cursor`).get();
        const cursorRaw = cursorSnap.exists ? cursorSnap.data() : null;
        const cursor = cursorRaw && Date.now() - (cursorRaw.sentAt || 0) < 10000 ? {
          pageId: cursorRaw.pageId ?? null, device: cursorRaw.device ?? null,
          xPercent: cursorRaw.xPercent ?? null, yPercent: cursorRaw.yPercent ?? null,
          pageXPercent: cursorRaw.pageXPercent ?? null, pageYPercent: cursorRaw.pageYPercent ?? null,
          pointerType: cursorRaw.pointerType ?? null,
          ageSec: Math.max(0, Math.round((Date.now() - cursorRaw.sentAt) / 1000)),
        } : null;
        // スケッチ（まる・線）: セッションごとの previewState/sketch-* を集める。
        // 「スケッチを消す」より前と、10分より古い線は返さない。
        const sketchSnap = await db.collection(`sites/${r[1]}/previewState`).get();
        let sketchClearedAt = 0;
        const sketchDocs = [];
        let shapeDoc = null;
        let threeDDoc = null;
        sketchSnap.forEach((docSnap) => {
          if (docSnap.id === "sketchClear") sketchClearedAt = Math.max(sketchClearedAt, Number(docSnap.data().clearedAt) || 0);
          else if (docSnap.id.startsWith("sketch-")) sketchDocs.push(docSnap.data());
          else if (docSnap.id.startsWith("shape-")) {
            const data = docSnap.data();
            // 図形変形: 10分以内の最新のものを返す（古い変形を今の形と誤読しない）
            if (data.shape && Date.now() - (data.sentAt || 0) < 10 * 60 * 1000
              && (!shapeDoc || (data.sentAt || 0) > (shapeDoc.sentAt || 0))) shapeDoc = data;
          } else if (docSnap.id.startsWith("3d-")) {
            const data = docSnap.data();
            // 3D変形: 10分以内の最新のものを返す（古い変形を今の形と誤読しない）
            if (data.threeD && Date.now() - (data.sentAt || 0) < 10 * 60 * 1000
              && (!threeDDoc || (data.sentAt || 0) > (threeDDoc.sentAt || 0))) threeDDoc = data;
          }
        });
        const sketchStrokes = [];
        // 同じ線IDが複数セッションにある時は一番新しい版だけ返す
        // （別セッションの線を掴んで変形すると、変形した側のドキュメントへ移るため）
        const latestStrokeById = new Map();
        for (const docData of sketchDocs) {
          for (const st of Array.isArray(docData.strokes) ? docData.strokes : []) {
            if (!st || !st.id) continue;
            const prev = latestStrokeById.get(st.id);
            if (!prev || (st.updatedAt || st.createdAt || 0) >= (prev.updatedAt || prev.createdAt || 0)) {
              latestStrokeById.set(st.id, st);
            }
          }
        }
        for (const docData of sketchDocs) {
          for (const st of Array.isArray(docData.strokes) ? docData.strokes : []) {
            if (st && st.id && latestStrokeById.get(st.id) !== st) continue;
            if (!st || !Array.isArray(st.points) || !st.points.length) continue;
            if ((st.createdAt || 0) <= sketchClearedAt) continue;
            if (Date.now() - (st.createdAt || 0) >= 10 * 60 * 1000) continue;
            // 点は {x,y,pageX,pageY} の形で保存される（Firestoreは配列の中の
            // 配列を保存できないため）。配列の形で来ても読めるようにする。
            const ptVal = (pt, i, key) => Number(Array.isArray(pt) ? pt[i] : pt && pt[key]) || 0;
            const xs = st.points.map((pt) => ptVal(pt, 0, "x"));
            const ys = st.points.map((pt) => ptVal(pt, 1, "y"));
            const pxs = st.points.map((pt) => ptVal(pt, 2, "pageX"));
            const pys = st.points.map((pt) => ptVal(pt, 3, "pageY"));
            const bounds = (a, b) => ({ minX: Math.min(...a), maxX: Math.max(...a), minY: Math.min(...b), maxY: Math.max(...b) });
            sketchStrokes.push({
              id: st.id ?? null,
              pageId: st.pageId ?? null,
              pointCount: st.points.length,
              boundsViewPercent: bounds(xs, ys),
              boundsPagePercent: bounds(pxs, pys),
              ageSec: Math.max(0, Math.round((Date.now() - (st.createdAt || Date.now())) / 1000)),
            });
          }
        }
        const sketch = sketchStrokes.length ? {
          strokeCount: sketchStrokes.length,
          boundsPagePercent: {
            minX: Math.min(...sketchStrokes.map((st) => st.boundsPagePercent.minX)),
            maxX: Math.max(...sketchStrokes.map((st) => st.boundsPagePercent.maxX)),
            minY: Math.min(...sketchStrokes.map((st) => st.boundsPagePercent.minY)),
            maxY: Math.max(...sketchStrokes.map((st) => st.boundsPagePercent.maxY)),
          },
          boundsViewPercent: {
            minX: Math.min(...sketchStrokes.map((st) => st.boundsViewPercent.minX)),
            maxX: Math.max(...sketchStrokes.map((st) => st.boundsViewPercent.maxX)),
            minY: Math.min(...sketchStrokes.map((st) => st.boundsViewPercent.minY)),
            maxY: Math.max(...sketchStrokes.map((st) => st.boundsViewPercent.maxY)),
          },
          strokes: sketchStrokes,
        } : null;
        const d = snap.data();
        const updatedAtIso = d.updatedAt && d.updatedAt.toDate ? d.updatedAt.toDate().toISOString() : null;
        return send(200, {
          siteId: r[1],
          siteName: d.siteName ?? null,
          // 今見えている画面: scrollX/scrollY/scrollPercent・pageWidth/pageHeight・
          // viewportWidth/viewportHeight・visibleHeadings/visibleTexts・frameWidth/frameHeight・
          // consoleWidth/consoleHeight・tabVisible・capturedAt
          view: d.view ?? null,
          // 窓の開閉: windows.library.open/kind/showing/detail（棚 shelf・項目・参照側の見えている範囲 view）、
          // windows.color.open、windows.largePreview.open、windows.tools
          windows: d.windows ?? null,
          cursor,
          sketch,
          capturedAt: d.capturedAt ?? null,
          ageSec: updatedAtIso ? Math.max(0, Math.round((Date.now() - Date.parse(updatedAtIso)) / 1000)) : null,
          pageId: d.pageId ?? null,
          pageTitle: d.pageTitle ?? null,
          pagePath: d.pagePath ?? null,
          elements: Array.isArray(d.elements) ? d.elements : [],
          // range は保存された形のまま返す。x/y/w/h（表示範囲の％）に加え、
          // scrollX/scrollY・pageX/pageY/pageW/pageH（ページ全体の％）・
          // elements（範囲内の見出しや本文）が入る。ここで項目を落とさないこと。
          range: d.range ?? null,
          trialColors: Array.isArray(d.trialColors) ? d.trialColors : [],
          rangeTrialColor: d.rangeTrialColor ?? null,
          themeColor: d.themeColor ?? null,
          colorMode: d.colorMode ?? null,
          // 端末プレビューの切り替え（pc / tablet / phone）。どの端末の見え方を指しているか
          device: d.device ?? null,
          // 向き（portrait = 縦向き / landscape = 横向き。PCの時は null）
          orientation: d.orientation ?? null,
          selectedPart: d.selectedPart ?? null,
          reference: d.reference ?? null,
          // 画像編集プレビューで指している画像と範囲（AIに「ここを」と指定した場所）
          imageEdit: d.imageEdit ?? null,
          // プレビュー下の書き込み欄から送られたもの（囲った場所 elements/range 付き）
          messages: Array.isArray(d.messages) ? d.messages : [],
          lastMessage: d.lastMessage ?? null,
          // 確定で伝わった移動結果（dx/dy/scale/transform・before/after。ページHTMLへ保存済み）
          dragResult: d.dragResult ?? null,
          // 図形変形の最終形（幅・高さpxとページ全体に対する％・丸み％・回転角・
          // before/delta/css。試し表示でページHTMLへは未保存。AIが実際の形に反映する）
          shapeEdit: (() => {
            const cur = d.shapeEdit ?? null;
            const docShape = shapeDoc ? { ...shapeDoc.shape, pageId: shapeDoc.pageId ?? null } : null;
            if (!docShape) return cur;
            if (!cur) return docShape;
            return Date.parse(docShape.sentAt || 0) > Date.parse(cur.sentAt || 0) ? docShape : cur;
          })(),
          // 3D変形の最終形（対象・位置・大きさ・移動量・rotateX/rotateY/rotateZ・
          // perspective・before/delta/css。試し表示でページHTMLへは未保存。
          // AIが角度・比率・位置を読んで実際のページへ反映する）
          threeDEdit: (() => {
            const cur = d.threeDEdit ?? null;
            const docThreeD = threeDDoc ? { ...threeDDoc.threeD, pageId: threeDDoc.pageId ?? null } : null;
            if (!docThreeD) return cur;
            if (!cur) return docThreeD;
            return Date.parse(docThreeD.sentAt || 0) > Date.parse(cur.sentAt || 0) ? docThreeD : cur;
          })(),
          // 確定ボタンで伝えた場所（elements と、移動した場合は drag に大きさ・移動先）
          confirmedSelection: d.confirmedSelection ?? null,
          updatedAt: updatedAtIso,
        });
      }

      // GET /api/v1/sites/:id/preview-events?since=<ms>&wait=<sec>&limit=<n>
      // プレビュー操作イベント（道具を選んだ・スケッチ書き終わり・場所指定確定・
      // 自由範囲・図形変形終わり・3D変形終わり）をAIへ知らせる。wait を付けると新しい
      // イベントが来るまで最大25秒待つ（ロングポーリング）。中身は
      // preview-state を読む。次回は nextSince を since に渡す。
      if (r[2] === "preview-events" && r.length === 3 && req.method === "GET") {
        const { since, waitSec, limit } = previewEventsLib.parsePreviewEventsQuery(req.query);
        const deadline = Date.now() + waitSec * 1000;
        for (;;) {
          const snap = await db.collection(`sites/${r[1]}/previewEvents`)
            .where("createdAtMs", ">", since)
            .orderBy("createdAtMs", "asc")
            .limit(limit)
            .get();
          const rows = [];
          snap.forEach((docSnap) => rows.push({ id: docSnap.id, ...docSnap.data() }));
          const shaped = previewEventsLib.shapePreviewEvents(rows, since, limit);
          if (shaped.events.length || Date.now() >= deadline) {
            return send(200, { siteId: r[1], events: shaped.events, nextSince: shaped.nextSince,
              hint: shaped.events.length
                ? "イベントが届きました。GET /sites/{siteId}/preview-state を読んで、囲んだ場所・対象を確認して読み上げてください。次は nextSince を since に渡して待ってください。"
                : "新しいイベントはありません。nextSince を since に渡して、wait=25 で待てます。" });
          }
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }

      // POST /api/v1/sites/:id/preview-command
      // 連携AIがユーザーのコンソール画面を操作する（表示の指示だけ。サイト内容は変えない）。
      // 大きいプレビュー、一覧、タブ、ページ、端末、書庫、各セクションへの移動まで。
      // 削除・解約・課金などの実行はここでは行わない（画面を開いて見せる所まで）。
      // 指示は users/{uid}/previewCommand へ置き、コンソールが2分以内のものだけ実行する。
      if (r[2] === "preview-command" && r.length === 3 && req.method === "POST") {
        // フルコンシェルジュ: コンソールの表示操作は全部ここからできる。
        // 開く/閉じる/切り替え/移動/試し表示まで。削除・解約・課金・発行・送信などの
        // 実行は含めない（画面を開いて見せる所まで。実行はユーザーの明示指示と通常手順）。
        const COMMANDS = {
          "open-large-preview": {},
          "close-large-preview": {},
          "open-site-list": {},
          "open-site": {},
          "open-create-site": { kind: ["production", "trial"] },
          "close-create-site": {},
          "open-cancel-confirm": {},
          "close-cancel-confirm": {},
          "open-help": {},
          "close-help": {},
          "switch-tab": { tab: ["edit", "settings", "pos"] },
          "switch-shop-pane": { pane: ["pos", "options"] },
          "open-page": {},
          "open-page-editor": {},
          "close-page-editor": {},
          "open-my-archive-chooser": {},
          "close-my-archive-chooser": {},
          "open-base-list": { mode: ["whole", "single"] },
          "close-base-list": {},
          "open-base-detail": { variant: ["normal", "scrub"] },
          "close-base-detail": {},
          "set-device": { device: ["pc", "tablet", "phone"], orientation: ["portrait", "landscape"] },
          "open-library": { library: ["base", "parts", "my"] },
          "open-library-item": { library: ["base", "my"], kind: ["site", "page", "stored-part"], variant: ["normal", "scrub"] },
          "open-part-sample": { part: ["font", "P-32"] },
          "library-back": {},
          "close-library": {},
          "open-image-editor": { scope: ["site", "shop"] },
          "close-image-editor": {},
          "open-shop-screen": { screen: ["order", "kitchen", "serve", "staff", "pos", "reserve", "reserve-manage"] },
          "close-shop-screen": {},
          "open-shop-card": { view: ["design", "print"] },
          "close-shop-card": {},
          "open-items-preview": {},
          "close-items-preview": {},
          "open-analytics-history": {},
          "close-analytics-result": {},
          "set-analytics-range": { range: ["today", "week", "month"] },
          "open-chat-thread": {},
          "close-chat-thread": {},
          "open-archive": { tab: ["site", "page"] },
          "open-archive-preview": { kind: ["page", "part"] },
          "close-archive-preview": {},
          "set-media-list": { list: ["site-images", "site-pdfs", "site-videos", "shop-images", "shop-pdfs", "shop-videos"], state: ["open", "closed"] },
          "set-shop-sections": { state: ["open", "closed"] },
          "set-preview-tool": { tool: ["pick", "range", "sketch", "shape", "3d", "color", "none"] },
          "set-page-tree": { state: ["open", "closed"] },
          "set-trial-color": { mode: ["whole", "part"] },
          "reset-trial-color": {},
          "clear-selection": {},
          "make-draggable": {},
          "stop-draggable": {},
          "make-shape-editable": {},
          "stop-shape-editable": {},
          "make-3d-editable": {},
          "stop-3d-editable": {},
          "focus-field": { field: ["site-name", "page-title", "domain-desired", "domain-candidate", "contact-email", "ga-id", "gsc-code", "chat-reply"] },
          "close-all-overlays": {},
          "reload-console": {},
          "reload-preview": {},
          "scroll-to": { section: ["pages", "preview", "images", "pdfs", "videos", "media-usage", "versions",
            "domain", "contact", "analytics-settings", "shop-toggle", "industry", "reservation",
            "staff", "analytics", "site-kind", "delete-site", "screen-edit", "qr", "seats",
            "items", "shop-images", "shop-pdfs", "shop-videos", "card-payment", "options", "chat",
            "billing", "archive", "ai-window"] },
        };
        // 省略できる項目（省略時の既定はコンソール側）
        const OPTIONAL_FIELDS = new Set(["orientation", "kind", "mode", "variant", "view", "tab"]);
        const action = body && typeof body.action === "string" ? body.action : "";
        if (!Object.prototype.hasOwnProperty.call(COMMANDS, action)) {
          return send(422, { error: "validation", messages: [`action は ${Object.keys(COMMANDS).join(" / ")} のどれかです。`] });
        }
        const fields = {};
        for (const [name, allowed] of Object.entries(COMMANDS[action])) {
          const v = body[name];
          if (v == null) {
            if (!OPTIONAL_FIELDS.has(name) && !(action === "open-image-editor" && name === "scope")) return send(422, { error: "validation", messages: [`${name} が必要です（${allowed.join(" / ")}）。`] });
            fields[name] = null;
          } else if (!allowed.includes(v)) {
            return send(422, { error: "validation", messages: [`${name} は ${allowed.join(" / ")} のどれかです。`] });
          } else fields[name] = v;
        }
        const pageId = body.pageId == null ? null : String(body.pageId);
        if (action === "open-page" && !pageId) {
          return send(422, { error: "validation", messages: ["open-page には pageId が必要です。"] });
        }
        if (pageId) {
          const pageSnap = await db.doc(`sites/${r[1]}/pages/${pageId}`).get();
          if (!pageSnap.exists) return send(404, { error: "page_not_found", message: "ページが見つかりません。" });
        }
        // 画像編集画面を開く: imageId か label（A-1等）で指定。label は
        // サイト用/店舗用で重なることがあるので scope で区別し、省略時は両方探す。
        let imageId = null, imageLabel = null, imageScope = null;
        if (action === "open-image-editor") {
          const wantId = body.imageId == null ? "" : String(body.imageId).trim();
          const wantLabel = body.label == null ? "" : String(body.label).trim();
          if (!wantId && !wantLabel) {
            return send(422, { error: "validation", messages: ["open-image-editor には imageId か label（例: A-1）が必要です。"] });
          }
          const { images } = await imageStore.listImagesAndFolders(db, r[1], isoTime, admin);
          const hits = images.filter((img) =>
            (wantId ? img.id === wantId : img.label === wantLabel)
            && (!fields.scope || img.scope === fields.scope));
          if (!hits.length) return send(404, { error: "image_not_found", message: "画像が見つかりません。一覧で番号（label）を確認してください。" });
          if (hits.length > 1) {
            return send(422, { error: "image_ambiguous", message: `label「${wantLabel}」はサイト用と店舗用の両方にあります。scope: "site" か "shop" を付けてください。` });
          }
          imageId = hits[0].id;
          imageLabel = hits[0].label || null;
          imageScope = hits[0].scope || "site";
        }
        // ID指定の表示操作（書庫の項目・チャット相手・Base詳細・試し色）
        const strField = (name) => {
          const v = body[name] == null ? "" : String(body[name]).trim();
          return v && v.length <= 200 ? v : null;
        };
        const itemId = strField("itemId");
        // make-draggable: 対象要素は selector（CSS）か path（elementsのpath）で指定
        let selector = null, dragPath = null;
        if (action === "make-draggable" || action === "make-shape-editable" || action === "make-3d-editable") {
          selector = body.selector == null ? null : String(body.selector).trim().slice(0, 300) || null;
          dragPath = body.path == null ? null : String(body.path).trim().slice(0, 500) || null;
          if (!selector && !dragPath) {
            return send(422, { error: "validation", messages: [`${action} には selector（例: h1、.hero-title）か path（preview-state の elements[].path）が必要です。`] });
          }
        }
        const customerId = strField("customerId");
        const baseId = strField("baseId");
        let color = null;
        if (action === "open-library-item" && !itemId) {
          return send(422, { error: "validation", messages: ["open-library-item には itemId が必要です（BaseのID、またはMY書庫の項目ID。MY書庫は kind: site / page / stored-part も付けてください）。"] });
        }
        if (action === "open-archive-preview" && !itemId) {
          return send(422, { error: "validation", messages: ["open-archive-preview には itemId が必要です。"] });
        }
        if (action === "open-chat-thread" && !customerId) {
          return send(422, { error: "validation", messages: ["open-chat-thread には customerId が必要です。"] });
        }
        if (action === "open-base-detail" && !baseId) {
          return send(422, { error: "validation", messages: ["open-base-detail には baseId が必要です。"] });
        }
        if (action === "set-trial-color") {
          color = strField("color");
          if (!color || !/^#[0-9a-fA-F]{6}$/.test(color)) {
            return send(422, { error: "validation", messages: ["set-trial-color には color（#rrggbb）が必要です。試し表示だけで、保存はされません。"] });
          }
        }
        await db.doc(`users/${uid}/previewCommand/current`).set({
          action,
          siteId: r[1],
          pageId,
          imageId,
          imageLabel,
          imageScope,
          itemId,
          customerId,
          baseId,
          color,
          selector,
          path: dragPath,
          ...fields,
          nonce: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
          requestedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return send(200, { ok: true, action, siteId: r[1], pageId, imageId, imageLabel, imageScope, itemId, customerId, baseId, color, selector, path: dragPath, ...fields });
      }

      // GET /api/v1/sites/:id/seo-report — GSC・GA4登録案内（googleOnboarding）と
      // サイトマップ・robots・llms のURLを返す。数字は画面/書き出しで見せてもらう形。
      if (r[2] === "seo-report" && r.length === 3 && req.method === "GET") {
        const status = await seoStatus(r[1]);
        const onboarding = googleOnboardingLib.googleOnboarding({
          siteId: r[1],
          publicUrl: status.publicUrl,
          status: siteSnap.data().status,
          gaMeasurementId: siteSnap.data().gaMeasurementId || null,
          gscVerificationCode: siteSnap.data().gscVerificationCode || null,
          configured: status.configured,
          connected: status.connected,
          gscSiteUrl: status.gscSiteUrl,
          gaPropertyId: status.gaPropertyId,
        });
        const guidance = [onboarding.prompt];
        const nextSteps = [...onboarding.steps];
        guidance.push("形はひとつです。本人のGoogleアカウントでGSC・GA4を作り、確認コードと測定IDをサイト設定へ入れてサイトマップを登録し、計測の細かな設定までAIが行います。数字はGSC・GA4の画面や書き出しを見せてもらって読み、「常に監視できます」とは言わないでください。");
        nextSteps.push("あわせて、ページ毎のtitle・meta description・見出し・構造化データ等の土台（GET /sites/{siteId}/readiness のSEO項目）を整える提案をしてください。");
        return send(200, {
          siteId: r[1],
          configured: status.configured,
          connected: status.connected,
          googleEmail: status.googleEmail,
          gscSiteUrl: status.gscSiteUrl,
          gaPropertyId: status.gaPropertyId,
          lastSyncAt: status.lastSyncAt,
          report: status.report,
          sitemapUrl: status.sitemapUrl,
          robotsUrl: status.robotsUrl,
          llmsUrl: status.llmsUrl,
          guidance,
          nextSteps,
          googleOnboarding: onboarding,
        });
      }

      // POST /api/v1/sites/:id/seo-sync — 今すぐGoogleのデータを取得して保存。
      if (r[2] === "seo-sync" && r.length === 3 && req.method === "POST") {
        try {
          const report = await syncSeoReport(r[1], siteSnap.data());
          return send(200, { ok: true, report });
        } catch (e) {
          if (e.code === "google_oauth_not_configured") {
            return send(503, { error: e.code, message: "Google連携の読み取りはまだ使えません。GA測定ID・Search Console確認コードの設定とサイトマップ登録は各自で進められます。" });
          }
          if (e.code === "google_not_connected") return send(409, { error: e.code, message: e.message });
          console.error(e);
          return send(502, { error: "google_sync_failed", message: `Googleのデータ取得に失敗しました。${e.message}` });
        }
      }

      // GET /api/v1/sites/:id/readiness
      // フルコンシェルジュの先回りチェック。法務ページ・基本情報・導線などの
      // 不足を既存ページと設定から判定して返すだけ（作成・公開はしない）。
      if (r[2] === "readiness" && r.length === 3 && req.method === "GET") {
        const siteSnap = await db.doc(`sites/${r[1]}`).get();
        const site = siteSnap.exists ? siteSnap.data() : {};
        const [pagesSnap, contactSnap, shopSnap, googleConn] = await Promise.all([
          db.collection(`sites/${r[1]}/pages`).get(),
          db.doc(`sites/${r[1]}/contactSettings/current`).get(),
          db.doc(`sites/${r[1]}/shopSettings/current`).get(),
          getGoogleConnection(r[1]),
        ]);
        const result = readinessLib.readinessCheck({
          site: { siteId: r[1], name: site.name, status: site.status, kind: site.kind, industry: site.industry,
            publicUrl: seoPublicUrl(r[1]),
            gaMeasurementId: site.gaMeasurementId || null, gscVerificationCode: site.gscVerificationCode || null,
            googleConfigured: seoLib.getConfig().configured,
            googleConnected: !!(googleConn && googleConn.connected),
            gscSiteUrl: googleConn && googleConn.connected ? googleConn.gscSiteUrl || null : null,
            gaPropertyId: googleConn && googleConn.connected ? googleConn.gaPropertyId || null : null },
          pages: pagesSnap.docs.map(d => ({ title: d.data().title, path: d.data().path, html: d.data().html })),
          contact: contactSnap.exists ? contactSnap.data() : null,
          shop: shopSnap.exists ? shopSnap.data() : null,
        });
        return send(200, { siteId: r[1], ...result });
      }

      // GET / PUT /api/v1/sites/:id/memo
      // 裏側の進捗メモ。進捗・次にやること・決めたこと・決めてないことを
      // AIが作業終了時に書き、再接続したときに読み直して続きから作業するための引き継ぎ。
      // コンソールには表示しない。サイトの内容ではないので課金ゲート対象外。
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
          return send(200, { pages: sortPageDocs(snap.docs).map(d => ({ id: d.id, title: d.data().title, path: d.data().path, html: d.data().html, sortOrder: typeof d.data().sortOrder === "number" ? d.data().sortOrder : null })) });
        }
        if (req.method === "POST") {
          const blocked = await billingBlockedStatus(uid);
          if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、ページを作成できません。" });
          const { maxPages } = await planLimits(uid);
          const { total } = await totalPages(uid);
          if (total >= maxPages) return send(409, { error: "page_limit", message: `全サイト合計で最大${maxPages}ページです（ご契約プランの上限）。` });
          if (!body.html) return send(400, { error: "html_required" });
          if (publishStore.htmlBytes(body.html) > publishStore.MAX_PAGE_HTML_BYTES) {
            return send(413, { error: "page_too_large", message: `1ページのHTMLが大きすぎます（${publishStore.htmlBytes(body.html)}バイト、上限${publishStore.MAX_PAGE_HTML_BYTES}バイト）。画像をURL参照にするか、ページを分けてください。` });
          }
          const existing = await db.collection(`sites/${r[1]}/pages`).get();
          const sortOrder = typeof body.sortOrder === "number" ? body.sortOrder
            : existing.docs.reduce((m, d) => typeof d.data().sortOrder === "number" ? Math.max(m, d.data().sortOrder) : m, -10) + 10;
          const ref = await db.collection(`sites/${r[1]}/pages`).add({ title: body.title || "", path: body.path || "/", html: body.html, sortOrder, createdAt: admin.firestore.FieldValue.serverTimestamp(), updatedAt: admin.firestore.FieldValue.serverTimestamp() });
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
        if (body.html !== undefined) {
          if (publishStore.htmlBytes(body.html) > publishStore.MAX_PAGE_HTML_BYTES) {
            return send(413, { error: "page_too_large", message: `1ページのHTMLが大きすぎます（${publishStore.htmlBytes(body.html)}バイト、上限${publishStore.MAX_PAGE_HTML_BYTES}バイト）。画像をURL参照にするか、ページを分けてください。` });
          }
          patch.html = body.html;
        }
        if (body.sortOrder !== undefined) {
          if (typeof body.sortOrder !== "number" || !Number.isFinite(body.sortOrder)) return send(400, { error: "sort_order_not_number", message: "sortOrder は数値で送ってください（小さい順）。" });
          patch.sortOrder = body.sortOrder;
        }
        await pageRef.update(patch);
        return send(200, { ok: true });
      }
      if (r[2] === "pages" && r.length === 4 && req.method === "DELETE") {
        const pageRef = db.doc(`sites/${r[1]}/pages/${r[3]}`);
        if (!(await pageRef.get()).exists) return send(404, { error: "page_not_found", message: "ページが見つかりません。" });
        await pageRef.delete();
        return send(200, { ok: true });
      }
      if (r[2] === "publish" && r.length === 3 && req.method === "POST") {
        if (trialLib.isTrial(siteSnap.data())) {
          return send(409, { error: "trial_site", message: "試作サイトは公開できません。本番に昇格してから公開してください（PATCH /sites/{id} に kind: \"production\"）。" });
        }
        const blocked = await billingBlockedStatus(uid);
        if (blocked) return send(403, { error: "billing_inactive", message: "ご契約が有効でないため、公開できません。" });
        const snap = await db.collection(`sites/${r[1]}/pages`).get();
        if (snap.empty) return send(409, { error: "no_pages", message: "ページがありません。" });
        const pages = sortPageDocs(snap.docs).map((d, i) => ({ id: d.id, title: d.data().title, path: d.data().path, html: d.data().html, sortOrder: typeof d.data().sortOrder === "number" ? d.data().sortOrder : i * 10 }));
        await publishStore.publishSite(db, r[1], pages, admin.firestore.FieldValue.serverTimestamp());
        await siteRef.update({ status: "published", updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        const conn = await getGoogleConnection(r[1]).catch(() => null);
        const onboarding = googleOnboardingLib.googleOnboarding({
          siteId: r[1],
          publicUrl: seoPublicUrl(r[1]),
          status: "published",
          gaMeasurementId: siteSnap.data().gaMeasurementId || null,
          gscVerificationCode: siteSnap.data().gscVerificationCode || null,
          configured: seoLib.getConfig().configured,
          connected: !!(conn && conn.connected),
          gscSiteUrl: conn && conn.connected ? conn.gscSiteUrl || null : null,
          gaPropertyId: conn && conn.connected ? conn.gaPropertyId || null : null,
        });
        return send(200, {
          ok: true,
          publicUrl: seoPublicUrl(r[1]),
          googleOnboarding: onboarding,
          nextSteps: [onboarding.prompt, ...onboarding.steps],
        });
      }
    }

    return send(404, { error: "not_found" });
  } catch (e) {
    console.error(e);
    return send(500, { error: "internal", message: String(e && e.message || e) });
  }
});

// Google連携の週次取得（毎週月曜9時 Asia/Tokyo）。
// 連携済みサイトを回してレポートを保存し、重要度の高い指摘があれば
// 所有者へメールで知らせる。1件の失敗で全体を止めない。
exports.seoWeeklySync = onSchedule({
  schedule: "0 9 * * 1",
  timeZone: "Asia/Tokyo",
  region: "asia-northeast1",
  secrets: [INFOMAIL_USER, INFOMAIL_PASS],
}, async () => {
  // Google OAuth連携を外したため週次取得は停止（コードは残す）。
  return;
  if (!seoLib.getConfig().configured) return;
  const snap = await db.collectionGroup("googleConnection")
    .where("connected", "==", true).get();
  for (const doc of snap.docs) {
    const siteId = doc.ref.parent.parent && doc.ref.parent.parent.id;
    if (!siteId) continue;
    try {
      const siteSnap = await db.doc(`sites/${siteId}`).get();
      if (!siteSnap.exists) continue;
      const site = siteSnap.data();
      const report = await syncSeoReport(siteId, site);
      const high = (report.findings || []).filter((f) => f.severity === "high");
      if (!high.length) continue;
      let email = null;
      try {
        const user = await admin.auth().getUser(site.ownerId);
        email = user.email || null;
      } catch { /* メールが引けなくても同期自体は済んでいる */ }
      if (!email) {
        const userSnap = await db.doc(`users/${site.ownerId}`).get();
        email = userSnap.exists ? (userSnap.data().email || null) : null;
      }
      if (!email) continue;
      const lines = high.map((f) => `■ ${f.title}\n${f.evidence}\n${f.suggestion}`);
      await mail.sendMail({
        to: email,
        subject: `【DX-taro】「${site.name || "サイト"}」の検索・アクセスで気になる点があります`,
        text: [
          `「${site.name || "サイト"}」のGoogle Search Console / Analyticsを週次で確認したところ、気になる点が${high.length}件ありました。`,
          "",
          ...lines,
          "",
          "詳しくはコンソールのサイト設定「アクセス解析・検索の設定」で確認できます。連携したAIに相談すると、同意の上でページの直しまで進められます。",
          seoPublicUrl(siteId),
        ].join("\n"),
      }).catch(() => {});
    } catch (e) {
      console.error(`seoWeeklySync failed for a site: ${e && e.message}`);
    }
  }
});

// クーポン予約配信（15分おき）。時刻の来た予約を全員へ発行し、
// 通知契約時はプッシュでも知らせる。1件の失敗で全体を止めない。
exports.couponScheduledDelivery = onSchedule({
  schedule: "every 15 minutes",
  timeZone: "Asia/Tokyo",
  region: "asia-northeast1",
}, async () => {
  await stampStore.runDueCouponSchedules(db);
});

// 申し込み・課金（/billing/**）と運営用窓口（/operator-api/**）とお店機能（/shop-api/**）
exports.shop = require("./shop").shop;
exports.billing = require("./billing").billing;
exports.operatorApi = require("./operator").operatorApi;
