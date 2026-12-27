const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "../../public/admin.html"), "utf8");

function pageBlock(name) {
  const start = html.indexOf(`data-admin-page="${name}"`);
  assert.ok(start >= 0, `page ${name} exists`);
  const next = html.indexOf("data-admin-page=", start + 1);
  return html.slice(start, next >= 0 ? next : html.indexOf("</section>", start));
}

test("運営画面: 上に項目を並べ、それぞれページで表示する", () => {
  const nav = html.slice(html.indexOf('id="adminNav"'), html.indexOf('id="dashErr"'));
  const labels = ["メイン", "契約ユーザー", "申し込み", "ドメイン申し込み", "サイト", "問い合わせ", "エラー"];
  let pos = -1;
  for (const label of labels) {
    const i = nav.indexOf(`>${label}</button>`);
    assert.ok(i > pos, `nav order: ${label}`);
    pos = i;
  }
  // 各ページにその項目の中身だけが入る
  assert.ok(pageBlock("users").includes('id="userList"'));
  assert.ok(pageBlock("apps").includes('id="appList"'));
  assert.ok(pageBlock("domains").includes('id="domainList"'));
  assert.ok(pageBlock("sites").includes('id="siteList"'));
  assert.ok(pageBlock("inquiries").includes('id="inquiryList"'));
  assert.ok(pageBlock("errors").includes('id="errorList"'));
  // 最初はメイン以外隠れている（下に伸びない）
  for (const name of ["users", "apps", "domains", "sites", "inquiries", "errors"]) {
    assert.ok(html.includes(`class="admin-page hidden" data-admin-page="${name}"`), `${name} hidden initially`);
  }
});

test("運営画面: メインに戻れて、メインに集計とキー管理が残る", () => {
  const main = pageBlock("main");
  assert.ok(main.includes('id="statsGrid"'));
  assert.ok(main.includes('id="opKeyList"'));
  assert.ok(main.includes('id="testNotifyBtn"'));
  // 各ページにメインへ戻る入口がある
  assert.equal((html.match(/← メインに戻る/g) || []).length, 6);
  assert.ok(html.includes("function showAdminPage(name, keepHash){"));
  assert.ok(html.includes('data-admin-nav="main"'));
});
