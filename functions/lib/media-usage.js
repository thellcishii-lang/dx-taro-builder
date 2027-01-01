// 画像・動画容量と転送量（2026-12-22決定）。
// 1サイトあたり 画像・動画合計300MB（サイト用＋店舗用/POS合計、動画も枠内）
// ／転送30GB/月。上位プランはプランのサイト数分をアカウント全体で合算する
// （例: スタンダード3サイトなら900MB・90GB/月）。転送が足りなければ追加購入
// （transfer30: 30GB 月1,800円税別／transfer100: 100GB 月4,500円税別、セットに含めない）。
// 保存容量は原本だけ数える（保存料は1GB数円）。転送量はこっちから届けた分を全部数える:
// 自サイト素材（配信版サイズ）＋ページHTML＋dx-taro.comのパーツ・Base画像等こっちの
// 配信で届ける素材（実サイズをHEADで測ってキャッシュ）。他社サーバーのURLは数えない。旧「画像100MB＋動画200MB、動画オフで300MB」
// と旧transfer50（50GB・2,500円）は置き換え。既にtransfer50がactiveな契約は
// 互換で50GB分を数える。動画のオン/オフ（videoEnabled）は枠に影響しない。
const MB = 1024 * 1024;
const GB = 1024 * MB;
const MEDIA_CAP_PER_SITE_BYTES = 300 * MB;
const TRANSFER_PER_SITE_BYTES = 30 * GB;
const TRANSFER_PACKS = [
  { id: "transfer30", bytes: 30 * GB, priceYenExTax: 1800 },
  { id: "transfer100", bytes: 100 * GB, priceYenExTax: 4500 },
];
const TRANSFER_WARN_RATIO = 0.5; // 50%超で黄色
const TRANSFER_DANGER_RATIO = 0.75; // 75%超で赤
// 旧定数の互換（他コード・テストが読む場合用）。枠判定には使わない。
const IMAGE_CAP_VIDEO_ON_BYTES = MEDIA_CAP_PER_SITE_BYTES;
const IMAGE_CAP_VIDEO_OFF_BYTES = MEDIA_CAP_PER_SITE_BYTES;
const VIDEO_CAP_BYTES = MEDIA_CAP_PER_SITE_BYTES;
const TRANSFER_BASE_BYTES = TRANSFER_PER_SITE_BYTES;
const TRANSFER_PACK_BYTES = 30 * GB;
const TRANSFER_PACK_PRICE_YEN_EX_TAX = 1800;

