// 2026-12-25 ユーザー指示「画面の再読みつけよう」
// 小さいプレビュー・大きいプレビューの両方に再読み込みボタンを付け、
// 最新のページ内容を取り直して頭から表示し直す。AI指示 reload-preview も同じ入口。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const functionsIndex = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const aiManual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("再読み込みボタンが小さい・大きい両方のプレビューにある", () => {
  assert.ok(index.includes('id="reloadPreviewBtn"'));
  assert.ok(index.includes('id="reloadLargePreviewBtn"'));
  assert.equal(index.split("↻ 再読み込み").length - 1, 2);
  // 両ボタンとも同じ reloadPreview に配線
  assert.ok(index.includes('$("reloadPreviewBtn").onclick = reloadPreview;'));
  assert.ok(index.includes('$("reloadLargePreviewBtn").onclick = reloadPreview;'));
});

test("再読み込みは最新内容を取り直し、同じ内容でも読み込み直る", () => {
  // Firestoreから表示中ページを取り直す（自動反映が間に合っていない時用）
  assert.ok(index.includes('getDoc(doc(db, "sites", currentSite.id, "pages", currentPreviewPageId))'));
  // 内容が同じでもsrcdocが変わる控え付きで、確実に再読み込みになる
  assert.ok(index.includes("opts.reloadNonce"));
  assert.ok(index.includes("dx-reload:"));
  // 小さい方は常に、大きい方は開いている時だけ読み込み直す
  assert.ok(index.includes('loadFrame($("previewFrame"), page, { reloadNonce });'));
  assert.ok(index.includes('if(largePreviewOpen) loadFrame($("largePreviewFrame"), page, { reloadNonce });'));
  // 連打防止と、取り直し失敗時は手元の内容で読み込み直す
  assert.ok(index.includes("if(previewReloading || !currentSite || !currentPreviewPageId) return;"));
  assert.ok(index.includes('console.error("preview reload fetch failed", e);'));
});

test("AI指示 reload-preview が通り、ai-manualにも書いてある", () => {
  assert.ok(functionsIndex.includes('"reload-preview": {},'));
  assert.ok(index.includes('if(d.action === "reload-preview"){ await reloadPreview(); return; }'));
  assert.ok(aiManual.includes("reload-preview"));
  assert.ok(aiManual.includes("↻ 再読み込み"));
});
