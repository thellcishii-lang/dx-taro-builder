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
  // 最大はステージ全面（上下いっぱいまで伸ばせる）
  assert.ok(index.includes("Math.min(Math.max(g.width, Math.min(LIBRARY_MIN_W, sw)), sw)"));
  assert.ok(index.includes("Math.min(Math.max(g.height, Math.min(LIBRARY_MIN_H, sh)), sh)"));
  // 左・上リサイズで反対側の端が動かない
  assert.ok(index.includes("if(g.left < 0){ g.width += g.left; g.left = 0; }"));
  assert.ok(index.includes("if(g.top < 0){ g.height += g.top; g.top = 0; }"));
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
