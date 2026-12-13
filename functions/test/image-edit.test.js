const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const imageEdit = require("../lib/image-edit");

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const b64 = (buf) => buf.toString("base64");

test("編集保存の検証: 新しい画像・上書き・編集の控え", () => {
  const v = imageEdit.validateEdit({
    mode: "new",
    contentType: "image/jpeg",
    dataBase64: b64(jpeg),
    edit: { rotate: 90, brightness: 120, contrast: 110, crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.5 }, width: 1200, height: 900 },
  });
  assert.equal(v.ok, true);
  assert.equal(v.value.mode, "new");
  assert.equal(v.value.name, null); // 名前なしは元画像から自動
  assert.equal(v.value.ext, "jpg");
  assert.deepEqual(v.value.edit, {
    rotate: 90, brightness: 120, contrast: 110,
    crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.5 }, width: 1200, height: 900,
  });

  // mode 省略は新しい画像として保存
  const def = imageEdit.validateEdit({ contentType: "image/png", dataBase64: b64(png) });
  assert.equal(def.ok, true);
  assert.equal(def.value.mode, "new");
  assert.equal(def.value.edit, null);

  const ow = imageEdit.validateEdit({ mode: "overwrite", name: "店内.jpg", contentType: "image/jpeg", dataBase64: b64(jpeg) });
  assert.equal(ow.ok, true);
  assert.equal(ow.value.mode, "overwrite");
  assert.equal(ow.value.name, "店内.jpg");
});

test("編集保存の検証: 不正なものは弾く・控えは範囲に収める", () => {
  assert.equal(imageEdit.validateEdit({ mode: "delete", contentType: "image/jpeg", dataBase64: b64(jpeg) }).ok, false);
  assert.equal(imageEdit.validateEdit({ mode: "new", contentType: "image/jpeg" }).ok, false); // データなし
  // 中身と contentType が合っていない
  assert.equal(imageEdit.validateEdit({ mode: "new", contentType: "image/png", dataBase64: b64(jpeg) }).ok, false);

  const meta = imageEdit.cleanEditMeta({
    rotate: 45, // 90度刻み以外は落とす
    brightness: 999, // 上限300に収める
    crop: { x: 0.8, y: 0, width: 0.5, height: 1 }, // 画像の外に出る分は収める
    note: "  明るくした  ",
    unknown: "x",
  });
  assert.deepEqual(meta, {
    brightness: 300,
    crop: { x: 0.8, y: 0, width: 0.19999999999999996, height: 1 },
    note: "明るくした",
  });
  assert.equal(imageEdit.cleanEditMeta(null), null);
  assert.equal(imageEdit.cleanEditMeta({}), null);
});

test("編集後の名前と寸法計算", () => {
  assert.equal(imageEdit.editedName("店内.jpg"), "店内（編集）.jpg");
  assert.equal(imageEdit.editedName("写真"), "写真（編集）");

  assert.deepEqual(imageEdit.rotatedSize(1600, 900, 0), { width: 1600, height: 900 });
  assert.deepEqual(imageEdit.rotatedSize(1600, 900, 90), { width: 900, height: 1600 });
  assert.deepEqual(imageEdit.rotatedSize(1600, 900, 270), { width: 900, height: 1600 });
  assert.deepEqual(imageEdit.rotatedSize(1600, 900, 180), { width: 1600, height: 900 });

  assert.deepEqual(
    imageEdit.cropRectPixels(1000, 800, { x: 0.1, y: 0.25, width: 0.5, height: 0.5 }),
    { x: 100, y: 200, width: 500, height: 400 });
  assert.deepEqual(imageEdit.cropRectPixels(1000, 800, null), { x: 0, y: 0, width: 1000, height: 800 });
  // 画像の外には出ない
  assert.deepEqual(
    imageEdit.cropRectPixels(100, 100, { x: 0.9, y: 0.9, width: 0.5, height: 0.5 }),
    { x: 90, y: 90, width: 10, height: 10 });

  assert.deepEqual(imageEdit.outputSize(1600, 900, { width: 800 }), { width: 800, height: 450 });
  assert.deepEqual(imageEdit.outputSize(1600, 900, { height: 450 }), { width: 800, height: 450 });
  assert.deepEqual(imageEdit.outputSize(1600, 900, { width: 800, height: 800 }), { width: 800, height: 800 });
  assert.deepEqual(imageEdit.outputSize(1600, 900, null), { width: 1600, height: 900 });
});

test("画面・説明書・窓口に画像編集がある", () => {
  const root = path.join(__dirname, "..", "..");
  const index = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");
  assert.ok(index.includes('id="imageEditOverlay"')); // 編集モーダル
  assert.ok(index.includes("data-image-edit")); // 各画像の編集ボタン
  assert.ok(index.includes("✏️ 編集"));
  assert.ok(index.includes("openImageEditor"));
  assert.ok(index.includes("切り抜きの形")); // 切り抜き
  assert.ok(index.includes("imageEditRotateRightBtn")); // 回転
  assert.ok(index.includes("imageEditBrightness")); // 明るさ
  assert.ok(index.includes("imageEditContrast")); // コントラスト
  assert.ok(index.includes("imageEditWidth")); // サイズ変更
  assert.ok(index.includes("新しい画像として保存"));
  assert.ok(index.includes("上書き保存"));
  assert.ok(index.includes("images/${img.id}/data")); // 元画像の取り出し
  assert.ok(index.includes("images/${s.img.id}/edit")); // 編集済みの保存

  const manual = fs.readFileSync(path.join(root, "public", "ai-manual.html"), "utf8");
  assert.ok(manual.includes("GET    /sites/{siteId}/images/{imageId}/data"));
  assert.ok(manual.includes("POST   /sites/{siteId}/images/{imageId}/edit"));
  assert.ok(manual.includes("画像編集:"));
  assert.ok(manual.includes("明るくして")); // 頼み方の例

  const api = fs.readFileSync(path.join(root, "functions", "index.js"), "utf8");
  assert.ok(api.includes("handleImageEdit"));
  assert.ok(api.includes('seg0[7] === "edit"')); // コンソール用
  assert.ok(api.includes('r[4] === "edit"')); // AI窓口用

  const store = fs.readFileSync(path.join(root, "functions", "lib", "image-store.js"), "utf8");
  assert.ok(store.includes("saveEditedImage"));
  assert.ok(store.includes("getImageData"));
});
