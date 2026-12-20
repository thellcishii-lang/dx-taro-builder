// サイト側メディア容量・転送量の読み書き。控えは Firestore
// sites/{siteId}/mediaUsage/{YYYY-MM}（月ごとの転送バイト数）と
// sites/{siteId}/mediaTransferSeen/{hash}（同一訪問者の短時間の二重計上防止）。
// どちらも Functions 経由のみ（firestore.rules でクライアント直接アクセス不可）。
const crypto = require("crypto");
const media = require("./media-usage");
const imageStore = require("./image-store");

async function transferBytesThisMonth(db, siteId, now = new Date()) {
  const month = media.monthKeyJst(now);
  const snap = await db.doc(`sites/${siteId}/mediaUsage/${month}`).get();
  return { month, bytes: snap.exists && Number(snap.data().bytes) > 0 ? Number(snap.data().bytes) : 0 };
}

async function shopSettingsOf(db, siteId) {
  const snap = await db.doc(`sites/${siteId}/shopSettings/current`).get();
  return snap.exists ? snap.data() : {};
}

// コンソール・AI窓口向けの使用量（画像・動画は一覧の控えから集計）。
async function getUsage(db, siteId, siteData, now = new Date()) {
  const [imgSnap, vidSnap, settings, transfer] = await Promise.all([
    db.collection(`sites/${siteId}/images`).get(),
    db.collection(`sites/${siteId}/videos`).get(),
    shopSettingsOf(db, siteId),
    transferBytesThisMonth(db, siteId, now),
  ]);
  const images = imgSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const videos = vidSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  return media.usageShape({
    images, videos,
    videoEnabled: media.videoEnabledOf(siteData),
    transferBytes: transfer.bytes,
    extraPacks: media.extraPacksOf(siteData, settings),
    month: transfer.month,
  });
}

// 公開ページ表示1回分の転送を近似計上する。同じ訪問者（IPハッシュ）・同じページは
// 10分に1回まで（ブラウザキャッシュで再読み込みしても転送はほぼ無いため）。
// 戻り値は計上後の使用量で、stopped なら view.html が画像・動画を外して出す。
async function recordPublicView(admin, db, siteId, siteData, pageHtml, pagePath, ip, now = new Date()) {
  const [imgSnap, vidSnap, settings] = await Promise.all([
    db.collection(`sites/${siteId}/images`).get(),
    db.collection(`sites/${siteId}/videos`).get(),
    shopSettingsOf(db, siteId),
  ]);
  let siteImages = media.siteImagesOf(imgSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
  // このページで使われている既存画像に配信版が無ければ後付け生成する
  // （1回の表示で最大10件。失敗しても通常表示する）。
  const referenced = siteImages.filter((i) => typeof i.deliverySize !== "number"
    && i.url && typeof pageHtml === "string" && pageHtml.includes(i.url)).slice(0, 10);
  for (const img of referenced) {
    const updated = await imageStore.ensureDeliveryVariant(admin, db, siteId, img.id, img).catch(() => null);
    if (updated) siteImages = siteImages.map((i) => (i.id === img.id ? { ...i, ...updated } : i));
  }
  const siteMedia = [
    ...siteImages,
    ...media.siteVideosOf(vidSnap.docs.map((d) => ({ id: d.id, ...d.data() }))),
  ];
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
  const snap = await usageRef.get();
  const total = snap.exists && Number(snap.data().bytes) > 0 ? Number(snap.data().bytes) : 0;
  const packs = media.extraPacksOf(siteData, settings);
  const cap = media.transferCapBytes(packs);
  return {
    month, bytes: total, capBytes: cap, extraPacks: packs,
    level: media.levelOf(total, cap), stopped: total > cap,
    countedBytes: bytes,
    // 原画URL→配信版URL。view.html が描画前に差し替える。
    replacements: media.deliveryReplacements(pageHtml, siteImages),
  };
}

module.exports = { transferBytesThisMonth, getUsage, recordPublicView };
