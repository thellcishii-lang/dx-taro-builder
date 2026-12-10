// 大きいプレビューのヘッダー配置の静的テスト。
// ページが増えても場所指定などの道具ボタンがずれないこと:
// 上段=ページタブ（横スクロール）、下段=道具ボタン（右端固定）。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

test("大きいプレビューは上段タブ・下段道具の2段構成", () => {
  const bar = index.slice(index.indexOf('<div class="large-bar">'), index.indexOf('<div class="large-stage"'));
  const pagesAt = bar.indexOf('class="large-pages"');
  const toolsAt = bar.indexOf('class="large-tools"');
  assert.ok(pagesAt !== -1 && toolsAt !== -1 && pagesAt < toolsAt);
  // タブは上段、道具ボタンは下段
  assert.ok(bar.indexOf('id="largePreviewTabs"') < toolsAt);
  for (const id of ["pickModeBtn", "rangeModeBtn", "colorModeBtn", "closeLargePreviewBtn"]) {
    assert.ok(bar.indexOf(`id="${id}"`) > toolsAt, id);
  }
  // ヒントは道具より前に置き、右端固定を邪魔しない
  assert.ok(bar.indexOf('id="pickHint"') > toolsAt);
  assert.ok(bar.indexOf('id="pickHint"') < bar.indexOf('id="pickModeBtn"'));
});

test("タブは横スクロール、道具は右端固定のCSS", () => {
  assert.ok(index.includes(".large-bar{ flex:none; display:flex; flex-direction:column;"));
  assert.ok(/\.preview-tabs\{[^}]*flex-wrap:nowrap; overflow-x:auto;/.test(index));
  assert.ok(/\.preview-tabs > button\{ flex:none; white-space:nowrap; \}/.test(index));
  assert.ok(/\.large-tools\{[^}]*justify-content:flex-end;/.test(index));
  assert.ok(/\.large-tools button\{ flex:none; white-space:nowrap; \}/.test(index));
  assert.ok(/#pickHint\{ margin-right:auto;/.test(index));
  // ツリー選択のドロップダウンがスクロール領域で切れない
  assert.ok(index.includes(".preview-tabs:has(.page-tree-wrap){ overflow:visible; }"));
});

test("小さいプレビューのタブも横スクロール", () => {
  assert.ok(index.includes('<span id="previewTabs" class="preview-tabs"></span>'));
  assert.ok(index.includes('<span id="largePreviewTabs" class="preview-tabs"></span>'));
});
