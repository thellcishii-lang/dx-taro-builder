// サイト側の画像・動画容量と転送量（2026-12-20決定）。
// 画像枠100MB、動画枠200MB（10本×20MB）。動画オフのサイトは動画枠200MBが
// 画像に回って画像枠300MB。転送量は基本30GB/月、手前（80%）で赤く表示し、
// 超えたら公開ページの画像・動画転送を止める。50GB追加（月額2,500円・税別、
// オプション transfer50・準備中）を買うと枠が合算される（30+50=80GB）。
// 店舗用（scope "shop"、モバイルオーダー側）は別枠で、ここでは数えない。
const MB = 1024 * 1024;
const GB = 1024 * MB;
const IMAGE_CAP_VIDEO_ON_BYTES = 100 * MB;
const IMAGE_CAP_VIDEO_OFF_BYTES = 300 * MB;
const VIDEO_CAP_BYTES = 200 * MB;
const TRANSFER_BASE_BYTES = 30 * GB;
const TRANSFER_PACK_BYTES = 50 * GB;
const TRANSFER_PACK_PRICE_YEN_EX_TAX = 2500;
const TRANSFER_WARN_RATIO = 0.8;

function videoEnabledOf(siteData) {
  // 未設定の既存サイトは動画オン（今まで通り動画を使える）。
  return !siteData || siteData.videoEnabled !== false;
}
function imageCapBytes(videoEnabled) {
  return videoEnabled ? IMAGE_CAP_VIDEO_ON_BYTES : IMAGE_CAP_VIDEO_OFF_BYTES;
}
function transferCapBytes(extraPacks) {
  const packs = Number.isInteger(extraPacks) && extraPacks > 0 ? extraPacks : 0;
  return TRANSFER_BASE_BYTES + packs * TRANSFER_PACK_BYTES;
}
// 追加パック数: オプション transfer50 が active なら1。将来の複数購入・手動付与は
// サイトドキュメントの transferExtraPacks（整数）でも足せる。
function extraPacksOf(siteData, shopSettings) {
  let packs = 0;
  const opt = shopSettings && shopSettings.options && shopSettings.options.transfer50;
  if (opt && opt.status === "active") packs += 1;
  const manual = siteData && siteData.transferExtraPacks;
  if (Number.isInteger(manual) && manual > 0) packs += manual;
  return packs;
}
function bytesOf(list) {
  return (list || []).reduce((a, x) => a + (Number(x && x.size) > 0 ? Number(x.size) : 0), 0);
}
function siteImagesOf(list) {
  return (list || []).filter((x) => (x.scope || (x.purpose === "shop" || x.purpose === "shop-item" ? "shop" : "site")) === "site");
}
function siteVideosOf(list) {
  return (list || []).filter((x) => (x.scope || "site") === "site");
}
function levelOf(bytes, capBytes) {
  if (bytes > capBytes) return "over";
  if (capBytes > 0 && bytes / capBytes >= TRANSFER_WARN_RATIO) return "warn";
  return "ok";
}
function usageShape({ images, videos, videoEnabled, transferBytes, extraPacks, month }) {
  const siteImages = siteImagesOf(images);
  const siteVideos = siteVideosOf(videos);
  const imgBytes = bytesOf(siteImages);
  const imgCap = imageCapBytes(videoEnabled);
  const vidBytes = bytesOf(siteVideos);
  const packs = Number.isInteger(extraPacks) && extraPacks > 0 ? extraPacks : 0;
  const tBytes = Number(transferBytes) > 0 ? Number(transferBytes) : 0;
  const tCap = transferCapBytes(packs);
  return {
    videoEnabled: videoEnabled !== false,
    images: {
      bytes: imgBytes, capBytes: imgCap, count: siteImages.length,
      full: imgBytes >= imgCap, level: levelOf(imgBytes, imgCap),
    },
    videos: {
      bytes: vidBytes, capBytes: VIDEO_CAP_BYTES, count: siteVideos.length,
      full: vidBytes >= VIDEO_CAP_BYTES, level: levelOf(vidBytes, VIDEO_CAP_BYTES),
    },
    transfer: {
      month: month || null,
      bytes: tBytes,
      baseBytes: TRANSFER_BASE_BYTES,
      extraPacks: packs,
      extraBytes: packs * TRANSFER_PACK_BYTES,
      capBytes: tCap,
      ratio: tCap > 0 ? tBytes / tCap : 0,
      level: levelOf(tBytes, tCap),
      stopped: tBytes > tCap,
      packBytes: TRANSFER_PACK_BYTES,
      packPriceYenExTax: TRANSFER_PACK_PRICE_YEN_EX_TAX,
    },
  };
}
// 追加できるか（容量いっぱいなら false）。差し替え（overwrite）は差分で見る。
function fits(currentBytes, addBytes, capBytes) {
  return currentBytes + addBytes <= capBytes;
}
function monthKeyJst(date) {
  const d = date instanceof Date ? date : new Date();
  const jst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
  return `${jst.getUTCFullYear()}-${String(jst.getUTCMonth() + 1).padStart(2, "0")}`;
}
// 公開ページ1回表示で転送される近似バイト数: ページHTMLに url が出てくる
// サイト用画像・動画の size 合計（同じ素材は1回だけ数える。ブラウザキャッシュで
// 実際はもっと少ないことがある近似）。
function referencedBytes(html, mediaList) {
  const text = typeof html === "string" ? html : "";
  let total = 0;
  for (const m of mediaList || []) {
    if (!m) continue;
    // 画像は配信版（長辺1600px・目安200〜300KB）のサイズで数える。
    // 配信版が無い既存画像は、公開ページ表示時に後付け生成されて
    // URLが差し替わるので、その分も deliverySize で数える。
    const size = Number(m.deliverySize) > 0 ? Number(m.deliverySize)
      : (Number(m.size) > 0 ? Number(m.size) : 0);
    if ((m.url && text.includes(m.url)) || (m.deliveryUrl && text.includes(m.deliveryUrl))) total += size;
  }
  return total;
}
// 公開ページHTMLの原画URL→配信版URLの差し替え表（既存ページを直さなくても
// 配信版が出るように、view.html が描画前に置き換える）。
function deliveryReplacements(html, mediaList) {
  const text = typeof html === "string" ? html : "";
  const out = {};
  for (const m of mediaList || []) {
    if (m && m.url && m.deliveryUrl && m.url !== m.deliveryUrl && text.includes(m.url)) {
      out[m.url] = m.deliveryUrl;
    }
  }
  return out;
}
// 転送停止時、公開ページHTMLからこのサイトの画像・動画URLを外す（view.html の
// インライン実装と同じ規則。保存HTMLは変えない）。
function stripSiteMedia(html, siteId) {
  const text = typeof html === "string" ? html : "";
  const marker = `sites%2F${siteId}%2F`;
  const placeholder = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
  return text
    .replace(/(<img\b[^>]*?\bsrc\s*=\s*")([^"]*)(")/gi, (m, a, url, c) =>
      url.includes(marker) ? a + placeholder + c : m)
    .replace(/(<img\b[^>]*?\bsrc\s*=\s*')([^']*)(')/gi, (m, a, url, c) =>
      url.includes(marker) ? a + placeholder + c : m)
    .replace(/(<(?:video|source)\b[^>]*?\bsrc\s*=\s*")([^"]*)(")/gi, (m, a, url, c) =>
      url.includes(marker) ? a + c : m)
    .replace(/(<(?:video|source)\b[^>]*?\bsrc\s*=\s*')([^']*)(')/gi, (m, a, url, c) =>
      url.includes(marker) ? a + c : m)
    .replace(/url\(([^)]*)\)/gi, (m, url) => (url.includes(marker) ? "none" : m));
}
function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= GB) return `${(n / GB).toFixed(n >= 10 * GB ? 0 : 1)}GB`;
  if (n >= MB) return `${(n / MB).toFixed(n >= 10 * MB ? 0 : 1)}MB`;
  if (n >= 1024) return `${Math.round(n / 1024)}KB`;
  return `${n}B`;
}

module.exports = {
  MB, GB,
  IMAGE_CAP_VIDEO_ON_BYTES, IMAGE_CAP_VIDEO_OFF_BYTES, VIDEO_CAP_BYTES,
  TRANSFER_BASE_BYTES, TRANSFER_PACK_BYTES, TRANSFER_PACK_PRICE_YEN_EX_TAX,
  TRANSFER_WARN_RATIO,
  videoEnabledOf, imageCapBytes, transferCapBytes, extraPacksOf,
  bytesOf, siteImagesOf, siteVideosOf, levelOf, usageShape, fits,
  monthKeyJst, referencedBytes, deliveryReplacements, stripSiteMedia, formatBytes,
};
