// 画像の保存・一覧・削除とフォルダ。実体は Firebase Storage、控えは Firestore
// sites/{siteId}/images/{imageId}（クライアント直接アクセス不可、Functions のみ）。
// 一覧はサイトごとに2つ（サイト用 scope "site" / 店舗用 scope "shop"）で、
// フォルダは sites/{siteId}/imageFolders/{folderId} に scope 付きで持つ。
// 画像側の folderId で分ける。画像は自動でフォルダに入り、フォルダを消しても
// 画像は消えず別のフォルダへ移る。AI窓口はこの控えを読んで「アップロード済みの画像」を把握し、
// url をページや商品 imageUrl に使う。
const crypto = require("crypto");
const images = require("./images");
const imageEdit = require("./image-edit");
const numbering = require("./numbering");
const media = require("./media-usage");
const delivery = require("./image-delivery");
const mediaAccount = require("./media-account");
const storageBucket = require("./storage-bucket");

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
  // 画像は必ずフォルダに入れる（サイト用・店舗用とも。フォルダ外の画像が
  // サイトやPOSに出る状態を無くす）。既存の未分類は一覧を読むときに
  // その一覧の既定フォルダへ寄せる。
  if (admin && list.some((i) => !i.folderId)) {
    // 寄せに失敗しても一覧・アップロードは止めない（次回の一覧で再試行）
    try {
      const updates = [];
      for (const scope of ["site", "shop"]) {
        const targets = list.filter((i) => i.scope === scope && !i.folderId);
        if (!targets.length) continue;
        const folderId = await ensureFolder(admin, db, siteId, scope, isoTime);
        if (!folderId) continue;
        for (const img of targets) updates.push({ img, folderId });
      }
      // Firestore の batch 上限（500件）を超えないよう分けて書く
      for (let i = 0; i < updates.length; i += 400) {
        const batch = db.batch();
        for (const { img, folderId } of updates.slice(i, i + 400)) {
          batch.update(db.doc(`sites/${siteId}/images/${img.id}`), { folderId });
          img.folderId = folderId;
        }
        await batch.commit();
      }
      if (updates.length) list = await listImages(db, siteId, isoTime);
    } catch { /* 未分類のまま返す */ }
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
  const usage = await imageUsage(db, siteId, labeled.items).catch(() => ({}));
  for (const img of labeled.items) img.usedIn = usage[img.id] || [];
  return { images: labeled.items, folders: labeled.folders };
}

// 何がどこに使われているか: このサイトのページHTML・商品写真・
// MY書庫（保管中のページ／サイトのページ）・メニューページ設定から、
// 画像URL（原画・配信版）の参照を拾う。戻り値は { imageId: [{kind,label}] }。
async function imageUsage(db, siteId, imageList) {
  const byUrl = new Map();
  for (const img of imageList || []) {
    for (const url of [img.url, img.originalUrl]) {
      if (url) byUrl.set(url, img.id);
    }
  }
  const usage = {};
  const add = (id, entry) => {
    if (!usage[id]) usage[id] = [];
    if (!usage[id].some((e) => e.kind === entry.kind && e.label === entry.label)) usage[id].push(entry);
  };
  const scanHtml = (html, entry) => {
    if (typeof html !== "string" || !html) return;
    // 画像URLは Storage のURL。含まないページは全URL走査を省く
    if (!html.includes("firebasestorage.googleapis.com")) return;
    for (const [url, id] of byUrl) if (html.includes(url)) add(id, entry);
  };
  const siteSnap = await db.doc(`sites/${siteId}`).get().catch(() => null);
  const ownerId = siteSnap && siteSnap.exists ? siteSnap.data().ownerId : null;
  const [pagesSnap, itemsSnap, settingsSnap] = await Promise.all([
    db.collection(`sites/${siteId}/pages`).get().catch(() => null),
    db.collection(`sites/${siteId}/shopItems`).get().catch(() => null),
    db.doc(`sites/${siteId}/shopSettings/current`).get().catch(() => null),
  ]);
  if (pagesSnap) for (const d of pagesSnap.docs) {
    const pg = d.data();
    scanHtml(pg.html, { kind: "page", label: `ページ「${pg.title || pg.path || "/"}」` });
  }
  if (itemsSnap) for (const d of itemsSnap.docs) {
    const item = d.data();
    if (item.imageUrl && byUrl.has(item.imageUrl)) {
      add(byUrl.get(item.imageUrl), { kind: "shop-item", label: `商品「${item.name || ""}」` });
    }
  }
  for (const img of imageList || []) {
    if (img.purpose === "shop-item" && img.itemId && itemsSnap) {
      const item = itemsSnap.docs.find((d) => d.id === img.itemId);
      if (item) add(img.id, { kind: "shop-item", label: `商品「${item.data().name || ""}」` });
    }
  }
  const menuPages = settingsSnap && settingsSnap.exists ? settingsSnap.data().menuPages : null;
  if (Array.isArray(menuPages)) for (const mp of menuPages) {
    if (mp && mp.imageUrl && byUrl.has(mp.imageUrl)) {
      add(byUrl.get(mp.imageUrl), { kind: "menu", label: `メニューページ「${mp.title || mp.id || ""}」` });
    }
  }
  if (ownerId) {
    const [archPages, archSites] = await Promise.all([
      db.collection("archivedPages").where("ownerId", "==", ownerId).get().catch(() => null),
      db.collection("archivedSites").where("ownerId", "==", ownerId).get().catch(() => null),
    ]);
    if (archPages) for (const d of archPages.docs) {
      const pg = d.data();
      scanHtml(pg.html, { kind: "archive", label: `MY書庫「${pg.name || pg.title || pg.path || ""}」` });
    }
    if (archSites) for (const d of archSites.docs) {
      const pages = await db.collection(`archivedSites/${d.id}/pages`).get().catch(() => null);
      if (!pages) continue;
      for (const pd of pages.docs) {
        scanHtml(pd.data().html, { kind: "archive", label: `MY書庫「${d.data().name || ""}」` });
      }
    }
  }
  return usage;
}

