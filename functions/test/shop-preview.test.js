const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");
const shopFn = fs.readFileSync(path.join(__dirname, "../shop.js"), "utf8");

test("コンソール: プレビューは preview=1 と今選んでいる色・配置を付けて開く", () => {
  assert.ok(index.includes('u.searchParams.set("preview", "1")'));
  assert.ok(index.includes("shopPreviewSrc"));
  assert.ok(index.includes("下書きやお店機能OFFでも見られます"));
});

test("お店画面: preview=1 は所有者プレビュー（中には説明を入れず実物そのまま）", () => {
  assert.ok(shopHtml.includes('const isPreview = params.get("preview") === "1"'));
  assert.ok(shopHtml.includes("renderPreview()"));
  // プレビューの中には説明を入れない（帯・ボタン注記・確定しない旨・サンプル注記なし）
  for (const note of ["プレビュー表示です", "注文・予約・会計は確定しません", "（プレビュー）",
    "プレビューなので確定しません", "サンプルメニューを表示しています", "プレビューではサンプル注文"]) {
    assert.ok(!shopHtml.includes(note), note);
  }
  assert.ok(shopHtml.includes("PREVIEW_SAMPLE_ITEMS"));
  for (const label of ["注文する", "予約する", "予約一覧", "レジ会計"]) {
    assert.ok(shopHtml.includes(label), label);
  }
  // ログイン済みなら所有者エンドポイントから実際の設定・メニューを取る
  assert.ok(shopHtml.includes('ownerApi("settings")'));
  assert.ok(shopHtml.includes('ownerApi("items")'));
});

test("公開画面のガードは緩めない（公開中＋お店機能ONのみ）", () => {
  assert.ok(shopFn.includes('site.status !== "published"'));
  assert.ok(shopFn.includes("if (!settings.enabled) return null"));
  // プレビューでも公開APIへ注文・予約を送らない
  const previewPart = shopHtml.slice(shopHtml.indexOf("所有者プレビュー"), shopHtml.indexOf("お客さん: モバイルオーダー"));
  assert.ok(!previewPart.includes('publicApi("orders"'));
  assert.ok(!previewPart.includes('publicApi("reservations"'));
});

test("コンソール: プレビュー上部に色3種・配置3種・3×3組み合わせの切替と保存ボタン", () => {
  for (const id of ["shopPreviewThemeBtns", "shopPreviewLayoutBtns", "shopPreviewMatrix", "shopPreviewSaveBtn"]) {
    assert.ok(index.includes(id), id);
  }
  assert.ok(index.includes("この組み合わせで保存"));
  assert.ok(index.includes("押すと、プレビューがその場で即座に変わります"));
  // 色3種と、注文・POSそれぞれの配置3種
  for (const label of ["シンプル白", "ダーク", "カラフル", "リスト型", "カード格子型", "一覧型", "席グリッド型", "大きなボタン型"]) {
    assert.ok(index.includes(label), label);
  }
  // 予約管理・予約フォームは色だけ（配置切替は注文・POSのみ）
  assert.ok(index.includes('showLayout: mode === "order" || mode === "staff" || mode === "pos" || mode === "kitchen"'));
  // 保存は色・配置だけの部分保存で、設定欄にも反映する
  assert.ok(index.includes("shopPreviewSaveBtn"));
  assert.ok(index.includes("SHOP_SCREEN_TARGETS"));
  assert.ok(index.includes("orderTabletTheme"));
});

test("切替はiframe再読込なしで即座に反映（postMessageでテーマ・配置だけ差し替え）", () => {
  assert.ok(index.includes('postMessage({ type: "dx-shop-preview-theme"'));
  // 切替関数の中でiframeを作り直さない
  const fn = index.slice(index.indexOf("function setShopPreviewCombo"), index.indexOf("function loadShopPreviewFrame"));
  assert.ok(!fn.includes("createElement(\"iframe\")"));
  assert.ok(!fn.includes("loadShopPreviewFrame()"));
  // shop.html側: 同一オリジンの切替メッセージだけ受け、即座に差し替える
  assert.ok(shopHtml.includes('d.type !== "dx-shop-preview-theme"'));
  assert.ok(shopHtml.includes("e.origin !== location.origin"));
  assert.ok(shopHtml.includes("previewThemeOverride"));
  assert.ok(shopHtml.includes("previewLayoutOverride"));
  // 読み込み完了前の切替が後の描画で上書きされない
  assert.ok(shopHtml.includes("previewThemeOverride || params.get(\"theme\")"));
});

