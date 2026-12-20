const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const images = require("../lib/images");

// 最小の JPEG / PNG / GIF / WebP 先頭バイト
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const gif = Buffer.concat([Buffer.from("GIF89a", "ascii"), Buffer.alloc(32)]);
const webp = Buffer.concat([Buffer.from("RIFF", "ascii"), Buffer.alloc(4), Buffer.from("WEBP", "ascii"), Buffer.alloc(16)]);
const b64 = (buf) => buf.toString("base64");

test("アップロード検証: サイト素材・商品写真・data URL形式", () => {
  const v = images.validateUpload({ name: "店内.jpg", contentType: "image/jpeg", dataBase64: b64(jpeg) });
  assert.equal(v.ok, true);
  assert.equal(v.value.purpose, "site"); // 既定はサイトの素材
  assert.equal(v.value.ext, "jpg");
  assert.equal(v.value.size, jpeg.length);

  const item = images.validateUpload({ contentType: "image/png", dataBase64: `data:image/png;base64,${b64(png)}`, purpose: "shop-item", itemId: "ramen" });
  assert.equal(item.ok, true);
  assert.equal(item.value.itemId, "ramen");
  assert.equal(item.value.name, "画像"); // 名前なしは既定

  assert.equal(images.validateUpload({ contentType: "image/gif", dataBase64: b64(gif) }).ok, true);
  assert.equal(images.validateUpload({ contentType: "image/webp", dataBase64: b64(webp) }).ok, true);
});

test("アップロード検証: 不正なものは弾く", () => {
  assert.equal(images.validateUpload({ contentType: "text/html", dataBase64: b64(jpeg) }).ok, false);
  assert.equal(images.validateUpload({ contentType: "image/jpeg" }).ok, false); // データなし
  assert.equal(images.validateUpload({ contentType: "image/jpeg", dataBase64: "!!!" }).ok, false);
  // 中身と contentType が合っていない
  assert.equal(images.validateUpload({ contentType: "image/png", dataBase64: b64(jpeg) }).ok, false);
  // 画像でないもの
  assert.equal(images.validateUpload({ contentType: "image/jpeg", dataBase64: b64(Buffer.from("<script>alert(1)</script>......")) }).ok, false);
  // 商品写真には itemId が要る
  assert.equal(images.validateUpload({ contentType: "image/jpeg", dataBase64: b64(jpeg), purpose: "shop-item" }).ok, false);
  assert.equal(images.validateUpload({ contentType: "image/jpeg", dataBase64: b64(jpeg), purpose: "other" }).ok, false);
  // 5MB超
  const big = Buffer.concat([jpeg, Buffer.alloc(images.MAX_IMAGE_BYTES)]);
  assert.equal(images.validateUpload({ contentType: "image/jpeg", dataBase64: b64(big) }).ok, false);
});

test("画像の上限はサイト用100MB（動画オフ300MB）・店舗用50枚", () => {
  assert.equal(images.MAX_IMAGES_PER_SITE, 50); // 店舗用の枚数上限
  const root = path.join(__dirname, "..", "..");
  const manual = fs.readFileSync(path.join(root, "public", "ai-manual.html"), "utf8");
  assert.ok(manual.includes("サイト用画像は合計100MBまでです"));
  assert.ok(manual.includes("動画をオフにすると300MBまで"));
  assert.ok(!manual.includes("1サイト50枚までです"));
});

test("保存パスと公開URLと形", () => {
  assert.equal(images.storagePath("site1", "img1", "jpg"), "sites/site1/images/img1.jpg");
  const url = images.downloadUrl("dx-taro.firebasestorage.app", "sites/site1/images/img1.jpg", "tok123");
  assert.equal(url, "https://firebasestorage.googleapis.com/v0/b/dx-taro.firebasestorage.app/o/sites%2Fsite1%2Fimages%2Fimg1.jpg?alt=media&token=tok123");
  const shaped = images.imageShape("img1", { name: "店内.jpg", url, contentType: "image/jpeg", size: 123, purpose: "shop-item", itemId: "ramen", uploadedBy: "console" });
  assert.deepEqual(shaped, { id: "img1", name: "店内.jpg", url, originalUrl: url, deliveryUrl: null, deliverySize: null, contentType: "image/jpeg", size: 123, purpose: "shop-item", scope: "shop", folderId: null, folderCode: null, number: null, label: null, itemId: "ramen", createdAt: null, uploadedBy: "console", lastEdit: null, editBranch: 0 });
});

test("画面・説明書・ルール・窓口に画像アップロードがある", () => {
  const root = path.join(__dirname, "..", "..");
  const index = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");
  assert.ok(index.includes("画像（サイトの素材）"));
  assert.ok(index.includes('id="siteImageFile"'));
  assert.ok(index.includes("写真をアップロード")); // 商品ごとの写真
  assert.ok(index.includes("data-item-image-file"));
  assert.ok(index.includes("/api/v1/console/sites/${currentSite.id}/images"));
  assert.ok(index.includes("shrinkImageFile")); // 送る前に縮小・圧縮

  const manual = fs.readFileSync(path.join(root, "public", "ai-manual.html"), "utf8");
  assert.ok(manual.includes("GET    /sites/{siteId}/images"));
  assert.ok(manual.includes("POST   /sites/{siteId}/images"));
  assert.ok(manual.includes("画像（サイトの素材）"));

  const rules = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");
  assert.ok(rules.includes("match /images/{docId}"));

  const api = fs.readFileSync(path.join(root, "functions", "index.js"), "utf8");
  assert.ok(api.includes("handleImageUpload"));
  assert.ok(api.includes('seg0[2] === "console"')); // コンソール用（IDトークン）
  assert.ok(api.includes('r[2] === "images"')); // AI窓口用（dxk_）

  const store = fs.readFileSync(path.join(root, "functions", "lib", "image-store.js"), "utf8");
  assert.ok(store.includes("dx-taro.firebasestorage.app")); // 既存バケット
  assert.ok(store.includes("firebaseStorageDownloadTokens"));
});
