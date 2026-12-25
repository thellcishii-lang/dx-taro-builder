// 端末プレビュー切り替え（PC／タブレット／スマホ）と向き切り替え（縦向き／横向き）の静的テスト。
// 紹介にある端末プレビューを、小さいプレビューと大きいプレビュー両方で
// ボタンで切り替えられる。スマホ・タブレットは実寸枠・背景固定・枠内スクロール。
// タブレットは横長が既定、スマホは縦向きが既定で、向きは端末ごとに覚える。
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
  assert.ok(index.includes('el.classList.toggle("device-phone", previewDevice === "phone");'));
  assert.ok(index.includes('el.classList.toggle("device-tablet", previewDevice === "tablet");'));
  assert.ok(index.includes('document.querySelectorAll("[data-preview-device]")'));
  assert.ok(index.includes("b.onclick = () => setPreviewDevice(b.dataset.previewDevice);"));
});

test("スマホ・タブレットに縦向き／横向きボタンがあり、既定はスマホ縦・タブレット横長", () => {
  for (const orient of ["portrait", "landscape"]) {
    const hits = index.split(`data-preview-orientation="${orient}"`).length - 1;
    assert.equal(hits, 2, orient);
  }
  assert.ok(index.includes('aria-label="向き切り替え"'));
  assert.ok(index.includes(">縦向き</button>"));
  assert.ok(index.includes(">横向き</button>"));
  // 既定（PC）では向きボタンは出さない
  assert.ok(index.includes('class="device-switch orientation-switch hidden"'));
  assert.ok(index.includes('el.classList.toggle("hidden", previewDevice === "pc");'));
  // 向きは端末ごとに覚え、タブレットは横長・スマホは縦向きが既定
  assert.ok(index.includes('let previewOrientation = { phone: "portrait", tablet: "landscape" };'));
  assert.ok(index.includes("function setPreviewOrientation(orient){"));
  assert.ok(index.includes('if(!["portrait", "landscape"].includes(orient)) return;'));
  assert.ok(index.includes("previewOrientation[previewDevice] = orient;"));
  assert.ok(index.includes('el.classList.toggle("orient-portrait", orient === "portrait");'));
  assert.ok(index.includes('el.classList.toggle("orient-landscape", orient === "landscape");'));
  assert.ok(index.includes("b.onclick = () => setPreviewOrientation(b.dataset.previewOrientation);"));
});

