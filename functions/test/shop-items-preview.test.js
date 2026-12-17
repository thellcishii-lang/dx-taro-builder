const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("商品一覧プレビュー: 登録フォームの下に表のプレビュー、当たり等のボタンはその下", () => {
  const form = index.indexOf('id="shopItemAddBtn"');
  const preview = index.indexOf("<h4 style=\"margin:14px 0 4px\">商品一覧プレビュー</h4>");
  const table = index.indexOf('id="shopItemsTable"');
  const list = index.indexOf('id="shopItemsList"');
  const fun = index.indexOf('id="shopFunBtns"');
  assert.ok(form >= 0 && preview > form, "登録フォームの下に商品一覧プレビュー");
  assert.ok(table > preview && list > table && fun > list, "表・商品カード一覧の下に当たり・ガチャ・クーポンのボタン");
  assert.ok(index.includes("登録した商品は下の表に並びます"));
});

test("商品一覧プレビュー: 印刷ボタンで印刷・PDF保存できる", () => {
  assert.ok(index.includes('id="shopItemsPreviewPrintBtn">商品一覧を印刷（PDF保存も可）</button>'));
  assert.ok(index.includes('$("shopItemsPreviewPrintBtn").onclick'));
  assert.ok(index.includes("印刷する（PDF保存も可）"));
  assert.ok(manual.includes("商品一覧プレビュー"));
  assert.ok(manual.includes("商品一覧を印刷（PDF保存も可）"));
});
