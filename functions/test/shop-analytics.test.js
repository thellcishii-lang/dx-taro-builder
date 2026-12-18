const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const shop = require("../lib/shop");

test("分析期間: 今日・直近7日・今月・日付指定・期間指定（最大92日）", () => {
  const today = "2026-12-12";
  assert.deepEqual(shop.analyticsPeriod({}, today), { range: "today", from: today, to: today });
  assert.deepEqual(shop.analyticsPeriod({ range: "week" }, today), { range: "week", from: "2026-12-06", to: today });
  assert.deepEqual(shop.analyticsPeriod({ range: "month" }, today), { range: "month", from: "2026-12-01", to: today });
  assert.deepEqual(shop.analyticsPeriod({ date: "2026-12-01" }, today), { range: "day", from: "2026-12-01", to: "2026-12-01" });
  assert.deepEqual(shop.analyticsPeriod({ from: "2026-11-01", to: "2026-11-30" }, today),
    { range: "custom", from: "2026-11-01", to: "2026-11-30" });
  // 長すぎる期間は92日に切り詰める（読み取り量の上限）
  const long = shop.analyticsPeriod({ from: "2026-01-01", to: "2026-12-12" }, today);
  assert.equal(long.from, shop.shiftDateStr("2026-12-12", -91));
  // 不正な指定は今日に寄せる
  assert.equal(shop.analyticsPeriod({ range: "year" }, today).range, "today");
  assert.equal(shop.analyticsPeriod({ from: "2026-12-12", to: "2026-12-01" }, today).range, "today");
});

test("分析集計: 売上・会計件数・客単価・日別・品目別・席別・支払い方法・時間帯", () => {
  const paidOrders = [
    { id: "o1", status: "paid", total: 1600, paymentMethod: "cash", source: "mobile", seatName: "カウンター1",
      paidDate: "2026-12-12", paidAt: "2026-12-12T09:30:00.000Z", checkoutId: "c1",
      items: [{ name: "ラーメン", price: 800, qty: 2 }] },
    { id: "o2", status: "paid", total: 400, paymentMethod: "cash", source: "mobile", seatName: "カウンター1",
      paidDate: "2026-12-12", paidAt: "2026-12-12T09:35:00.000Z", checkoutId: "c1",
      items: [{ name: "餃子", price: 400, qty: 1 }] },
    { id: "o3", status: "paid", total: 2400, paymentMethod: "card", source: "pos", seatName: "ボックス1",
      paidDate: "2026-12-11", paidAt: "2026-12-11T10:00:00.000Z", checkoutId: "c2",
      items: [{ name: "ラーメン", price: 800, qty: 1 }, { name: "餃子", price: 400, qty: 4 }] },
    { id: "o4", status: "new", total: 9999, paidDate: "2026-12-12" },
  ];
  const orders = [
    { status: "paid", orderDate: "2026-12-12" },
    { status: "paid", orderDate: "2026-12-12" },
    { status: "cancelled", orderDate: "2026-12-11" },
    { status: "new", orderDate: "2026-12-12" },
  ];
  const reservations = [
    { date: "2026-12-12", partySize: 4, status: "booked", name: "山田", phone: "09012345678" },
    { date: "2026-12-12", partySize: 2, status: "cancelled" },
    { date: "2026-12-11", partySize: 3, status: "arrived" },
  ];
  const a = shop.summarizeAnalytics({ paidOrders, orders, reservations, from: "2026-12-11", to: "2026-12-12" });
  assert.equal(a.sales, 4400);
  assert.equal(a.paidOrders, 3);
  assert.equal(a.checkouts, 2); // 同じ会計の2注文は1件
  assert.equal(a.averageCheck, 2200);
  assert.equal(a.orders, 4);
  assert.equal(a.cancelledOrders, 1);
  assert.equal(a.openOrders, 1);
  assert.equal(a.reservations, 2);
  assert.equal(a.reservationGuests, 7);
  assert.equal(a.cancelledReservations, 1);
  assert.deepEqual(a.byDay.map(d => [d.date, d.sales, d.orders, d.reservations]),
    [["2026-12-11", 2400, 1, 1], ["2026-12-12", 2000, 3, 1]]);
  assert.deepEqual(a.byItem, [
    { name: "ラーメン", qty: 3, sales: 2400 },
    { name: "餃子", qty: 5, sales: 2000 },
  ]);
  assert.deepEqual(a.bySeat[0], { seatName: "ボックス1", sales: 2400, orders: 1 });
  assert.deepEqual(a.byPaymentMethod, { cash: { sales: 2000, count: 2 }, card: { sales: 2400, count: 1 } });
  assert.deepEqual(a.bySource, { mobile: { sales: 2000, count: 2 }, pos: { sales: 2400, count: 1 } });
  // 時間帯は日本時間（UTC 09:30 = JST 18時台）
  assert.deepEqual(a.byHour, [{ hour: 18, sales: 2000, count: 2 }, { hour: 19, sales: 2400, count: 1 }]);
  // 名前・電話番号は集計に含まれない
  assert.equal(JSON.stringify(a).includes("09012345678"), false);
  assert.equal(JSON.stringify(a).includes("山田"), false);
});

