// サイト側メディア容量・転送量の読み書き。控えは Firestore
// sites/{siteId}/mediaUsage/{YYYY-MM}（月ごとの転送バイト数）と
// sites/{siteId}/mediaTransferSeen/{hash}（同一訪問者の短時間の二重計上防止）。
// どちらも Functions 経由のみ（firestore.rules でクライアント直接アクセス不可）。
const crypto = require("crypto");
const media = require("./media-usage");
const imageStore = require("./image-store");
const mediaAccount = require("./media-account");

async function transferBytesThisMonth(db, siteId, now = new Date()) {
  const month = media.monthKeyJst(now);
  const snap = await db.doc(`sites/${siteId}/mediaUsage/${month}`).get();
  return { month, bytes: snap.exists && Number(snap.data().bytes) > 0 ? Number(snap.data().bytes) : 0 };
}

// コンソール・AI窓口向けの使用量（アカウント全体で合算。枠は1サイト
// 300MB・転送30GB/月 × プランのサイト数）。
async function getUsage(db, siteId, siteData, now = new Date()) {
  const ctx = await mediaAccount.accountContext(db, siteId, siteData);
  const [{ images, videos, extraTransferBytes }, transfers] = await Promise.all([
    mediaAccount.accountMedia(db, ctx),
    Promise.all(ctx.siteIds.map((sid) => transferBytesThisMonth(db, sid, now))),
  ]);
  return media.usageShape({
    images, videos,
    siteAllowance: ctx.siteAllowance,
    transferBytes: transfers.reduce((a, t) => a + t.bytes, 0),
    extraTransferBytes,
    month: media.monthKeyJst(now),
  });
}

// ページHTMLに出てくるこのサイトの素材URLだけを拾う。全画像・全動画一覧を
// 表示ごとに読むと、表示回数×素材件数で読み取りが増えるため、使われている
// 素材だけをURLで引く（計上・配信版差し替えの対象は元々その分だけ）。
function referencedMediaUrls(pageHtml, siteId) {
  const text = typeof pageHtml === "string" ? pageHtml : "";
  const marker = `sites%2F${siteId}%2F`;
  const urls = new Set();
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>()\\]+/g)) {
    const url = m[0].replace(/&amp;/g, "&").replace(/[,.]+$/, "");
    if (url.includes(marker)) urls.add(url);
  }
  return [...urls];
}
async function referencedMedia(db, siteId, pageHtml) {
  const urls = referencedMediaUrls(pageHtml, siteId);
  if (!urls.length) return { images: [], videos: [] };
  const chunks = [];
  for (let i = 0; i < urls.length; i += 30) chunks.push(urls.slice(i, i + 30));
  const byId = { images: new Map(), videos: new Map() };
  await Promise.all(chunks.flatMap((chunk) => ["images", "videos"].flatMap((kind) =>
    ["url", "deliveryUrl"].map(async (field) => {
      const snap = await db.collection(`sites/${siteId}/${kind}`)
        .where(field, "in", chunk).get().catch(() => null);
      if (snap) for (const d of snap.docs) byId[kind].set(d.id, { id: d.id, ...d.data() });
    }))));
  return { images: [...byId.images.values()], videos: [...byId.videos.values()] };
}

// 公開ページ表示1回分の転送を近似計上する。同じ訪問者（IPハッシュ）・同じページは
// 10分に1回まで（ブラウザキャッシュで再読み込みしても転送はほぼ無いため）。
// 戻り値は計上後の使用量で、stopped なら view.html が画像・動画を外して出す。
async function recordPublicView(admin, db, siteId, siteData, pageHtml, pagePath, ip, now = new Date()) {
  const referenced0 = await referencedMedia(db, siteId, pageHtml);
  let siteImages = referenced0.images;
  // このページで使われている既存画像に配信版が無ければ後付け生成する
  // （1回の表示で最大10件。失敗しても通常表示する）。
  const referenced = siteImages.filter((i) => typeof i.deliverySize !== "number"
    && i.url && typeof pageHtml === "string" && pageHtml.includes(i.url)).slice(0, 10);
  for (const img of referenced) {
    const updated = await imageStore.ensureDeliveryVariant(admin, db, siteId, img.id, img).catch(() => null);
    if (updated) siteImages = siteImages.map((i) => (i.id === img.id ? { ...i, ...updated } : i));
  }
  const siteMedia = [...siteImages, ...referenced0.videos];
  const bytes = media.referencedBytes(pageHtml, siteMedia);
  const month = media.monthKeyJst(now);
  const usageRef = db.doc(`sites/${siteId}/mediaUsage/${month}`);
  if (bytes > 0) {
    const bucket = Math.floor(now.getTime() / (10 * 60 * 1000));
    const seenId = crypto.createHash("sha256")
      .update(`${siteId}|${pagePath || "/"}|${ip || ""}|${bucket}`).digest("hex");
    let first = true;
    try {
      await db.doc(`sites/${siteId}/mediaTransferSeen/${seenId}`).create({
        month, bytes, createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } catch { first = false; }
    if (first) {
      await usageRef.set({
        bytes: admin.firestore.FieldValue.increment(bytes),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    }
  }
  // 停止判定はアカウント全体の合算（枠は1サイト30GB/月×サイト数＋追加分）。
  const ctx = await mediaAccount.accountContext(db, siteId, siteData);
  const [extraTransferBytes, transfers] = await Promise.all([
    mediaAccount.accountExtraTransferBytes(db, ctx),
    Promise.all(ctx.siteIds.map((sid) => transferBytesThisMonth(db, sid, now))),
  ]);
  const total = transfers.reduce((a, t) => a + t.bytes, 0);
  const cap = media.transferCapBytes(ctx.siteAllowance, extraTransferBytes);
  return {
    month, bytes: total, capBytes: cap,
    siteAllowance: ctx.siteAllowance, extraTransferBytes,
    level: media.levelOf(total, cap), stopped: total > cap,
    countedBytes: bytes,
    // 原画URL→配信版URL。view.html が描画前に差し替える。
    replacements: media.deliveryReplacements(pageHtml, siteImages),
  };
}

module.exports = { transferBytesThisMonth, getUsage, recordPublicView, referencedMediaUrls };
