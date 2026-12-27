// コンソール内・部品カタログ（編集／大きいプレビューから開く）の静的テスト。
// 実Firestore・実動画には触らない。public/index.html と ai-manual.html の
// 必要な配線が入っていることを確認する。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("編集プレビューと大きいプレビューの下に書庫ボタンがあり、部品はポップアップで開く", () => {
  assert.equal(index.split('data-open-library="parts"').length - 1, 2);
  for (const id of ["libraryPopup", "libraryList", "libraryPartStage", "closeLibraryBtn"]) {
    assert.ok(index.includes(`id="${id}"`), id);
  }
});

test("部品は字体別枠を除く全32件で、動画URLは公開カタログのassets", () => {
  // 字体カタログは部品番号を持たない別枠なので数に入らない。
  // カードホバーはP-32（字体が別枠になった穴を埋めて繰り上げ、2026-12-22）
  const ids = [...index.matchAll(/\["(P-\d\d)"/g)].map(m => m[1]);
  assert.deepEqual(ids, Array.from({ length: 32 }, (_, i) => `P-${String(i + 1).padStart(2, "0")}`));
  assert.ok(index.includes("https://dx-taro.com/parts/assets/"));
  // カード一覧ではなく、公開サイトをそのままフルで埋め込む
  assert.ok(index.includes('const PARTS_SITE_URL = "https://dx-taro.com/parts/?embed=1";'));
  assert.ok(index.includes("openLibraryPartsSite"));
  assert.ok(index.includes("fresh.src = cacheBustUrl(PARTS_SITE_URL)"));
  assert.ok(!index.includes('class="cp-video"'));
  assert.ok(!index.includes("renderLibraryPartsList"));
  // 中で部品をクリックしたら postMessage で selectedPart に入る（origin照合つき）
  assert.ok(index.includes('"dx-taro-part-selected"'));
  assert.ok(index.includes('e.origin !== "https://dx-taro.com"'));
  assert.ok(index.includes("このやつ付けて"));
});

test("選んだ部品はpreview-stateのselectedPartに入る", () => {
  assert.ok(index.includes("let selectedPart = null"));
  assert.ok(index.includes("selectedPart: libraryOpen ? selectedPart : null,"));
  assert.ok(index.includes("reference: libraryOpen && libraryDetail && reference ? {"));
  assert.ok(index.includes("schedulePreviewStateWrite()"));
});

test("AIマニュアルにselectedPartと「このやつ付けて」の作法がある", () => {
  assert.ok(manual.includes("<code>selectedPart</code>"));
  assert.ok(manual.includes("このやつ付けて"));
  assert.ok(manual.includes("preview-state"));
});

test("部品ポップアップのヘッダーは細い1行で、説明帯を被せない", () => {
  assert.ok(index.includes("library-detail-bar slim") || index.includes('bar.classList.add("slim")'));
  assert.ok(index.includes(".library-detail-bar.slim{ flex-wrap:nowrap; padding:3px 10px;"));
  // 説明文の帯は出さない（見本表示中の戻るボタンだけ）。題字は出す
  assert.ok(!index.includes("サイトのまま表示中。部品をクリックすると選択され"));
  assert.ok(index.includes('bar.classList.toggle("hidden", !sampleBtn);'));
  assert.ok(!index.includes('$("libraryTitle").classList.toggle("hidden", kind === "parts")'));
  assert.ok(!index.includes("操作を開く"));
});
