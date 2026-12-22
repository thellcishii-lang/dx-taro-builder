const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const api = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const consoleHtml = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

const ACTIONS = [
  "open-large-preview", "close-large-preview", "open-site-list", "switch-tab",
  "switch-shop-pane", "open-page", "set-device", "open-library", "close-library",
  "open-image-editor", "close-image-editor", "scroll-to",
];

test("画面操作: APIが全actionを受け付け、値を検証する", () => {
  for (const a of ACTIONS) assert.ok(api.includes(`"${a}"`), a);
  assert.match(api, /tab: \["edit", "settings", "pos"\]/);
  assert.match(api, /library: \["base", "parts", "my"\]/);
  assert.match(api, /device: \["pc", "tablet", "phone"\]/);
  assert.match(api, /"reservation"/);
  assert.match(api, /"card-payment"/);
  assert.match(api, /open-page には pageId が必要です/);
});

test("画面操作: コンソールが全actionを実行し、古い指示は再生しない", () => {
  assert.match(consoleHtml, /executePreviewCommand/);
  for (const a of ACTIONS) assert.ok(consoleHtml.includes(`"${a}"`), a);
  assert.match(consoleHtml, /AI_COMMAND_SECTIONS/);
  assert.match(consoleHtml, /ai-command-highlight/);
  assert.match(consoleHtml, /Date\.now\(\) - ms > 120000/);
  // AIが作った直後で手元の一覧に無いページは、読み直してから切り替える
  assert.match(consoleHtml, /!currentPages\.some\(p => p\.id === d\.pageId\)/);
  // 後から来た新しい指示を、読み込み待ちの古い指示で上書きしない
  assert.match(consoleHtml, /const superseded = \(\) =>/);
});

test("画面操作: 説明書に全部AIができることと安全範囲がある", () => {
  assert.match(manual, /コンソールの表示操作は全部、あなた（AI）ができます/);
  assert.match(manual, /予約の設定どこ/);
  assert.match(manual, /削除・解約・課金などの実行は画面操作では行いません/);
  assert.match(manual, /画面を勝手に動かす断りは最初だけ/);
});

test("画面操作: 画像編集画面をimageId/labelで直接開ける", () => {
  assert.match(api, /"open-image-editor": \{ scope: \["site", "shop"\] \}/);
  assert.match(api, /open-image-editor には imageId か label/);
  assert.match(api, /image_ambiguous/);
  assert.match(api, /image_not_found/);
  assert.match(consoleHtml, /case "open-image-editor"/);
  assert.match(consoleHtml, /await openImageEditor\(img\)/);
  assert.match(consoleHtml, /case "close-image-editor"/);
  assert.match(manual, /open-image-editor/);
  assert.match(manual, /ボタンを押すよう案内せず/);
});
