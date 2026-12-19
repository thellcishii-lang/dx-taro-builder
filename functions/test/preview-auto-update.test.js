// プレビュー自動更新の静的テスト。
// AIがページを変えたら、更新しなくても小さい／大きいプレビューへ出ること。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

test("サイトを開いている間だけpagesを購読する", () => {
  assert.ok(index.includes("onSnapshot, query"));
  assert.ok(index.includes('query(collection(db, "sites", siteId, "pages"), orderBy("createdAt", "asc"))'));
  // 開いたら購読開始、戻る／ログアウト／削除で解除
  assert.ok(index.includes("stopPagesListener();\n  await loadPages();\n  startPagesListener();"));
  assert.ok(index.includes('$("backBtn").onclick = async () => { stopPagesListener();'));
  assert.ok(index.includes("else { stopPreviewCommandListener(); stopPagesListener(); if(largePreviewOpen) closeLargePreview();"));
  assert.ok(index.includes("stopPagesListener();\n    await deleteSiteTree"));
});

test("再読み込みループを避ける（同内容・自分の保存は無視、まとめて反映）", () => {
  assert.ok(index.includes("if(pagesSignature(sortPages(newPages)) === pagesSignature(currentPages)) return;"));
  assert.ok(index.includes("changes.every(c => c.doc.metadata.hasPendingWrites)"));
  assert.ok(index.includes("pagesApplyTimer = setTimeout("));
});

test("表示中ページのHTMLが変わったときだけ両プレビューを読み込み直す", () => {
  assert.ok(index.includes('if(prev && (prev.html || "") !== (cur.html || "")){'));
  assert.ok(index.includes('loadFrame($("previewFrame"), cur, { preserveScroll: true });'));
  assert.ok(index.includes('if(largePreviewOpen) loadFrame($("largePreviewFrame"), cur, { preserveScroll: true });'));
  // 自動更新では試しの色・場所指定を消さない（setPreviewのchanged処理を通らない）
  const apply = index.slice(index.indexOf("function applyRemotePages"), index.indexOf("function startPagesListener"));
  assert.ok(!apply.includes("trialColors = {}"));
  assert.ok(!apply.includes("clearSelectionState()"));
});

test("スクロール位置と選択枠を戻し、試しの色を付け直す", () => {
  assert.ok(index.includes('"dx-taro-preview-scroll"'));
  assert.ok(index.includes('"dx-taro-preview-restore-scroll"'));
  assert.ok(index.includes('"dx-taro-preview-restore-selection"'));
  assert.ok(index.includes("sendAppearance(); // 試しの色・テーマ色は自動更新後も付け直す"));
});

test("更新しました表示が小さい／大きい両プレビューにある", () => {
  assert.ok(index.includes('id="previewUpdated"'));
  assert.ok(index.includes('id="largePreviewUpdated"'));
  assert.ok(index.includes("function showPreviewUpdated()"));
});
