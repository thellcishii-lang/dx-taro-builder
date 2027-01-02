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

// こっちの配信素材（dx-taro.comのパーツ・Base画像等）の実サイズ。
// HEADで測って Firestore mediaUrlSizes/{hash} にキャッシュする（30日）。
// 測れない分は近似（estimatedUrlBytes）で数える。1回の表示で測るのは
// 未キャッシュ最大40件まで（表示を遅くしないため。残りは近似で計上し、
// 次回以降キャッシュが効く）。
const urlSizeMemory = new Map();
async function ourHostedBytes(db, urls, fetchImpl) {
  const doFetch = fetchImpl || (typeof fetch === "function" ? fetch : null);
  let total = 0;
  let measured = 0;
  const list = urls || [];
  // サイズキャッシュは URL ごとに1件ずつ読まず、まとめて読む。
  // 画像が多いページほど表示前の待ちが伸びていた。
  const uncached = [];
  for (const url of list) {
    const cached = urlSizeMemory.get(url);
    if (cached && Date.now() - cached.at < 30 * 24 * 3600 * 1000) total += cached.bytes;
    else uncached.push(url);
  }
  const refs = uncached.map((url) => db.doc(
    `mediaUrlSizes/${crypto.createHash("sha256").update(url).digest("hex")}`));
  let snaps = [];
  if (refs.length) {
    snaps = typeof db.getAll === "function"
      ? await db.getAll(...refs).catch(() => [])
      : await Promise.all(refs.map((ref) => ref.get().catch(() => null)));
  }
  await Promise.all(uncached.map(async (url, i) => {
    const snap = snaps[i];
    if (snap && snap.exists && Number(snap.data().bytes) > 0) {
      const bytes = Number(snap.data().bytes);
      urlSizeMemory.set(url, { bytes, at: Date.now() });
      total += bytes;
      return;
    }
    let bytes = 0;
    if (doFetch && measured < 40) {
      measured += 1;
      try {
        const res = await doFetch(url, { method: "HEAD", signal: AbortSignal.timeout(2000) });
        const len = Number(res && res.headers && res.headers.get("content-length"));
        if (res && res.ok && len > 0) bytes = len;
      } catch { /* 近似に落とす */ }
    }
    if (!(bytes > 0)) bytes = media.estimatedUrlBytes(url);
    else {
      urlSizeMemory.set(url, { bytes, at: Date.now() });
      await refs[i].set({ url: url.slice(0, 500), bytes, checkedAt: Date.now() }).catch(() => {});
    }
    total += bytes;
  }));
  return total;
}

// 公開ページ表示1回分の転送を近似計上する。同じ訪問者（IPハッシュ）・同じページは
// 10分に1回まで（ブラウザキャッシュで再読み込みしても転送はほぼ無いため）。
// 戻り値は計上後の使用量で、stopped なら view.html が画像・動画を外して出す。
async function recordPublicView(admin, db, siteId, siteData, pageHtml, pagePath, ip, now = new Date()) {
  // 互いに依存しない読みは先に走らせる（表示前待ちの直列を減らす）。
  const ctxPromise = mediaAccount.accountContext(db, siteId, siteData);
  const hostedPromise = ourHostedBytes(db, media.ourHostedUrls(pageHtml, siteId));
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
  // こっちから届けた分を全部数える: 自サイト素材（配信版）＋ページHTML＋
  // dx-taro.comのパーツ・Base画像等こっちの配信素材。他社サーバーは数えない。
  const ownBytes = media.referencedBytes(pageHtml, siteMedia);
  const htmlBytes = Buffer.byteLength(typeof pageHtml === "string" ? pageHtml : "", "utf8");
  const hostedBytes = await hostedPromise;
  const bytes = ownBytes + htmlBytes + hostedBytes;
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
  const ctx = await ctxPromise;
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
    countedBreakdown: { ownMediaBytes: ownBytes, htmlBytes, ourHostedBytes: hostedBytes },
    // 原画URL→配信版URL。view.html が描画前に差し替える。
    replacements: media.deliveryReplacements(pageHtml, siteImages),
  };
}

module.exports = { transferBytesThisMonth, getUsage, recordPublicView, referencedMediaUrls, ourHostedBytes };
