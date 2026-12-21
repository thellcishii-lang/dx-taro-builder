// P-33「カードホバー」の静的テスト。見本ページ・部品登録・ai-manualが
// 揃っていることを確認する。実ネットワークには触らない。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const page = fs.readFileSync(path.join(__dirname, "../../public/card-hover.html"), "utf8");
const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("見本ページに餃子カードの見本と貼るCSSがある", () => {
  assert.ok(page.includes("P-33 カードホバー"));
  for (const name of ["揚げ餃子", "水餃子", "焼き餃子", "蒸し餃子"]) {
    assert.ok(page.includes(name), name);
  }
  // 世界の餃子川越店と同じ動き: カードが浮いて画像が1.08倍
  assert.ok(page.includes("translateY(-8px) scale(1.015)"));
  assert.ok(page.includes("scale(1.08)"));
  assert.ok(page.includes("@media (hover:hover) and (pointer:fine)"));
  assert.ok(page.includes("prefers-reduced-motion:reduce"));
  assert.ok(page.includes(".card:active{transform:scale(.98)}"));
  assert.ok(page.includes('id="copyBtn"'));
});

test("部品カタログにP-33カードホバーが登録され、見本ページを指す", () => {
  assert.ok(index.includes('["P-33","カードホバー"'));
  assert.ok(index.includes('"/card-hover.html"'));
  assert.ok(index.includes('"/font-catalog.html"'));
});

test("ai-manualにP-33の付け方がある", () => {
  assert.ok(manual.includes("P-33「カードホバー」"));
  assert.ok(manual.includes("card-hover.html"));
  assert.ok(manual.includes("scale(1.08)"));
  assert.ok(manual.includes("hover:hover"));
});
