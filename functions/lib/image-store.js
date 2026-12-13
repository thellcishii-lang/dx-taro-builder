// 画像の保存・一覧・削除とフォルダ。実体は Firebase Storage、控えは Firestore
// sites/{siteId}/images/{imageId}（クライアント直接アクセス不可、Functions のみ）。
// 一覧はサイトごとに2つ（サイト用 scope "site" / 店舗用 scope "shop"）で、
// フォルダは sites/{siteId}/imageFolders/{folderId} に scope 付きで持つ。
// 画像側の folderId（null は未分類）で分ける。フォルダを消しても画像は消えず、
// 未分類に戻る。AI窓口はこの控えを読んで「アップロード済みの画像」を把握し、
// url をページや商品 imageUrl に使う。
const crypto = require("crypto");
const images = require("./images");
const numbering = require("./numbering");

function bucketName() {
  return process.env.STORAGE_BUCKET || "dx-taro.firebasestorage.app";
}

async function listImages(db, siteId, isoTime) {
  const snap = await db.collection(`sites/${siteId}/images`).get();
  return snap.docs.map((d) => images.imageShape(d.id, d.data(), isoTime));
}

async function listFolders(db, siteId, isoTime, imageList) {
  const snap = await db.collection(`sites/${siteId}/imageFolders`).get();
  const counts = {};
  for (const img of imageList || []) {
    if (img.folderId) counts[img.folderId] = (counts[img.folderId] || 0) + 1;
  }
  const list = snap.docs.map((d) => images.folderShape(d.id, d.data(), isoTime, counts[d.id] || 0));
  return numbering.assignFolderCodes(list).sort((a, b) =>
    a.scope.localeCompare(b.scope) || numbering.compareCodes(a.code, b.code));
}

// 一覧とフォルダをまとめて返す（コンソール・AI窓口共通）。
// 画像には番号（label: フォルダ内は A-1、未分類はただの数字）が付く。
async function listImagesAndFolders(db, siteId, isoTime) {
  const list = await listImages(db, siteId, isoTime);
  const folders = await listFolders(db, siteId, isoTime, list);
  const labeled = numbering.assignLabels(list, folders);
  return { images: labeled.items, folders: labeled.folders };
}

// 1件だけ返すときも番号付きで返す（一覧を読み直して該当分を取る）。
async function labeledImage(db, siteId, imageId, isoTime) {
  const { images: list } = await listImagesAndFolders(db, siteId, isoTime);
  return list.find((i) => i.id === imageId) || null;
}

// folderId がその一覧（scope）のフォルダか確かめる。null は未分類で常に可。
async function checkFolder(db, siteId, folderId, scope) {
  if (!folderId) return { ok: true };
  const snap = await db.doc(`sites/${siteId}/imageFolders/${folderId}`).get();
  if (!snap.exists) {
    return { ok: false, status: 404, body: { error: "folder_not_found", message: "フォルダが見つかりません。" } };
  }
  if ((snap.data().scope || "site") !== scope) {
    return { ok: false, status: 422, body: { error: "folder_scope_mismatch", message: "そのフォルダは別の一覧（サイト用／店舗用）のものです。" } };
  }
  return { ok: true };
}

