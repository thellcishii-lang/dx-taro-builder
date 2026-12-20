// 画像の保存・一覧・削除とフォルダ。実体は Firebase Storage、控えは Firestore
// sites/{siteId}/images/{imageId}（クライアント直接アクセス不可、Functions のみ）。
// 一覧はサイトごとに2つ（サイト用 scope "site" / 店舗用 scope "shop"）で、
// フォルダは sites/{siteId}/imageFolders/{folderId} に scope 付きで持つ。
// 画像側の folderId（null は未分類）で分ける。フォルダを消しても画像は消えず、
// 未分類に戻る。AI窓口はこの控えを読んで「アップロード済みの画像」を把握し、
// url をページや商品 imageUrl に使う。
const crypto = require("crypto");
const images = require("./images");
const imageEdit = require("./image-edit");
const numbering = require("./numbering");
const media = require("./media-usage");
const delivery = require("./image-delivery");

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
async function listImagesAndFolders(db, siteId, isoTime, admin) {
  let list = await listImages(db, siteId, isoTime);
  // サイト用画像は必ずフォルダに入れる（フォルダ外の画像がサイトに出る状態を無くす）。
  // 既存の未分類サイト用画像は、一覧を読むときに既定フォルダへ寄せる。
  if (admin && list.some((i) => i.scope === "site" && !i.folderId)) {
    const folderId = await ensureSiteFolder(admin, db, siteId, isoTime);
    const batch = db.batch();
    for (const img of list.filter((i) => i.scope === "site" && !i.folderId)) {
      batch.update(db.doc(`sites/${siteId}/images/${img.id}`), { folderId });
      img.folderId = folderId;
    }
    await batch.commit();
    list = await listImages(db, siteId, isoTime);
  }
  // 既存画像の配信版を後付け生成する（1回の一覧で最大5件。全部は一気にやらない）。
  if (admin) {
    const missing = list.filter((i) => i.deliverySize === null).slice(0, 5);
    for (const img of missing) {
      const snap = await db.doc(`sites/${siteId}/images/${img.id}`).get().catch(() => null);
      if (snap && snap.exists) await ensureDeliveryVariant(admin, db, siteId, img.id, snap.data()).catch(() => {});
    }
    if (missing.length) list = await listImages(db, siteId, isoTime);
  }
  const folders = await listFolders(db, siteId, isoTime, list);
  const labeled = numbering.assignLabels(list, folders);
  return { images: labeled.items, folders: labeled.folders };
}