test("席QRカードはカードごとに画像コピーできる（不可ならPNG保存）。番号QR発行欄は無い（席リストに一本化）", () => {
  assert.ok(index.includes("カードをコピー"));
  assert.ok(index.includes("data-copy-card"));
  assert.ok(index.includes("data-copy-card-name"));
  assert.ok(index.includes("seatCardPngBlob"));
  assert.ok(index.includes('new ClipboardItem({ "image/png": blob })'));
  assert.ok(index.includes("スマホで読み取って注文"));
  // クリップボード画像コピー不可の環境ではPNGダウンロードに切り替える
  assert.ok(index.includes("PNGを保存しました"));
  assert.ok(index.includes("席QR-"));
  // 席QRカードにコピーボタンがある
  assert.ok(index.includes('bindSeatCardCopyButtons($("shopSeatUrls"))'));
  // 番号QRの発行欄は削除済み（席の入れ方は席リストだけ。既に貼った番号席QRの受付はサーバー側に残る）
  assert.ok(!index.includes("shopNumberQr"));
  assert.ok(!index.includes("shopQrIssueBtn"));
  assert.ok(!index.includes("番号QRを出す"));
});

test("切替ボタンは未選択でも読めて幅広。組み合わせもラベル付きで幅広", () => {
  assert.ok(index.includes(".shop-preview-btns button{ flex:1 1 150px; min-height:48px;"));
  assert.ok(index.includes("background:#fff; color:#14213d; font-size:15px;"));
  assert.ok(index.includes(".shop-preview-matrix{ display:grid; grid-template-columns:repeat(3,minmax(0,1fr));"));
  assert.ok(index.includes("${t.label}<br>× ${l.label}"));
});

test("プレビューはモック形: 中央モーダル・左操作エリア・右に端末実寸枠、保存は下に全幅", () => {
  // 中央モーダル（右半分パネルではない）
  assert.ok(index.includes("#shopPreviewOverlay{ display:flex; align-items:center; justify-content:center;"));
  assert.ok(index.includes("width:min(1180px,100%); height:min(960px,100%);"));
  assert.ok(index.includes(".shop-preview-body{ flex:1; min-height:0; display:flex; }"));
  assert.ok(index.includes(".shop-preview-controls{ width:392px;"));
  // 端末枠は実寸固定で、舞台に合わせて縦横比を保って縮小する
  assert.ok(index.includes(".shop-preview-device.phone{ width:397px; height:762px;"));
  assert.ok(index.includes(".shop-preview-device.tablet{ width:824px; height:560px;"));
  assert.ok(index.includes("SHOP_PREVIEW_DEVICE_SIZE"));
  assert.ok(index.includes("translate(-50%,-50%) scale("));
  assert.ok(index.includes("new ResizeObserver(fitShopPreviewDevice)"));
  // 注文・予約フォームはスマホ枠、POS・予約管理はタブレット枠
  assert.ok(index.includes('mode === "kitchen") ? "tablet" : "phone"'));
  // iframeは端末枠の中に入る（パネルいっぱいに伸びない）
  assert.ok(index.includes("device.appendChild(frame)"));
  assert.ok(!index.includes('id="shopPreviewFrameHost" style="flex:1;display:flex"'));
  // 組み合わせは横書きで読める幅、保存ボタンは下の行に全幅（横並びにしない）
  assert.ok(index.includes(".shop-preview-matrix button{ min-height:58px;"));
  assert.ok(index.includes("white-space:nowrap; text-align:center; }"));
  assert.ok(index.includes(".shop-preview-save-btn{ width:100%;"));
  const matrixRow = index.slice(index.indexOf('id="shopPreviewMatrixRow"'), index.indexOf('id="shopPreviewSaveBtn"'));
  assert.ok(!matrixRow.includes("shopPreviewSaveNote"));
});

