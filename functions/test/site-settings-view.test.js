const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

function between(start, end) {
  const a = html.indexOf(start);
  const b = html.indexOf(end, a);
  assert.ok(a >= 0 && b > a, `${start} .. ${end}`);
  return html.slice(a, b);
}

test("サイト詳細: ヘッダーにサイト設定ボタンはなく公開ボタンだけ（切替はタブ）", () => {
  assert.doesNotMatch(html, /id="siteSettingsBtn"/);
  assert.match(html, /id="publishBtn">公開する<\/button>/);
});

test("サイト詳細: サイト編集・サイト設定・POSの切替タブがある", () => {
  assert.match(html, /class="site-tabs"/);
  assert.match(html, /id="siteEditTabBtn"[^>]*>サイト編集<\/button>/);
  assert.match(html, /id="siteSettingsTabBtn"[^>]*>サイト設定<\/button>/);
  assert.match(html, /id="sitePosTabBtn"[^>]*>POS<\/button>/);
  assert.match(html, /function setSiteTab\(tab\)/);
  // サイトを開いたら編集から始まる
  assert.match(html, /setSiteTab\("edit"\);\s*\n\s*show\("siteView"\);/);
});

test("サイト編集ビューはページ・プレビュー・公開まわりだけ", () => {
  const edit = between('id="siteEditView"', 'id="siteSettingsView"');
  assert.match(edit, /id="pageList"/);
  assert.match(edit, /id="editorCard"/);
  assert.match(edit, /id="previewFrame"/);
  assert.match(edit, /id="versionList"/);
  // バージョン履歴はアコーディオン（普段は畳まれ、開くと一覧が出る）
  assert.match(edit, /data-media-toggle="versionsBody" aria-expanded="false"/);
  assert.match(edit, /id="versionsBody" class="media-list-body hidden"/);
  assert.match(edit, /id="versionsCount"/);
  assert.doesNotMatch(edit, /id="domainCard"/);
  assert.doesNotMatch(edit, /id="shopCard"/);
  assert.doesNotMatch(edit, /id="siteIndustry"/);
});

test("サイト設定ビュー: タイル並びはお問い合わせメール→予約→分析→アクセス解析→業種選択＋お店の機能→容量・転送量→独自ドメイン→本番・試作→削除", () => {
  const settings = between('id="siteSettingsView"', 'id="sitePosView"');
  for (const id of ["domainCard", "contactCard", "analyticsCard", "shopToggleCard", "shopEnabledBtn", "industryCard", "siteIndustry",
      "shopReserveSection", "shopStaffSection", "shopAnalyticsSection", "mediaTransferCard", "siteKindCard", "deleteSiteCard", "deleteSiteBtn"]) {
    assert.match(settings, new RegExp(`id="${id}"`), id);
  }
  // タイルの並び（TILE_GROUPSの定義順）
  const groups = html.slice(html.indexOf("const TILE_GROUPS"), html.indexOf("shopPanePos: null"));
  const order = ["contactCard", "shopReserveSection", "shopAnalyticsSection", "analyticsCard",
    "industryShopCard", "mediaTransferCard", "domainCard", "siteKindCard", "deleteSiteCard"];
  for (let i = 1; i < order.length; i++) {
    assert.ok(groups.indexOf(`"${order[i]}"`) > groups.indexOf(`"${order[i - 1]}"`), order[i]);
  }
  // 業種選択とお店の機能は1タイルで両パネルが一緒に出る
  assert.match(groups, /industryShopCard", label: "業種選択・お店の機能", panels: \["industryCard", "shopToggleCard"\]/);
  // 担当スタッフは単独タイルでなく予約セクションの中
  assert.doesNotMatch(groups, /shopStaffSection/);
  const at = id => settings.indexOf(`id="${id}"`);
  assert.ok(at("shopReserveSection") < at("shopStaffSection"));
  assert.ok(at("shopStaffSection") < at("shopAnalyticsSection"));
  // POSまわりはサイト設定に置かない
  for (const id of ["shopCard", "shopItemsSection", "shopSeatSection", "shopQrSection", "shopScreenEditSection", "shopConnectSection", "shopStampSection"]) {
    assert.doesNotMatch(settings, new RegExp(`id="${id}"`), id);
  }
  assert.doesNotMatch(settings, /id="pageList"/);
  assert.doesNotMatch(settings, /id="previewFrame"/);
});

test("POSビュー: 画面編集・QR・席・商品・カード決済・オプション。予約QRはサイト設定側", () => {
  const pos = between('id="sitePosView"', '<!-- コンソール内Base一覧');
  for (const id of ["posOffNote", "shopCard", "shopPaneTabs", "shopScreenEditSection", "shopQrSection",
      "shopSeatSection", "shopItemsSection", "shopConnectSection", "connectStartBtn", "shopPaneOptions", "shopStampSection"]) {
    assert.match(pos, new RegExp(`id="${id}"`), id);
  }
  assert.match(pos, /レシートプリンターの選び方/);
  assert.match(pos, /data-shop-pane="pos"[^>]*>POS・モバイルオーダー<\/button>/);
  assert.match(pos, /data-shop-pane="options"[^>]*>オプション<\/button>/);
  assert.doesNotMatch(pos, /data-shop-pane="basic"/);
  // 標準セット等の見本セットは無い
  assert.doesNotMatch(html, /標準セット|夜の店セット|元気カラフルセット|POS Base書庫|モバイルオーダー側Base書庫/);
  // 予約管理・予約フォームのQRはサイト設定の予約欄（shopReserveUrls）へ
  assert.match(html, /\$\("shopReserveUrls"\)\.innerHTML = allowsQr\("reservation"\)/);
});
