// 書庫ポップアップ詳細バー（名前・ページタブ・通常/スクラブ）の自動開閉。
// 中を下へスクロールすると上へ仕舞われ、一番上／上スクロールで戻る。
// ポップアップのヘッダー（編集プレビューに戻る）は仕舞わない。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

test("詳細バーは高さ分だけ上へ滑って仕舞われ、中身が広がる", () => {
  assert.ok(/\.library-detail-bar\{[^}]*transition:margin-top \.28s ease, opacity \.2s ease;/.test(index));
  assert.ok(/\.library-detail-bar\.bar-hidden\{ opacity:0; pointer-events:none; \}/.test(index));
  // ヘッダーは詳細バーより上に重なり、戻るボタンは常に見える
  assert.ok(/\.library-head\{ flex:none; position:relative; z-index:2;/.test(index));
  assert.ok(!/\.library-head\.bar-hidden/.test(index));
  const fn = index.slice(index.indexOf("function setLibraryDetailBarHidden"),
    index.indexOf("function showLibraryDetailBar"));
  assert.ok(fn.includes("bar.style.marginTop = `-${bar.offsetHeight}px`;"));
  assert.ok(fn.includes('bar.classList.add("bar-hidden");'));
  assert.ok(fn.includes('bar.style.marginTop = "";'));
  assert.ok(fn.includes('bar.classList.remove("bar-hidden");'));
});

test("判定は一番上で表示・下スクロールで非表示・上スクロールで表示", () => {
  const fn = index.slice(index.indexOf("function libraryBarAutoHideOnScroll"),
    index.indexOf("let lastFolderKeys"));
  assert.ok(fn.includes("if(y <= 8)"));
  assert.ok(fn.includes("setLibraryDetailBarHidden(false); return;"));
  assert.ok(fn.includes("if(Math.abs(delta) < 12) return;"));
  assert.ok(fn.includes("if(delta > 0 && y > 120) setLibraryDetailBarHidden(true);"));
  assert.ok(fn.includes("else if(delta < 0) setLibraryDetailBarHidden(false);"));
});

test("書庫ポップアップ内iframeのスクロール通知で判定する", () => {
  assert.ok(index.includes("if(fromLibrary && libraryDetail) libraryBarAutoHideOnScroll(e.data.y);"));
  // srcdoc（MY書庫等）はガードが、公開Base/部品は連携スクリプトが通知する
  assert.ok(index.includes('type: "dx-taro-preview-scroll"'));
});

test("開いたとき・ページ切り替え時・閉じたとき・フォーカス時は必ず出す", () => {
  const open = index.slice(index.indexOf("async function openLibrary(kind)"),
    index.indexOf("function closeLibraryPopup()"));
  assert.ok(open.includes("showLibraryDetailBar();"));
  const close = index.slice(index.indexOf("function closeLibraryPopup()"),
    index.indexOf('$("closeLibraryBtn").onclick'));
  assert.ok(close.includes("showLibraryDetailBar();"));
  const show = index.slice(index.indexOf("function showLibraryDetail(detail, ref)"),
    index.indexOf("function renderLibraryDetailBar()"));
  assert.ok(show.includes("showLibraryDetailBar();"));
  // ページタブ／通常・スクラブ切り替えの直後も出す（2か所）
  const bar = index.slice(index.indexOf("function renderLibraryDetailBar()"),
    index.indexOf("function syncReferencePage()"));
  assert.equal(bar.split("showLibraryDetailBar();").length - 1, 2);
  assert.ok(index.includes('$("libraryDetailBar").addEventListener("focusin", () => setLibraryDetailBarHidden(false));'));
});