test("プレビュー表示中は後ろのページをロックし、スクロールは端末枠の中だけ", () => {
  const open = index.slice(index.indexOf("function openShopPreview"), index.indexOf("function closeShopPreview"));
  assert.ok(open.includes('document.body.style.overflow = "hidden"'));
  assert.ok(open.includes('document.documentElement.style.overflow = "hidden"'));
  const close = index.slice(index.indexOf("function closeShopPreview"), index.indexOf('$("shopPreviewCloseBtn")'));
  assert.ok(close.includes('document.body.style.overflow = ""'));
  assert.ok(close.includes('document.documentElement.style.overflow = ""'));
  // 操作エリア・舞台・iframe・お店画面側でスクロール連鎖を止める
  assert.ok(index.includes("overflow-y:auto; overscroll-behavior:contain; background:#fff; }"));
  assert.ok(index.includes(".shop-preview-frame{ flex:1; min-width:0; min-height:0; width:100%; height:100%; border:none; background:#fff; display:block; overscroll-behavior:contain; }"));
  assert.ok(shopHtml.includes("html,body{ overscroll-behavior:contain; }"));
  // 狭い画面では縦積み（舞台が上、操作エリアが下）
  assert.ok(index.includes("@media (max-width:900px){"));
  assert.ok(index.includes(".shop-preview-controls{ order:2; width:auto;"));
});

test("席QRカードにプレビューボタンは無い（カードをコピーとURLをコピーは残る）", () => {
  const seatPart = index.slice(index.indexOf("モバイルオーダーQR（席に貼る"), index.indexOf('document.querySelectorAll("[data-shop-preview]")'));
  assert.ok(!seatPart.includes("data-shop-preview"));
  assert.ok(seatPart.includes("カードをコピー"));
  assert.ok(seatPart.includes("URLをコピー"));
});

test("商品一覧: 画像と一緒に並び、AI登録の案内・印刷がある（画面編集の入口は予約の下）", () => {
  for (const id of ["shopItemsSection", "shopItemsList", "shopOrderEditBtn", "shopPosEditBtn", "shopItemsPrintBtn"]) {
    assert.ok(index.includes(id), id);
  }
  assert.ok(index.includes("商品は下の登録フォームから入れられます"));
  assert.ok(index.includes("AIに頼んでも登録・変更できます"));
  assert.ok(index.includes("メニュー表を作る（印刷）"));
  assert.ok(index.includes("shopItemImage"));
  // 注文画面: サンプル画像（SVG・外部URL依存なし）と実商品画像
  assert.ok(shopHtml.includes("sampleFoodImage"));
  assert.ok(shopHtml.includes("menuItemImage(i)"));
  assert.ok(shopHtml.includes("item.imageUrl ||"));
});

test("プレビュー: サンプルメニューは料理写真付きで、注文・POSで同じ品目・写真", () => {
  // サンプル品目それぞれに写真（public/shop-sample/、外部URL依存なし）
  for (const kind of ["ramen", "gyoza", "chahan", "drink", "plate"]) {
    assert.ok(shopHtml.includes(`"/shop-sample/${kind}.jpg"`), kind);
    const file = path.join(__dirname, `../../public/shop-sample/${kind}.jpg`);
    assert.ok(fs.existsSync(file), file);
    const size = fs.statSync(file).size;
    assert.ok(size > 5000 && size < 150000, `${kind}.jpg ${size} bytes`);
  }
  for (const kind of ["ramen", "gyoza", "chahan", "drink"]) {
    assert.ok(shopHtml.includes(`imageUrl: SAMPLE_FOOD_PHOTOS.${kind}`), kind);
  }
  // 注文プレビューもPOSプレビューも同じ previewMenuGrid（写真付き）を使う
  assert.ok(shopHtml.includes('previewMenuGrid(items, "pvq")'));
  assert.ok(shopHtml.includes('previewMenuGrid(items, "pvp")'));
  assert.ok(shopHtml.includes("menuItemImage(i, true)"));
  // 実メニューで画像が無い品目もプレビューでは料理写真、本番のお客さん画面はイラストのまま
  assert.ok(shopHtml.includes("preview ? SAMPLE_FOOD_PHOTOS[sampleFoodKind(item)] : sampleFoodImage(item)"));
  // 登録画像があれば本番・プレビューともその写真が出る
  assert.ok(shopHtml.includes("const src = item.imageUrl ||"));
});

