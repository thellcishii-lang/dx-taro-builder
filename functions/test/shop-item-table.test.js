const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const shop = require("../lib/shop");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("商品登録: 単位（unit）を持てる。既存データは空で壊れない", () => {
  const v = shop.validateItem({ name: "餃子", price: 400, category: "一品", unit: "1皿", prepMinutes: 5 });
  assert.equal(v.ok, true);
  assert.equal(v.value.unit, "1皿");
  assert.equal(shop.validateItem({ name: "餃子", price: 400 }).value.unit, "");
  assert.equal(shop.validateItem({ unit: "1杯" }, { partial: true }).value.unit, "1杯");
  assert.equal(shop.validateItem({ unit: "あ".repeat(21) }, { partial: true }).ok, false);
});

test("商品一覧の表: ベースの表が置いてあり、空でもA4分の行数", () => {
  const base = shop.resolveItemTable(null);
  assert.equal(base.isBase, true);
  assert.deepEqual(base.columns.map(c => c.key),
    ["category", "image", "name", "price", "unit", "prepMinutes", "available"]);
  assert.deepEqual(base.columns.map(c => c.label),
    ["カテゴリー", "画像", "商品名", "価格", "単位", "制作時間", "状態"]);
  assert.ok(base.minRows >= 20, "空でもA4いっぱいの空行");
  assert.equal(shop.resolveItemTable({ itemTable: { columns: [{ key: "bogus" }] } }).isBase, true);
});

test("商品一覧の表: AIが列・見出し・空行を変えられ、nullでベースに戻る", () => {
  const v = shop.validateSettings({ itemTable: {
    title: "品目表", minRows: 10,
    columns: [{ key: "name", label: "品名" }, "price", "unit"],
  } }, {});
  assert.equal(v.ok, true);
  assert.deepEqual(v.value.itemTable.columns,
    [{ key: "name", label: "品名" }, { key: "price", label: "価格" }, { key: "unit", label: "単位" }]);
  const resolved = shop.resolveItemTable({ itemTable: v.value.itemTable });
  assert.equal(resolved.isBase, false);
  assert.equal(resolved.title, "品目表");
  assert.equal(shop.validateSettings({ itemTable: null }, {}).value.itemTable, null);
  assert.equal(shop.validateSettings({ itemTable: { columns: ["price"] } }, {}).ok, false, "商品名の列は必須");
});

test("コンソール: 商品登録フォームと表（空でも出る）・ベースに戻す", () => {
  for (const id of ["shopItemCategory", "shopItemName", "shopItemPrice", "shopItemUnit",
    "shopItemPrep", "shopItemImage", "shopItemAddBtn", "shopItemsTable", "shopItemsTableBaseBtn"]) {
    assert.ok(index.includes(`id="${id}"`), id);
  }
  assert.ok(index.includes("shopItemsTableHtml"));
  assert.ok(index.includes("while(rows.length < (t.minRows || 0)) rows.push(null)"), "空行で埋める");
  assert.ok(index.includes("商品がまだ無くても、A4で印刷できる大きさの空の表が出ます"));
  assert.ok(!index.includes("印刷する商品がまだありません"), "空でも印刷できる");
  assert.ok(index.includes("@page{size:A4"), "A4印刷");
  assert.ok(manual.includes("itemTable"));
  assert.ok(manual.includes("ベースの表は常に置いてあり"));
});
