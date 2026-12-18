const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const shop = require("../lib/shop");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("店舗画面Base書庫: 見本3セットにモバイルオーダー2画面・厨房・POSのデフォルト入り", () => {
  assert.equal(shop.SCREEN_BASES.length, 3);
  for (const base of shop.SCREEN_BASES) {
    for (const f of ["orderPhoneTheme", "orderPhoneLayout", "orderTabletTheme", "orderTabletLayout",
      "kitchenTheme", "kitchenLayout", "posTheme", "posLayout"]) {
      assert.ok(base.design[f], `${base.id}.${f}`);
    }
    // 採用は見た目だけ。商品・注文データの項目は見本に無い
    assert.ok(!("items" in base.design) && !("seats" in base.design));
    assert.equal(shop.validateSettings({ ...base.design, screenBaseId: base.id }).ok, true, base.id);
  }
  assert.equal(shop.validateSettings({ screenBaseId: "neon" }).ok, false);
  assert.equal(shop.validateSettings({ orderTabletLayout: "huge" }).ok, false);
  assert.equal(shop.validateSettings({ kitchenTheme: "dark", kitchenLayout: "big" }).ok, true);
});

test("画面編集はPOSタブ側: 厨房ボタンあり、見本セット（Base書庫）は無し、試作一覧に混ぜない", () => {
  assert.ok(index.includes('id="shopKitchenEditBtn">キッチンディスプレイ編集</button>'));
  assert.ok(!index.includes("モバイルオーダー側Base書庫"));
  assert.ok(!index.includes("標準セット") && !index.includes("夜の店セット"));
  assert.ok(!index.includes("POS Base書庫"));
  assert.ok(index.includes("試作一覧には混ざりません"));
  const posAt = index.indexOf('id="sitePosView"');
  assert.ok(posAt >= 0 && index.indexOf('id="shopScreenEditSection"') > posAt);
});

test("モバイルオーダーはスマホ用・タブレット用の2画面を持ち切り替えられる", () => {
  assert.ok(index.includes('id="shopPreviewDeviceBtns"'));
  assert.ok(index.includes('"スマホ用"') && index.includes('"タブレット用"'));
  assert.ok(index.includes("orderPhone") && index.includes("orderTablet"));
  // お客さん端末は幅で切り替わる
  assert.ok(shopHtml.includes("window.innerWidth >= 768"));
  assert.ok(shopHtml.includes("orderTabletTheme"));
  assert.ok(shopHtml.includes("kitchenTheme"));
  assert.ok(!manual.includes("モバイルオーダー側Base書庫"));
});

test("商品一覧: 一覧プレビューは印刷とは別に画面で見れる", () => {
  assert.ok(index.includes('id="shopItemsPreviewBtn">一覧プレビュー</button>'));
  assert.ok(index.includes('id="shopItemsPreviewOverlay"'));
  assert.ok(index.includes('id="shopItemsPreviewPrintBtn">商品一覧を印刷（PDF保存も可）</button>'));
});
