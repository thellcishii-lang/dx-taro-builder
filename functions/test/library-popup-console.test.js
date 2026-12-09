// 書庫ポップアップ（Base書庫／部品カタログ／MY書庫）の静的テスト。
// 実Firestore・実動画には触らない。public/index.html・functions/index.js・
// ai-manual.html の必要な配線が入っていることを確認する。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
const api = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");

test("プレビュー下にBase書庫／部品カタログ／MY書庫ボタンが並ぶ（小・大両方）", () => {
  for (const kind of ["base", "parts", "my"]) {
    const hits = index.split(`data-open-library="${kind}"`).length - 1;
    assert.equal(hits, 2, kind);
  }
  for (const label of ["Base書庫", "部品カタログ", "MY書庫", "編集プレビューに戻る"]) {
    assert.ok(index.includes(label), label);
  }
  // 旧・上部ボタンと右ドロワーは無い
  for (const gone of ["openPartsBtn", "openBaseFromPreviewBtn", "openPartsLargeBtn", "openBaseLargeBtn", "partsOverlay"]) {
    assert.ok(!index.includes(gone), gone);
  }
});

test("ポップアップの中でBase・部品・MY書庫が開く", () => {
  for (const id of ["libraryPopup", "libraryList", "libraryDetail", "libraryFrame", "libraryPartStage", "closeLibraryBtn", "libraryBackBtn"]) {
    assert.ok(index.includes(`id="${id}"`), id);
  }
  assert.ok(index.includes("openLibraryBase"));
  assert.ok(index.includes("動画スクラブ版"));
  assert.ok(index.includes("openLibraryMy"));
  assert.ok(index.includes("archivedSites"));
  assert.ok(index.includes("archivedPages"));
});

test("道具はポップアップ中は参照側だけ、閉じると編集プレビューに戻る", () => {
  assert.ok(index.includes("enabled: pickMode && !popup"));
  assert.ok(index.includes("enabled: pickMode && popup && !!libraryDetail"));
  assert.ok(index.includes('classList.toggle("active", rangeMode && !popup)'));
  assert.ok(index.includes('classList.toggle("active", rangeMode && popup && !!libraryDetail)'));
  assert.ok(index.includes("if(libraryPopupOpen()) return; // ポップアップ中は編集プレビュー側の道具を止める"));
  assert.ok(index.includes("closeLibraryPopup"));
});

test("参照はpreview-stateのreferenceに残り、APIとマニュアルで読める", () => {
  assert.ok(index.includes("let reference = null"));
  assert.ok(index.includes('source: "base"'));
  assert.ok(index.includes('source: "part"'));
  assert.ok(index.includes('source: "myarchive"'));
  assert.ok(/reference: reference \? \{/.test(index));
  assert.ok(api.includes("reference: d.reference ?? null"));
  assert.ok(api.includes("reference: null, updatedAt: null"));
  assert.ok(manual.includes("<code>reference</code>"));
  assert.ok(manual.includes("ここのこの感じ"));
});
