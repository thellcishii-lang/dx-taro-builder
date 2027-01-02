// モバイルオーダーのリッチスタイル（ファミレスのメニュー表の形）のテスト。
// スタンダードは今の形のまま。注文・会計・キッチンの仕組みは変えない。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const shop = require("../lib/shop");

const read = (p) => fs.readFileSync(path.join(__dirname, p), "utf8");

test("スタイルは standard / rich だけ。未設定・不正値は standard", () => {
  assert.equal(shop.resolveOrderStyle({}), "standard");
  assert.equal(shop.resolveOrderStyle({ orderStyle: "rich" }), "rich");
  assert.equal(shop.resolveOrderStyle({ orderStyle: "neon" }), "standard");
  assert.equal(shop.validateSettings({ orderStyle: "rich" }, {}).ok, true);
  assert.equal(shop.validateSettings({ orderStyle: "neon" }, {}).ok, false);
  assert.equal(shop.DEFAULT_SETTINGS.orderStyle, "standard");
});

test("季節・期間の検証（月日・年またぎ・画像URL・重複）", () => {
  const v = shop.validateSettings({ orderStyle: "rich", richMenu: { seasons: [
    { id: "spring", name: "春のおすすめ", heading: "春の新メニュー", category: "メイン", from: "03-01", to: "05-31" },
    { id: "winter", name: "冬のおすすめ", from: "12-01", to: "02-28" },
  ] } }, {});
  assert.equal(v.ok, true, v.errors.join(" / "));
  assert.equal(v.value.richMenu.seasons[0].enabled, true);
  assert.equal(shop.validateRichMenu({ seasons: [{ from: "13-01" }] }).ok, false);
  assert.equal(shop.validateRichMenu({ seasons: [{ from: "02-30" }] }).ok, false);
  assert.equal(shop.validateRichMenu({ seasons: [{ imageUrl: "javascript:alert(1)" }] }).ok, false);
  assert.equal(shop.validateRichMenu({ seasons: [{ id: "a" }, { id: "a" }] }).ok, false);
  assert.equal(shop.validateRichMenu({ activeSeasonId: "missing", seasons: [] }).ok, false);
  assert.deepEqual(shop.resolveRichMenu({ richMenu: "bogus" }), { activeSeasonId: "", seasons: [] });
});

test("今出す季節・期間は期間中だけ。年またぎと手動切り替え", () => {
  const settings = { orderStyle: "rich", richMenu: { activeSeasonId: "", seasons: [
    { id: "spring", name: "春", from: "03-01", to: "05-31", enabled: true },
    { id: "winter", name: "冬", from: "12-01", to: "02-28", enabled: true },
    { id: "always", name: "常時", from: "", to: "", enabled: true },
    { id: "off", name: "オフ", from: "", to: "", enabled: false },
  ] } };
  assert.deepEqual(shop.currentRichSeasons(settings, "2027-01-02").map(s => s.id), ["winter", "always"]);
  assert.deepEqual(shop.currentRichSeasons(settings, "2027-04-10").map(s => s.id), ["spring", "always"]);
  const manual = { ...settings, richMenu: { ...settings.richMenu, activeSeasonId: "spring" } };
  assert.deepEqual(shop.currentRichSeasons(manual, "2027-01-02").map(s => s.id), ["spring"]);
  // スタンダードの間はお客さん画面に出さない
  assert.deepEqual(shop.publicRichMenu({ ...settings, orderStyle: "standard" }, "2027-01-02"),
    { style: "standard", seasons: [] });
  assert.equal(shop.publicRichMenu(settings, "2027-01-02").seasons.length, 2);
});

test("お客さん画面はタブ・注文一覧・2列×3段・矢印の形で、注文の仕組みは従来どおり", () => {
  const html = read("../../public/shop.html");
  assert.ok(html.includes("const RICH_PAGE_SIZE = 6; // 2列 × 3段"));
  assert.ok(html.includes('data-rich-tab'));
  assert.ok(html.includes("注文一覧"));
  assert.ok(html.includes("data-rich-prev") && html.includes("data-rich-next"));
  assert.ok(html.includes("grid-template-columns:repeat(2,minmax(0,1fr))"));
  // 注文は従来の公開APIへ、価格はサーバー側で決まる形のまま
  assert.ok(html.includes('publicApi("orders", { method: "POST"'));
  const api = read("../shop.js");
  assert.ok(api.includes("richMenu: shop.publicRichMenu(settings)"));
  assert.ok(api.includes("orderStyle: shop.resolveOrderStyle(settings)"));
});

test("メインは全品目をめくれて、1ページだけの時は矢印が出ない（押せないボタンを残さない）", () => {
  const html = read("../../public/shop.html");
  // 季節画像のカテゴリーでメインを絞ると1ページに収まり矢印が死ぬ
  assert.ok(html.includes('if (state.tab === "main") return items;'));
  // ボタンのガードが hidden を上書きして、無効な矢印を見せ続けない
  assert.ok(html.includes("[data-rich-prev].hidden, [data-rich-next].hidden{ display:none !important; }"));
  assert.ok(html.includes(".rich-page-arrow:disabled{ opacity:.3 !important; }"));
  // キッチン側ガードのセレクタに開き括弧がある（無いとルール全体が落ちる）
  assert.ok(html.includes("#staffCallToast{"));
});

test("管理画面でスタイル選択と季節・期間設定ができ、ai-manualに自由変形の案内がある", () => {
  const index = read("../../public/index.html");
  assert.ok(index.includes("スタンダードスタイル") && index.includes("リッチスタイル"));
  assert.ok(index.includes("季節・期間を追加"));
  assert.ok(index.includes("期間に関係なく、今これを出す"));
  const manual = read("../../public/ai-manual.html");
  assert.ok(manual.includes('orderStyle: "rich"'));
  assert.ok(manual.includes("リッチスタイルはベースです"));
  assert.ok(manual.includes("自由変形を促してください"));
});
