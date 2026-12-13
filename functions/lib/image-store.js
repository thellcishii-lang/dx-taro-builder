// 画像の保存・一覧・削除。実体は Firebase Storage、控えは Firestore
// sites/{siteId}/images/{imageId}（クライアント直接アクセス不可、Functions のみ）。
// AI窓口はこの控えを読んで「アップロード済みの画像」を把握し、url をページや
// 商品 imageUrl に使う。
const crypto = require("crypto");
const images = require("./images");

function bucketName() {
  return process.env.STORAGE_BUCKET || "dx-taro.firebasestorage.app";
}

async function listImages(db, siteId, isoTime) {
  const snap = await db.collection(`sites/${siteId}/images`).get();
  const list = snap.docs.map((d) => images.imageShape(d.id, d.data(), isoTime));
  list.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return list;
}

// value は images.validateUpload の結果。uploadedBy: "console" | "ai"。
// purpose が shop-item のときは商品の imageUrl にも設定する（商品が無ければ 404 相当）。
async function uploadImage(admin, db, siteId, value, uploadedBy, isoTime) {
  const countSnap = await db.collection(`sites/${siteId}/images`).count().get();
  if (countSnap.data().count >= images.MAX_IMAGES_PER_SITE) {
    return { status: 409, body: { error: "image_limit", message: `画像は1サイト${images.MAX_IMAGES_PER_SITE}枚までです。不要な画像を削除してください。` } };
  }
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
    itemId: value.itemId,
    uploadedBy,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  await ref.set(data);
  if (itemRef) {
    await itemRef.update({ imageUrl: url, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
  }
  const snap = await ref.get();
  return { status: 201, body: images.imageShape(ref.id, snap.exists ? snap.data() : data, isoTime) };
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

module.exports = { bucketName, listImages, uploadImage, deleteImage };
