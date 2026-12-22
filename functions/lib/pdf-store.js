// PDFの保存・一覧・削除とフォルダ。実体は Firebase Storage、控えは Firestore
// sites/{siteId}/pdfs/{pdfId}（クライアント直接アクセス不可、Functions のみ）。
// 一覧は画像とは別に、サイトごとに2つ（サイト用 scope "site" / 店舗用 scope "shop"）で、
// フォルダは sites/{siteId}/pdfFolders/{folderId} に scope 付きで持つ。
// PDF側の folderId（null は未分類）で分ける。フォルダを消してもPDFは消えず、
// 未分類に戻る。AI窓口はこの控えを読んで、url のPDFを資料として読む。
const crypto = require("crypto");
const pdfs = require("./pdfs");
const numbering = require("./numbering");
const storageBucket = require("./storage-bucket");

async function listPdfs(db, siteId, isoTime) {
  const snap = await db.collection(`sites/${siteId}/pdfs`).get();
  return snap.docs.map((d) => pdfs.pdfShape(d.id, d.data(), isoTime));
}

async function listFolders(db, siteId, isoTime, pdfList) {
  const snap = await db.collection(`sites/${siteId}/pdfFolders`).get();
  const counts = {};
  for (const pdf of pdfList || []) {
    if (pdf.folderId) counts[pdf.folderId] = (counts[pdf.folderId] || 0) + 1;
  }
  const list = snap.docs.map((d) => pdfs.folderShape(d.id, d.data(), isoTime, counts[d.id] || 0));
  return numbering.assignFolderCodes(list).sort((a, b) =>
    a.scope.localeCompare(b.scope) || numbering.compareCodes(a.code, b.code));
}

// PDFには番号（label: フォルダ内は A-1、未分類はただの数字）が付く。
async function listPdfsAndFolders(db, siteId, isoTime) {
  const list = await listPdfs(db, siteId, isoTime);
  const folders = await listFolders(db, siteId, isoTime, list);
  const labeled = numbering.assignLabels(list, folders);
  return { pdfs: labeled.items, folders: labeled.folders };
}

async function labeledPdf(db, siteId, pdfId, isoTime) {
  const { pdfs: list } = await listPdfsAndFolders(db, siteId, isoTime);
  return list.find((i) => i.id === pdfId) || null;
}

// folderId がその一覧（scope）のフォルダか確かめる。null は未分類で常に可。
async function checkFolder(db, siteId, folderId, scope) {
  if (!folderId) return { ok: true };
  const snap = await db.doc(`sites/${siteId}/pdfFolders/${folderId}`).get();
  if (!snap.exists) {
    return { ok: false, status: 404, body: { error: "folder_not_found", message: "フォルダが見つかりません。" } };
  }
  if ((snap.data().scope || "site") !== scope) {
    return { ok: false, status: 422, body: { error: "folder_scope_mismatch", message: "そのフォルダは別の一覧（サイト用／店舗用）のものです。" } };
  }
  return { ok: true };
}

