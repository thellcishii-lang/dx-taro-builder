// 自由範囲指定がAIに共有できることのテスト。
// 2026-12-20: 中盤の緑セクション「お店のサイトが、広告になる！」を範囲指定しても、
// preview-state には表示範囲の％（x/y/w/h）しか無く、AIにはページのどこか分からなかった。
// range にはスクロール位置・ページ全体の％・範囲内の見出しや本文を載せる。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const functionsIndex = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("範囲指定の確定でスクロール位置を添え、iframeへ中身を問い合わせる", () => {
  assert.ok(index.includes("scrollX: Math.round(scroll.x || 0),"));
  assert.ok(index.includes("scrollY: Math.round(scroll.y || 0),"));
  assert.ok(index.includes("const scroll = isPopup ? libraryScroll : frameScroll.largePreviewFrame;"));
  assert.ok(index.includes('{ type: "dx-taro-preview-range-query", requestId, range: sel }'));
  // 既存の x/y/w/h（表示範囲の％）は互換のためそのまま残す
  assert.ok(index.includes("x: Math.round(left / layer.offsetWidth * 100),"));
  assert.ok(index.includes("y: Math.round(top / layer.offsetHeight * 100),"));
});

test("iframe側ガードが範囲情報（ページ全体の％と範囲内の要素）を返す", () => {
  assert.ok(index.includes('if(d.type === "dx-taro-preview-range-query" && d.range){'));
  assert.ok(index.includes('type: "dx-taro-preview-range-info"'));
  assert.ok(index.includes("function rangeInfo(range){"));
  assert.ok(index.includes("pageX: pagePct(left + window.scrollX, doc.w)"));
  assert.ok(index.includes("pageY: pagePct(top + window.scrollY, doc.h)"));
  assert.ok(index.includes('"h1,h2,h3,h4,h5,h6,p,li,a,button,figcaption,blockquote,td,th,section,article,header,footer,main,div,span"'));
  // 場所指定（elements）にもページ全体の位置が付く
  assert.ok(index.includes("pageX: pagePct(r.left + window.scrollX, doc.w)"));
});

test("親は範囲情報の返事を range / reference.range に合流して共有し直す", () => {
  assert.ok(index.includes('if(e.data.type === "dx-taro-preview-range-info"){'));
  assert.ok(index.includes("rangeSelection = { ...rangeSelection, ...info };"));
  assert.ok(index.includes("refRange = { ...refRange, ...info };"));
  // 古い返事（前の指定のもの）は捨てる
  assert.ok(index.includes("e.data.requestId !== rangeInfoRequest.main"));
  assert.ok(index.includes("e.data.requestId !== rangeInfoRequest.library"));
  // 書庫ポップアップ側のスクロール位置も覚える
  assert.ok(index.includes("if(fromLibrary) libraryScroll ="));
});

test("functions は range の新しい項目を落とさずそのまま返す", () => {
  assert.ok(functionsIndex.includes("range: d.range ?? null,"));
  assert.ok(functionsIndex.includes("reference: d.reference ?? null,"));
  assert.ok(functionsIndex.includes("elements: Array.isArray(d.elements) ? d.elements : [],"));
});

test("ai-manual が新しい range の読み方を説明している", () => {
  assert.ok(manual.includes("scrollX/scrollY（指定した時のスクロール位置）"));
  assert.ok(manual.includes("pageX/pageY/pageW/pageH（ページ全体に対する％位置）"));
  assert.ok(manual.includes("range.elements の見出し・文字と pageY を見て"));
  assert.ok(manual.includes("x/y/w/h だけで冒頭か中盤かを推測しないでください"));
});

