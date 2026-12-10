// コンソール内・部品カタログ（編集／大きいプレビューから開く）の静的テスト。
// 実Firestore・実動画には触らない。public/index.html と ai-manual.html の
// 必要な配線が入っていることを確認する。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("編集プレビューと大きいプレビューの下に書庫ボタンがあり、部品はポップアップで開く", () => {
  assert.equal(index.split('data-open-library="parts"').length - 1, 2);
  for (const id of ["libraryPopup", "libraryList", "libraryPartStage", "closeLibraryBtn"]) {
    assert.ok(index.includes(`id="${id}"`), id);
  }
});

test("部品はP-01〜P-15の15件で、動画URLは公開カタログのassets", () => {
  const ids = [...index.matchAll(/\["(P-\d\d)"/g)].map(m => m[1]);
  assert.deepEqual(ids, Array.from({ length: 15 }, (_, i) => `P-${String(i + 1).padStart(2, "0")}`));
  assert.ok(index.includes("https://dx-taro.com/parts/assets/"));
  assert.ok(index.includes("開いて場所を指す"));
  assert.ok(index.includes('class="cp-video"')); // 一覧で動画プレビューが見える
  assert.ok(index.includes("このやつ付けて"));
});

test("選んだ部品はpreview-stateのselectedPartに入る", () => {
  assert.ok(index.includes("let selectedPart = null"));
  assert.ok(index.includes("selectedPart,"));
  assert.ok(index.includes("reference: reference ? {"));
  assert.ok(index.includes("schedulePreviewStateWrite()"));
});

test("AIマニュアルにselectedPartと「このやつ付けて」の作法がある", () => {
  assert.ok(manual.includes("<code>selectedPart</code>"));
  assert.ok(manual.includes("このやつ付けて"));
  assert.ok(manual.includes("preview-state"));
});
