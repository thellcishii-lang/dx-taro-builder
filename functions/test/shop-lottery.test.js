const { test } = require("node:test");
const assert = require("node:assert/strict");
const shop = require("../lib/shop");
const store = require("../lib/shop-store");
const fs = require("node:fs");
const path = require("node:path");

test("当たり設定の検証: 形式・確率・サービス品", () => {
  assert.equal(shop.validateLottery(null).ok, true);
  assert.equal(shop.validateLottery(null).value, null);
  const v = shop.validateLottery({ style: "gacha", chance: 20, prizeText: "ドリンク" });
  assert.equal(v.ok, true);
  assert.deepEqual(v.value, { style: "gacha", chance: 20, trigger: "order", prizeItemId: null, prizeText: "ドリンク", validFrom: null, validUntil: null });
  // style 省略は instant
  assert.equal(shop.validateLottery({ chance: 10, prizeItemId: "x" }).value.style, "instant");
  assert.equal(shop.validateLottery({ style: "slot", chance: 10, prizeText: "味玉" }).ok, false);
  assert.equal(shop.validateLottery({ chance: 0, prizeText: "味玉" }).ok, false);
  assert.equal(shop.validateLottery({ chance: 101, prizeText: "味玉" }).ok, false);
  assert.equal(shop.validateLottery({ chance: "10", prizeText: "味玉" }).ok, false);
  assert.equal(shop.validateLottery({ chance: 10 }).ok, false); // サービス品なし
  assert.equal(shop.validateLottery({ chance: 0.5, prizeText: "味玉" }).ok, true); // 小数の確率も可
});

test("商品検証に当たり設定が入る（登録・変更・解除）", () => {
  const v = shop.validateItem({ name: "ラーメン", price: 800, lottery: { chance: 10, prizeText: "味玉" } });
  assert.equal(v.ok, true);
  assert.equal(v.value.lottery.style, "instant");
  assert.equal(shop.validateItem({ name: "ラーメン", price: 800 }).value.lottery, null);
  assert.equal(shop.validateItem({ lottery: null }, { partial: true }).value.lottery, null);
  assert.equal(shop.validateItem({ lottery: { style: "gacha", chance: 20, trigger: "order", prizeItemId: "drink" } }, { partial: true }).ok, true);
  assert.equal(shop.validateItem({ lottery: { chance: 200, prizeText: "味玉" } }, { partial: true }).ok, false);
});

const items = new Map([
  ["ramen", { id: "ramen", name: "ラーメン", price: 800, available: true, lottery: { style: "instant", chance: 10, prizeItemId: null, prizeText: "味玉" } }],
  ["gyoza", { id: "gyoza", name: "餃子", price: 400, available: true, lottery: { style: "gacha", chance: 20, trigger: "order", prizeItemId: "drink", prizeText: "", prizeName: "ドリンク" } }],
  ["drink", { id: "drink", name: "ドリンク", price: 300, available: true, lottery: null }],
  ["chahan", { id: "chahan", name: "チャーハン", price: 900, available: true, lottery: null }],
]);

test("抽選: 数量分引く、当たりなし商品は引かない、確率で判定", () => {
  const lines = [
    { itemId: "ramen", qty: 2 },
    { itemId: "chahan", qty: 3 },
    { itemId: "gyoza", qty: 1 },
  ];
  // rng: 0.05（10%で当たり）→ 0.5（はずれ）→ 0.19（20%で当たり）
  const seq = [0.05, 0.5, 0.19];
  const draws = shop.drawLotteries(lines, items, () => seq.shift());
  assert.equal(draws.length, 3);
  assert.equal(draws[0].result, "win");
  assert.equal(draws[0].revealed, true); // instant はその場で開示
  assert.equal(draws[1].result, "lose");
  assert.equal(draws[2].style, "gacha");
  assert.equal(draws[2].result, "win");
  assert.equal(draws[2].revealed, false); // ガチャは回すまで伏せる
  // 確率100%は必ず当たり、境界（ちょうど確率）ははずれ
  const always = new Map([["a", { id: "a", name: "A", lottery: { style: "instant", chance: 100, prizeText: "サービス" } }]]);
  assert.equal(shop.drawLotteries([{ itemId: "a", qty: 1 }], always, () => 0.999)[0].result, "win");
  assert.equal(shop.drawLotteries([{ itemId: "ramen", qty: 1 }], items, () => 0.1)[0].result, "lose");
  // 1注文の上限
  assert.equal(shop.drawLotteries([{ itemId: "ramen", qty: 50 }, { itemId: "gyoza", qty: 50 }], items, () => 0).length, shop.LOTTERY_MAX_DRAWS);
});

