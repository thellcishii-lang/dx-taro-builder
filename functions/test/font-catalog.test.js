// 別枠「字体カタログ」の静的テスト。見本ページ・別枠登録・ai-manualの
// 字体一覧が揃っていることを確認する。実ネットワークには触らない。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const page = fs.readFileSync(path.join(__dirname, "../../public/font-catalog.html"), "utf8");
const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

const FONTS = [
  "Shippori Mincho", "Shippori Mincho B1", "Zen Old Mincho",
  "Noto Serif JP", "Kaisei Decol", "Kaisei Opti",
  "Kaisei Tokumin", "Hina Mincho", "Sawarabi Mincho",
  "Zen Antique", "Shippori Antique", "Yuji Syuku",
  "Yuji Boku", "Yuji Mai", "Kaisei HarunoUmi",
  "Zen Antique Soft", "Noto Sans JP", "Zen Kaku Gothic New",
  "Zen Kaku Gothic Antique", "M PLUS 1p", "M PLUS 1",
  "M PLUS 2", "BIZ UDPGothic", "Kosugi",
  "Sawarabi Gothic", "IBM Plex Sans JP", "Zen Maru Gothic",
  "M PLUS Rounded 1c", "Kiwi Maru", "Kosugi Maru",
  "Klee One", "Yomogi", "Zen Kurenaido",
  "Hachi Maru Pop", "Yusei Magic", "Caveat",
  "Mochiy Pop One", "RocknRoll One", "Reggae One",
  "Rampart One", "DotGothic16", "Train One",
  "Darumadrop One", "Cherry Bomb One", "Bagel Fat One",
  "Slackside One", "M PLUS 1 Code", "IBM Plex Mono",
  "Space Mono", "Playfair Display", "Cormorant Garamond",
  "EB Garamond", "Lora", "Cinzel",
  "Marcellus", "Libre Baskerville", "Montserrat",
  "Oswald", "Inter", "Poppins",
  "Raleway", "Archivo", "Bebas Neue",
  "Anton", "Dancing Script", "Great Vibes",
  "Pacifico", "Stardos Stencil", "Saira Stencil One",
  "Black Ops One", "Bigshot One", "Cinzel Decorative",
  "Alegreya SC", "IM Fell English SC", "Alfa Slab One",
  "Bowlby One SC", "Bungee", "Graduate",
  "Rye",
];

test("見本ページに見出し文と全字体が並び、クリックで貼るコードが出る", () => {
  assert.ok(page.includes("字体カタログ（別枠・全79種）"));
  assert.ok(!page.includes("P-32"));
  assert.ok(page.includes("MAKING IMAGINATION REAL"));
  for (const f of FONTS) assert.ok(page.includes(`data-family="${f}"`), f);
  for (const cat of ["明朝", "筆・和風", "ゴシック", "丸ゴシック", "手書き風", "ポップ・ディスプレイ", "等幅", "英字セリフ", "英字サンセリフ", "英字ディスプレイ・筆記体", "英字ステンシル", "英字CAPITALS"]) {
    assert.ok(page.includes(cat), cat);
  }
  assert.ok(page.includes("fonts.googleapis.com/css2?family="));
  assert.ok(page.includes("h1,h2{font-family:"));
  assert.ok(page.includes("display=swap"));
  assert.ok(page.includes("ここに無い字体も、AIに頼めば大抵の字体は出来ます"));
  assert.ok(page.includes("IntersectionObserver"));
});

test("字体カタログは部品番号を持たない別枠で、部品カタログ上部に出る", () => {
  // 部品一覧の中のP-32ではなく、別枠として上部（詳細バー）に常に出る
  assert.ok(!index.includes('["P-32","字体カタログ"'));
  assert.ok(index.includes('const SAMPLE_PAGE_PARTS = { "font": "/font-catalog.html", "P-33": "/card-hover.html" };'));
  assert.ok(index.includes("FONT_CATALOG_PART"));
  assert.ok(index.includes('id="libraryFontCatalogBtn"'));
  assert.ok(index.includes("字体カタログ 全79種"));
  assert.ok(index.includes('openPartSample("font")'));
});

test("ai-manualに別枠字体カタログの使い方と字体一覧がある", () => {
  assert.ok(manual.includes("「字体カタログ」は部品番号を持たない別枠"));
  assert.ok(manual.includes("font-catalog.html"));
  for (const f of FONTS) assert.ok(manual.includes(f), f);
  assert.ok(manual.includes("使う字体だけ"));
  assert.ok(manual.includes("カタログに無い字体を頼まれたら"));
  assert.ok(manual.includes("商用利用"));
  assert.ok(manual.includes("ライセンス"));
});

test("字体見本はコンソールとAI指示から開ける（到達不能防止）", () => {
  const fn = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
  // AI指示 open-part-sample がサーバー・コンソール両方にある
  assert.ok(fn.includes('"open-part-sample": { part: ["font", "P-32", "P-33"] }'));
  assert.ok(index.includes('case "open-part-sample":'));
  assert.ok(index.includes("async function openPartSample(partId)"));
  // 部品選択後の詳細バーから見本を全部開くボタンが出る
  assert.ok(index.includes("libraryPartSampleBtn"));
  assert.ok(index.includes("の見本を全部開く"));
  // ai-manual がURL案内でなく直接開くよう指示する
  assert.ok(manual.includes('"action": "open-part-sample", "part": "font"'));
});

test("字体カタログ別枠のクリックで「リンク先を開きません」にならない", () => {
  // ページ内アンカー（旧#p32含む）はリンク先遷移として扱わない。
  // 埋め込み側が止めた場合でも、見本ページのある部品は全部開く。
  assert.ok(index.includes('if(href.startsWith("#"))'));
  assert.ok(index.includes("SAMPLE_PAGE_PARTS[partId]"));
  assert.ok(index.includes("void openPartSample(partId)"));
  // 部品選択時は詳細バーを必ず出して「見本を全部開く」に気付けるようにする
  const selected = index.slice(index.indexOf('"dx-taro-part-selected"'));
  assert.ok(selected.slice(0, 1600).includes("showLibraryDetailBar()"));
});

test("字体別枠/P-33を押すと詳細バーのボタンを探さず直接全見本が開く", () => {
  // 公開ページ上部の字体別枠は一部だけの表示。詳細バーの「見本を全部開く」は
  // アンカー移動のスクロールでバーごと仕舞われ、押しても少ない表示の
  // ままだった（2026-12-22）。選択通知でそのまま全見本を開く。
  const selected = index.slice(index.indexOf('"dx-taro-part-selected"'));
  const handler = selected.slice(0, selected.indexOf('"dx-taro-base-nav"'));
  assert.ok(handler.includes("SAMPLE_PAGE_PARTS[part.id]"));
  // partSample が同じでも開き直す（中身が部品カタログに戻っていると
  // ここで止まって二度と開かなくなる詰み状態の防止、2026-12-22）
  assert.ok(!handler.includes("libraryDetail.partSample !== part.id"));
  assert.ok(handler.includes("void openPartSample(part.id)"));
  // 想定外loadのガード復元で全見本が部品カタログに上書きされない
  assert.ok(index.includes("if(d.partSample){"));
  assert.ok(index.includes("src.includes(SAMPLE_PAGE_PARTS[d.partSample])"));
  // 全見本表示中は詳細バーにその旨と戻るボタンが出る
  assert.ok(index.includes("の見本を全部表示中"));
  assert.ok(index.includes("libraryPartSampleBackBtn"));
});
