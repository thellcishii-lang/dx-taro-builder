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

test("お店画面: preview=1 は所有者プレビュー（サンプル表示・確定しない）", () => {
  assert.ok(shopHtml.includes('const isPreview = params.get("preview") === "1"'));
  assert.ok(shopHtml.includes("renderPreview()"));
  assert.ok(shopHtml.includes("プレビュー表示です"));
  assert.ok(shopHtml.includes("注文・予約・会計は確定しません"));
  assert.ok(shopHtml.includes("PREVIEW_SAMPLE_ITEMS"));
  assert.ok(shopHtml.includes("メニューが未登録のためサンプルメニューを表示しています"));
  // 4画面すべてプレビュー表示がある
  for (const label of ["注文する（プレビュー）", "予約する（プレビュー）", "予約一覧", "レジ会計"]) {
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
  assert.ok(index.includes('showLayout: mode === "order" || mode === "pos"'));
  // 保存は色・配置だけの部分保存で、設定欄にも反映する
  assert.ok(index.includes("shopPreviewSaveBtn"));
  assert.ok(index.includes('{ posTheme: st.theme }'));
  assert.ok(index.includes('{ orderTheme: st.theme }'));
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
