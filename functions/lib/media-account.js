// アカウント全体の画像・動画容量と転送量の合算（2026-12-22決定）。
// 枠は1サイトあたり300MB／転送30GB/月で、プランのサイト数分を合算する。
// 使用量はアカウントの全サイト（サイト用＋店舗用/POS、画像＋動画）を足す。
const media = require("./media-usage");
const plans = require("./plans");

// サイトの所有者と、そのアカウントの全サイト・枠（サイト数）を解決する。
// 所有者が分からない既存サイトは、そのサイト単独・1サイト分の枠で見る。
async function accountContext(db, siteId, siteData) {
  let data = siteData;
  if (!data) {
    const snap = await db.doc(`sites/${siteId}`).get().catch(() => null);
    data = snap && snap.exists ? snap.data() : {};
  }
  const ownerId = data && data.ownerId ? data.ownerId : null;
  if (!ownerId) return { ownerId: null, siteIds: [siteId], siteAllowance: 1, sites: { [siteId]: data } };
  const [sitesSnap, userSnap] = await Promise.all([
    // 全サイト一覧が読めなくても、このサイト単独で判定して止めない
    db.collection("sites").where("ownerId", "==", ownerId).get().catch(() => null),
    db.doc(`users/${ownerId}`).get().catch(() => null),
  ]);
  const sites = {};
  if (sitesSnap) for (const d of sitesSnap.docs) sites[d.id] = d.data();
  if (!sites[siteId]) sites[siteId] = data;
  const limits = plans.limitsForUser(userSnap && userSnap.exists ? userSnap.data() : null);
  const planAllowance = media.allowanceOf(limits && limits.maxSites);
  // 試作サイトも使用量には入るので、枠も実サイト数分まで数える
  // （上限はプランのサイト数＋試作枠。既存の多サイトアカウントを
  // 合算化でいきなり締め出さないため）。
  const trialSites = Number.isInteger(limits && limits.trialSites) && limits.trialSites > 0
    ? limits.trialSites : 0;
  const siteAllowance = Math.max(planAllowance,
    Math.min(Object.keys(sites).length, planAllowance + trialSites));
  return {
    ownerId,
    siteIds: Object.keys(sites),
    siteAllowance,
    sites,
  };
}

// アカウント全サイトの画像・動画一覧（siteId付き）と、転送追加オプションの合計。
async function accountMedia(db, ctx) {
  const images = [];
  const videos = [];
  let extraTransferBytes = 0;
  await Promise.all(ctx.siteIds.map(async (sid) => {
    // 1サイト分の読み取り失敗でアップロード全体を落とさない
    const [imgSnap, vidSnap, settingsSnap] = await Promise.all([
      db.collection(`sites/${sid}/images`).get().catch(() => null),
      db.collection(`sites/${sid}/videos`).get().catch(() => null),
      db.doc(`sites/${sid}/shopSettings/current`).get().catch(() => null),
    ]);
    if (imgSnap) for (const d of imgSnap.docs) images.push({ id: d.id, siteId: sid, ...d.data() });
    if (vidSnap) for (const d of vidSnap.docs) videos.push({ id: d.id, siteId: sid, ...d.data() });
    extraTransferBytes += media.extraTransferBytesOf(
      ctx.sites[sid], settingsSnap && settingsSnap.exists ? settingsSnap.data() : {});
  }));
  return { images, videos, extraTransferBytes };
}

// アカウント合算の使用バイト数と上限。exclude は差し替え時に自分を除く指定
// （{ siteId, imageId } か { siteId, videoId }）。
async function accountUsage(db, siteId, siteData, exclude) {
  const ctx = await accountContext(db, siteId, siteData);
  const { images, videos, extraTransferBytes } = await accountMedia(db, ctx);
  const keep = (kind) => (x) => !(exclude && exclude.siteId === x.siteId
    && ((kind === "image" && exclude.imageId === x.id)
      || (kind === "video" && exclude.videoId === x.id)));
  const keptImages = images.filter(keep("image"));
  const keptVideos = videos.filter(keep("video"));
  return {
    ctx,
    images: keptImages,
    videos: keptVideos,
    extraTransferBytes,
    bytes: media.bytesOf(keptImages) + media.bytesOf(keptVideos),
    capBytes: media.mediaCapBytes(ctx.siteAllowance),
  };
}

// 追加できるか。入らなければ 409 の形を返す（入れば null）。
async function checkCapacity(db, siteId, siteData, addBytes, exclude) {
  const usage = await accountUsage(db, siteId, siteData, exclude);
  if (media.fits(usage.bytes, addBytes, usage.capBytes)) return null;
  return {
    status: 409,
    body: {
      error: "media_capacity_full",
      message: `画像・動画フォルダがいっぱいです（アカウント合計 ${media.formatBytes(usage.bytes)} / ${media.formatBytes(usage.capBytes)}、1サイト300MB×${usage.ctx.siteAllowance}サイト分）。不要な画像・動画を削除してください。`,
    },
  };
}

// 転送追加オプションの合計だけ（画像・動画一覧は読まない）。
// 公開ページ表示ごとの停止判定で使う。全メディアを読むと表示回数×件数で
// 読み取りが増えるため、設定ドキュメントだけ読む。
async function accountExtraTransferBytes(db, ctx) {
  const parts = await Promise.all(ctx.siteIds.map(async (sid) => {
    const settingsSnap = await db.doc(`sites/${sid}/shopSettings/current`).get().catch(() => null);
    return media.extraTransferBytesOf(
      ctx.sites[sid], settingsSnap && settingsSnap.exists ? settingsSnap.data() : {});
  }));
  return parts.reduce((a, b) => a + b, 0);
}

module.exports = { accountContext, accountMedia, accountUsage, checkCapacity, accountExtraTransferBytes };
