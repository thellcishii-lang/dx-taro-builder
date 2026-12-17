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

test("サイト詳細: 編集とサイト設定の切替タブがある", () => {
  assert.match(html, /class="site-tabs"/);
  assert.match(html, /id="siteEditTabBtn"[^>]*>編集<\/button>/);
  assert.match(html, /id="siteSettingsTabBtn"[^>]*>サイト設定<\/button>/);
  assert.match(html, /function setSiteTab\(tab\)/);
  // サイトを開いたら編集から始まる
  assert.match(html, /setSiteTab\("edit"\);\s*\n\s*show\("siteView"\);/);
});

test("編集ビューはページ・プレビュー・公開まわりだけ", () => {
  const edit = between('id="siteEditView"', 'id="siteSettingsView"');
  assert.match(edit, /id="pageList"/);
  assert.match(edit, /id="editorCard"/);
  assert.match(edit, /id="previewFrame"/);
  assert.match(edit, /id="versionList"/);
  assert.doesNotMatch(edit, /id="domainCard"/);
  assert.doesNotMatch(edit, /id="shopCard"/);
  assert.doesNotMatch(edit, /id="siteIndustry"/);
});

test("サイト設定ビュー: ドメイン→お問い合わせ→お店機能ボタン→業種選択→3分類", () => {
  const settings = between('id="siteSettingsView"', '<!-- コンソール内Base一覧');
  for (const id of ["domainCard", "contactCard", "shopToggleCard", "shopEnabledBtn", "industryCard", "siteIndustry", "shopCard", "connectStartBtn", "deleteSiteBtn"]) {
    assert.match(settings, new RegExp(`id="${id}"`), id);
  }
  assert.match(settings, /レシートプリンターの選び方/);
  // 上からの順番: 独自ドメイン申し込み→お問い合わせ設定→お店の機能→業種選択
  const at = id => settings.indexOf(`id="${id}"`);
  assert.ok(at("domainCard") < at("contactCard"));
  assert.ok(at("contactCard") < at("shopToggleCard"));
  assert.ok(at("shopToggleCard") < at("industryCard"));
  assert.ok(at("industryCard") < at("shopPaneTabs"));
  // 3分類: 基本設定に予約・分析・カード決済・削除
  const basicPane = settings.slice(at("shopPaneBasic"), at("shopPanePos"));
  for (const id of ["shopReserveSection", "shopAnalyticsSection", "shopConnectSection", "deleteSiteCard"]) {
    assert.ok(basicPane.includes(`id="${id}"`), id);
  }
  assert.doesNotMatch(settings, /id="pageList"/);
  assert.doesNotMatch(settings, /id="previewFrame"/);
});