test("分析集計: データなしでもゼロで返る", () => {
  const a = shop.summarizeAnalytics({ from: "2026-12-12", to: "2026-12-12" });
  assert.equal(a.sales, 0);
  assert.equal(a.checkouts, 0);
  assert.equal(a.averageCheck, 0);
  assert.deepEqual(a.byDay, [{ date: "2026-12-12", sales: 0, paidOrders: 0, orders: 0, reservations: 0, reservationGuests: 0 }]);
  assert.deepEqual(a.byItem, []);
});

test("コンソール分析表示とAI窓口・説明書の配線", () => {
  const root = path.join(__dirname, "../..");
  const consoleHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.match(consoleHtml, /id="shopAnalyticsSection"/);
  assert.match(consoleHtml, /分析（売上・注文・予約）/);
  assert.match(consoleHtml, /data-analytics-range="today"/);
  assert.match(consoleHtml, /data-analytics-range="week"/);
  assert.match(consoleHtml, /data-analytics-range="month"/);
  assert.match(consoleHtml, /summary\?range=/);
  assert.match(consoleHtml, /人気メニュー（売上順）/);
  assert.match(consoleHtml, /客単価/);
  // 分析イメージ（見本）プレビューと分析する／分析結果／PDF
  assert.match(consoleHtml, /分析イメージ/);
  assert.match(consoleHtml, /id="shopAnalyticsRunBtn">分析する/);
  assert.match(consoleHtml, /id="shopAnalyticsResultBtn">分析結果/);
  assert.match(consoleHtml, /id="shopAnalyticsResult"/);
  assert.match(consoleHtml, /buildShopAnalyticsResult/);
  assert.match(consoleHtml, /PDFで出す（印刷画面）/);
  assert.match(consoleHtml, /printShopAnalyticsResult/);
  const indexJs = fs.readFileSync(path.join(root, "functions/index.js"), "utf8");
  // AI窓口: 予約の電話・備考、注文の備考・宛名は渡さない
  assert.match(indexJs, /map\(\(\{ phone, note, \.\.\.rest \}\) => rest\)/);
  assert.match(indexJs, /map\(\(\{ note, receipt, \.\.\.rest \}\) => rest\)/);
  const manual = fs.readFileSync(path.join(root, "public/ai-manual.html"), "utf8");
  assert.match(manual, /AI分析（売上・注文・予約）/);
  assert.match(manual, /summary\?range=today\|week\|month/);
  assert.match(manual, /averageCheck/);
  assert.match(manual, /電話番号は返りません/);
  assert.match(manual, /分析イメージ（見本）/);
  assert.match(manual, /「分析する」ボタン/);
});