test("375px幅: ヘッダー見出しは折り返さず、メニューは2列に収まる", () => {
  // 見出し（モバイルオーダー等）は1行固定、店名・席名・メール側が省略表示になる
  assert.ok(shopHtml.includes("header h1{ font-size:18px; margin:0; white-space:nowrap; flex:none; }"));
  assert.ok(shopHtml.includes("header .sub{ font-size:13px; color:var(--header-sub); min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }"));
  // メニュー最小幅140px: 375 - main余白28 - カード余白36・枠2 = 309px に 140×2+間隔10=290px が収まり2列になる
  assert.ok(375 - 28 - 36 - 2 >= 140 * 2 + 10);
  assert.ok(shopHtml.includes('.menu-grid{ display:grid; grid-template-columns:repeat(auto-fill,minmax(140px,1fr)); gap:10px; }'));
  assert.ok(shopHtml.includes('body[data-layout="grid"] .menu-grid{ grid-template-columns:repeat(auto-fill,minmax(140px,1fr)); }'));
  // リスト型（1列）と大きなボタン型（大きいまま）は変えない。POS・予約管理の席グリッドも変えない
  assert.ok(shopHtml.includes('body[data-layout="list"] .menu-grid{ grid-template-columns:1fr; gap:8px; }'));
  assert.ok(shopHtml.includes('body[data-layout="big"] .menu-grid{ grid-template-columns:repeat(auto-fill,minmax(220px,1fr)); gap:14px; }'));
  assert.ok(shopHtml.includes("grid-template-columns:repeat(auto-fill,minmax(320px,1fr))"));
});

test("予約管理: 左カレンダー右一覧、ドラッグ期間・Shift追加、予約一覧を印刷できる", () => {
  for (const id of ["calGrid", "calPrev", "calNext", "calToday", "reservePrintBtn", "reserveList"]) {
    assert.ok(shopHtml.includes(id), id);
  }
  assert.ok(shopHtml.includes('class="reserve-manage"'));
  assert.ok(shopHtml.includes("クリックしながら動かすと、この日からこの日まで選べます"));
  assert.ok(shopHtml.includes("Shiftを押しながら押すと、日にちを足していけます"));
  assert.ok(shopHtml.includes("予約一覧を印刷"));
  assert.ok(shopHtml.includes("reservations?dates="));
});

test("注文プレビュー: 未定義変数で止まらず、商品が少なくても・取得が遅くても表示が成立する", () => {
  const previewPart = shopHtml.slice(shopHtml.indexOf("async function renderPreview()"),
    shopHtml.indexOf("/* ---------- 注文履歴"));
  // renderStaffOrder 内ローカルの serveOnly をプレビューで参照しない（読み込み中停止の原因だった）
  assert.ok(!previewPart.includes("serveOnly"));
  // 実メニューが1〜3品でもサンプル注文が落ちない（循環参照）
  assert.ok(previewPart.includes("const sampleItem = n => items[n % items.length]"));
  assert.ok(!/items\[\d\]/.test(previewPart));
  // 所有者データ取得が返らなくても8秒でサンプル表示へ落とす
  assert.ok(shopHtml.includes("preview load timeout"));
  // 描画例外でも「読み込み中」で止めずサンプルメニューで成立させる
  assert.ok(shopHtml.includes("renderPreview().catch("));
  assert.ok(shopHtml.includes("previewMenuGrid(PREVIEW_SAMPLE_ITEMS"));
});
