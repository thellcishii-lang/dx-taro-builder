// 画像アップロードの検証と形。サイトの素材と商品写真で共通。
// 保存先は Firebase Storage（バケットは firebase-config.js の storageBucket）。
// アップロードは Functions 経由（Admin SDK）なので Storage ルールは不要で、
// 公開URLはダウンロードトークン付きの firebasestorage.googleapis.com URL を使う。
// コンソール側で縮小・圧縮してから送る前提で、サーバー上限は 5MB。
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES_PER_SITE = 200;

const CONTENT_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

// 先頭バイトで実物が画像か確かめる（contentType の申告だけを信じない）。
function sniffContentType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.toString("ascii", 0, 4) === "GIF8") return "image/gif";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

function cleanName(name) {
  const s = typeof name === "string" ? name.trim() : "";
  return (s || "画像").slice(0, 200);
}

// POST body { name?, contentType, dataBase64, purpose?, itemId? } の検証。
// purpose: "site"（サイトの素材・既定）/ "shop-item"（商品写真。itemId 必須で、
// アップロード後にその商品の imageUrl に設定する）。
function validateUpload(body) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];
  const contentType = typeof b.contentType === "string" ? b.contentType.toLowerCase() : "";
  if (!CONTENT_TYPES[contentType]) {
    errors.push("contentType は image/jpeg / image/png / image/webp / image/gif のどれかで送ってください。");
  }
  const purpose = b.purpose === undefined || b.purpose === null || b.purpose === "" ? "site" : b.purpose;
  if (purpose !== "site" && purpose !== "shop-item") {
    errors.push("purpose は site（サイトの素材）か shop-item（商品写真）で送ってください。");
  }
  const itemId = typeof b.itemId === "string" && b.itemId ? b.itemId : null;
  if (purpose === "shop-item" && !itemId) {
    errors.push("商品写真（purpose: shop-item）には itemId（商品ID）が必要です。");
  }
  let buffer = null;
  if (typeof b.dataBase64 !== "string" || !b.dataBase64) {
    errors.push("画像データ（dataBase64）を送ってください。");
  } else {
    // data URL 形式で来ても受け付ける
    const raw = b.dataBase64.replace(/^data:[^;]+;base64,/, "");
    if (!/^[A-Za-z0-9+/=\s]+$/.test(raw)) {
      errors.push("dataBase64 が base64 として読めません。");
    } else {
      buffer = Buffer.from(raw, "base64");
      if (!buffer.length) errors.push("画像データが空です。");
      else if (buffer.length > MAX_IMAGE_BYTES) {
        errors.push(`画像が大きすぎます（${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MBまで）。縮小してから送ってください。`);
      } else if (CONTENT_TYPES[contentType] && sniffContentType(buffer) !== contentType) {
        errors.push("画像データの中身と contentType が合っていません。");
      }
    }
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name: cleanName(b.name),
      contentType,
      ext: CONTENT_TYPES[contentType],
      purpose,
      itemId,
      buffer,
      size: buffer.length,
    },
  };
}

function storagePath(siteId, imageId, ext) {
  return `sites/${siteId}/images/${imageId}.${ext}`;
}

// ダウンロードトークン付き公開URL（Storage の公開設定なしでそのまま img に使える）。
function downloadUrl(bucketName, path, token) {
  return `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
}

function imageShape(id, d, isoTime) {
  const iso = typeof isoTime === "function" ? isoTime : (v) => (v && v.toDate ? v.toDate().toISOString() : null);
  return {
    id,
    name: d.name || "",
    url: d.url || "",
    contentType: d.contentType || "",
    size: typeof d.size === "number" ? d.size : null,
    purpose: d.purpose || "site",
    itemId: d.itemId ?? null,
    createdAt: iso(d.createdAt),
    uploadedBy: d.uploadedBy ?? null,
  };
}

module.exports = {
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_SITE,
  CONTENT_TYPES,
  sniffContentType,
  cleanName,
  validateUpload,
  storagePath,
  downloadUrl,
  imageShape,
};
