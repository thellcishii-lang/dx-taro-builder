const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "../../public/admin.html"), "utf8");

test("運営キー: 発行されたキーは平文で出っ放しにならない", () => {
  // 発行キー欄は伏せ字（password型）で、目のマークで明示的に表示した時だけ見える
  assert.ok(html.includes('<input type="password" id="newKeyValue" readonly autocomplete="new-password" spellcheck="false">'));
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

test("運営キー: キー一覧にハッシュを出さない", () => {
  // 長いハッシュ文字列が画面にもDOM属性にも出ない（キー本体に見えるため）
  assert.ok(!html.includes("esc(k.digest)"));
  assert.ok(!html.includes('class="muted mono">\' + esc(k.digest)'));
  assert.ok(html.includes("data-revoke-idx"));
  assert.ok(html.includes("opKeysCache"));
});

test("運営キー: 発行キーは60秒で自動的に消え、移動・再読み込みでも消える", () => {
  assert.ok(html.includes("newKeyTimer = setTimeout(hideNewKey, 60000);"));
  assert.ok(html.includes('if(name !== "main") hideNewKey();'));
  assert.ok(html.includes("async function connect(){\n  hideNewKey();"));
  assert.ok(html.includes('document.addEventListener("visibilitychange"'));
  // コピーは伏せ字のままできる
  assert.ok(html.includes('id="copyNewKeyBtn"'));
  assert.ok(html.includes("navigator.clipboard.writeText(v)"));
});

test("運営キー: 目のマークで表示しても10秒で伏せ字に戻る", () => {
  assert.ok(html.includes("maskTimer = setTimeout(mask, 10000);"));
  // 接続画面の入力欄は空で出し、ブラウザの自動入力も避ける
  assert.ok(html.includes('<input type="password" id="keyInput" autocomplete="new-password"'));
  assert.ok(html.includes('<input type="password" id="setupTokenInput" autocomplete="new-password"'));
  assert.ok(html.includes('$("setupTokenInput").value = "";'));
});
