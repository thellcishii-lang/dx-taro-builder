// PDF読み込みの検証と形。画像一覧とは別に、サイト用・店舗用それぞれのPDF一覧を持つ。
// 保存先は Firebase Storage（画像と同じバケット）。アップロードは Functions 経由
// （Admin SDK）なので Storage ルールは不要で、公開URLはダウンロードトークン付き
// firebasestorage.googleapis.com URL を使う（開く・ダウンロード・AIが資料として読む）。
// PDFは縮小できないので、サーバー上限は 10MB。
const { downloadUrl, SCOPES } = require("./images");

const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_PDFS_PER_SITE = 100;
const MAX_PDF_FOLDERS_PER_SITE = 100;
const PDF_CONTENT_TYPE = "application/pdf";

// 先頭バイトで実物がPDFか確かめる（contentType の申告だけを信じない）。
function isPdfBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 5 && buf.toString("ascii", 0, 5) === "%PDF-";
}

function cleanName(name) {
  const s = typeof name === "string" ? name.trim() : "";
  return (s || "資料.pdf").slice(0, 200);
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
      errors.push("scope は site（サイト用PDF一覧）か shop（店舗用PDF一覧）で送ってください。");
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

// PDFの移動・名前変更の検証 { folderId?, name?, scope? }。
// folderId: null は未分類。scope は site ⇄ shop の一覧移動。
function validatePdfPatch(body) {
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

// POST body { name?, contentType?, dataBase64, scope?, folderId? } の検証。PDFのみ。
function validateUpload(body) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];
  const contentType = typeof b.contentType === "string" && b.contentType ? b.contentType.toLowerCase() : PDF_CONTENT_TYPE;
  if (contentType !== PDF_CONTENT_TYPE) {
    errors.push("contentType は application/pdf で送ってください（PDFのみ読み込めます）。");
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
    errors.push("PDFデータ（dataBase64）を送ってください。");
  } else {
    const raw = b.dataBase64.replace(/^data:[^;]+;base64,/, "");
    if (!/^[A-Za-z0-9+/=\s]+$/.test(raw)) {
      errors.push("dataBase64 が base64 として読めません。");
    } else {
      buffer = Buffer.from(raw, "base64");
      if (!buffer.length) errors.push("PDFデータが空です。");
      else if (buffer.length > MAX_PDF_BYTES) {
        errors.push(`PDFが大きすぎます（${Math.round(MAX_PDF_BYTES / 1024 / 1024)}MBまで）。分割するか圧縮してから送ってください。`);
      } else if (!isPdfBuffer(buffer)) {
        errors.push("PDFデータの中身がPDFではありません（先頭が %PDF- で始まるファイルだけ読み込めます）。");
      }
    }
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name: cleanName(b.name),
      contentType: PDF_CONTENT_TYPE,
      scope,
      folderId: cleanFolderId(b.folderId),
      buffer,
      size: buffer.length,
    },
  };
}

function storagePath(siteId, pdfId) {
  return `sites/${siteId}/pdfs/${pdfId}.pdf`;
}

function pdfShape(id, d, isoTime) {
  const iso = typeof isoTime === "function" ? isoTime : (v) => (v && v.toDate ? v.toDate().toISOString() : null);
  return {
    id,
    name: d.name || "",
    url: d.url || "",
    contentType: d.contentType || PDF_CONTENT_TYPE,
    size: typeof d.size === "number" ? d.size : null,
    scope: SCOPES.includes(d.scope) ? d.scope : "site",
    folderId: d.folderId ?? null,
    folderCode: null,
    number: null,
    label: null,
    createdAt: iso(d.createdAt),
    uploadedBy: d.uploadedBy ?? null,
  };
}

module.exports = {
  MAX_PDF_BYTES,
  MAX_PDFS_PER_SITE,
  MAX_PDF_FOLDERS_PER_SITE,
  PDF_CONTENT_TYPE,
  SCOPES,
  isPdfBuffer,
  cleanName,
  validateFolder,
  folderShape,
  validatePdfPatch,
  validateUpload,
  storagePath,
  downloadUrl,
  pdfShape,
};
