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

test("サイト設定ビューに業種・ドメイン・お店機能・削除が集まる", () => {
  const settings = between('id="siteSettingsView"', '<!-- コンソール内Base一覧');
  assert.match(settings, /id="industryCard"/);
  assert.match(settings, /id="siteIndustry"/);
  assert.match(settings, /id="domainCard"/);
  assert.match(settings, /id="shopCard"/);
  assert.match(settings, /id="connectStartBtn"/);
  assert.match(settings, /レシートプリンターの選び方/);
  assert.match(settings, /id="deleteSiteBtn"/);
  // 削除は長いお店機能カードの後ろに埋もれさせず、業種カードの直下に置く
  const industryAt = settings.indexOf('id="industryCard"');
  const deleteAt = settings.indexOf('id="deleteSiteCard"');
  const shopAt = settings.indexOf('id="shopCard"');
  assert.ok(industryAt >= 0 && deleteAt > industryAt && shopAt > deleteAt);
  assert.doesNotMatch(settings, /id="pageList"/);
  assert.doesNotMatch(settings, /id="previewFrame"/);
});