// ガード内の elPath / docSize / describe / rangeInfo を取り出して実際に動かす。
function loadGuardHelpers(elements, opts = {}) {
  const start = index.indexOf("function elPath(el){");
  const end = index.indexOf("function highlight(el, on){");
  assert.ok(start > 0 && end > start, "guard helpers found");
  // テンプレートリテラル内のエスケープ（\\s 等）を実スクリプトの形に戻す
  const code = index.slice(start, end).replace(/\\\\/g, "\\");
  const sandbox = {
    innerWidth: opts.innerWidth ?? 1000,
    innerHeight: opts.innerHeight ?? 800,
    window: { scrollX: opts.scrollX ?? 0, scrollY: opts.scrollY ?? 0 },
    document: {
      documentElement: { scrollWidth: 1000, scrollHeight: opts.pageHeight ?? 8000 },
      body: { scrollWidth: 1000, scrollHeight: opts.pageHeight ?? 8000 },
      querySelectorAll: () => elements,
    },
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };
  sandbox.window.scrollX = sandbox.window.scrollX;
  vm.createContext(sandbox);
  vm.runInContext(code + "\nthis.rangeInfo = rangeInfo; this.describe = describe;", sandbox);
  return sandbox;
}

function fakeEl(tag, text, rect, opts = {}) {
  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id: opts.id || "",
    className: opts.className || "",
    innerText: text,
    textContent: text,
    childElementCount: opts.childElementCount ?? 0,
    parentElement: opts.parentElement || null,
    children: [],
    style: {},
    getBoundingClientRect: () => ({
      left: rect.left, top: rect.top, width: rect.width, height: rect.height,
      right: rect.left + rect.width, bottom: rect.top + rect.height,
    }),
  };
}

test("中盤を範囲指定すると、その見出しとページ内位置が返る（冒頭と誤認しない）", () => {
  const heading = fakeEl("h2", "お店のサイトが、広告になる！",
    { left: 80, top: 120, width: 840, height: 60 }, { className: "ad-title" });
  const body = fakeEl("p", "今日の入荷も、特売も、その日の朝にサイトへ掲載！",
    { left: 80, top: 200, width: 840, height: 40 });
  const section = fakeEl("section",
    "八百屋は毎日が新鮮が売り！ お店のサイトが、広告になる！ 今日の入荷も、特売も、その日の朝にサイトへ掲載！",
    { left: 0, top: 40, width: 1000, height: 520 }, { className: "ad-band", childElementCount: 3 });
  const hero = fakeEl("h1", "一日は、市場から始まる。",
    { left: 80, top: -2300, width: 840, height: 80 });
  const { rangeInfo } = loadGuardHelpers([hero, section, heading, body], { scrollY: 2400 });

  const info = rangeInfo({ x: 4, y: 3, w: 93, h: 84 });
  assert.equal(info.scrollY, 2400);
  // 表示上端3%（24px）＋スクロール2400px ÷ ページ高8000px = 上から約30.3%
  assert.equal(info.pageY, 30.3);
  assert.equal(info.pageHeight, 8000);
  const texts = info.elements.map((e) => e.text);
  assert.ok(texts.includes("お店のサイトが、広告になる！"), texts.join(" / "));
  assert.ok(!texts.some((t) => t.includes("一日は、市場から始まる。")), "範囲外の冒頭は入らない");
  // 入れ物のsectionは中の見出し・本文と重複するので落とす
  assert.ok(!info.elements.some((e) => e.tag === "section"));
  const h = info.elements.find((e) => e.tag === "h2");
  assert.equal(h.label, "h2.ad-title");
  assert.equal(h.pageY, 31.5); // (120+2400)/8000
});

test("場所指定の要素にもページ全体の位置が付く", () => {
  const el = fakeEl("button", "問い合わせする",
    { left: 400, top: 300, width: 200, height: 50 }, { id: "contactBtn" });
  const { describe } = loadGuardHelpers([el], { scrollY: 4000 });
  const d = describe(el);
  assert.equal(d.x, 40);
  assert.equal(d.y, 38); // 表示範囲の％は従来通り
  assert.equal(d.pageY, 53.8); // (300+4000)/8000
  assert.equal(d.text, "問い合わせする");
});
