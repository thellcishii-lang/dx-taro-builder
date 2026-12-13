const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("画像・PDF・動画一覧はドラッグ＆ドロップで読み込める（ボタンも残る）", () => {
  const root = path.join(__dirname, "..", "..");
  const index = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");

  // 6つの一覧すべてがドロップ先
  for (const id of ["siteImagesCard", "shopImagesDrop", "sitePdfsCard", "shopPdfsDrop", "siteVideosCard", "shopVideosDrop"]) {
    assert.ok(index.includes(`id="${id}"`), id);
    assert.ok(index.includes(`setupFileDropZone($("${id}")`), id);
  }
  // ドロップ中は枠が分かる表示
  assert.ok(index.includes(".file-drop-zone.drag-over"));
  assert.ok(index.includes("ここに画像をドロップして読み込む"));
  assert.ok(index.includes("ここにPDFをドロップして読み込む"));
  assert.ok(index.includes("ここに動画をドロップして読み込む"));
  assert.ok(index.includes("ドラッグ＆ドロップしても読み込めます"));
  // 種類で振り分け（画像一覧にPDF、PDF一覧に画像は入らない）
  assert.ok(index.includes("isImageDropFile"));
  assert.ok(index.includes("isPdfDropFile"));
  assert.ok(index.includes("isVideoDropFile"));
  assert.ok(index.includes("そのファイルはここでは読み込めません"));
  // ドロップは既存の読み込み処理を通る（フォルダを開いていればそこへ入る判定も共通）
  assert.ok(index.includes('onFiles: (files) => handleImageFiles(files, { purpose: "site", scope: "site"'));
  assert.ok(index.includes('onFiles: (files) => handleImageFiles(files, { purpose: "shop", scope: "shop"'));
  assert.ok(index.includes('onFiles: (files) => handlePdfFiles(files, { scope: "site"'));
  assert.ok(index.includes('onFiles: (files) => handlePdfFiles(files, { scope: "shop"'));
  assert.ok(index.includes('onFiles: (files) => handleVideoFiles(files, { scope: "site"'));
  assert.ok(index.includes('onFiles: (files) => handleVideoFiles(files, { scope: "shop"'));
  // ボタンからの読み込みもそのまま
  for (const id of ["siteImageFile", "shopImageFile", "sitePdfFile", "shopPdfFile", "siteVideoFile", "shopVideoFile"]) {
    assert.ok(index.includes(`id="${id}"`), id);
    assert.ok(index.includes(`$("${id}").onchange`), id);
  }
  // 一覧の外に落としてもブラウザがファイルを開かない
  assert.ok(index.includes('window.addEventListener("drop"'));
});
