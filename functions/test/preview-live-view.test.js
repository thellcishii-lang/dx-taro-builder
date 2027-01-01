// プレビュー共有が「AIと同じ画面を見ている」形であることのテスト。
// 2026-12-27: 部品カタログを閉じているのに参照に残っていて、スクロール位置も
// 今見えている範囲もAIには分からなかった。今の状態（view / windows）を常時出し、
// 閉じた参照は状態から消える形にする。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const functionsIndex = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("iframe側が今見えている範囲（スクロール・見出し・文字）を親へ知らせる", () => {
  assert.ok(index.includes("function viewInfo(){"));
  assert.ok(index.includes('type: "dx-taro-preview-view"'));
  assert.ok(index.includes("scrollPercent:"));
  assert.ok(index.includes("visibleHeadings:"));
  assert.ok(index.includes("visibleTexts:"));
  // スクロール・リサイズ・読み込み直後にも知らせる
  assert.ok(index.includes("sendView();"));
  assert.ok(index.includes('window.addEventListener("resize", sendView);'));
});

test("親は今の画面と窓の開閉を preview-state に常時書く", () => {
  assert.ok(index.includes('if(e.data.type === "dx-taro-preview-view"){'));
  assert.ok(index.includes("previewView = { ...view, capturedAt:"));
  assert.ok(index.includes("libraryView = { ...view, capturedAt:"));
  assert.ok(index.includes("windows: {"));
  assert.ok(index.includes("open: libraryOpen,"));
  assert.ok(index.includes('showing: libraryOpen ? (libraryDetail ? "detail" : "list") : null,'));
  assert.ok(index.includes('open: $("colorPopup").classList.contains("show"),'));
  assert.ok(index.includes("frameWidth: frame ? frame.clientWidth : null,"));
  assert.ok(index.includes("consoleWidth: window.innerWidth,"));
  assert.ok(index.includes("tabVisible: document.visibilityState === \"visible\","));
  // 窓の開閉は監視してすぐ書き、15秒ごとに鮮度を更新する
  assert.ok(index.includes("new MutationObserver(() => schedulePreviewStateWrite())"));
  assert.ok(index.includes("}, 15000);"));
});

test("閉じた参照は状態から消える（部品カタログを閉じたら参照に残らない）", () => {
  assert.ok(index.includes("reference: libraryOpen && libraryDetail && reference ? {"));
  assert.ok(index.includes("selectedPart: libraryOpen ? selectedPart : null,"));
  const close = index.slice(index.indexOf("function closeLibraryPopup(){"));
  assert.ok(close.slice(0, 1200).includes("reference = null;"));
  assert.ok(close.slice(0, 1200).includes("partsView = null;"));
  // 一覧に戻る（openLibrary）でも前の参照は消える
  const open = index.slice(index.indexOf("async function openLibrary(kind){"));
  assert.ok(open.slice(0, 600).includes("reference = null;"));
});

test("部品カタログの棚・項目が届いたら windows に入る", () => {
  assert.ok(index.includes('if(e.data.type === "dx-taro-parts-view" && fromLibrary){'));
  assert.ok(index.includes("shelf: partsView,"));
  // 公開カタログとtesto側カタログの両方の送信を受ける
  assert.ok(index.includes('e.origin !== "https://dx-taro.com" && e.origin !== "https://dx-taro.web.app"'));
  assert.ok(index.includes("shelfLabel: e.data.shelfLabel"));
  assert.ok(index.includes("itemName: e.data.itemName"));
});

test("functions は view / windows / 鮮度を落とさず返す", () => {
  assert.ok(functionsIndex.includes("view: d.view ?? null,"));
  assert.ok(functionsIndex.includes("windows: d.windows ?? null,"));
  assert.ok(functionsIndex.includes("capturedAt: d.capturedAt ?? null,"));
  assert.ok(functionsIndex.includes("ageSec:"));
  assert.ok(functionsIndex.includes("siteName: d.siteName ?? null,"));
});

test("ai-manual が今の画面の読み方と、閉じたら消える事を説明している", () => {
  assert.ok(manual.includes("visibleHeadings"));
  assert.ok(manual.includes("scrollPercent"));
  assert.ok(manual.includes("windows.library.open"));
  assert.ok(manual.includes("ポップアップを閉じると <code>reference</code> は null"));
  assert.ok(!manual.includes("ポップアップを閉じても <code>reference</code> は残ります"));
});

// ガード内の viewInfo を実際に動かす（中盤を見ている状態）。
function loadViewInfo(nodes, scrollY) {
  const start = index.indexOf("    function elPath(el){");
  const end = index.indexOf("    function highlight(el, on){");
  assert.ok(start > 0 && end > start);
  const code = index.slice(start, end);
  const sandbox = {
    innerWidth: 1000,
    innerHeight: 800,
    window: { scrollX: 0, scrollY, parent: { postMessage() {} } },
    document: {
      documentElement: { scrollWidth: 1000, scrollHeight: 8000 },
      body: { scrollWidth: 1000, scrollHeight: 8000 },
      querySelectorAll: () => nodes,
    },
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    setTimeout,
    clearTimeout,
  };
  sandbox.window.scrollX = 0;
  vm.createContext(sandbox);
  vm.runInContext(code + "\nthis.viewInfo = viewInfo;", sandbox);
  return sandbox.viewInfo;
}

function fakeEl(tag, text, rect) {
  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id: "",
    className: "",
    innerText: text,
    textContent: text,
    childElementCount: 0,
    parentElement: null,
    children: [],
    style: {},
    getBoundingClientRect: () => ({
      left: rect.left, top: rect.top, width: rect.width, height: rect.height,
      right: rect.left + rect.width, bottom: rect.top + rect.height,
    }),
  };
}

test("viewInfo は中盤のスクロール％と今見えている見出しを返す", () => {
  const heading = fakeEl("h2", "お店のサイトが、広告になる！",
    { left: 80, top: 120, width: 840, height: 60 });
  const body = fakeEl("p", "今日の入荷も、特売も、その日の朝にサイトへ掲載！",
    { left: 80, top: 200, width: 840, height: 40 });
  const hero = fakeEl("h1", "一日は、市場から始まる。",
    { left: 80, top: -2300, width: 840, height: 80 });
  const viewInfo = loadViewInfo([hero, heading, body], 2400);
  const view = viewInfo();
  assert.equal(view.scrollY, 2400);
  // 2400 / (8000-800) = 33.3%
  assert.equal(view.scrollPercent, 33.3);
  assert.equal(view.pageHeight, 8000);
  assert.equal(view.viewportWidth, 1000);
  assert.equal(view.visibleHeadings.map((e) => e.text).join("|"),
    "お店のサイトが、広告になる！");
  assert.ok(view.visibleTexts.some((e) => e.text.includes("今日の入荷")));
  assert.ok(!view.visibleTexts.some((e) => e.text.includes("一日は")));
});

test("保存前に undefined を null に寄せる（Firestoreが書き込み全体を弾かない）", () => {
  assert.ok(index.includes("function stripUndefined(v){"));
  assert.ok(index.includes("stripUndefined(state)"));
});

test("マウス・タッチ位置をリアルタイム共有する", () => {
  assert.ok(index.includes('type: "dx-taro-preview-pointer"'));
  assert.ok(index.includes('"previewState", "cursor"'));
  assert.ok(index.includes("sharedCursorLarge"));
  assert.ok(index.includes("touchmove"));
  assert.ok(functionsIndex.includes("cursor,"));
});
