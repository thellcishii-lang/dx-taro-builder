const { test } = require("node:test");
const assert = require("node:assert/strict");
const shop = require("../lib/shop");
const store = require("../lib/shop-store");
const fs = require("node:fs");
const path = require("node:path");

test("お楽しみ機能のオン/オフ: 既定はオフ、settingsで切り替えられる", () => {
  assert.deepEqual(shop.resolveFunFeatures(null), { atari: false, gacha: false, coupon: false });
  assert.deepEqual(shop.resolveFunFeatures({}), { atari: false, gacha: false, coupon: false });
  assert.deepEqual(
    shop.resolveFunFeatures({ atariEnabled: true, gachaEnabled: "yes", couponEnabled: true }),
    { atari: true, gacha: false, coupon: true }); // 不正値はオフに寄せる
  const v = shop.validateSettings({ gachaEnabled: true, couponEnabled: false });
  assert.equal(v.ok, true);
  assert.deepEqual(v.value, { gachaEnabled: true, couponEnabled: false });
  assert.equal(shop.validateSettings({ atariEnabled: "on" }).ok, false);
  // 設定の形: 未設定はオフ、保存済みのオンはそのまま
  const shaped = store.settingsShape(null);
  assert.equal(shaped.atariEnabled, false);
  assert.equal(shaped.gachaEnabled, false);
  assert.equal(shaped.couponEnabled, false);
  assert.equal(store.settingsShape({ gachaEnabled: true }).gachaEnabled, true);
});

const items = new Map([
  ["ramen", { id: "ramen", name: "ラーメン", price: 800, available: true,
    lottery: { style: "instant", chance: 100, prizeText: "味玉" },
    coupon: { text: "次回餃子無料" } }],
  ["gyoza", { id: "gyoza", name: "餃子", price: 400, available: true,
    lottery: { style: "gacha", chance: 100, prizeText: "ドリンク" }, coupon: null }],
]);
const lines = [{ itemId: "ramen", qty: 1 }, { itemId: "gyoza", qty: 1 }];

test("オフの間は抽選・クーポン発行をしない（オンの機能だけ動く）", () => {
  const off = { atari: false, gacha: false, coupon: false };
  assert.equal(shop.drawLotteries(lines, items, () => 0, "2026-12-13", off).length, 0);
  assert.equal(shop.issueCoupons(lines, items, "2026-12-13", off).length, 0);
  // ガチャだけオン: ガチャの抽選だけ作られ、当たりとクーポンは出ない
  const gachaOnly = { atari: false, gacha: true, coupon: false };
  const draws = shop.drawLotteries(lines, items, () => 0, "2026-12-13", gachaOnly);
  assert.equal(draws.length, 1);
  assert.equal(draws[0].style, "gacha");
  assert.equal(shop.issueCoupons(lines, items, "2026-12-13", gachaOnly).length, 0);
  // 全部オンなら従来通り
  const all = { atari: true, gacha: true, coupon: true };
  assert.equal(shop.drawLotteries(lines, items, () => 0, "2026-12-13", all).length, 2);
  assert.equal(shop.issueCoupons(lines, items, "2026-12-13", all).length, 1);
});

test("お客さん向けメニュー: オフの機能の設定は出さない", () => {
  const ramen = items.get("ramen");
  const off = shop.publicMenuItem(ramen, { atari: false, gacha: false, coupon: false });
  assert.equal(off.lottery, null);
  assert.equal(off.coupon, null);
  const couponOnly = shop.publicMenuItem(ramen, { atari: false, gacha: true, coupon: true });
  assert.equal(couponOnly.lottery, null); // instant は当たりがオフなので出ない
  assert.equal(couponOnly.coupon.text, "次回餃子無料");
  const gyoza = shop.publicMenuItem(items.get("gyoza"), { atari: true, gacha: false, coupon: true });
  assert.equal(gyoza.lottery, null); // gacha はガチャがオフなので出ない
  // 元の商品は書き換えない
  assert.equal(ramen.lottery.style, "instant");
});

test("画面・説明書: トグルボタンと付け方、オフ時の非表示がある", () => {
  const root = path.join(__dirname, "..", "..");
  const index = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.match(index, /ガチャ機能をつける/);
  assert.match(index, /クーポン機能をつける/);
  assert.match(index, /当たり機能をつける/);
  assert.match(index, /オンにすると、その下に付け方が出てきます/);
  assert.match(index, /data-fun-toggle="gachaEnabled"/);
  assert.match(index, /data-fun-howto="couponEnabled"/);
  assert.match(index, /shopFunFeatures\(\)/); // 商品カードの設定欄の出し入れ
  const shopHtml = fs.readFileSync(path.join(root, "public/shop.html"), "utf8");
  assert.match(shopHtml, /setFunFeatures\(data\.funFeatures\)/);
  assert.match(shopHtml, /funFeatures\.coupon/);
  const manual = fs.readFileSync(path.join(root, "public/ai-manual.html"), "utf8");
  assert.match(manual, /atariEnabled/);
  assert.match(manual, /ガチャ機能をつける/);
  assert.match(manual, /オフの間は/);
});
