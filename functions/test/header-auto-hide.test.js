// 上部ヘッダーの自動開閉の静的テスト。
// 下へスクロールすると上へ仕舞われ、一番上／上スクロールで戻る。
// プレビューの道具バー（.large-bar）は仕舞わない。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

test("ヘッダーはtransformで上へ仕舞われ、プレビューが上端まで広がる", () => {
  assert.ok(index.includes("--header-offset:56px;"));
  assert.ok(/body\.header-hidden\{ --header-offset:0px; \}/.test(index));
  assert.ok(/header\{[^}]*transition:transform \.28s ease;/.test(index));
  assert.ok(/body\.header-hidden header\{ transform:translateY\(-100%\); \}/.test(index));
  // 大きいプレビューはヘッダーが仕舞われた分だけ上へ広がる
  assert.ok(/\.large-preview\{[^}]*top:var\(--header-offset\);[^}]*transition:top \.28s ease;/.test(index));
  // Base詳細バーもヘッダーの下に取り残されない
  assert.ok(/#baseView \.bl-detail-bar\{ position:sticky; top:var\(--header-offset\);/.test(index));
  // 道具バー自体は仕舞う対象ではない
  assert.ok(!/body\.header-hidden \.large-bar/.test(index));
  assert.ok(!/body\.header-hidden \.large-tools/.test(index));
});

test("判定は一番上で表示・下スクロールで非表示・上スクロールで表示", () => {
  const fn = index.slice(index.indexOf("function headerAutoHideOnScroll"),
    index.indexOf('window.addEventListener("scroll"'));
  assert.ok(fn.includes("if(y <= 8)"));
  assert.ok(fn.includes("showHeader(); return;"));
  assert.ok(fn.includes("if(Math.abs(delta) < 12) return;"));
  assert.ok(fn.includes("if(delta > 0 && y > hideAfter) setHeaderHidden(true);"));
  assert.ok(fn.includes("else if(delta < 0) showHeader();"));
});

test("本体スクロールと大きいプレビュー内スクロールの両方で判定する", () => {
  // コンソール本体（大きいプレビュー中は本体が固定なので除く）
  assert.ok(index.includes('if(!largePreviewOpen) headerAutoHideOnScroll("window", window.scrollY, 80);'));
  // 大きいプレビュー内はiframeのスクロール通知（ガードのpostMessage）で判定。
  // スマホ・タブレット枠ではヘッダーを固定する（枠が伸び縮みしてガチャガチャしない）ためPCだけ。
  assert.ok(index.includes('if(fromLarge && largePreviewOpen && previewDevice === "pc") headerAutoHideOnScroll("large", e.data.y, 120);'));
  assert.ok(index.includes('type: "dx-taro-preview-scroll"'));
  // 小さいプレビュー内のスクロールでは仕舞わない（編集画面のヘッダーは残す）
  assert.ok(!index.includes('headerAutoHideOnScroll("small"'));
});

test("開いたとき・閉じたとき・フォーカス時は必ず出す", () => {
  const open = index.slice(index.indexOf("function openLargePreview()"),
    index.indexOf("function closeLargePreview()"));
  assert.ok(open.includes("showHeader();"));
  assert.ok(open.includes("headerAutoHideY.large = 0;"));
  const close = index.slice(index.indexOf("function closeLargePreview()"),
    index.indexOf('$("openLargePreviewBtn").onclick'));
  assert.ok(close.includes("showHeader();"));
  assert.ok(index.includes('document.querySelector("header")?.addEventListener("focusin", showHeader);'));
});
