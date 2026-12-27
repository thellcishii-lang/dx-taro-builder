const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "../../public/admin.html"), "utf8");

test("運営キー: 発行されたキーは平文で出っ放しにならない", () => {
  // 発行キー欄は伏せ字（password型）で、目のマークで明示的に表示した時だけ見える
  assert.ok(html.includes('<input type="password" id="newKeyValue" readonly autocomplete="off">'));
  assert.ok(!html.includes('<input type="text" id="newKeyValue"'));
  assert.ok(html.includes('data-pw-eye="newKeyValue"'));
  // 出す時は必ず伏せ字に戻してから出す（発行・再発行の両経路）
  assert.ok(html.includes("function showNewKey(v){"));
  assert.ok(html.includes('input.type = "password";'));
  assert.ok(html.includes('showNewKey(r.apiKey || "");'));
  assert.ok(html.includes("showNewKey(data.apiKey);"));
  // 隠すボタンで値も消える
  assert.ok(html.includes('id="hideNewKeyBtn"'));
  assert.ok(html.includes("function hideNewKey(){"));
  assert.ok(html.includes('input.value = "";'));
});

test("運営キー: キー変更の時に現在のキーを入力欄へ入れない", () => {
  assert.ok(!html.includes('$("keyInput").value = apiKey;'));
  assert.ok(html.includes('$("keyInput").value = "";'));
});
