// サイト削除後は一覧へ戻り、削除済みサイトが一覧に出ないことの静的テスト。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const handler = index.slice(index.indexOf('$("deleteSiteBtn").onclick'), index.indexOf('$("publishBtn").onclick'));

test("削除成功後は再取得を待たず一覧へ戻って先頭を表示する", () => {
  assert.ok(handler.includes('await deleteSiteTree("sites", deletedId);'));
  assert.ok(handler.indexOf('show("sitesView")') < handler.indexOf("await loadSites()"));
  assert.ok(handler.includes("window.scrollTo(0, 0)"));
  assert.ok(handler.includes("if(largePreviewOpen) closeLargePreview();"));
});

test("戻った一覧に削除済みサイトが出ない", () => {
  assert.ok(index.includes('data-site-item="${s.id}"'));
  assert.ok(handler.includes("sites = sites.filter(s => s.id !== deletedId);"));
  assert.ok(handler.includes('document.querySelector(`[data-site-item="${deletedId}"]`)?.remove();'));
  // 最後に再取得して一覧を最新化する
  assert.ok(handler.includes("await loadSites();"));
});
