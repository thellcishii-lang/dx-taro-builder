const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const shop = require("../lib/shop");

const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");
const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
const shopApi = fs.readFileSync(path.join(__dirname, "../shop.js"), "utf8");

const settings = { seats: [{ id: "counter1", name: "カウンター1" }, { id: "box1", name: "ボックス1" }] };

test("店員用オーダー: 席を選んで注文できる（登録席・番号席・テイクアウト）", () => {
  const seat = shop.validateOrderRequest({ seatId: "box1" }, settings, { source: "staff" });
  assert.equal(seat.ok, true);
  assert.equal(seat.value.seatName, "ボックス1");
  const num = shop.validateOrderRequest({ seatId: "n12" }, settings, { source: "staff" });
  assert.equal(num.ok, true);
  assert.equal(num.value.seatName, "12番");
  // 席なし = テイクアウト等（電話注文の持ち帰り）
  const takeout = shop.validateOrderRequest({}, settings, { source: "staff" });
  assert.equal(takeout.ok, true);
  assert.equal(takeout.value.seatId, null);
  // 登録されていない席は弾く
  assert.equal(shop.validateOrderRequest({ seatId: "nope" }, settings, { source: "staff" }).ok, false);
  // お客さん用（mobile）は今まで通り席必須
  assert.equal(shop.validateOrderRequest({}, settings, { source: "mobile" }).ok, false);
});

test("店員用オーダー: ログイン必須の別モードで、色・配置はモバイルオーダーと同じ設定", () => {
  assert.ok(shopHtml.includes('"staff": ["店員用オーダー", "/shop-pos-icon.png"]'));
  assert.ok(shopHtml.includes('staff: "店員用オーダー"'));
  // order/reserve の公開経路には入らず、ログイン後の分岐で描画される
  assert.ok(shopHtml.includes('(mode === "staff" || mode === "serve") ? renderStaffOrder()'));
  assert.ok(!shopHtml.includes('else if (mode === "staff") renderStaffOrder();'));
  const fn = shopHtml.slice(shopHtml.indexOf("async function renderStaffOrder()"));
  assert.ok(fn.includes("applyScreenDesignTracked(settings)"));
  assert.ok(fn.includes('source: "staff"'));
  assert.ok(fn.includes("席を選んでください"));
  assert.ok(fn.includes("テイクアウト等"));
  assert.ok(fn.includes("未会計"));
  // プレビューでも見える（確定しない）
  assert.ok(shopHtml.includes('if (mode === "staff") {'));
  assert.ok(shopHtml.includes("注文を入れる"));
  assert.ok(!shopHtml.includes("注文を入れる（プレビュー）"));
});

test("店員用オーダー: 注文はPOSに出て「店員」と分かる。会計済み即売上にはならない", () => {
  assert.ok(shopApi.includes('body.source === "staff" ? "staff"'));
  assert.ok(shopHtml.includes('o.source === "staff" ? "店員"'));
  // 当たり・ガチャ・クーポンは mobile のみ（店員入力は対象外のまま）
  const store = fs.readFileSync(path.join(__dirname, "../lib/shop-store.js"), "utf8");
  assert.ok(store.includes('const draws = source === "mobile"'));
  assert.ok(store.includes('const coupons = source === "mobile"'));
  assert.ok(store.includes('status: source === "pos" && body.paid === true ? "paid" : "new"'));
});

test("店員用オーダー: 入口はPOSレジとコンソールのお店機能", () => {
  assert.ok(shopHtml.includes('id="staffOrderBtn">店員用オーダーを開く</button>'));
  assert.ok(shopHtml.includes("&mode=staff"));
  assert.ok(index.includes('shopUrlRowHtml("店員用オーダー（お店用・ホーム画面に貼る）", shopUrl("staff")'));
  assert.ok(manual.includes("店員用オーダー"));
  assert.ok(manual.includes("電話・口頭の注文"));
  assert.ok(manual.includes("店員用オーダーを開く"));
});

test("店員用オーダー: お客さん用と同じ形で、左上の席番号ボタンから席一覧を開く", () => {
  const fn = shopHtml.slice(shopHtml.indexOf("async function renderStaffOrder()"),
    shopHtml.indexOf("/* ---------- お店: POSレジ ---------- */"));
  // 左上の席番号ボタン → 席一覧 → 席を押すとメニューに戻り左上に番号
  assert.ok(fn.includes('id="staffSeatBtn">席番号を選ぶ ▾</button>'));
  assert.ok(fn.includes('$("staffSeatBtn").onclick'));
  assert.ok(fn.includes('id="seatListView"'));
  assert.ok(fn.includes('data-staff-seat='));
  assert.ok(fn.includes('$("staffSeatBtn").textContent = seatNameOf(id)'));
  assert.ok(fn.includes('showView("menu")'));
  // 設定の席（席数・ボックス等）がそのまま席一覧に出る。各席の現在の金額も出る
  assert.ok(fn.includes("const seats = settings.seats || []"));
  assert.ok(fn.includes("未会計 ${yen(total)}"));
  // 後はお客さん用と同じ: 現在の合計＋注文履歴（頼んだもの）
  assert.ok(fn.includes('<span class="label">現在の合計</span>'));
  assert.ok(fn.includes('id="historyBtn">注文履歴</button>'));
  assert.ok(fn.includes("historyHtml(open, total, [], 0, null, false)"));
  // プレビューも同じ形
  const pv = shopHtml.slice(shopHtml.indexOf('if (mode === "staff") {'),
    shopHtml.indexOf('if (mode === "reserve") {'));
  assert.ok(pv.includes('id="staffSeatBtn"'));
  assert.ok(pv.includes('id="seatListView"'));
  assert.ok(pv.includes("現在の合計"));
  assert.ok(pv.includes("注文履歴"));
  // 説明文も指定の形に合わせる
  assert.ok(manual.includes("左上の席番号ボタンを押すと席の一覧が出て"));
  assert.ok(index.includes("店員用オーダーの席一覧にもそのまま反映されます"));
});
