// 画像アップロードの検証と形。サイトの素材と商品写真で共通。
// 保存先は Firebase Storage（バケットは firebase-config.js の storageBucket）。
// アップロードは Functions 経由（Admin SDK）なので Storage ルールは不要で、
// 公開URLはダウンロードトークン付きの firebasestorage.googleapis.com URL を使う。
// コンソール側で縮小・圧縮してから送る前提で、サーバー上限は 5MB。
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES_PER_SITE = 50;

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

// 画像一覧はサイトごとに2つ: サイト用（scope "site"）と店舗用（scope "shop"）。
// purpose: "site"（サイト用・既定）/ "shop"（店舗用の素材）/
// "shop-item"（商品写真。店舗用一覧に入る。itemId 必須で、
// アップロード後にその商品の imageUrl に設定する）。
const PURPOSES = ["site", "shop", "shop-item"];
const SCOPES = ["site", "shop"];
const MAX_FOLDERS_PER_SITE = 100;

function scopeForPurpose(purpose) {
  return purpose === "shop" || purpose === "shop-item" ? "shop" : "site";
}

function cleanFolderId(v) {
  return typeof v === "string" && v ? v : null;
}

// フォルダ作成・名前変更の検証 { name?, scope }。scope は作成時のみ必須。
// 作成時の name は省略可（省略すると記号 A、B、C… がそのまま名前になる）。
// 名前変更（partial）では name 必須。
function validateFolder(body, { partial = false } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];
  const name = typeof b.name === "string" ? b.name.trim().slice(0, 60) : "";
  if (partial && !name) errors.push("フォルダ名（name）を入れてください。");
  let scope = null;
  if (!partial) {
    scope = b.scope;
    if (!SCOPES.includes(scope)) {
      errors.push("scope は site（サイト用画像一覧）か shop（店舗用画像一覧）で送ってください。");
    }
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: partial ? { name } : { name, scope } };
}

function folderShape(id, d, isoTime, count) {
  const iso = typeof isoTime === "function" ? isoTime : (v) => (v && v.toDate ? v.toDate().toISOString() : null);
  return {
    id,
    name: d.name || "",
    code: typeof d.code === "string" && d.code ? d.code : null,
    scope: SCOPES.includes(d.scope) ? d.scope : "site",
    count: typeof count === "number" ? count : null,
    createdAt: iso(d.createdAt),
    updatedAt: iso(d.updatedAt),
  };
}

// 画像の移動・名前変更の検証 { folderId?, name?, purpose? }。
// folderId: null は未分類。purpose は site ⇄ shop の一覧移動のみ
// （shop-item は商品写真なので一覧移動させない）。
function validateImagePatch(body) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];
  const value = {};
  if ("folderId" in b) {
    if (b.folderId !== null && b.folderId !== "" && typeof b.folderId !== "string") {
      errors.push("folderId はフォルダIDか null（未分類）で送ってください。");
    } else value.folderId = cleanFolderId(b.folderId);
  }
  if ("name" in b) value.name = cleanName(b.name);
  if ("purpose" in b) {
    if (b.purpose !== "site" && b.purpose !== "shop") {
      errors.push("purpose の変更は site（サイト用）か shop（店舗用）だけです。商品写真は移動できません。");
    } else value.purpose = b.purpose;
  }
  if (!Object.keys(value).length && !errors.length) {
    errors.push("folderId（移動）か name（名前変更）か purpose（一覧移動）を送ってください。");
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value };
}

// POST body { name?, contentType, dataBase64, purpose?, itemId?, folderId? } の検証。
function validateUpload(body) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];
  const contentType = typeof b.contentType === "string" ? b.contentType.toLowerCase() : "";
  if (!CONTENT_TYPES[contentType]) {
    errors.push("contentType は image/jpeg / image/png / image/webp / image/gif のどれかで送ってください。");
  }
  const purpose = b.purpose === undefined || b.purpose === null || b.purpose === "" ? "site" : b.purpose;
  if (!PURPOSES.includes(purpose)) {
    errors.push("purpose は site（サイト用）か shop（店舗用）か shop-item（商品写真）で送ってください。");
  }
  if ("folderId" in b && b.folderId !== null && b.folderId !== "" && typeof b.folderId !== "string") {
    errors.push("folderId はフォルダIDか null（未分類）で送ってください。");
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
      folderId: cleanFolderId(b.folderId),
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
    // url は配信版（長辺1600px・目安200〜300KB）があればそちら。
    // ページ・商品に貼るのはこの url。原画は originalUrl / data 取得で取り出す。
    url: d.deliveryUrl || d.url || "",
    originalUrl: d.url || "",
    deliveryUrl: d.deliveryUrl || null,
    deliverySize: typeof d.deliverySize === "number" ? d.deliverySize : null,
    contentType: d.contentType || "",
    size: typeof d.size === "number" ? d.size : null,
    purpose: d.purpose || "site",
    scope: scopeForPurpose(d.purpose || "site"),
    folderId: d.folderId ?? null,
    folderCode: null,
    number: null,
    label: null,
    itemId: d.itemId ?? null,
    createdAt: iso(d.createdAt),
    uploadedBy: d.uploadedBy ?? null,
    lastEdit: d.lastEdit ?? null,
    // 上書き編集の枝番（A-5 → A-5-1 → A-5-2）。0 は枝番なし
    editBranch: Number.isInteger(d.editBranch) && d.editBranch > 0 ? d.editBranch : 0,
  };
}

module.exports = {
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_SITE,
  MAX_FOLDERS_PER_SITE,
  CONTENT_TYPES,
  PURPOSES,
  SCOPES,
  scopeForPurpose,
  validateFolder,
  folderShape,
  validateImagePatch,
  sniffContentType,
  cleanName,
  validateUpload,
  storagePath,
  downloadUrl,
  imageShape,
};
