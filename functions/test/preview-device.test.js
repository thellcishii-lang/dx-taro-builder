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
  // 小さいプレビュー: スマホ縦390×640／横760幅、タブレット横長960幅・比3:2／縦620幅
  assert.ok(/\.preview-wrap\.device-phone\.orient-portrait iframe\.preview\{[^}]*width:min\(390px,100%\);[^}]*height:640px;/.test(index));
  assert.ok(/\.preview-wrap\.device-phone\.orient-landscape iframe\.preview\{[^}]*width:min\(760px,100%\);[^}]*aspect-ratio:760\/390;/.test(index));
  assert.ok(/\.preview-wrap\.device-tablet\.orient-landscape iframe\.preview\{[^}]*width:min\(960px,100%\);[^}]*aspect-ratio:3\/2;/.test(index));
  assert.ok(/\.preview-wrap\.device-tablet\.orient-portrait iframe\.preview\{[^}]*width:min\(620px,100%\);[^}]*aspect-ratio:620\/860;/.test(index));
  // 大きいプレビューはど真ん中に置き、背景はグレー固定。枠はステージ内に比を保って収まる
  assert.ok(index.includes(".large-stage.device-phone, .large-stage.device-tablet{ background:#e9edf3; }"));
  assert.ok(index.includes("container-type:size;"));
  assert.ok(/left:50%; top:50%;[^}]*transform:translate\(-50%,-50%\);/.test(index));
  assert.ok(/\.large-stage\.device-tablet\.orient-landscape iframe\.large-frame, \.large-stage\.device-tablet\.orient-landscape \.range-layer\{[^}]*aspect-ratio:3\/2;/.test(index));
  assert.ok(/\.large-stage\.device-phone\.orient-landscape iframe\.large-frame, \.large-stage\.device-phone\.orient-landscape \.range-layer\{[^}]*aspect-ratio:760\/390;/.test(index));
  // 自由範囲指定レイヤーも枠に追随する（％座標が端末の表示範囲基準になる）
  assert.ok(/\.large-stage\.device-tablet\.orient-portrait iframe\.large-frame, \.large-stage\.device-tablet\.orient-portrait \.range-layer\{[^}]*aspect-ratio:620\/860;/.test(index));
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
  // iframeは高さautoだと既定の150pxに潰れるため、大きいプレビューは高さを明示する
  assert.ok(!/\.large-stage\.device-(phone|tablet)[^{]*\{[^}]*height:auto;/.test(index));
  // 向きクラスが付く前でも既定の向き（スマホ縦・タブレット横長）の寸法が効く
  assert.ok(/\.large-stage\.device-phone iframe\.large-frame, \.large-stage\.device-phone \.range-layer,/.test(index));
  assert.ok(/\.large-stage\.device-tablet iframe\.large-frame, \.large-stage\.device-tablet \.range-layer,/.test(index));
  assert.ok(/\.preview-wrap\.device-phone iframe\.preview\{[^}]*width:min\(390px,100%\);[^}]*height:640px;/.test(index));
  assert.ok(/\.preview-wrap\.device-tablet iframe\.preview\{[^}]*width:min\(960px,100%\);[^}]*aspect-ratio:3\/2;/.test(index));
  // コンテナ単位が使えない環境向けのvw/vh指定も先に書いてある
  assert.ok(index.includes("calc((100vh - 124px) * 3 / 2)"));
  assert.ok(index.includes("calc((100cqh - 24px) * 3 / 2)"));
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
