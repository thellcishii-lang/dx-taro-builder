// 動画の保存・一覧・削除とフォルダ。実体は Firebase Storage、控えは Firestore
// sites/{siteId}/videos/{videoId}（クライアント直接アクセス不可、Functions のみ）。
// 一覧は画像・PDFとは別に、サイトごとに2つ（サイト用 scope "site" / 店舗用 scope "shop"）で、
// フォルダは sites/{siteId}/videoFolders/{folderId} に scope 付きで持つ。
// 動画側の folderId（null は未分類）で分ける。フォルダを消しても動画は消えず、
// 未分類に戻る。AI窓口はこの控えを読んで、url の動画を取り出して編集し、
// 編集済みを新しい動画／上書きで保存できる（画像編集と同じ作法）。
const crypto = require("crypto");
const videos = require("./videos");
const videoEdit = require("./video-edit");
const numbering = require("./numbering");
const { bucketName } = require("./image-store");
const media = require("./media-usage");

async function listVideos(db, siteId, isoTime) {
  const snap = await db.collection(`sites/${siteId}/videos`).get();
  return snap.docs.map((d) => videos.videoShape(d.id, d.data(), isoTime));
}

async function listFolders(db, siteId, isoTime, videoList) {
  const snap = await db.collection(`sites/${siteId}/videoFolders`).get();
  const counts = {};
  for (const video of videoList || []) {
    if (video.folderId) counts[video.folderId] = (counts[video.folderId] || 0) + 1;
  }
  const list = snap.docs.map((d) => videos.folderShape(d.id, d.data(), isoTime, counts[d.id] || 0));
  return numbering.assignFolderCodes(list).sort((a, b) =>
    a.scope.localeCompare(b.scope) || numbering.compareCodes(a.code, b.code));
}

// 動画には番号（label: フォルダ内は A-1、未分類はただの数字）が付く。
async function listVideosAndFolders(db, siteId, isoTime) {
  const list = await listVideos(db, siteId, isoTime);
  const folders = await listFolders(db, siteId, isoTime, list);
  const labeled = numbering.assignLabels(list, folders);
  return { videos: labeled.items, folders: labeled.folders };
}

async function labeledVideo(db, siteId, videoId, isoTime) {
  const { videos: list } = await listVideosAndFolders(db, siteId, isoTime);
  return list.find((i) => i.id === videoId) || null;
}

// folderId がその一覧（scope）のフォルダか確かめる。null は未分類で常に可。
async function checkFolder(db, siteId, folderId, scope) {
  if (!folderId) return { ok: true };
  const snap = await db.doc(`sites/${siteId}/videoFolders/${folderId}`).get();
  if (!snap.exists) {
    return { ok: false, status: 404, body: { error: "folder_not_found", message: "フォルダが見つかりません。" } };
  }
  if ((snap.data().scope || "site") !== scope) {
    return { ok: false, status: 422, body: { error: "folder_scope_mismatch", message: "そのフォルダは別の一覧（サイト用／店舗用）のものです。" } };
  }
  return { ok: true };
}

