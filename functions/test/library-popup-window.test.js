// 書庫ポップアップの窓化（移動・リサイズ）の静的テスト。
// Base書庫／部品カタログ／MY書庫は同じポップアップを使うので、
// 窓の動きは3つ全部に効く。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

test("端・角の8方向にリサイズつまみがある", () => {
  for (const dir of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
    assert.ok(index.includes(`class="library-resize" data-resize="${dir}"`), dir);
    assert.ok(index.includes(`.library-resize[data-resize="${dir}"]`), dir);
  }
  assert.ok(index.includes("cursor:ns-resize"));
  assert.ok(index.includes("cursor:ew-resize"));
  assert.ok(index.includes("cursor:nwse-resize"));
  assert.ok(index.includes("cursor:nesw-resize"));
});

test("ヘッダードラッグで移動、ボタン上では移動しない", () => {
  assert.ok(index.includes('id="libraryHead"'));
  assert.ok(index.includes('$("libraryHead").addEventListener("pointerdown"'));
  assert.ok(index.includes('startLibraryWindowDrag(e, "move")'));
  assert.ok(index.includes('if(mode === "move" && e.target.closest("button")) return;'));
  assert.ok(index.includes("ヘッダーをドラッグで移動・端をつまんで大きさ変更"));
  // ダブルクリックで元の大きさに戻る
  assert.ok(index.includes('$("libraryHead").addEventListener("dblclick"'));
});

test("最小・最大サイズとステージ内への収まり", () => {
  assert.ok(index.includes("const LIBRARY_MIN_W = 320, LIBRARY_MIN_H = 240;"));
  assert.ok(index.includes("function clampLibraryWindow(g)"));
  // 上端はステージ上端（道具バーの下）で止める。プレビュー上端まで動かせると
  // 窓ヘッダー（閉じる・ドラッグ）が道具バーと画面ヘッダーの裏に隠れ、
  // 位置が保存されて閉じることも移動も出来なくなる（実機で発生）。
  assert.ok(index.includes("function libraryWindowBounds()"));
  assert.ok(index.includes("minTop: margin,"));
  assert.ok(!index.includes("minTop: pr.top - sr.top"));
  assert.ok(index.includes("Math.min(Math.max(g.width, Math.min(LIBRARY_MIN_W, maxWidth)), maxWidth)"));
  assert.ok(index.includes("Math.min(Math.max(g.height, Math.min(LIBRARY_MIN_H, maxHeight)), maxHeight)"));
  // 四辺ともステージ内に収める
  assert.ok(index.includes("left: Math.min(Math.max(g.left, margin), Math.max(sw - margin - width, margin))"));
  assert.ok(index.includes("top: Math.min(Math.max(g.top, minTop), Math.max(sh - margin - height, minTop))"));
  // 隠れた位置が保存されていた場合も、収めた位置で上書きする
  assert.ok(index.includes("saveLibraryWindow(); // 隠れた位置が保存されていた場合も、収めた位置で上書きする"));
  assert.ok(index.includes(".library-popup{ position:absolute; inset:14px 14px 66px; z-index:35;"));
  // 左・上リサイズで反対側の端が動かない（上はステージ上端まで）
  assert.ok(index.includes("if(g.left < margin){ g.width += g.left - margin; g.left = margin; }"));
  assert.ok(index.includes("if(g.top < minTop){ g.height += g.top - minTop; g.top = minTop; }"));
});

test("ヘッダーはアコーディオンで、デフォルトは閉じた細いバー", () => {
  assert.ok(index.includes('id="libraryHeadToggle"'));
  assert.ok(index.includes('aria-expanded="false"'));
  assert.ok(index.includes(".library-head-detail{ display:none;"));
  assert.ok(index.includes(".library-head.open .library-head-detail{ display:flex; }"));
  assert.ok(index.includes("function setLibraryHeadOpen(open)"));
  // 開くたび閉じた状態に戻る
  assert.ok(index.includes("setLibraryHeadOpen(false);"));
  // 細いバー: 小さい余白・1行
  assert.ok(index.includes("padding:5px 10px; background:var(--navy)"));
  assert.ok(index.includes(".library-head-row{ display:flex;"));
});

test("大きさと位置はセッションで覚え、開くときに復元する", () => {
  assert.ok(index.includes('const LIBRARY_WINDOW_KEY = "dx-taro-library-window";'));
  assert.ok(index.includes("sessionStorage.getItem(LIBRARY_WINDOW_KEY)"));
  assert.ok(index.includes("sessionStorage.setItem(LIBRARY_WINDOW_KEY"));
  assert.ok(index.includes("function applyLibraryWindow()"));
  // openLibraryで表示直後に適用（Base/部品/MY書庫共通）
  const open = index.slice(index.indexOf("async function openLibrary(kind)"));
  assert.ok(open.indexOf("applyLibraryWindow();") < open.indexOf("renderLibraryBaseList"));
});

test("BaseタブはpostMessageで切り替え、参照文言は表示ページに一致する", () => {
  assert.ok(index.includes("function loadPublicBaseFrame(frame, url)"));
  assert.ok(index.includes('type: "dx-taro-embedded-navigate"'));
  // タブ押下で pageIndex と参照ページ名を同じページに同期してから表示する
  const tab = index.slice(index.indexOf("[data-library-page]"));
  assert.ok(tab.indexOf("syncReferencePage();") < tab.indexOf("loadLibraryDetailPage();"));
  assert.ok(index.includes("reference.pageTitle = pg ? (pg.title || \"\") : null;"));
});

test("スマホはほぼ全面表示で、移動・リサイズはしない", () => {
  assert.ok(index.includes("@media (max-width:640px)"));
  assert.ok(index.includes(".library-popup{ inset:6px 6px 62px;"));
  assert.ok(index.includes(".library-resize{ display:none; }"));
  assert.ok(index.includes("function libraryWindowMobile()"));
  assert.ok(index.includes("if(libraryWindowMobile()) return;"));
});

test("ドラッグ中はiframeにポインタを奪われない", () => {
  assert.ok(index.includes('$("libraryFrame").style.pointerEvents = "none";'));
  assert.ok(index.includes("window.addEventListener(\"pointerup\", endLibraryWindowDrag)"));
  assert.ok(index.includes("window.addEventListener(\"pointercancel\", endLibraryWindowDrag)"));
});

test("下部の参照バーと解除ボタンは無く、戻るのは上部ボタンだけ", () => {
  assert.ok(!index.includes('id="libraryNote"'));
  assert.ok(!index.includes("library-note"));
  assert.ok(!index.includes("clearReferenceBtn"));
  assert.ok(!index.includes("参照を解除"));
  assert.ok(!index.includes("updateLibraryNote"));
  // 戻る導線は上部ヘッダーのボタン
  assert.ok(index.includes('id="closeLibraryBtn">編集プレビューに戻る</button>'));
  assert.ok(index.includes('$("closeLibraryBtn").onclick = closeLibraryPopup;'));
  // AI用の内部参照状態は残る
  assert.ok(index.includes("let reference = null;"));
  assert.ok(index.includes("reference = ref;"));
});
