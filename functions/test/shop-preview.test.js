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