test("サービス明細は0円。商品指定・テキスト・消えた商品の順で名前を決める", () => {
  const gachaWin = { itemId: "gyoza", prizeItemId: "drink", prizeText: "", prizeName: "ドリンク" };
  const line = shop.lotteryPrizeLine(gachaWin, items);
  assert.equal(line.price, 0);
  assert.equal(line.subtotal, 0);
  assert.equal(line.name, "ドリンク（当たりサービス）");
  assert.equal(line.lotteryPrize, true);
  const textWin = { itemId: "ramen", prizeItemId: null, prizeText: "味玉" };
  assert.equal(shop.lotteryPrizeLine(textWin, items).name, "味玉（当たりサービス）");
  const goneWin = { itemId: "gyoza", prizeItemId: "deleted", prizeText: "", prizeName: "ドリンク" };
  assert.equal(shop.lotteryPrizeLine(goneWin, items).name, "ドリンク（当たりサービス）");
});

test("回していないガチャの結果は画面・APIに出ない", () => {
  const draw = { id: "d1", itemId: "gyoza", itemName: "餃子", style: "gacha", chance: 20, prizeItemId: "drink", prizeText: "", prizeName: "ドリンク", result: "win", revealed: false };
  const pub = shop.publicLotteryDraw(draw);
  assert.equal(pub.result, undefined);
  assert.equal(pub.prizeItemId, undefined);
  assert.equal(pub.prizeName, undefined);
  const opened = shop.publicLotteryDraw({ ...draw, revealed: true });
  assert.equal(opened.result, "win");
  assert.equal(opened.prizeName, "ドリンク");
  // 注文の形でも伏せる
  const shaped = store.orderShape("o1", { items: [], total: 400, status: "new", source: "mobile", lottery: [draw] });
  assert.equal(shaped.lottery[0].result, undefined);
  // 商品の形に当たり設定が乗る
  const item = store.itemShape("gyoza", { name: "餃子", price: 400, lottery: { style: "gacha", chance: 20, trigger: "order", prizeItemId: "drink", prizeName: "ドリンク" } });
  assert.equal(item.lottery.style, "gacha");
  assert.equal(item.lottery.prizeName, "ドリンク");
  assert.equal(store.itemShape("x", { name: "X", price: 100 }).lottery, null);
});

test("分析の人気メニューに当たりサービス（0円）を数えない", () => {
  const a = shop.summarizeAnalytics({
    paidOrders: [{
      status: "paid", total: 800, paidDate: "2026-12-13", orderDate: "2026-12-13", checkoutId: "c1",
      items: [
        { name: "ラーメン", price: 800, qty: 1 },
        { name: "味玉（当たりサービス）", price: 0, qty: 1, lotteryPrize: true },
      ],
    }],
    orders: [], reservations: [], from: "2026-12-13", to: "2026-12-13",
  });
  assert.deepEqual(a.byItem.map(i => i.name), ["ラーメン"]);
});

test("画面と説明書に当たり・ガチャがある", () => {
  const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");
  assert.match(shopHtml, /ガチャを回す/);
  assert.match(shopHtml, /当たり！/);
  assert.match(shopHtml, /lotteryBadge/);
  const consoleHtml = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
  assert.match(consoleHtml, /当たり・ガチャ/);
  assert.match(consoleHtml, /data-lottery-save/);
  const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
  assert.match(manual, /当たり・ガチャ/);
  assert.match(manual, /"lottery"/);
});
