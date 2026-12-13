// 端末プレビュー切り替え（PC／タブレット／スマホ）の静的テスト。
// 紹介にある端末プレビューを、小さいプレビューと大きいプレビュー両方で
// ボタンで切り替えられる。スマホ・タブレットは実寸枠・背景固定・枠内スクロール。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const functionsIndex = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("小さいプレビューと大きいプレビュー両方に端末切り替えボタンがある", () => {
  for (const kind of ["pc", "tablet", "phone"]) {
    const hits = index.split(`data-preview-device="${kind}"`).length - 1;
    assert.equal(hits, 2, kind);
  }
  assert.ok(index.includes('aria-label="端末プレビュー切り替え"'));
  assert.ok(index.includes(">PC</button>"));
  assert.ok(index.includes(">タブレット</button>"));
  assert.ok(index.includes(">スマホ</button>"));
  // 既定はPCが選択状態
  assert.ok(index.includes('class="selected" data-preview-device="pc" aria-pressed="true"'));
});

test("切り替えで両プレビューの枠とボタン選択が連動する", () => {
  assert.ok(index.includes('let previewDevice = "pc";'));
  assert.ok(index.includes("function setPreviewDevice(kind){"));
  assert.ok(index.includes('if(!["pc", "tablet", "phone"].includes(kind)) return;'));
  assert.ok(index.includes('for(const id of ["previewWrap", "largeStage"])'));
  assert.ok(index.includes('el.classList.toggle("device-phone", kind === "phone");'));
  assert.ok(index.includes('el.classList.toggle("device-tablet", kind === "tablet");'));
  assert.ok(index.includes('document.querySelectorAll("[data-preview-device]")'));
  assert.ok(index.includes("b.onclick = () => setPreviewDevice(b.dataset.previewDevice);"));
});

test("スマホ・タブレットは実寸枠で中央、背景固定、スクロールは枠の中だけ", () => {
  // スマホ 390px・タブレット 820px の実寸枠（ベゼル付き）
  assert.ok(/\.preview-wrap\.device-phone iframe\.preview\{[^}]*width:min\(390px,100%\);[^}]*border:10px solid #0b0d10;/.test(index));
  assert.ok(/\.preview-wrap\.device-tablet iframe\.preview\{[^}]*width:min\(820px,100%\);[^}]*border:12px solid #0b0d10;/.test(index));
  assert.ok(/\.large-stage\.device-phone iframe\.large-frame\{[^}]*border:10px solid #0b0d10;/.test(index));
  assert.ok(/\.large-stage\.device-tablet iframe\.large-frame\{[^}]*border:12px solid #0b0d10;/.test(index));
  // 大きいプレビューは中央寄せで上下に余白、背景はグレー固定
  assert.ok(index.includes(".large-stage.device-phone, .large-stage.device-tablet{ background:#e9edf3; }"));
  assert.ok(/\.large-stage\.device-phone iframe\.large-frame, \.large-stage\.device-phone \.range-layer\{[^}]*left:50%;[^}]*transform:translateX\(-50%\);[^}]*width:min\(390px,100%\);/.test(index));
  // 自由範囲指定レイヤーも枠に追随する（％座標が端末の表示範囲基準になる）
  assert.ok(/\.large-stage\.device-tablet iframe\.large-frame, \.large-stage\.device-tablet \.range-layer\{/.test(index));
});

test("切り替え状態はpreview-stateでAIが読める", () => {
  assert.ok(index.includes("device: previewDevice,"));
  assert.ok(functionsIndex.includes("device: d.device ?? null,"));
  assert.ok(functionsIndex.includes("device: null,"));
  assert.ok(manual.includes("<code>device</code>（端末プレビューの切り替え。pc / tablet / phone。"));
});
