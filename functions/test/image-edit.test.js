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
  assert.ok(index.includes("✏️ 画像を編集"));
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

test("色調（hue）とAI指定範囲（selection）の控え", () => {
  const meta = imageEdit.cleanEditMeta({
    hue: 40,
    selection: { x: 0.2, y: 0.3, width: 0.4, height: 0.25 },
  });
  assert.deepEqual(meta, { hue: 40, selection: { x: 0.2, y: 0.3, width: 0.4, height: 0.25 } });
  // 色調は -180〜180 に収める
  assert.equal(imageEdit.cleanEditMeta({ hue: 999 }).hue, 180);
  assert.equal(imageEdit.cleanEditMeta({ hue: -999 }).hue, -180);
  assert.equal(imageEdit.cleanEditMeta({ hue: 0 }).hue, 0);
});

test("上書きの枝番: A-5 → A-5-1 → A-5-2、新しい画像は新しい番号", () => {
  const numbering = require("../lib/numbering");
  const folders = [{ id: "f1", name: "A", code: "A", scope: "site", createdAt: "2026-01-01" }];
  const items = [];
  for (let i = 1; i <= 5; i++) {
    items.push({ id: `i${i}`, scope: "site", folderId: "f1", createdAt: `2026-01-0${i}` });
  }
  items[4].editBranch = 1; // A-5 を1回上書きした
  let labeled = numbering.assignLabels(items, folders).items;
  assert.equal(labeled.find((i) => i.id === "i5").label, "A-5-1");
  assert.equal(labeled.find((i) => i.id === "i4").label, "A-4");

  items[4].editBranch = 2; // もう一度上書き
  labeled = numbering.assignLabels(items, folders).items;
  assert.equal(labeled.find((i) => i.id === "i5").label, "A-5-2");

  // 新しい画像として保存したものは末尾の新しい番号（枝番なし）
  items.push({ id: "i6", scope: "site", folderId: "f1", createdAt: "2026-01-06" });
  labeled = numbering.assignLabels(items, folders).items;
  assert.equal(labeled.find((i) => i.id === "i6").label, "A-6");

  // 未分類も枝番になる（5 → 5-1）
  const plain = numbering.assignLabels(
    [{ id: "p1", scope: "site", folderId: null, createdAt: "2026-01-01", editBranch: 1 }], []).items;
  assert.equal(plain[0].label, "1-1");
});

test("画面・説明書・窓口に色調・AI指定・枝番がある", () => {
  const root = path.join(__dirname, "..", "..");
  const index = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");
  assert.ok(index.includes("imageEditHue")); // 色調スライダー
  assert.ok(index.includes("色調（回す）"));
  assert.ok(index.includes("hue-rotate(${o.hue}deg)")); // 色調フィルタ（全体・レイヤー共通） // 見ながら変わる
  assert.ok(index.includes('data-image-edit-mode="ai"')); // AIに「ここ」を指定
  assert.ok(index.includes("shareImageEditSelection")); // preview-state へ共有
  assert.ok(index.includes("imageEdit: imageEditSelectionShare"));
  assert.ok(index.includes("nextBranchLabel")); // 上書きの枝番表示

  const manual = fs.readFileSync(path.join(root, "public", "ai-manual.html"), "utf8");
  assert.ok(manual.includes("ここを明るくして"));
  assert.ok(manual.includes("A-5 → A-5-1"));
  assert.ok(manual.includes("imageEdit"));

  const api = fs.readFileSync(path.join(root, "functions", "index.js"), "utf8");
  assert.ok(api.includes("imageEdit: d.imageEdit ?? null")); // preview-state で読める

  const store = fs.readFileSync(path.join(root, "functions", "lib", "image-store.js"), "utf8");
  assert.ok(store.includes("editBranch")); // 上書きで枝番を進める
});

test("レイヤー合成の控え（layers）", () => {
  const meta = imageEdit.cleanEditMeta({
    brightness: 110, opacity: 80, // 全体の色味・透明度
    layers: [
      { imageId: "abc", label: "A-2", name: "切り抜き.png", scope: "site",
        x: 0.25, y: 0.1, width: 0.5, rotate: 15,
        brightness: 120, contrast: 100, saturation: 90, hue: -20, opacity: 60 },
      { label: "B-1", x: -0.2, y: 0, width: 99, rotate: 999, brightness: 999, opacity: 999 },
      { x: 0, y: 0, width: 0.5 }, // 画像の特定が無いものは落とす
      "junk",
    ],
  });
  assert.deepEqual(meta, {
    brightness: 110, opacity: 80,
    layers: [
      { imageId: "abc", label: "A-2", name: "切り抜き.png", scope: "site",
        x: 0.25, y: 0.1, width: 0.5, brightness: 120, contrast: 100, saturation: 90, hue: -20, opacity: 60, rotate: 15 },
      { label: "B-1", x: -0.2, y: 0, width: 4, brightness: 300, opacity: 100, rotate: 360 },
    ],
  });
  assert.equal(imageEdit.cleanEditMeta({ layers: [] }), null);
  assert.deepEqual(imageEdit.cleanEditMeta({ opacity: -5 }), { opacity: 0 });
});

test("画面・説明書にレイヤー合成がある", () => {
  const root = path.join(__dirname, "..", "..");
  const index = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");
  assert.ok(index.includes("画像を載せる（レイヤー）"));
  assert.ok(index.includes('id="imageEditLayerSelect"'));
  assert.ok(index.includes('id="imageEditLayerAddBtn"'));
  assert.ok(index.includes('data-image-edit-mode="layer"')); // レイヤーを動かす
  assert.ok(index.includes('data-color-target="layer"')); // 選んだレイヤーだけ色味
  assert.ok(index.includes('id="imageEditLayerSize"')); // 大きさスライダー
  assert.ok(index.includes('id="imageEditLayerAngle"')); // 角度スライダー
  assert.ok(index.includes("imageEditCompositeCanvas")); // 合成
  assert.ok(index.includes("imageEditLayerCorners")); // 回転ハンドル・角
  assert.ok(index.includes('"rotate"')); // 回転ドラッグ
  assert.ok(index.includes('"resize"')); // 拡大縮小ドラッグ
  assert.ok(index.includes("layers: s.layers.map")); // 保存の控え
  assert.ok(index.includes('id="imageEditOpacity"')); // 透明度スライダー
  assert.ok(index.includes("globalAlpha")); // 透明度の描画
  assert.ok(index.includes('id="imageEditHandleTip"')); // ハンドルの説明表示
  assert.ok(index.includes("ドラッグで回るよ")); // 回転ハンドルのツールチップ
  assert.ok(index.includes("ドラッグで大きさが変わるよ")); // 角ハンドルのツールチップ

  const manual = fs.readFileSync(path.join(root, "public", "ai-manual.html"), "utf8");
  assert.ok(manual.includes("レイヤー合成:"));
  assert.ok(manual.includes("edit.layers"));
  assert.ok(manual.includes("opacity（透明度"));
});