test("スマホ・タブレットは実寸枠で中央、背景固定、スクロールは枠の中だけ", () => {
  // ベゼル付きの実寸感の枠
  assert.ok(/\.preview-wrap\.device-phone iframe\.preview\{[^}]*border:10px solid #0b0d10;/.test(index));
  assert.ok(/\.preview-wrap\.device-tablet iframe\.preview\{[^}]*border:12px solid #0b0d10;/.test(index));
  assert.ok(/\.large-stage\.device-phone iframe\.large-frame\{[^}]*border:10px solid #0b0d10;/.test(index));
  assert.ok(/\.large-stage\.device-tablet iframe\.large-frame\{[^}]*border:12px solid #0b0d10;/.test(index));
  // 枠は実機の表示寸法で固定（スマホ内寸390×700／横700×390、タブレット内寸1080×720／縦720×1080）。
  // 舞台が小さい時にiframe自体を縮めると中身のviewportまで狭く低くなり、
  // 実機と違うレイアウトになる（スクラブが説明文に隠れる等）ため、
  // transformで見た目だけ縮小する。
  assert.ok(index.includes(".preview-wrap.device-phone, .large-stage.device-phone{ --frame-w:410px; --frame-h:720px; }"));
  assert.ok(index.includes(".preview-wrap.device-phone.orient-landscape, .large-stage.device-phone.orient-landscape{ --frame-w:720px; --frame-h:410px; }"));
  assert.ok(index.includes(".preview-wrap.device-tablet, .large-stage.device-tablet{ --frame-w:1104px; --frame-h:744px; }"));
  assert.ok(index.includes(".preview-wrap.device-tablet.orient-portrait, .large-stage.device-tablet.orient-portrait{ --frame-w:744px; --frame-h:1104px; }"));
  assert.ok(/\.preview-wrap\.device-phone iframe\.preview, \.preview-wrap\.device-tablet iframe\.preview\{[^}]*width:var\(--frame-w\); height:var\(--frame-h\);[^}]*transform:scale\(var\(--device-scale,1\)\);/.test(index));
  // 大きいプレビューはど真ん中に置き、背景はグレー固定。自由範囲指定レイヤーも同じ寸法・縮小に追随する
  assert.ok(index.includes(".large-stage.device-phone, .large-stage.device-tablet{ background:#e9edf3; }"));
  assert.ok(/\.large-stage\.device-phone iframe\.large-frame, \.large-stage\.device-phone \.range-layer,\s*\.large-stage\.device-tablet iframe\.large-frame, \.large-stage\.device-tablet \.range-layer\{[^}]*width:var\(--frame-w\); height:var\(--frame-h\);[^}]*transform:translate\(-50%,-50%\) scale\(var\(--device-scale,1\)\);/.test(index));
  // 縮小率は舞台の大きさから決める（小さい方は横幅、大きい方は縦横）
  assert.ok(index.includes("const PREVIEW_DEVICE_FRAME_SIZE = {"));
  assert.ok(index.includes("phone: { portrait: [410, 720], landscape: [720, 410] },"));
  assert.ok(index.includes("tablet: { landscape: [1104, 744], portrait: [744, 1104] },"));
  assert.ok(index.includes("function fitPreviewDeviceFrames(){"));
  assert.ok(index.includes('wrap.style.setProperty("--device-scale", String(Math.min(1, (wrap.clientWidth - 20) / w)));'));
  assert.ok(index.includes("String(Math.min(1, (stage.clientWidth - 24) / w, (stage.clientHeight - 24) / h))"));
  assert.ok(index.includes('window.addEventListener("resize", fitPreviewDeviceFrames);'));
  assert.ok(index.includes('previewFrameObserver.observe($("previewWrap"));'));
  assert.ok(index.includes('previewFrameObserver.observe($("largeStage"));'));
  // 小さいプレビューの書庫バーは縮小後の見た目の高さ分だけ下に回る
  assert.ok(index.includes("margin-top:calc(var(--frame-h) * var(--device-scale,1) + 10px);"));
  // 範囲指定の四角は縮小されたレイヤーの実寸座標で描く（画面座標のままだとずれる）
  assert.ok(index.includes("x: (e.clientX - rect.left) * layer.offsetWidth / rect.width,"));
  assert.ok(index.includes("box.style.left = (rangeSelection.x / 100 * layer.offsetWidth) + \"px\";"));
});

test("切り替え状態はpreview-stateでAIが読める", () => {
  assert.ok(index.includes("device: previewDevice,"));
  assert.ok(index.includes("orientation: currentPreviewOrientation(),"));
  assert.ok(functionsIndex.includes("device: d.device ?? null,"));
  assert.ok(functionsIndex.includes("orientation: d.orientation ?? null,"));
  assert.ok(functionsIndex.includes("device: null, orientation: null,"));
  assert.ok(manual.includes("<code>orientation</code>（向き。portrait = 縦向き / landscape = 横向き。"));
  assert.ok(manual.includes("<code>device</code>（端末プレビューの切り替え。pc / tablet / phone。"));
});

test("向きクラスが無くても枠が潰れない（既定寸法＋明示的な高さ）", () => {
  // iframeは高さautoだと既定の150pxに潰れるため、端末枠は高さを明示する
  assert.ok(!/\.large-stage\.device-(phone|tablet)[^{]*\{[^}]*height:auto;/.test(index));
  assert.ok(!/\.preview-wrap\.device-(phone|tablet)[^{]*iframe\.preview\{[^}]*height:auto;/.test(index));
  // 向きクラスが付く前でも既定の向き（スマホ縦・タブレット横長）の寸法が効く
  assert.ok(index.includes(".preview-wrap.device-phone, .large-stage.device-phone{ --frame-w:410px; --frame-h:720px; }"));
  assert.ok(index.includes(".preview-wrap.device-tablet, .large-stage.device-tablet{ --frame-w:1104px; --frame-h:744px; }"));
  // 舞台に合わせてiframe自体を縮める指定（min(390px,100%)等）は残っていない
  assert.ok(!index.includes("width:min(390px,100%)"));
  assert.ok(!index.includes("calc(100cqh - 24px)"));
});

test("スマホ・タブレット枠ではヘッダーを固定し、枠が伸び縮みしない", () => {
  // ヘッダー自動開閉はPC表示の時だけ。端末枠ではステージ高さの変化で枠が動くため止める
  assert.ok(index.includes('if(fromLarge && largePreviewOpen && previewDevice === "pc") headerAutoHideOnScroll("large", e.data.y, 120);'));
  assert.ok(index.includes('if(previewDevice !== "pc") showHeader();'));
});

test("コンソール本体はキャッシュさせない（deployがすぐ反映される）", () => {
  const firebaseJson = fs.readFileSync(path.join(__dirname, "../../firebase.json"), "utf8");
  const config = JSON.parse(firebaseJson);
  const noCache = config.hosting.headers
    .filter(h => h.headers.some(x => x.key === "Cache-Control" && x.value === "no-cache"))
    .map(h => h.source);
  assert.ok(noCache.includes("/"));
  assert.ok(noCache.includes("/index.html"));
});