// 1件だけ返すときも番号付きで返す（一覧を読み直して該当分を取る）。
async function labeledImage(db, siteId, imageId, isoTime, admin) {
  const { images: list } = await listImagesAndFolders(db, siteId, isoTime, admin);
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

// サイト用画像の既定フォルダ（先頭のサイト用フォルダ。無ければ作る）。
async function ensureSiteFolder(admin, db, siteId, isoTime, excludeFolderId) {
  const folders = await listFolders(db, siteId, isoTime, []);
  const existing = folders.find((f) => f.scope === "site" && f.id !== excludeFolderId);
  if (existing) return existing.id;
  const created = await createFolder(admin, db, siteId, { name: "", scope: "site" }, isoTime);
  return created.body && created.body.id ? created.body.id : null;
}

// サイト用画像の容量チェック（動画オン100MB／オフ300MB）。
// 店舗用は別枠（明日以降）で、従来の50枚上限を店舗用だけに残す。
async function checkImageCapacity(db, siteId, siteData, purpose, addBytes, excludeImageId) {
  const list = await listImages(db, siteId, null);
  if (images.scopeForPurpose(purpose) === "site") {
    const current = media.bytesOf(media.siteImagesOf(list).filter((i) => i.id !== excludeImageId));
    const cap = media.imageCapBytes(media.videoEnabledOf(siteData));
    if (!media.fits(current, addBytes, cap)) {
      return { status: 409, body: { error: "image_capacity_full",
        message: `画像フォルダがいっぱいです（サイト用画像 ${media.formatBytes(current)} / ${media.formatBytes(cap)}）。不要な画像を削除するか、動画をオフにすると画像枠が300MBになります。` } };
    }
    return null;
  }
  const shopCount = list.filter((i) => i.scope === "shop" && i.id !== excludeImageId).length;
  if (shopCount >= images.MAX_IMAGES_PER_SITE) {
    return { status: 409, body: { error: "image_limit", message: `店舗用画像は${images.MAX_IMAGES_PER_SITE}枚までです。不要な画像を削除してください。` } };
  }
  return null;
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

// フォルダ削除。中身の画像は消さない。店舗用は未分類（folderId: null）に戻し、
// サイト用は別のサイト用フォルダ（無ければ既定フォルダを作る）へ移す。
async function deleteFolder(db, siteId, folderId, admin, isoTime) {
  const ref = db.doc(`sites/${siteId}/imageFolders/${folderId}`);
  const folderSnap = await ref.get();
  if (!folderSnap.exists) return false;
  const snap = await db.collection(`sites/${siteId}/images`).where("folderId", "==", folderId).get();
  let destFolderId = null;
  if (admin && (folderSnap.data().scope || "site") === "site" && snap.docs.length) {
    destFolderId = await ensureSiteFolder(admin, db, siteId, isoTime, folderId);
  }
  const batch = db.batch();
  snap.docs.forEach((d) => batch.update(d.ref, { folderId: destFolderId }));
  batch.delete(ref);
  await batch.commit();
  return true;
}

// 画像の移動（folderId）・名前変更・一覧移動（purpose site ⇄ shop）。
// 一覧を移すときはフォルダを外して未分類にする（別一覧のフォルダには入れない）。
async function patchImage(admin, db, siteId, imageId, value, isoTime, siteData) {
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
    if (value.purpose !== (current.purpose || "site")) {
      const capError = await checkImageCapacity(db, siteId, siteData, value.purpose, Number(current.size) || 0, imageId);
      if (capError) return capError;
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
  // サイト用画像はフォルダ外に置かない（未分類指定・一覧移動でも既定フォルダへ）。
  const nextPurpose = patch.purpose || current.purpose || "site";
  const nextFolderId = "folderId" in patch ? patch.folderId : (current.folderId ?? null);
  if (images.scopeForPurpose(nextPurpose) === "site" && !nextFolderId) {
    patch.folderId = await ensureSiteFolder(admin, db, siteId, isoTime);
  }
  if ("name" in value) patch.name = value.name;
  await ref.update(patch);
  return { status: 200, body: await labeledImage(db, siteId, imageId, isoTime) };
}

// value は images.validateUpload の結果。uploadedBy: "console" | "ai"。
// purpose が shop-item のときは商品の imageUrl にも設定する（商品が無ければ 404 相当）。
async function uploadImage(admin, db, siteId, value, uploadedBy, isoTime, siteData) {
  const capError = await checkImageCapacity(db, siteId, siteData, value.purpose, value.size, null);
  if (capError) return capError;
  // サイト用画像は指定が無ければ既定フォルダへ自動で入れる。
  if (images.scopeForPurpose(value.purpose) === "site" && !value.folderId) {
    value = { ...value, folderId: await ensureSiteFolder(admin, db, siteId, isoTime) };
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
  const saved = await saveToStorage(admin, siteId, ref.id, value);
  const { path, url } = saved;
  const data = {
    name: value.name,
    url,
    path,
    deliveryUrl: saved.deliveryUrl,
    deliveryPath: saved.deliveryPath,
    deliverySize: saved.deliverySize,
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
    await itemRef.update({ imageUrl: saved.deliveryUrl || url, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
  }
  return { status: 201, body: await labeledImage(db, siteId, ref.id, isoTime, admin) };
}

// 編集画面・AIが元画像を取り出すためのデータ取得。
// 公開URLはブラウザのCORSで読めないことがあるので、Functions経由で渡す。
async function getImageData(admin, db, siteId, imageId) {
  const snap = await db.doc(`sites/${siteId}/images/${imageId}`).get();
  if (!snap.exists) {
    return { status: 404, body: { error: "image_not_found", message: "画像が見つかりません。" } };
  }
  const d = snap.data();
  if (!d.path) {
    return { status: 404, body: { error: "image_not_found", message: "画像の実体が見つかりません。" } };
  }
  const [buffer] = await admin.storage().bucket(bucketName()).file(d.path).download();
  return {
    status: 200,
    body: {
      id: imageId,
      name: d.name || "",
      contentType: d.contentType || "",
      size: buffer.length,
      dataBase64: buffer.toString("base64"),
    },
  };
}

async function saveFile(admin, path, buffer, contentType) {
  const token = crypto.randomUUID();
  await admin.storage().bucket(bucketName()).file(path).save(buffer, {
    contentType,
    resumable: false,
    metadata: {
      cacheControl: "public, max-age=31536000, immutable",
      metadata: { firebaseStorageDownloadTokens: token },
    },
  });
  return images.downloadUrl(bucketName(), path, token);
}

// 原画を保存し、配信版（長辺1600px・目安200〜300KBのWebP）も生成して保存する。
// 配信版が不要（既に小さい・GIF等）なら deliverySize に原画サイズを控えるだけ。
async function saveToStorage(admin, siteId, imageId, value) {
  const path = images.storagePath(siteId, imageId, value.ext);
  const url = await saveFile(admin, path, value.buffer, value.contentType);
  const variant = await delivery.makeDeliveryVariant(value.buffer, value.contentType);
  if (!variant) return { path, url, deliveryUrl: null, deliveryPath: null, deliverySize: value.size };
  const deliveryPath = images.storagePath(siteId, `${imageId}-web`, variant.ext);
  const deliveryUrl = await saveFile(admin, deliveryPath, variant.buffer, variant.contentType);
  return { path, url, deliveryUrl, deliveryPath, deliverySize: variant.size };
}

// 既存画像（配信版なし）に配信版を後付け生成する。
// 商品写真なら商品の imageUrl も配信版に付け替える。
async function ensureDeliveryVariant(admin, db, siteId, imageId, data) {
  if (!data || typeof data.deliverySize === "number" || !data.path) return data;
  const [buffer] = await admin.storage().bucket(bucketName()).file(data.path).download();
  const variant = await delivery.makeDeliveryVariant(buffer, data.contentType || "");
  const patch = variant
    ? { deliveryPath: images.storagePath(siteId, `${imageId}-web`, variant.ext), deliverySize: variant.size }
    : { deliveryUrl: null, deliveryPath: null, deliverySize: Number(data.size) || buffer.length };
  if (variant) {
    patch.deliveryUrl = await saveFile(admin, patch.deliveryPath, variant.buffer, variant.contentType);
  }
  await db.doc(`sites/${siteId}/images/${imageId}`).update(patch);
  if (variant && data.purpose === "shop-item" && data.itemId) {
    await db.doc(`sites/${siteId}/shopItems/${data.itemId}`)
      .update({ imageUrl: patch.deliveryUrl, updatedAt: admin.firestore.FieldValue.serverTimestamp() })
      .catch(() => {});
  }
  return { ...data, ...patch };
}

// 編集済み画像の保存。value は imageEdit.validateEdit の結果。
// mode "new": 元画像と同じ一覧・フォルダに新しい画像として保存（名前は既定で「○○（編集）」）。
// mode "overwrite": 同じ画像を差し替える。番号は枝番になる（A-5 → A-5-1 → A-5-2）。
//   （URLは新しくなるので、使っているページ・商品は
//   商品写真なら imageUrl も追随させる。ページに貼った旧URLはそのまま旧画像を指すため、
//   実体は消さずに残す）。
// 商品写真（shop-item）はどちらの形でも商品の imageUrl を編集後のURLに付け替える。
async function saveEditedImage(admin, db, siteId, imageId, value, editedBy, isoTime, siteData) {
  const ref = db.doc(`sites/${siteId}/images/${imageId}`);
  const snap = await ref.get();
  if (!snap.exists) {
    return { status: 404, body: { error: "image_not_found", message: "画像が見つかりません。" } };
  }
  const current = snap.data();
  const now = admin.firestore.FieldValue.serverTimestamp();
  const editRecord = { ...(value.edit || {}), editedBy, editedFrom: imageId };

  if (value.mode === "overwrite") {
    const capError = await checkImageCapacity(db, siteId, siteData, current.purpose || "site", value.size, imageId);
    if (capError) return capError;
    // キャッシュを避けるため実体は新しいパスに置き、控えの url/path を差し替える
    const saved = await saveToStorage(admin, siteId, `${imageId}-${crypto.randomUUID().slice(0, 8)}`, value);
    const { path, url } = saved;
    await ref.update({
      name: value.name || current.name || "画像",
      url,
      path,
      deliveryUrl: saved.deliveryUrl,
      deliveryPath: saved.deliveryPath,
      deliverySize: saved.deliverySize,
      contentType: value.contentType,
      size: value.size,
      lastEdit: editRecord,
      editBranch: (Number.isInteger(current.editBranch) && current.editBranch > 0 ? current.editBranch : 0) + 1,
      updatedAt: now,
    });
    if (current.purpose === "shop-item" && current.itemId) {
      await db.doc(`sites/${siteId}/shopItems/${current.itemId}`)
        .update({ imageUrl: saved.deliveryUrl || url, updatedAt: now }).catch(() => {});
    }
    return { status: 200, body: await labeledImage(db, siteId, imageId, isoTime) };
  }

  const capError = await checkImageCapacity(db, siteId, siteData, current.purpose || "site", value.size, null);
  if (capError) return capError;
  const newRef = db.collection(`sites/${siteId}/images`).doc();
  const saved = await saveToStorage(admin, siteId, newRef.id, value);
  const { path, url } = saved;
  await newRef.set({
    name: value.name || imageEdit.editedName(current.name),
    url,
    path,
    deliveryUrl: saved.deliveryUrl,
    deliveryPath: saved.deliveryPath,
    deliverySize: saved.deliverySize,
    contentType: value.contentType,
    size: value.size,
    purpose: current.purpose || "site",
    folderId: current.folderId ?? (images.scopeForPurpose(current.purpose || "site") === "site"
      ? await ensureSiteFolder(admin, db, siteId, isoTime) : null),
    itemId: current.itemId ?? null,
    uploadedBy: editedBy,
    lastEdit: editRecord,
    createdAt: now,
  });
  if (current.purpose === "shop-item" && current.itemId) {
    await db.doc(`sites/${siteId}/shopItems/${current.itemId}`)
      .update({ imageUrl: saved.deliveryUrl || url, updatedAt: now }).catch(() => {});
  }
  return { status: 201, body: await labeledImage(db, siteId, newRef.id, isoTime) };
}

async function deleteImage(admin, db, siteId, imageId) {
  const ref = db.doc(`sites/${siteId}/images/${imageId}`);
  const snap = await ref.get();
  if (!snap.exists) return false;
  const bucket = admin.storage().bucket(bucketName());
  for (const path of [snap.data().path, snap.data().deliveryPath]) {
    if (path) await bucket.file(path).delete().catch(() => {});
  }
  await ref.delete();
  return true;
}

module.exports = {
  bucketName, listImages, listFolders, listImagesAndFolders, checkFolder,
  createFolder, renameFolder, deleteFolder, patchImage, uploadImage, deleteImage,
  getImageData, saveEditedImage, ensureDeliveryVariant,
};
