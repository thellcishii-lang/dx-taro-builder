const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const shop = require("../lib/shop");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("席QRカード: プリセットと既定値（名刺・はがき・卓上POP等）", () => {
  const ids = shop.CARD_PRESETS.map(p => p.id);
  for (const id of ["meishi", "square", "hagaki", "pop", "a6", "a5"]) assert.ok(ids.includes(id), id);
  assert.deepEqual(shop.CARD_PRESETS.find(p => p.id === "meishi"), { id: "meishi", name: "名刺サイズ", widthMm: 91, heightMm: 55 });
  const d = shop.resolveCardSettings(null);
  assert.equal(d.cardWidthMm, 100);
  assert.equal(d.cardHeightMm, 148);
  assert.equal(d.cardTheme, "simple");
  assert.equal(d.cardMessage, "スマホで読み取って注文");
  // 不正値は既定に寄せる
  const bad = shop.resolveCardSettings({ cardWidthMm: 1, cardTheme: "nope", cardQrSize: "huge", cardMessage: "x".repeat(61) });
  assert.equal(bad.cardWidthMm, 100);
  assert.equal(bad.cardTheme, "simple");
  assert.equal(bad.cardQrSize, "standard");
  assert.equal(bad.cardMessage, "スマホで読み取って注文");
});

test("席QRカード: 設定検証（AI窓口・コンソール共通）", () => {
  const ok = shop.validateSettings({ cardWidthMm: 91, cardHeightMm: 55, cardTheme: "dark", cardMessage: "QRで注文", cardShowShopName: false, cardShowSeatName: true, cardQrSize: "large" });
  assert.equal(ok.ok, true, ok.errors.join(" / "));
  assert.equal(ok.value.cardWidthMm, 91);
  assert.equal(ok.value.cardTheme, "dark");
  // 案内文なし（空文字）も可
  assert.equal(shop.validateSettings({ cardMessage: "" }).ok, true);
  for (const body of [
    { cardWidthMm: 10 }, { cardHeightMm: 500 }, { cardWidthMm: "91" },
    { cardTheme: "neon" }, { cardMessage: "x".repeat(61) },
    { cardShowShopName: "yes" }, { cardQrSize: "max" },
  ]) {
    assert.equal(shop.validateSettings(body).ok, false, JSON.stringify(body));
  }
});

test("印刷レイアウト: A4に何枚入るか（縦横どちら向きでも試す）", () => {
  // 名刺91×55 → A4縦向きで横2×縦4=8枚
  const meishi = shop.cardPrintLayout(91, 55, "a4", { count: 8 });
  assert.equal(meishi.orientation, "portrait");
  assert.equal(meishi.cols, 2);
  assert.equal(meishi.rows, 4);
  assert.equal(meishi.perPage, 8);
  assert.equal(meishi.pages, 1);
  assert.ok(meishi.message.includes("1枚の用紙に8枚入ります"));
  // はがき100×148 → A4横向きで横2×縦1=2枚、全8席は4ページ
  const hagaki = shop.cardPrintLayout(100, 148, "a4", { count: 8 });
  assert.equal(hagaki.orientation, "landscape");
  assert.equal(hagaki.perPage, 2);
  assert.equal(hagaki.pages, 4);
  assert.ok(hagaki.message.includes("全8席分は4ページ"));
  // 小さいカードはたくさん入る
  const small = shop.cardPrintLayout(50, 50, "a4", { count: 20 });
  assert.equal(small.perPage, 15); // 余白10・すき間4: 横3×縦5
  assert.equal(small.pages, 2);
});

test("印刷レイアウト: 入らない場合は理由付きで1枚ずつ", () => {
  // はがきカードをはがき用紙へ: 余白を取ると横幅が足りない
  const tight = shop.cardPrintLayout(100, 148, "hagaki", { count: 3 });
  assert.equal(tight.perPage, 1);
  assert.equal(tight.fits, false);
  assert.ok(tight.message.includes("横幅が足りないので、1枚ずつの印刷になります"));
  // 用紙より大きいカードは縮小して1枚ずつ
  const big = shop.cardPrintLayout(300, 400, "a4", { count: 2 });
  assert.equal(big.perPage, 1);
  assert.equal(big.pages, 2);
  assert.ok(big.message.includes("縮小して1枚ずつの印刷になります"));
  assert.ok(big.message.includes("大きい用紙を選ぶかカードを小さく"));
});

test("コンソール: カードのデザインをするプレビューと印刷画面", () => {
  for (const id of ["shopCardDesignBtn", "shopCardPrintBtn", "shopCardOverlay", "shopCardPreset", "shopCardWidthMm", "shopCardHeightMm", "shopCardThemeBtns", "shopCardMessage", "shopCardShowShop", "shopCardShowSeat", "shopCardQrSize", "shopCardPreviewHost", "shopCardPaper", "shopCardLayoutNote", "shopCardPrintOpenBtn", "shopCardSaveBtn"]) {
    assert.ok(index.includes(id), id);
  }
  assert.ok(index.includes("カードのデザインをする"));
  assert.ok(index.includes("印刷画面を開く"));
  // 大きさプリセットと自由入力、変えるとその場で変わる
  for (const label of ["名刺サイズ（91×55mm）", "はがき（100×148mm）", "卓上POP（100×150mm）", "自由入力"]) {
    assert.ok(index.includes(label), label);
  }
  assert.ok(index.includes("変えると下のプレビューがその場で変わります"));
  // 用紙を選ぶと何枚入るか出る。入らない理由も出る
  assert.ok(index.includes("1枚の用紙に${best.perPage}枚入ります"));
  assert.ok(index.includes("横幅が足りないので、1枚ずつの印刷になります"));
  // 印刷は実寸mm・切り取り線・全席分
  assert.ok(index.includes("@page{ size:${layout.paperWidthMm}mm ${layout.paperHeightMm}mm; margin:0; }"));
  assert.ok(index.includes("outline:0.25mm dashed"));
  assert.ok(index.includes("実際のサイズ（100%）"));
  // AIが変えた分は開き直すと反映（開く時に設定を取り直す）
  assert.ok(index.includes("AIが変えたカード設定も反映できるよう、開く時に設定を取り直す"));
  // カードコピー画像にも大きさ・デザインを反映
  assert.ok(index.includes("カードの大きさ（mm）・色・案内文を反映する"));
});

test("AI説明書: カードの大きさ・デザインを決めて印刷まで案内する作法", () => {
  assert.ok(manual.includes("cardWidthMm"));
  assert.ok(manual.includes("名刺サイズ 91×55mm"));
  assert.ok(manual.includes("カードは名刺サイズで、黒地にして"));
  assert.ok(manual.includes("これで印刷画面開いて"));
  assert.ok(manual.includes("まず印刷する用紙のサイズを聞いてください"));
  assert.ok(manual.includes("横幅が足りないので1枚ずつの印刷になります"));
  assert.ok(manual.includes("実際のサイズ（100%）"));
});
