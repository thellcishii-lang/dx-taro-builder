// お問い合わせの Firestore 読み書き。
// データ: sites/{siteId}/contactSettings/current, sites/{siteId}/inquiries
// 受付は公開フォームから（index.js の公開経路）、一覧・既読はコンソール、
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
  await db.doc(`sites/${siteId}/contactSettings/current`).set({ ...patch, updatedAt: now() }, { merge: true });
  return getSettings(db, siteId);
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

// 受信一覧（新しい順）。limit は既定50・最大200。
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

async function deleteInquiry(db, siteId, inquiryId) {
  const ref = db.doc(`sites/${siteId}/inquiries/${inquiryId}`);
  const snap = await ref.get();
  if (!snap.exists) return false;
  await ref.delete();
  return true;
}

module.exports = {
  getSettings,
  updateSettings,
  senderHash,
  recentTimestamps,
  createInquiry,
  markMailSent,
  listInquiries,
  unreadCount,
  setInquiryStatus,
  deleteInquiry,
};