function videoEnabledOf(siteData) {
  return !siteData || siteData.videoEnabled !== false;
}
function allowanceOf(siteAllowance) {
  return Number.isInteger(siteAllowance) && siteAllowance > 0 ? siteAllowance : 1;
}
function mediaCapBytes(siteAllowance) {
  return MEDIA_CAP_PER_SITE_BYTES * allowanceOf(siteAllowance);
}
function imageCapBytes() { return MEDIA_CAP_PER_SITE_BYTES; }
function transferBaseBytes(siteAllowance) {
  return TRANSFER_PER_SITE_BYTES * allowanceOf(siteAllowance);
}
function transferCapBytes(siteAllowance, extraBytes) {
  const extra = Number(extraBytes) > 0 ? Number(extraBytes) : 0;
  return transferBaseBytes(siteAllowance) + extra;
}
// 追加転送量（バイト）: オプション transfer30 / transfer100 が active ならその分。
// 旧 transfer50 active は50GB、サイトドキュメントの transferExtraBytes（手動付与）と
// 旧 transferExtraPacks（50GB×個数）も互換で数える。
function extraTransferBytesOf(siteData, shopSettings) {
  let bytes = 0;
  const opts = (shopSettings && shopSettings.options) || {};
  for (const pack of TRANSFER_PACKS) {
    if (opts[pack.id] && opts[pack.id].status === "active") bytes += pack.bytes;
  }
  if (opts.transfer50 && opts.transfer50.status === "active") bytes += 50 * GB;
  const manual = siteData && siteData.transferExtraBytes;
  if (Number(manual) > 0) bytes += Number(manual);
  const packs = siteData && siteData.transferExtraPacks;
  if (Number.isInteger(packs) && packs > 0) bytes += packs * 50 * GB;
  return bytes;
}
function extraPacksOf(siteData, shopSettings) {
  return Math.round(extraTransferBytesOf(siteData, shopSettings) / GB);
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
  if (capBytes > 0 && bytes / capBytes > TRANSFER_DANGER_RATIO) return "danger";
  if (capBytes > 0 && bytes / capBytes > TRANSFER_WARN_RATIO) return "warn";
  return "ok";
}
// こっちの配信で届けているURLか（原価がこっちに掛かる分）。
// dx-taro.com（パーツ・Base・全国ページ画像等）／dx-taro.web.app／
// Firebase Storage（自プロジェクトのバケット）。他社サーバーは数えない。
const OUR_HOSTS = new Set(["dx-taro.com", "www.dx-taro.com", "dx-taro.web.app", "api.dx-taro.com"]);
function isOurHostedUrl(url) {
  let u;
  try { u = new URL(String(url || "")); } catch { return false; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  if (OUR_HOSTS.has(u.hostname)) return true;
  if (u.hostname === "firebasestorage.googleapis.com"
      && /^\/v0\/b\/dx-taro[./]/.test(u.pathname)) return true;
  if (u.hostname === "storage.googleapis.com"
      && /^\/dx-taro[./]/.test(u.pathname)) return true;
  return false;
}
// ページHTMLに出てくる、こっちの配信素材URL（自サイト素材は配信版サイズで
// 別に数えるので除く）。同じURLは1回だけ。
function ourHostedUrls(html, siteId) {
  const text = typeof html === "string" ? html : "";
  const marker = siteId ? `sites%2F${siteId}%2F` : null;
  const urls = new Set();
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>()\\]+/g)) {
    const url = m[0].replace(/&amp;/g, "&").replace(/[,.]+$/, "");
    if (marker && url.includes(marker)) continue;
    if (isOurHostedUrl(url)) urls.add(url);
  }
  return [...urls];
}
// HEADで測れない時の近似（配信版の目安。動画は大きめに見る）。
function estimatedUrlBytes(url) {
  const path = String(url || "").split(/[?#]/)[0].toLowerCase();
  if (/\.(mp4|webm|mov|m4v)$/.test(path)) return 5 * MB;
  if (/\.(png|jpe?g|webp|gif|avif|svg)$/.test(path)) return 250 * 1024;
  return 50 * 1024;
}
function usageShape({ images, videos, transferBytes, extraTransferBytes, extraPacks, siteAllowance, month }) {
  const allowance = allowanceOf(siteAllowance);
  const cap = mediaCapBytes(allowance);
  const imgBytes = bytesOf(images);
  const vidBytes = bytesOf(videos);
  const totalBytes = imgBytes + vidBytes;
  const extra = Number(extraTransferBytes) > 0 ? Number(extraTransferBytes)
    : (Number.isInteger(extraPacks) && extraPacks > 0 ? extraPacks * 50 * GB : 0);
  const tBytes = Number(transferBytes) > 0 ? Number(transferBytes) : 0;
  const tBase = transferBaseBytes(allowance);
  const tCap = tBase + extra;
  const part = (bytes, count) => ({
    bytes, capBytes: cap, count,
    full: totalBytes >= cap, level: levelOf(totalBytes, cap),
  });
  return {
    siteAllowance: allowance,
    media: { bytes: totalBytes, capBytes: cap, count: (images || []).length + (videos || []).length,
      full: totalBytes >= cap, level: levelOf(totalBytes, cap) },
    images: part(imgBytes, (images || []).length),
    videos: part(vidBytes, (videos || []).length),
    transfer: {
      month: month || null,
      bytes: tBytes,
      baseBytes: tBase,
      extraBytes: extra,
      extraPacks: Math.round(extra / GB),
      capBytes: tCap,
      ratio: tCap > 0 ? tBytes / tCap : 0,
      level: levelOf(tBytes, tCap),
      stopped: tBytes > tCap,
      packs: TRANSFER_PACKS.map((p) => ({ ...p })),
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
// 転送停止時、公開ページHTMLからこっちの配信の画像・動画URLを外す
// （自サイト素材＋dx-taro.com等の素材。他社サーバーのURLは残す。
// view.html のインライン実装と同じ規則。保存HTMLは変えない）。
function stripSiteMedia(html, siteId) {
  const text = typeof html === "string" ? html : "";
  const marker = `sites%2F${siteId}%2F`;
  const ours = (url) => url.includes(marker) || isOurHostedUrl(url.replace(/^['"]|['"]$/g, ""));
  const placeholder = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
  return text
    .replace(/(<img\b[^>]*?\bsrc\s*=\s*")([^"]*)(")/gi, (m, a, url, c) =>
      ours(url) ? a + placeholder + c : m)
    .replace(/(<img\b[^>]*?\bsrc\s*=\s*')([^']*)(')/gi, (m, a, url, c) =>
      ours(url) ? a + placeholder + c : m)
    .replace(/(<(?:video|source)\b[^>]*?\bsrc\s*=\s*")([^"]*)(")/gi, (m, a, url, c) =>
      ours(url) ? a + c : m)
    .replace(/(<(?:video|source)\b[^>]*?\bsrc\s*=\s*')([^']*)(')/gi, (m, a, url, c) =>
      ours(url) ? a + c : m)
    .replace(/url\(([^)]*)\)/gi, (m, url) => (ours(url.trim()) ? "none" : m));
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
  MEDIA_CAP_PER_SITE_BYTES, TRANSFER_PER_SITE_BYTES, TRANSFER_PACKS,
  IMAGE_CAP_VIDEO_ON_BYTES, IMAGE_CAP_VIDEO_OFF_BYTES, VIDEO_CAP_BYTES,
  TRANSFER_BASE_BYTES, TRANSFER_PACK_BYTES, TRANSFER_PACK_PRICE_YEN_EX_TAX,
  TRANSFER_WARN_RATIO, TRANSFER_DANGER_RATIO,
  videoEnabledOf, imageCapBytes, mediaCapBytes, transferBaseBytes,
  transferCapBytes, extraPacksOf, extraTransferBytesOf, allowanceOf,
  bytesOf, siteImagesOf, siteVideosOf, levelOf, usageShape, fits,
  monthKeyJst, referencedBytes, deliveryReplacements, stripSiteMedia, formatBytes,
  isOurHostedUrl, ourHostedUrls, estimatedUrlBytes,
};