async function createFolder(admin, db, siteId, value, isoTime) {
  const countSnap = await db.collection(`sites/${siteId}/imageFolders`).count().get();
  if (countSnap.data().count >= images.MAX_FOLDERS_PER_SITE) {
    return { status: 409, body: { error: "folder_limit", message: `フォルダは1サイト${images.MAX_FOLDERS_PER_SITE}個までです。` } };
  }
  // 記号は A、B、C… の次を自動で付ける（名前が無ければ記号が名前になる）
  const existing = await listFolders(db, siteId, isoTime, []);
  const code = numbering.nextFolderCode(
    existing.filter((f) => f.scope === value.scope).map((f) => f.code));
  const ref = db.collection(`sites/${siteId}/imageFolders`).doc();
  const data = {
    name: value.name || code,
    code,
    scope: value.scope,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  await ref.set(data);
  const snap = await ref.get();
  return { status: 201, body: images.folderShape(ref.id, snap.exists ? snap.data() : data, isoTime, 0) };
}

async function renameFolder(admin, db, siteId, folderId, name, isoTime) {
  const ref = db.doc(`sites/${siteId}/imageFolders/${folderId}`);
  if (!(await ref.get()).exists) return null;
  await ref.update({ name, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
  const { folders } = await listImagesAndFolders(db, siteId, isoTime);
  return folders.find((f) => f.id === folderId) || null;
}

// フォルダ削除。中身の画像は消さず未分類（folderId: null）に戻す。
async function deleteFolder(db, siteId, folderId) {
  const ref = db.doc(`sites/${siteId}/imageFolders/${folderId}`);
  if (!(await ref.get()).exists) return false;
  const snap = await db.collection(`sites/${siteId}/images`).where("folderId", "==", folderId).get();
  const batch = db.batch();
  snap.docs.forEach((d) => batch.update(d.ref, { folderId: null }));
  batch.delete(ref);
  await batch.commit();
  return true;
}

// 画像の移動（folderId）・名前変更・一覧移動（purpose site ⇄ shop）。
// 一覧を移すときはフォルダを外して未分類にする（別一覧のフォルダには入れない）。
async function patchImage(admin, db, siteId, imageId, value, isoTime) {
  const ref = db.doc(`sites/${siteId}/images/${imageId}`);
  const snap = await ref.get();
  if (!snap.exists) {
    return { status: 404, body: { error: "image_not_found", message: "画像が見つかりません。" } };
  }
  const current = snap.data();
  const patch = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
  if ("purpose" in value) {
    if ((current.purpose || "site") === "shop-item") {
      return { status: 422, body: { error: "validation", messages: ["商品写真は一覧を移動できません。"] } };
    }
    patch.purpose = value.purpose;
    patch.folderId = null;
    patch.itemId = null;
  }
  if ("folderId" in value) {
    const scope = images.scopeForPurpose(patch.purpose || current.purpose || "site");
    const check = await checkFolder(db, siteId, value.folderId, scope);
    if (!check.ok) return check;
    patch.folderId = value.folderId;
  }
  if ("name" in value) patch.name = value.name;
  await ref.update(patch);
  return { status: 200, body: await labeledImage(db, siteId, imageId, isoTime) };
}

// value は images.validateUpload の結果。uploadedBy: "console" | "ai"。
// purpose が shop-item のときは商品の imageUrl にも設定する（商品が無ければ 404 相当）。
async function uploadImage(admin, db, siteId, value, uploadedBy, isoTime) {
  const countSnap = await db.collection(`sites/${siteId}/images`).count().get();
  if (countSnap.data().count >= images.MAX_IMAGES_PER_SITE) {
    return { status: 409, body: { error: "image_limit", message: `画像は1サイト${images.MAX_IMAGES_PER_SITE}枚までです。不要な画像を削除してください。` } };
  }
  const folderCheck = await checkFolder(db, siteId, value.folderId, images.scopeForPurpose(value.purpose));
  if (!folderCheck.ok) return folderCheck;
  let itemRef = null;
  if (value.purpose === "shop-item") {
    itemRef = db.doc(`sites/${siteId}/shopItems/${value.itemId}`);
    if (!(await itemRef.get()).exists) {
      return { status: 404, body: { error: "item_not_found", message: "商品が見つかりません。" } };
    }
  }
  const ref = db.collection(`sites/${siteId}/images`).doc();
  const path = images.storagePath(siteId, ref.id, value.ext);
  const token = crypto.randomUUID();
  const bucket = admin.storage().bucket(bucketName());
  await bucket.file(path).save(value.buffer, {
    contentType: value.contentType,
    resumable: false,
    metadata: {
      cacheControl: "public, max-age=31536000, immutable",
      metadata: { firebaseStorageDownloadTokens: token },
    },
  });
  const url = images.downloadUrl(bucketName(), path, token);
  const data = {
    name: value.name,
    url,
    path,
    contentType: value.contentType,
    size: value.size,
    purpose: value.purpose,
    folderId: value.folderId ?? null,
    itemId: value.itemId,
    uploadedBy,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  await ref.set(data);
  if (itemRef) {
    await itemRef.update({ imageUrl: url, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
  }
  return { status: 201, body: await labeledImage(db, siteId, ref.id, isoTime) };
}

async function deleteImage(admin, db, siteId, imageId) {
  const ref = db.doc(`sites/${siteId}/images/${imageId}`);
  const snap = await ref.get();
  if (!snap.exists) return false;
  const path = snap.data().path;
  if (path) {
    await admin.storage().bucket(bucketName()).file(path).delete().catch(() => {});
  }
  await ref.delete();
  return true;
}

module.exports = {
  bucketName, listImages, listFolders, listImagesAndFolders, checkFolder,
  createFolder, renameFolder, deleteFolder, patchImage, uploadImage, deleteImage,
};
