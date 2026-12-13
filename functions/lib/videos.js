// 動画アップロードの検証と形。画像・PDFとは別に、サイト用・店舗用それぞれの動画一覧を持つ。
// 保存先は Firebase Storage（画像・PDFと同じバケット）。アップロードは Functions 経由
// （Admin SDK）なので Storage ルールは不要で、公開URLはダウンロードトークン付き
// firebasestorage.googleapis.com URL を使う（再生・ダウンロード・ページの video src・
// AIが編集のために取り出す）。
// 上限は1件20MB・1サイト10件（コストを考えて控えめに）。動画は画像・PDFより重く、保存も再生の転送も
// そのまま運用コストになるため。base64 で送る形（画像・PDFと同じ）でも
// Functions のリクエスト上限（32MB）に収まる大きさにしている。
// 長い動画は、短く切る・圧縮してから読み込んでもらう前提。
const { downloadUrl, SCOPES } = require("./images");

const MAX_VIDEO_BYTES = 20 * 1024 * 1024;
const MAX_VIDEOS_PER_SITE = 10;
const MAX_VIDEO_FOLDERS_PER_SITE = 100;

const CONTENT_TYPES = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/x-m4v": "m4v",
};

// 先頭バイトで実物が動画か確かめる（contentType の申告だけを信じない）。
// mp4 / mov / m4v は同じ ISO BMFF 系の入れ物で、先頭の箱（ftyp / styp）が目印。
// webm は EBML ヘッダー（1A 45 DF A3）が目印。
function sniffContentType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return "video/webm";
  const box = buf.toString("ascii", 4, 8);
  if (box === "ftyp" || box === "styp") {
    // ブランドが qt なら QuickTime（mov）、それ以外は mp4 系として扱う
    return buf.toString("ascii", 8, 12) === "qt  " ? "video/quicktime" : "video/mp4";
  }
  return null;
}

// 申告と中身が合っているか。mp4 / mov / m4v は入れ物が同じ系なので相互に認める
// （再生できるかは中身のコーデック次第で、ブランドの違いでは決まらない）。
// webm は入れ物が別なので厳密に見る。
function contentTypeMatches(declared, sniffed) {
  if (!sniffed) return false;
  if (declared === "video/webm" || sniffed === "video/webm") return declared === sniffed;
  return true;
}

function cleanName(name) {
  const s = typeof name === "string" ? name.trim() : "";
  return (s || "動画").slice(0, 200);
}

function cleanFolderId(v) {
  return typeof v === "string" && v ? v : null;
}

// 長さ・寸法の控え（任意）。コンソールが読み込み時に測って送る。AIの編集保存でも受け付ける。
function cleanDurationSec(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 24 * 60 * 60 ? Math.round(n * 10) / 10 : null;
}

function cleanDimension(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 16384 ? n : null;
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
      errors.push("scope は site（サイト用動画一覧）か shop（店舗用動画一覧）で送ってください。");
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

// 動画の移動・名前変更の検証 { folderId?, name?, scope? }。
// folderId: null は未分類。scope は site ⇄ shop の一覧移動。
function validateVideoPatch(body) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];
  const value = {};
  if ("folderId" in b) {
    if (b.folderId !== null && b.folderId !== "" && typeof b.folderId !== "string") {
      errors.push("folderId はフォルダIDか null（未分類）で送ってください。");
    } else value.folderId = cleanFolderId(b.folderId);
  }
  if ("name" in b) value.name = cleanName(b.name);
  if ("scope" in b) {
    if (!SCOPES.includes(b.scope)) {
      errors.push("scope の変更は site（サイト用）か shop（店舗用）だけです。");
    } else value.scope = b.scope;
  }
  if (!Object.keys(value).length && !errors.length) {
    errors.push("folderId（移動）か name（名前変更）か scope（一覧移動）を送ってください。");
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value };
}

// POST body { name?, contentType, dataBase64, scope?, folderId?,
//             durationSec?, width?, height? } の検証。
function validateUpload(body) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];
  const contentType = typeof b.contentType === "string" ? b.contentType.toLowerCase() : "";
  if (!CONTENT_TYPES[contentType]) {
    errors.push("contentType は video/mp4 / video/webm / video/quicktime（mov）/ video/x-m4v のどれかで送ってください。");
  }
  const scope = b.scope === undefined || b.scope === null || b.scope === "" ? "site" : b.scope;
  if (!SCOPES.includes(scope)) {
    errors.push("scope は site（サイト用）か shop（店舗用）で送ってください。");
  }
  if ("folderId" in b && b.folderId !== null && b.folderId !== "" && typeof b.folderId !== "string") {
    errors.push("folderId はフォルダIDか null（未分類）で送ってください。");
  }
  let buffer = null;
  if (typeof b.dataBase64 !== "string" || !b.dataBase64) {
    errors.push("動画データ（dataBase64）を送ってください。");
  } else {
    // data URL 形式で来ても受け付ける
    const raw = b.dataBase64.replace(/^data:[^;]+;base64,/, "");
    if (!/^[A-Za-z0-9+/=\s]+$/.test(raw)) {
      errors.push("dataBase64 が base64 として読めません。");
    } else {
      buffer = Buffer.from(raw, "base64");
      if (!buffer.length) errors.push("動画データが空です。");
      else if (buffer.length > MAX_VIDEO_BYTES) {
        errors.push(`動画が大きすぎます（${Math.round(MAX_VIDEO_BYTES / 1024 / 1024)}MBまで）。短く切るか圧縮してから送ってください。`);
      } else if (CONTENT_TYPES[contentType] && !contentTypeMatches(contentType, sniffContentType(buffer))) {
        errors.push("動画データの中身と contentType が合っていません（mp4 / webm / mov だけ読み込めます）。");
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
      scope,
      folderId: cleanFolderId(b.folderId),
      durationSec: cleanDurationSec(b.durationSec),
      width: cleanDimension(b.width),
      height: cleanDimension(b.height),
      buffer,
      size: buffer.length,
    },
  };
}

function storagePath(siteId, videoId, ext) {
  return `sites/${siteId}/videos/${videoId}.${ext}`;
}

function videoShape(id, d, isoTime) {
  const iso = typeof isoTime === "function" ? isoTime : (v) => (v && v.toDate ? v.toDate().toISOString() : null);
  return {
    id,
    name: d.name || "",
    url: d.url || "",
    contentType: d.contentType || "",
    size: typeof d.size === "number" ? d.size : null,
    durationSec: typeof d.durationSec === "number" ? d.durationSec : null,
    width: typeof d.width === "number" ? d.width : null,
    height: typeof d.height === "number" ? d.height : null,
    scope: SCOPES.includes(d.scope) ? d.scope : "site",
    folderId: d.folderId ?? null,
    folderCode: null,
    number: null,
    label: null,
    createdAt: iso(d.createdAt),
    uploadedBy: d.uploadedBy ?? null,
    lastEdit: d.lastEdit ?? null,
    // 上書き編集の枝番（A-5 → A-5-1 → A-5-2）。0 は枝番なし
    editBranch: Number.isInteger(d.editBranch) && d.editBranch > 0 ? d.editBranch : 0,
  };
}

module.exports = {
  MAX_VIDEO_BYTES,
  MAX_VIDEOS_PER_SITE,
  MAX_VIDEO_FOLDERS_PER_SITE,
  CONTENT_TYPES,
  SCOPES,
  sniffContentType,
  contentTypeMatches,
  cleanName,
  cleanDurationSec,
  cleanDimension,
  validateFolder,
  folderShape,
  validateVideoPatch,
  validateUpload,
  storagePath,
  downloadUrl,
  videoShape,
};