async function createFolder(admin, db, siteId, value, isoTime) {
  const countSnap = await db.collection(`sites/${siteId}/videoFolders`).count().get();
  if (countSnap.data().count >= videos.MAX_VIDEO_FOLDERS_PER_SITE) {
    return { status: 409, body: { error: "folder_limit", message: `フォルダは1サイト${videos.MAX_VIDEO_FOLDERS_PER_SITE}個までです。` } };
  }
  // 記号は A、B、C… の次を自動で付ける（名前が無ければ記号が名前になる）
  const existing = await listFolders(db, siteId, isoTime, []);
  const code = numbering.nextFolderCode(
    existing.filter((f) => f.scope === value.scope).map((f) => f.code));
  const ref = db.collection(`sites/${siteId}/videoFolders`).doc();
  const data = {
    name: value.name || code,
    code,
    scope: value.scope,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  await ref.set(data);
  const snap = await ref.get();
  return { status: 201, body: videos.folderShape(ref.id, snap.exists ? snap.data() : data, isoTime, 0) };
}

async function renameFolder(admin, db, siteId, folderId, name, isoTime) {
  const ref = db.doc(`sites/${siteId}/videoFolders/${folderId}`);
  if (!(await ref.get()).exists) return null;
  await ref.update({ name, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
  const { folders } = await listVideosAndFolders(db, siteId, isoTime);
  return folders.find((f) => f.id === folderId) || null;
}

// フォルダ削除。中身の動画は消さず未分類（folderId: null）に戻す。
async function deleteFolder(db, siteId, folderId) {
  const ref = db.doc(`sites/${siteId}/videoFolders/${folderId}`);
  if (!(await ref.get()).exists) return false;
  const snap = await db.collection(`sites/${siteId}/videos`).where("folderId", "==", folderId).get();
  const batch = db.batch();
  snap.docs.forEach((d) => batch.update(d.ref, { folderId: null }));
  batch.delete(ref);
  await batch.commit();
  return true;
}

// 動画の移動（folderId）・名前変更・一覧移動（scope site ⇄ shop）。
// 一覧を移すときはフォルダを外して未分類にする（別一覧のフォルダには入れない）。
async function patchVideo(admin, db, siteId, videoId, value, isoTime, siteData) {
  const ref = db.doc(`sites/${siteId}/videos/${videoId}`);
  const snap = await ref.get();
  if (!snap.exists) {
    return { status: 404, body: { error: "video_not_found", message: "動画が見つかりません。" } };
  }
  const current = snap.data();
  const patch = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
  if ("scope" in value) {
    if (value.scope !== (current.scope || "site")) {
      const capError = await checkVideoCapacity(db, siteId, siteData, value.scope, Number(current.size) || 0, videoId);
      if (capError) return capError;
    }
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
  return { status: 200, body: await labeledVideo(db, siteId, videoId, isoTime) };
}

async function saveToStorage(admin, siteId, videoId, value) {
  const path = videos.storagePath(siteId, videoId, value.ext);
  const token = crypto.randomUUID();
  await admin.storage().bucket(bucketName()).file(path).save(value.buffer, {
    contentType: value.contentType,
    resumable: false,
    metadata: {
      cacheControl: "public, max-age=31536000, immutable",
      metadata: { firebaseStorageDownloadTokens: token },
    },
  });
  return { path, url: videos.downloadUrl(bucketName(), path, token) };
}

// サイト用動画の容量チェック（200MB・10本まで。動画オフのサイトは受け付けない）。
// 店舗用は別枠（明日以降）で、従来の10件上限を店舗用だけに残す。
async function checkVideoCapacity(db, siteId, siteData, scope, addBytes, excludeVideoId) {
  const list = await listVideos(db, siteId, null);
  if (scope === "site") {
    if (!media.videoEnabledOf(siteData)) {
      return { status: 409, body: { error: "video_disabled",
        message: "動画はオフです。動画を使う場合は、画像・動画の容量欄で動画をオンにしてください（画像枠は100MBになります）。" } };
    }
    const siteList = media.siteVideosOf(list).filter((v) => v.id !== excludeVideoId);
    if (siteList.length >= videos.MAX_VIDEOS_PER_SITE) {
      return { status: 409, body: { error: "video_limit", message: `サイト用動画は${videos.MAX_VIDEOS_PER_SITE}本までです。不要な動画を削除してください。` } };
    }
    const current = media.bytesOf(siteList);
    if (!media.fits(current, addBytes, media.VIDEO_CAP_BYTES)) {
      return { status: 409, body: { error: "video_capacity_full",
        message: `動画フォルダがいっぱいです（サイト用動画 ${media.formatBytes(current)} / ${media.formatBytes(media.VIDEO_CAP_BYTES)}）。不要な動画を削除するか、短く切ってください。` } };
    }
    return null;
  }
  const shopCount = list.filter((v) => v.scope === "shop" && v.id !== excludeVideoId).length;
  if (shopCount >= videos.MAX_VIDEOS_PER_SITE) {
    return { status: 409, body: { error: "video_limit", message: `店舗用動画は${videos.MAX_VIDEOS_PER_SITE}件までです。不要な動画を削除してください。` } };
  }
  return null;
}

// value は videos.validateUpload の結果。uploadedBy: "console" | "ai"。
async function uploadVideo(admin, db, siteId, value, uploadedBy, isoTime, siteData) {
  const capError = await checkVideoCapacity(db, siteId, siteData, value.scope, value.size, null);
  if (capError) return capError;
  const folderCheck = await checkFolder(db, siteId, value.folderId, value.scope);
  if (!folderCheck.ok) return folderCheck;
  const ref = db.collection(`sites/${siteId}/videos`).doc();
  const { path, url } = await saveToStorage(admin, siteId, ref.id, value);
  const data = {
    name: value.name,
    url,
    path,
    contentType: value.contentType,
    size: value.size,
    durationSec: value.durationSec ?? null,
    width: value.width ?? null,
    height: value.height ?? null,
    scope: value.scope,
    folderId: value.folderId ?? null,
    uploadedBy,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  await ref.set(data);
  return { status: 201, body: await labeledVideo(db, siteId, ref.id, isoTime) };
}

// AIが編集のために元動画を取り出すためのデータ取得。
// 一覧の url から直接ダウンロードしても同じ実体が取れる（大きい動画はそちらの方が軽い）。
async function getVideoData(admin, db, siteId, videoId) {
  const snap = await db.doc(`sites/${siteId}/videos/${videoId}`).get();
  if (!snap.exists) {
    return { status: 404, body: { error: "video_not_found", message: "動画が見つかりません。" } };
  }
  const d = snap.data();
  if (!d.path) {
    return { status: 404, body: { error: "video_not_found", message: "動画の実体が見つかりません。" } };
  }
  const [buffer] = await admin.storage().bucket(bucketName()).file(d.path).download();
  return {
    status: 200,
    body: {
      id: videoId,
      name: d.name || "",
      contentType: d.contentType || "",
      size: buffer.length,
      dataBase64: buffer.toString("base64"),
    },
  };
}

// 編集済み動画の保存。value は videoEdit.validateEdit の結果。
// mode "new": 元動画と同じ一覧・フォルダに新しい動画として保存（名前は既定で「○○（編集）」）。
// mode "overwrite": 同じ動画を差し替える。番号は枝番になる（A-5 → A-5-1 → A-5-2）。
//   （URLは新しくなる。ページに貼った旧URLはそのまま旧動画を指すため、
//   実体は消さずに残す）。
async function saveEditedVideo(admin, db, siteId, videoId, value, editedBy, isoTime, siteData) {
  const ref = db.doc(`sites/${siteId}/videos/${videoId}`);
  const snap = await ref.get();
  if (!snap.exists) {
    return { status: 404, body: { error: "video_not_found", message: "動画が見つかりません。" } };
  }
  const current = snap.data();
  const now = admin.firestore.FieldValue.serverTimestamp();
  const editRecord = { ...(value.edit || {}), editedBy, editedFrom: videoId };

  if (value.mode === "overwrite") {
    const capError = await checkVideoCapacity(db, siteId, siteData, current.scope || "site", value.size, videoId);
    if (capError) return capError;
    // キャッシュを避けるため実体は新しいパスに置き、控えの url/path を差し替える
    const { path, url } = await saveToStorage(admin, siteId, `${videoId}-${crypto.randomUUID().slice(0, 8)}`, value);
    await ref.update({
      name: value.name || current.name || "動画",
      url,
      path,
      contentType: value.contentType,
      size: value.size,
      durationSec: value.durationSec ?? null,
      width: value.width ?? null,
      height: value.height ?? null,
      lastEdit: editRecord,
      editBranch: (Number.isInteger(current.editBranch) && current.editBranch > 0 ? current.editBranch : 0) + 1,
      updatedAt: now,
    });
    return { status: 200, body: await labeledVideo(db, siteId, videoId, isoTime) };
  }

  const capError = await checkVideoCapacity(db, siteId, siteData, current.scope || "site", value.size, null);
  if (capError) return capError;
  const newRef = db.collection(`sites/${siteId}/videos`).doc();
  const { path, url } = await saveToStorage(admin, siteId, newRef.id, value);
  await newRef.set({
    name: value.name || videoEdit.editedName(current.name),
    url,
    path,
    contentType: value.contentType,
    size: value.size,
    durationSec: value.durationSec ?? null,
    width: value.width ?? null,
    height: value.height ?? null,
    scope: current.scope || "site",
    folderId: current.folderId ?? null,
    uploadedBy: editedBy,
    lastEdit: editRecord,
    createdAt: now,
  });
  return { status: 201, body: await labeledVideo(db, siteId, newRef.id, isoTime) };
}

async function deleteVideo(admin, db, siteId, videoId) {
  const ref = db.doc(`sites/${siteId}/videos/${videoId}`);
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
  listVideos, listFolders, listVideosAndFolders, checkFolder,
  createFolder, renameFolder, deleteFolder, patchVideo, uploadVideo, deleteVideo,
  getVideoData, saveEditedVideo,
};