// 1件だけ返すときも番号付きで返す（一覧を読み直して該当分を取る）。
// 保存済みの画像の応答組み立てで失敗して「操作に失敗しました」にしない
// （再試行で二重登録になるため）。一覧が読めなければ単体で返す。
async function labeledImage(db, siteId, imageId, isoTime, admin) {
  try {
    const { images: list } = await listImagesAndFolders(db, siteId, isoTime, admin);
    const found = list.find((i) => i.id === imageId);
    if (found) return found;
  } catch { /* 単体取得に倒す */ }
  const snap = await db.doc(`sites/${siteId}/images/${imageId}`).get().catch(() => null);
  return snap && snap.exists ? images.imageShape(imageId, snap.data(), isoTime) : null;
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

// 既定フォルダ（その一覧の先頭フォルダ。無ければ作る）。サイト用・店舗用共通。
// 作れなくても null（未分類）で進める。フォルダ振り分けで
// アップロード自体を失敗させない。
async function ensureFolder(admin, db, siteId, scope, isoTime, excludeFolderId) {
  try {
    const folders = await listFolders(db, siteId, isoTime, []);
    const existing = folders.find((f) => f.scope === scope && f.id !== excludeFolderId);
    if (existing) return existing.id;
    const created = await createFolder(admin, db, siteId, { name: "", scope }, isoTime);
    return created.body && created.body.id ? created.body.id : null;
  } catch {
    return null;
  }
}
async function ensureSiteFolder(admin, db, siteId, isoTime, excludeFolderId) {
  return ensureFolder(admin, db, siteId, "site", isoTime, excludeFolderId);
}

// 画像の容量チェック。枠はアカウント全体で合算（1サイト300MB×サイト数、
// サイト用＋店舗用/POS＋動画の合計）。差し替えは自分を除いて見る。
async function checkImageCapacity(db, siteId, siteData, purpose, addBytes, excludeImageId) {
  return mediaAccount.checkCapacity(db, siteId, siteData, addBytes,
    excludeImageId ? { siteId, imageId: excludeImageId } : null);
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

// フォルダ削除。中身の画像は消さない。同じ一覧の別のフォルダ
// （無ければ既定フォルダを作る）へ移す。
async function deleteFolder(db, siteId, folderId, admin, isoTime) {
  const ref = db.doc(`sites/${siteId}/imageFolders/${folderId}`);
  const folderSnap = await ref.get();
  if (!folderSnap.exists) return false;
  const snap = await db.collection(`sites/${siteId}/images`).where("folderId", "==", folderId).get();
  let destFolderId = null;
  if (admin && snap.docs.length) {
    destFolderId = await ensureFolder(admin, db, siteId, folderSnap.data().scope || "site", isoTime, folderId);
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
  // 画像はフォルダ外に置かない（未分類指定・一覧移動でも既定フォルダへ）。
  const nextPurpose = patch.purpose || current.purpose || "site";
  const nextFolderId = "folderId" in patch ? patch.folderId : (current.folderId ?? null);
  if (!nextFolderId) {
    patch.folderId = await ensureFolder(admin, db, siteId, images.scopeForPurpose(nextPurpose), isoTime);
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
  // 画像は指定が無ければ既定フォルダへ自動で入れる（サイト用・店舗用とも）。
  if (!value.folderId) {
    value = { ...value, folderId: await ensureFolder(admin, db, siteId, images.scopeForPurpose(value.purpose), isoTime) };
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
  const bucket = await storageBucket.resolveBucket(admin);
  const [buffer] = await bucket.file(d.path).download();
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
  const bucket = await storageBucket.resolveBucket(admin);
  await bucket.file(path).save(buffer, {
    contentType,
    resumable: false,
    metadata: {
      cacheControl: "public, max-age=31536000, immutable",
      metadata: { firebaseStorageDownloadTokens: token },
    },
  });
  return images.downloadUrl(bucket.name, path, token);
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
  const bucket = await storageBucket.resolveBucket(admin);
  const [buffer] = await bucket.file(data.path).download();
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
    folderId: current.folderId
      ?? await ensureFolder(admin, db, siteId, images.scopeForPurpose(current.purpose || "site"), isoTime),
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
  const bucket = await storageBucket.resolveBucket(admin).catch(() => null);
  if (bucket) for (const path of [snap.data().path, snap.data().deliveryPath]) {
    if (path) await bucket.file(path).delete().catch(() => {});
  }
  await ref.delete();
  return true;
}

module.exports = {
  bucketName, listImages, listFolders, listImagesAndFolders, checkFolder,
  createFolder, renameFolder, deleteFolder, patchImage, uploadImage, deleteImage,
  getImageData, saveEditedImage, ensureDeliveryVariant, imageUsage, ensureFolder,
};
