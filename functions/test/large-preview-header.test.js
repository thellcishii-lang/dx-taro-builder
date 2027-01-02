// 大きいプレビューのヘッダー配置の静的テスト。
// 細い1行（大きいプレビュー＋ページ＋現在ページ名、道具は一番右）で、
// ページ一覧は「ページ」ボタンのアコーディオンで下に展開するツリー表示。
// 閉じている間はプレビューの見える範囲が最大になる。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

test("大きいプレビューは1行ヘッダーで道具が一番右", () => {
  const bar = index.slice(index.indexOf('<div class="large-bar">'), index.indexOf('<div class="large-stage"'));
  const rowAt = bar.indexOf('class="large-bar-row"');
  const treeAt = bar.indexOf('id="largePageTree"');
  assert.ok(rowAt !== -1 && treeAt > rowAt, "ツリーは行の下");
  // 行の中の順: 見出し → ページボタン → 現在ページ名 → 道具（右端）
  const order = ["<h2>大きいプレビュー</h2>", 'id="largePageToggle"', 'id="largePreviewTitle"',
    'class="large-spacer"', 'id="pickHint"', 'class="large-tools"',
    'id="pickModeBtn"', 'id="rangeModeBtn"', 'id="shapeToolsToggle"', 'id="colorModeBtn"', 'id="closeLargePreviewBtn"'];
  let prev = rowAt;
  for (const token of order) {
    const at = bar.indexOf(token);
    assert.ok(at > prev && at < treeAt, token);
    prev = at;
  }
  // 旧2段構成のタブ列は無い
  assert.ok(!bar.includes("largePreviewTabs"));
  assert.ok(!index.includes('class="large-pages"'));
});

test("ページ一覧は既定で閉じたアコーディオン", () => {
  assert.ok(index.includes('id="largePageToggle" aria-expanded="false" aria-controls="largePageTree"'));
  assert.ok(index.includes('class="large-page-tree hidden" id="largePageTree"'));
  assert.ok(index.includes("let largePageTreeOpen = false;"));
  // 開くたび・閉じるときに畳む。ページを選んだら畳む
  assert.ok(index.includes('$("largePageToggle").onclick = () => setLargePageTreeOpen(!largePageTreeOpen);'));
  assert.ok(index.includes('if(b.closest("#largePageTree")) setLargePageTreeOpen(false);'));
  const open = index.slice(index.indexOf("function openLargePreview()"), index.indexOf("function closeLargePreview()"));
  assert.ok(open.includes("setLargePageTreeOpen(false);"));
});

test("図形系3つは「図形」ボタンのアコーディオンで下に落ちる", () => {
  const bar = index.slice(index.indexOf('<div class="large-bar">'), index.indexOf('<div class="large-stage"'));
  const row = bar.slice(bar.indexOf('class="large-bar-row"'), bar.indexOf('id="largeShapeTools"'));
  // 上部の行には図形系を並べず「図形」ボタンだけ
  assert.ok(row.includes('id="shapeToolsToggle" aria-expanded="false" aria-controls="largeShapeTools"'));
  for (const id of ["sketchModeBtn", "sketchClearBtn", "shapeModeBtn", "threeDModeBtn"]) {
    assert.ok(!row.includes(`id="${id}"`), id + " は上部に無い");
  }
  // アコーディオンの中にスケッチ・図形変形・3D変形（とスケッチを消す）
  const panel = bar.slice(bar.indexOf('id="largeShapeTools"'), bar.indexOf('id="largePageTree"'));
  assert.ok(bar.includes('class="large-shape-tools hidden" id="largeShapeTools"'));
  const order = ['id="sketchModeBtn"', 'id="sketchClearBtn"', 'id="shapeModeBtn"', 'id="threeDModeBtn"'];
  let prev = -1;
  for (const token of order) {
    const at = panel.indexOf(token);
    assert.ok(at > prev, token);
    prev = at;
  }
  // 既定は閉。ボタンで開閉し、道具を使い始めたら開いて止めるボタンが見える
  assert.ok(index.includes("let largeShapeToolsOpen = false;"));
  assert.ok(index.includes('$("shapeToolsToggle").onclick = () => setLargeShapeToolsOpen(!largeShapeToolsOpen);'));
  assert.equal((index.match(/if\(on\) setLargeShapeToolsOpen\(true\); else refreshShapeToolsButton\(\);/g) || []).length, 3);
  // 使用中は「図形」ボタン自体が橙になる
  assert.ok(index.includes("const active = sketchMode || shapeMode || threeDMode;"));
  assert.ok(/\.large-shape-tools\{[^}]*justify-content:flex-end;/.test(index));
});

test("ツリーは分岐線つきで階層が目視できる", () => {
  // 縦線・横線の分岐
  assert.ok(/\.lp-tree ul::before\{[^}]*border-left:/.test(index));
  assert.ok(/\.lp-tree ul > li::before\{[^}]*border-top:/.test(index));
  // パス階層から入れ子ツリーを描く
  assert.ok(index.includes("function largeTreeNodeHtml(node)"));
  assert.ok(index.includes("function renderLargePageTree(root)"));
  assert.ok(index.includes('`<ul>${[...node.children.values()].map(largeTreeNodeHtml).join("")}</ul>`'));
  // フォルダの開閉キー収集（小さいプレビューがタブ表示でも効く）
  assert.ok(index.includes("function collectFolderKeys(node)"));
});

test("ヘッダーは細く、道具は右端固定のCSS", () => {
  assert.ok(/\.large-bar-row\{[^}]*flex-wrap:nowrap;/.test(index));
  assert.ok(/\.large-bar-row\{[^}]*padding:5px 12px;/.test(index));
  assert.ok(/\.large-tools\{ flex:none;[^}]*justify-content:flex-end;/.test(index));
  assert.ok(/\.large-tools button\{ flex:none; white-space:nowrap; \}/.test(index));
  assert.ok(/\.large-page-tree\{[^}]*max-height:min\(46vh,430px\); overflow:auto;/.test(index));
});

test("小さいプレビューのタブは横スクロールのまま", () => {
  assert.ok(index.includes('<span id="previewTabs" class="preview-tabs"></span>'));
  assert.ok(/\.preview-tabs\{[^}]*flex-wrap:nowrap; overflow-x:auto;/.test(index));
  assert.ok(index.includes(".preview-tabs:has(.page-tree-wrap){ overflow:visible; }"));
});
