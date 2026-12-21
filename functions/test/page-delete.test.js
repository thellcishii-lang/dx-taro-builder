// AI窓口のページ削除の静的テスト。実Firestoreには触らない。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const api = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("API: DELETE /sites/{siteId}/pages/{pageId} がある", () => {
  assert.ok(api.includes('r[2] === "pages" && r.length === 4 && req.method === "DELETE"'));
  assert.ok(api.includes("await pageRef.delete()"));
  // 無いページは page_not_found（PATCHと同じ）
  assert.ok(api.includes('error: "page_not_found"'));
});

test("マニュアル: ページ削除は明示の指示があるときだけと書いてある", () => {
  assert.ok(manual.includes("DELETE /sites/{siteId}/pages/{pageId}"));
  assert.ok(manual.includes("ページ削除（ユーザーの明示の指示があるときだけ"));
});
