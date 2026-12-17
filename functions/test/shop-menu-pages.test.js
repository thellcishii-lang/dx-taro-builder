const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const shop = require("../lib/shop");
const stamp = require("../lib/stamp");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
const shopJs = fs.readFileSync(path.join(__dirname, "../shop.js"), "utf8");
const indexJs = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");

test("メニューページ: Base一覧とページ検証（表紙から順に）", () => {
  assert.deepEqual(shop.MENU_PAGE_BASES.map(b => b.id), ["cover", "photo", "list", "text"]);
  const v = shop.validateSettings({ menuPages: [
    { id: "cover", baseId: "cover", title: "表紙", heading: "まる炭", imageUrl: "https://example.com/a.jpg" },
    { id: "p1", baseId: "photo", heading: "おすすめ", category: "一品" },
  ], menuPagesEnabled: true }, {});
  assert.equal(v.ok, true);
  assert.equal(v.value.menuPages[1].title, "1ページ目");
  assert.equal(shop.validateSettings({ menuPages: [{ baseId: "neon" }] }, {}).ok, false);
  assert.equal(shop.validateSettings({ menuPages: [{ id: "a" }, { id: "a" }] }, {}).ok, false);
  assert.equal(shop.validateSettings({ menuPages: [{ imageUrl: "javascript:alert(1)" }] }, {}).ok, false);
  assert.deepEqual(shop.resolveMenuPages({ menuPages: "bogus" }), []);
  assert.deepEqual(shop.resolveMenuPages(null), []);
});

test("メニューページはオプション: 準備中・価格未定・フルセットに含めない・売れない", () => {
  const menu = stamp.stampOption("menu");
  assert.equal(menu.comingSoon, true);
  assert.equal(menu.priceYenExTax, null);
  assert.equal(menu.priceLabel, "価格未定");
  assert.ok(!stamp.stampOption("full").features.includes("menu"), "フルセットに含めない");
  assert.equal(stamp.OPTIONS_SUM_YEN_EX_TAX, 5300, "バラ合計は従来どおり");
  // 未契約は使えない。運営ドッグフード（課金対象外）は使える
  assert.equal(stamp.entitledFeatures({}, { billingStatus: "active" }).menu, false);
  assert.equal(stamp.entitledFeatures({}, {}).menu, true);
  assert.equal(stamp.entitledFeatures(
    { options: { menu: { status: "active", subscriptionId: "sub_1" } } },
    { billingStatus: "active" }).menu, true);
  assert.equal(stamp.entitledFeatures(
    { options: { full: { status: "active", subscriptionId: "sub_2" } } },
    { billingStatus: "active" }).menu, false, "フルセットだけでは使えない");
});

test("メニューページ: 未契約・オフではお客さん画面に出さない", () => {
  const settings = { menuPagesEnabled: true, menuPages: [{ id: "cover", baseId: "cover", title: "表紙" }] };
  assert.equal(shop.publicMenuPages(settings, true).length, 1);
  assert.deepEqual(shop.publicMenuPages(settings, false), []);
  assert.deepEqual(shop.publicMenuPages({ ...settings, menuPagesEnabled: false }, true), []);
  // 公開メニューと設定保存の両方にゲートがある（店側・AI窓口とも）
  assert.ok(shopJs.includes("menuPages: shop.publicMenuPages(settings, features.menu)"));
  assert.ok(shopJs.includes('error: "menu_option_required"'));
  assert.ok(indexJs.includes('error: "menu_option_required"'));
  assert.ok(shopJs.includes("option.comingSoon"), "準備中は申し込みを受け付けない");
});

test("画面編集: 下にAI編集・メニューページを追加、右上に切替、下にお店のページ一覧とPOS Base書庫", () => {
  for (const id of ["shopMenuAiEditBtn", "shopMenuAddBtn", "shopMenuPageListBtn", "shopPosBaseBtn",
    "shopPreviewViewBtns", "shopPreviewBottomBar", "shopPreviewPopup", "shopMenuEditSection"]) {
    assert.ok(index.includes(`id="${id}"`), id);
  }
  assert.ok(index.includes('>AI編集</button>'));
  assert.ok(index.includes('>メニューページを追加</button>'));
  assert.ok(index.includes('>お店のページ一覧</button>'));
  assert.ok(index.includes('>POS Base書庫</button>'));
  assert.ok(index.includes('data-preview-view="menu">メニューページ</button>'));
  assert.ok(index.includes('data-preview-view="order" class="active">注文ページ</button>'));
  assert.ok(index.includes("Base一覧より選択してください"), "最初は白くBase一覧から選ぶ");
  assert.ok(index.includes("このページを登録"), "ページ毎に編集・登録");
  assert.ok(index.includes("表紙から順に並んでいます"), "ページ番号付きリスト");
  assert.ok(index.includes("メニューページは別料金オプションです（現在準備中・価格未定）"));
  assert.ok(index.includes("メニューページ 価格未定（準備中）"));
});

test("客席画面: 表紙からタップでめくり、右上切替、商品は商品一覧が正", () => {
  assert.ok(shopHtml.includes("function menuBookHtml"));
  assert.ok(shopHtml.includes("function bindMenuBook"));
  assert.ok(shopHtml.includes("タップで次のページへ"));
  assert.ok(shopHtml.includes("タップで注文ページへ"));
  assert.ok(shopHtml.includes('data-book-view="menu">メニューページ</button>'));
  assert.ok(shopHtml.includes('data-book-view="order">注文ページ</button>'));
  assert.ok(shopHtml.includes("menuPageItems"), "カテゴリーで商品一覧から出す");
  assert.ok(manual.includes("menuPages"));
  assert.ok(manual.includes("現在は準備中・価格未定です（フルセットには含まれません）"));
});

test("画像・動画容量はサイト側とメニューページ側で合算（上限は現行のまま）", () => {
  const usage = shop.summarizeMediaUsage(
    [{ url: "https://x/a.jpg", size: 100, purpose: "site" },
     { url: "https://x/b.jpg", size: 200, purpose: "shop" },
     { url: "https://x/c.jpg", size: 300, purpose: "shop-item" }],
    [{ url: "https://x/a.mp4", size: 1000, scope: "site" },
     { url: "https://x/b.mp4", size: 2000, scope: "shop" }],
    [{ imageUrl: "https://x/b.jpg", videoUrl: "https://x/b.mp4" },
     { imageUrl: "https://outside.example/z.jpg" }]);
  assert.deepEqual(usage.images, { total: 3, max: 50, bytes: 600, maxBytes: null, byScope: { site: 1, shop: 2 }, byScopeBytes: { site: 100, shop: 500 }, menuUsed: 1, menuBytes: 200 });
  assert.deepEqual(usage.videos, { total: 2, max: 10, bytes: 3000, maxBytes: null, byScope: { site: 1, shop: 1 }, byScopeBytes: { site: 1000, shop: 2000 }, menuUsed: 1, menuBytes: 2000 });
  assert.ok(index.includes("画像・動画はサイト側と合算です"));
  assert.ok(index.includes("うちメニューページ使用"));
  assert.ok(index.includes("MB上限は検討中"));
  assert.ok(index.includes('id="shopMediaUsage"'));
  assert.ok(manual.includes("画像・動画の容量はサイト側とメニューページ側で合算"));
  // メニューページの動画欄
  const v = shop.validateSettings({ menuPages: [{ baseId: "photo", videoUrl: "https://x/a.mp4" }] }, {});
  assert.equal(v.ok, true);
  assert.equal(v.value.menuPages[0].videoUrl, "https://x/a.mp4");
  assert.ok(shopHtml.includes("menu-page-video"));
});
