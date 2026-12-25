// お問い合わせの Firestore 読み書き。
// データ: sites/{siteId}/contactSettings/current, sites/{siteId}/inquiries
// 受付は公開フォームから（index.js の公開経路）、受信一覧・既読はPOSレジ画面
// （shop.js の所有者経路。コンソールには一覧を置かない）、
// 名前・件名だけの一覧はAI窓口。クライアント直接アクセスはルールで不可。
const admin = require("firebase-admin");
const crypto = require("crypto");
const contact = require("./contact");

function now() { return admin.firestore.FieldValue.serverTimestamp(); }
function millis(v) { return v && v.toMillis ? v.toMillis() : null; }

async function getSettings(db, siteId) {
  const snap = await db.doc(`sites/${siteId}/contactSettings/current`).get();
  return contact.settingsShape(snap.exists ? snap.data() : null);
}

async function updateSettings(db, siteId, patch) {
  const { imapPassword, ...rest } = patch || {};
  // IMAPパスワードは設定ドキュメントに入れず、別ドキュメントに置く（読み出しに返さない）。
  if (imapPassword === null) {
    await db.doc(`sites/${siteId}/contactSettings/imapSecret`).delete().catch(() => {});
    rest.imapHasPassword = false;
  } else if (typeof imapPassword === "string" && imapPassword) {
    await db.doc(`sites/${siteId}/contactSettings/imapSecret`).set({ password: imapPassword, updatedAt: now() });
    rest.imapHasPassword = true;
  }
  if (rest.imap === null) rest.imapHasPassword = false;
  await db.doc(`sites/${siteId}/contactSettings/current`).set({ ...rest, updatedAt: now() }, { merge: true });
  return getSettings(db, siteId);
}

// IMAPパスワードは接続確認の時だけサーバー内で読む。画面・AIには返さない。
async function getImapPassword(db, siteId) {
  const snap = await db.doc(`sites/${siteId}/contactSettings/imapSecret`).get();
  return snap.exists ? (snap.data().password || "") : "";
}

// 送信元IPはそのまま保存せず、サイトごとのハッシュだけを残す（連続送信の判定用）。
function senderHash(siteId, ip) {
  return crypto.createHash("sha256").update(`${siteId}:${ip || "unknown"}`).digest("hex");
}

// 連続送信の判定材料。複合インデックスを増やさないよう、単一フィールドで引いて
// 時刻の絞り込みはメモリで行う。
async function recentTimestamps(db, siteId, hash) {
  const col = db.collection(`sites/${siteId}/inquiries`);
  const [bySender, bySite] = await Promise.all([
    col.where("senderHash", "==", hash).limit(50).get(),
    col.orderBy("createdAt", "desc").limit(50).get(),
  ]);
  return {
    recentSenderMs: bySender.docs.map((d) => millis(d.data().createdAt)).filter((t) => t != null),
    recentSiteMs: bySite.docs.map((d) => millis(d.data().createdAt)).filter((t) => t != null),
  };
}

async function createInquiry(db, siteId, value, hash) {
  const ref = await db.collection(`sites/${siteId}/inquiries`).add({
    name: value.name,
    email: value.email,
    subject: value.subject,
    message: value.message,
    status: "unread",
    mailSent: false,
    senderHash: hash,
    createdAt: now(),
    readAt: null,
  });
  return ref.id;
}

async function markMailSent(db, siteId, inquiryId) {
  await db.doc(`sites/${siteId}/inquiries/${inquiryId}`).set({ mailSent: true }, { merge: true }).catch(() => {});
}

// 通知メールが届かなかった記録。mailSent:false のまま理由を残し、
// 受信一覧・見張りで「未通知」として拾える形にする。
async function markMailFailed(db, siteId, inquiryId, reason) {
  await db.doc(`sites/${siteId}/inquiries/${inquiryId}`).set({
    mailSent: false,
    mailError: String(reason || "unknown").slice(0, 200),
    mailFailedAt: now(),
  }, { merge: true }).catch(() => {});
}

async function markAutoReplySent(db, siteId, inquiryId) {
  await db.doc(`sites/${siteId}/inquiries/${inquiryId}`).set({ autoReplySent: true }, { merge: true }).catch(() => {});
}

// 受信一覧（新しい順）。POSレジ画面と、名前・件名だけに絞るAI窓口で使う。
// limit は既定50・最大200。
async function listInquiries(db, siteId, { limit, isoTime } = {}) {
  const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const snap = await db.collection(`sites/${siteId}/inquiries`)
    .orderBy("createdAt", "desc").limit(n).get();
  return snap.docs.map((d) => contact.inquiryShape(d.id, d.data(), isoTime));
}

async function unreadCount(db, siteId) {
  const snap = await db.collection(`sites/${siteId}/inquiries`)
    .where("status", "==", "unread").count().get();
  return snap.data().count;
}

// POSレジ画面での既読／未読の切り替え。無ければ null。
async function setInquiryStatus(db, siteId, inquiryId, status, isoTime) {
  const ref = db.doc(`sites/${siteId}/inquiries/${inquiryId}`);
  const snap = await ref.get();
  if (!snap.exists) return null;
  await ref.set({
    status,
    readAt: status === "read" ? now() : null,
    updatedAt: now(),
  }, { merge: true });
  const after = await ref.get();
  return contact.inquiryShape(after.id, after.data(), isoTime);
}


// 自社サイトのお問い合わせ（siteInquiries）。
// 届く先はメール（info@dx-taro.com）。運営画面（admin.html）の問い合わせ
// 一覧でも見られる。通知メール未送信（mailSent:false）は見張りで数える。
async function recentSiteContactTimestamps(db, hash) {
  const col = db.collection("siteInquiries");
  const [bySender, bySite] = await Promise.all([
    col.where("senderHash", "==", hash).limit(50).get(),
    col.orderBy("createdAt", "desc").limit(50).get(),
  ]);
  return {
    recentSenderMs: bySender.docs.map((d) => millis(d.data().createdAt)).filter((t) => t != null),
    recentSiteMs: bySite.docs.map((d) => millis(d.data().createdAt)).filter((t) => t != null),
  };
}

async function createSiteInquiry(db, source, value, hash) {
  const ref = await db.collection("siteInquiries").add({
    source,
    name: value.name,
    email: value.email,
    subject: value.subject,
    message: value.message,
    mailSent: false,
    senderHash: hash,
    createdAt: now(),
  });
  return ref.id;
}

async function markSiteInquiryMailSent(db, inquiryId) {
  await db.doc(`siteInquiries/${inquiryId}`).set({ mailSent: true }, { merge: true }).catch(() => {});
}

async function markSiteInquiryMailFailed(db, inquiryId, reason) {
  await db.doc(`siteInquiries/${inquiryId}`).set({
    mailSent: false,
    mailError: String(reason || "unknown").slice(0, 200),
    mailFailedAt: now(),
  }, { merge: true }).catch(() => {});
}

async function markSiteInquiryAutoReplySent(db, inquiryId) {
  await db.doc(`siteInquiries/${inquiryId}`).set({ autoReplySent: true }, { merge: true }).catch(() => {});
}

module.exports = {
  getSettings,
  updateSettings,
  senderHash,
  recentTimestamps,
  createInquiry,
  markMailSent,
  markMailFailed,
  markAutoReplySent,
  getImapPassword,
  listInquiries,
  unreadCount,
  setInquiryStatus,
  recentSiteContactTimestamps,
  createSiteInquiry,
  markSiteInquiryMailSent,
  markSiteInquiryMailFailed,
  markSiteInquiryAutoReplySent,
};
