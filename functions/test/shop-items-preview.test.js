const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("商品一覧プレビュー: 説明文のすぐ下にプレビュー、当たり等のボタンはその下", () => {
  const desc = index.indexOf("商品の登録はAIに頼んでください");
  const preview = index.indexOf("<h4 style=\"margin:14px 0 4px\">商品一覧プレビュー</h4>");
  const list = index.indexOf('id="shopItemsList"');
  const fun = index.indexOf('id="shopFunBtns"');
  assert.ok(desc >= 0 && preview > desc, "説明文の下に商品一覧プレビュー");
  assert.ok(list > preview && fun > list, "プレビュー（商品カード一覧）の下に当たり・ガチャ・クーポンのボタン");
  assert.ok(index.includes("下の商品一覧プレビューに画像と一緒に並びます"));
  assert.ok(!index.includes("下の商品一覧でも"));
});

test("商品一覧プレビュー: 印刷ボタンで印刷・PDF保存できる", () => {
  assert.ok(index.includes('id="shopItemsPreviewPrintBtn">商品一覧を印刷（PDF保存も可）</button>'));
  assert.ok(index.includes('$("shopItemsPreviewPrintBtn").onclick'));
  assert.ok(index.includes("印刷する（PDF保存も可）"));
  assert.ok(manual.includes("商品一覧プレビュー"));
  assert.ok(manual.includes("商品一覧を印刷（PDF保存も可）"));
});