async function createFolder(admin, db, siteId, value, isoTime) {
  const countSnap = await db.collection(`sites/${siteId}/pdfFolders`).count().get();
  if (countSnap.data().count >= pdfs.MAX_PDF_FOLDERS_PER_SITE) {
    return { status: 409, body: { error: "folder_limit", message: `フォルダは1サイト${pdfs.MAX_PDF_FOLDERS_PER_SITE}個までです。` } };
  }
  // 記号は A、B、C… の次を自動で付ける（名前が無ければ記号が名前になる）
  const existing = await listFolders(db, siteId, isoTime, []);
  const code = numbering.nextFolderCode(
    existing.filter((f) => f.scope === value.scope).map((f) => f.code));
  const ref = db.collection(`sites/${siteId}/pdfFolders`).doc();
  const data = {
    name: value.name || code,
    code,
    scope: value.scope,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  await ref.set(data);
  const snap = await ref.get();
  return { status: 201, body: pdfs.folderShape(ref.id, snap.exists ? snap.data() : data, isoTime, 0) };
}

async function renameFolder(admin, db, siteId, folderId, name, isoTime) {
  const ref = db.doc(`sites/${siteId}/pdfFolders/${folderId}`);
  if (!(await ref.get()).exists) return null;
  await ref.update({ name, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
  const { folders } = await listPdfsAndFolders(db, siteId, isoTime);
  return folders.find((f) => f.id === folderId) || null;
}

// フォルダ削除。中身のPDFは消さず未分類（folderId: null）に戻す。
async function deleteFolder(db, siteId, folderId) {
  const ref = db.doc(`sites/${siteId}/pdfFolders/${folderId}`);
  if (!(await ref.get()).exists) return false;
  const snap = await db.collection(`sites/${siteId}/pdfs`).where("folderId", "==", folderId).get();
  const batch = db.batch();
  snap.docs.forEach((d) => batch.update(d.ref, { folderId: null }));
  batch.delete(ref);
  await batch.commit();
  return true;
}

// PDFの移動（folderId）・名前変更・一覧移動（scope site ⇄ shop）。
// 一覧を移すときはフォルダを外して未分類にする（別一覧のフォルダには入れない）。
async function patchPdf(admin, db, siteId, pdfId, value, isoTime) {
  const ref = db.doc(`sites/${siteId}/pdfs/${pdfId}`);
  const snap = await ref.get();
  if (!snap.exists) {
    return { status: 404, body: { error: "pdf_not_found", message: "PDFが見つかりません。" } };
  }
  const current = snap.data();
  const patch = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
  if ("scope" in value) {
    patch.scope = value.scope;
    patch.folderId = null;
  }
  if ("folderId" in value) {
    const scope = patch.scope || current.scope || "site";
    const check = await checkFolder(db, siteId, value.folderId, scope);
    if (!check.ok) return check;
    patch.folderId = value.folderId;
  }
  if ("name" in value) patch.name = value.name;
  await ref.update(patch);
  return { status: 200, body: await labeledPdf(db, siteId, pdfId, isoTime) };
}

// value は pdfs.validateUpload の結果。uploadedBy: "console" | "ai"。
async function uploadPdf(admin, db, siteId, value, uploadedBy, isoTime) {
  const countSnap = await db.collection(`sites/${siteId}/pdfs`).count().get();
  if (countSnap.data().count >= pdfs.MAX_PDFS_PER_SITE) {
    return { status: 409, body: { error: "pdf_limit", message: `PDFは1サイト${pdfs.MAX_PDFS_PER_SITE}件までです。不要なPDFを削除してください。` } };
  }
  const folderCheck = await checkFolder(db, siteId, value.folderId, value.scope);
  if (!folderCheck.ok) return folderCheck;
  const ref = db.collection(`sites/${siteId}/pdfs`).doc();
  const path = pdfs.storagePath(siteId, ref.id);
  const token = crypto.randomUUID();
  const bucket = await storageBucket.resolveBucket(admin);
  await bucket.file(path).save(value.buffer, {
    contentType: value.contentType,
    resumable: false,
    metadata: {
      cacheControl: "public, max-age=31536000, immutable",
      metadata: { firebaseStorageDownloadTokens: token },
    },
  });
  const url = pdfs.downloadUrl(bucket.name, path, token);
  const data = {
    name: value.name,
    url,
    path,
    contentType: value.contentType,
    size: value.size,
    scope: value.scope,
    folderId: value.folderId ?? null,
    uploadedBy,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  await ref.set(data);
  return { status: 201, body: await labeledPdf(db, siteId, ref.id, isoTime) };
}

async function deletePdf(admin, db, siteId, pdfId) {
  const ref = db.doc(`sites/${siteId}/pdfs/${pdfId}`);
  const snap = await ref.get();
  if (!snap.exists) return false;
  const path = snap.data().path;
  if (path) {
    const bucket = await storageBucket.resolveBucket(admin).catch(() => null);
    if (bucket) await bucket.file(path).delete().catch(() => {});
  }
  await ref.delete();
  return true;
}

module.exports = {
  listPdfs, listFolders, listPdfsAndFolders, checkFolder,
  createFolder, renameFolder, deleteFolder, patchPdf, uploadPdf, deletePdf,
};
