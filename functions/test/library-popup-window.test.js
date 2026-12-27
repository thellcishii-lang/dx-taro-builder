// 書庫ポップアップの窓化（移動・リサイズ）の静的テスト。
// Base書庫／部品カタログ／MY書庫は同じポップアップを使うので、
// 窓の動きは3つ全部に効く。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

// 純粋関数だけ切り出して実際に動かす（boundsは固定値に差し替える）
// 画面1000x700、書き込み欄の上端632 → 下端上限624
function extractFn(name){
  const start = index.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0;
  for(let i = index.indexOf("{", start); i < index.length; i++){
    if(index[i] === "{") depth++;
    else if(index[i] === "}" && --depth === 0) return index.slice(start, i + 1);
  }
  throw new Error(name);
}
const LIBRARY_MIN_W = 320, LIBRARY_MIN_H = 240;
const clampLibraryWindow = new Function("libraryWindowBounds", "LIBRARY_MIN_W", "LIBRARY_MIN_H",
  `return (${extractFn("clampLibraryWindow")});`)(
  () => ({ viewW: 1000, viewH: 700, headH: 36, bottomLimit: 624, maxWidth: 984, maxHeight: 624 }),
  LIBRARY_MIN_W, LIBRARY_MIN_H);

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
  // ダブルクリックで元の大きさに戻る（ヘッダー／書庫ボタン共通）
  assert.ok(index.includes('$("libraryHead").addEventListener("dblclick"'));
  assert.ok(index.includes("function resetLibraryWindow()"));
  assert.ok(index.includes('b.addEventListener("dblclick", () => resetLibraryWindow());'));
});

test("ヘッダーの上まで動かせて、裏に潜らない。下は書き込み欄の上で止まる", () => {
  assert.ok(index.includes("const LIBRARY_MIN_W = 320, LIBRARY_MIN_H = 240;"));
  // 上は画面上端（ヘッダーの上）まで上げられる
  assert.equal(clampLibraryWindow({ left: 100, top: 0, width: 600, height: 400 }, "move").top, 0);
  assert.equal(clampLibraryWindow({ left: 100, top: -500, width: 600, height: 400 }, "move").top, 0);
  // 下へ動かしても下端が書き込み欄の上（624）で止まり、高さは保つ
  const moved = clampLibraryWindow({ left: 100, top: 5000, width: 600, height: 400 }, "move");
  assert.equal(moved.top, 224);
  assert.equal(moved.top + moved.height, 624);
  // 下辺リサイズは上端固定で、下端が書き込み欄の上で止まる
  const resized = clampLibraryWindow({ left: 100, top: 100, width: 600, height: 5000 }, "s");
  assert.equal(resized.top, 100);
  assert.equal(resized.top + resized.height, 624);
  // 横もブラウザの外へ出ない（窓全体が画面内、カラーパレットと同じ）
  assert.equal(clampLibraryWindow({ left: -5000, top: 10, width: 600, height: 400 }, "move").left, 0);
  assert.equal(clampLibraryWindow({ left: 5000, top: 10, width: 600, height: 400 }, "move").left, 400);
  // 最小・最大サイズ
  const small = clampLibraryWindow({ left: 100, top: 100, width: 10, height: 10 }, "move");
  assert.equal(small.width, 320);
  assert.equal(small.height, 240);
  const big = clampLibraryWindow({ left: 100, top: 100, width: 5000, height: 5000 }, "move");
  assert.equal(big.width, 984);
  assert.equal(big.height, 624);
  assert.equal(big.top, 0);
  // ヘッダー（z-index:50）より上のレイヤーで、body直下にfixed。
  // プレビュー（z-index:40）の中にあるとヘッダーの裏に入る。カラー（60）はその上
  assert.ok(index.includes(".library-popup{ position:fixed;"));
  assert.ok(index.includes("z-index:55; background:#fff; border:1px solid var(--line); border-radius:16px;"));
  const sectionEnd = index.indexOf("</section>", index.indexOf('id="largePreview"'));
  assert.ok(index.indexOf('id="libraryPopup"') > sectionEnd, "libraryPopupはlargePreviewの外");
  // 下端の上限はAIへの書き込み欄の上端から取る
  assert.ok(index.includes("function libraryWindowBounds()"));
  assert.ok(index.includes("document.querySelector('[data-preview-msg-bar=\"large\"]')"));
  assert.ok(index.includes("const bottomLimit = barTop > 0 ? barTop - 8 : window.innerHeight;"));
  // 初期位置はステージ内側、座標は画面基準
  assert.ok(index.includes("function defaultLibraryWindowGeom()"));
  assert.ok(index.includes("left: sr.left + margin, top: sr.top + margin,"));
  // 左・上リサイズで反対側の端が動かない（上は画面上端まで）
  assert.ok(index.includes("if(g.left < 0){ g.width += g.left; g.left = 0; }"));
  assert.ok(index.includes("if(g.top < 0){ g.height += g.top; g.top = 0; }"));
  assert.ok(index.includes("libraryWindowGeom = clampLibraryWindow(g, mode);"));
  // ステージ内に止める旧形は残っていない
  assert.ok(!index.includes("minTop"));
  assert.ok(!index.includes("inset:14px 14px 66px"));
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
  assert.ok(index.includes('const LIBRARY_WINDOW_KEY = "dx-taro-library-window-v2";'));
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

test("スマホはほぼ全面表示で、移動だけ出来る（リサイズはしない）", () => {
  assert.ok(index.includes("@media (max-width:640px)"));
  assert.ok(index.includes(".library-resize{ display:none; }"));
  assert.ok(index.includes("function libraryWindowMobile()"));
  // 移動はスマホでも出来る（ヘッダーの上まで上げられる）。止めるのはリサイズだけ
  assert.ok(index.includes('if(libraryWindowMobile() && mode !== "move") return;'));
  assert.ok(!index.includes("inset:6px 6px 62px"));
  assert.ok(!index.includes(".library-head{ cursor:default; }"));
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
