const { test } = require("node:test");
const assert = require("node:assert/strict");
const shop = require("../lib/shop");
const fs = require("node:fs");
const path = require("node:path");

test("メニュー検証: 正常・価格不正・部分更新", () => {
  assert.equal(shop.validateItem({ name: "ラーメン", price: 800 }).ok, true);
  assert.equal(shop.validateItem({ name: "ラーメン", price: -1 }).ok, false);
  assert.equal(shop.validateItem({ name: "ラーメン", price: 800.5 }).ok, false);
  assert.equal(shop.validateItem({ price: 900 }, { partial: true }).ok, true);
  assert.equal(shop.validateItem({}, { partial: true }).ok, false);
  // 商品画像（AI登録時に付けられる）
  assert.equal(shop.validateItem({ name: "ラーメン", price: 800, imageUrl: "https://example.com/ramen.jpg" }).value.imageUrl, "https://example.com/ramen.jpg");
  assert.equal(shop.validateItem({ imageUrl: "/images/ramen.jpg" }, { partial: true }).ok, true);
  assert.equal(shop.validateItem({ imageUrl: "" }, { partial: true }).value.imageUrl, "");
  assert.equal(shop.validateItem({ name: "ラーメン", price: 800, imageUrl: "javascript:alert(1)" }).ok, false);
});

test("設定検証: 卓数・時間帯の重複除去と並び替え", () => {
  const v = shop.validateSettings({ enabled: true, tables: 12, reservationSlots: ["19:00", "18:00", "18:00"] });
  assert.equal(v.ok, true);
  assert.deepEqual(v.value.reservationSlots, ["18:00", "19:00"]);
  assert.equal(shop.validateSettings({ tables: 0 }).ok, false);
  assert.equal(shop.validateSettings({ reservationSlots: ["25:00"] }).ok, false);
  assert.equal(shop.validateSettings({ connectStatus: "active" }).ok, false);
});

test("注文明細: 価格スナップショットと合計、売り切れ・数量上限", () => {
  const items = new Map([
    ["a", { id: "a", name: "ラーメン", price: 800, available: true }],
    ["b", { id: "b", name: "餃子", price: 400, available: false }],
  ]);
  const built = shop.buildOrderLines([{ itemId: "a", qty: 2 }], items);
  assert.equal(built.ok, true);
  assert.equal(built.total, 1600);
  assert.equal(built.lines[0].name, "ラーメン");
  assert.equal(shop.buildOrderLines([{ itemId: "b", qty: 1 }], items).ok, false);
  assert.equal(shop.buildOrderLines([{ itemId: "a", qty: 51 }], items).ok, false);
  assert.equal(shop.buildOrderLines([{ itemId: "x", qty: 1 }], items).ok, false);
  assert.equal(shop.buildOrderLines([], items).ok, false);
});

test("注文リクエスト: 卓番の範囲（モバイルは1から、POSは0可）", () => {
  const s = { ...shop.DEFAULT_SETTINGS, tables: 10 };
  assert.equal(shop.validateOrderRequest({ table: 3 }, s, { source: "mobile" }).ok, true);
  assert.equal(shop.validateOrderRequest({ table: 0 }, s, { source: "mobile" }).ok, false);
  assert.equal(shop.validateOrderRequest({ table: 0 }, s, { source: "pos" }).ok, true);
  assert.equal(shop.validateOrderRequest({ table: 11 }, s, { source: "pos" }).ok, false);
});

test("席リスト: 種類×数量で登録するまで空、旧設定の卓数だけ移行", () => {
  // 未設定なら席は出ない（デフォルト10席は廃止）
  assert.deepEqual(shop.resolveSeats({}), []);
  assert.deepEqual(shop.resolveSeats(shop.DEFAULT_SETTINGS), []);
  assert.equal(shop.DEFAULT_SETTINGS.tables, 0);
  // 旧設定で卓数が残っている場合だけ 1卓,2卓… として移行（貼ってあるQRを生かす）
  assert.deepEqual(shop.resolveSeats({ tables: 3 }).map(x => x.name), ["1卓", "2卓", "3卓"]);
  const seats = [{ id: "counter1", name: "カウンター1" }, { id: "box1", name: "ボックス1" }];
  assert.deepEqual(shop.resolveSeats({ seats, tables: 10 }), seats);
  assert.deepEqual(shop.resolveSeats({ seats: [], tables: 10 }), []);
  const v = shop.validateSettings({ seats });
  assert.equal(v.ok, true);
  assert.equal(v.value.tables, 2);
  assert.equal(shop.validateSeats(["カウンター1", "カウンター1"]).ok, false);
  assert.equal(shop.validateSeats([{ id: "bad id!", name: "席" }]).ok, false);
  // 空の席リストも保存できる（数量を0にして席を消す）
  assert.deepEqual(shop.validateSeats([]), { ok: true, value: [], errors: [] });
  assert.deepEqual(shop.validateSeats(["ボックス1"]).value, [{ id: "s1", name: "ボックス1" }]);
});

test("コンソール席設定: 種類×数量入力、左右グループ表示、QRも種類別", () => {
  const html = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
  assert.match(html, /id="shopSeatTypeRows"/);
  assert.match(html, /席の種類を追加/);
  assert.match(html, /カウンター × 5、ボックス × 3/);
  assert.match(html, /消えた席のQRは使えなくなります/);
  assert.match(html, /まだ席はありません。種類と数量を入れると/);
  assert.match(html, /モバイルオーダーQR（席に貼る。種類ごとに番号が振られます）/);
  assert.doesNotMatch(html, /shopSeatList/);
});

test("注文リクエスト: 席IDで席名を保持、旧卓番も受ける", () => {
  const s = { seats: [{ id: "counter1", name: "カウンター1" }, { id: "box1", name: "ボックス1" }] };
  const v = shop.validateOrderRequest({ seatId: "box1" }, s, { source: "mobile" });
  assert.equal(v.ok, true);
  assert.deepEqual([v.value.seatId, v.value.seatName, v.value.table], ["box1", "ボックス1", 2]);
  assert.equal(shop.validateOrderRequest({ seatId: "nope" }, s, { source: "mobile" }).ok, false);
  assert.equal(shop.validateOrderRequest({}, s, { source: "mobile" }).ok, false);
  const pos = shop.validateOrderRequest({}, s, { source: "pos" });
  assert.equal(pos.ok, true);
  assert.equal(pos.value.seatId, null);
});

test("席ごとのまとめ: 追加注文は同じ席に入り、合計が出る", () => {
  const groups = shop.groupOrdersBySeat([
    { id: "1", seatId: "box1", seatName: "ボックス1", status: "served", total: 1200, createdAt: "2026-12-12T10:00:00Z" },
    { id: "2", seatId: "counter1", seatName: "カウンター1", status: "new", total: 800, createdAt: "2026-12-12T10:05:00Z" },
    { id: "3", seatId: "box1", seatName: "ボックス1", status: "new", total: 400, createdAt: "2026-12-12T10:10:00Z" },
    { id: "4", seatId: "box1", seatName: "ボックス1", status: "paid", total: 9999, createdAt: "2026-12-12T09:00:00Z" },
    { id: "5", table: 0, status: "new", total: 500, createdAt: "2026-12-12T10:01:00Z" },
  ]);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].seatName, "ボックス1");
  assert.equal(groups[0].total, 1600);
  assert.equal(groups[0].orders.length, 2);
  assert.equal(groups[0].hasNew, true);
  assert.equal(groups[2].seatName, "テイクアウト等");
});

test("予約枠: 何時〜何時＋人数、いくつも入る。旧形式から移行", () => {
  const v = shop.validateSettings({ reservationWindows: [
    { from: "19:00", to: "21:00", seats: 10 },
    { from: "17:00", to: "19:00", seats: 8 },
  ] });
  assert.equal(v.ok, true);
  assert.deepEqual(v.value.reservationWindows, [
    { from: "17:00", to: "19:00", seats: 8 },
    { from: "19:00", to: "21:00", seats: 10 },
  ]);
  assert.deepEqual(v.value.reservationSlots, ["17:00", "19:00"]); // 旧形式互換
  assert.equal(shop.validateReservationWindows([{ from: "19:00", to: "17:00", seats: 10 }]).ok, false);
  assert.equal(shop.validateReservationWindows([{ from: "17:00", to: "19:00", seats: 0 }]).ok, false);
  assert.equal(shop.validateReservationWindows([
    { from: "17:00", to: "19:00", seats: 10 }, { from: "17:00", to: "19:00", seats: 5 },
  ]).ok, false);
  // 旧設定（時刻一覧＋席数）は各時刻から1時間の枠へ移行（受付時刻と人数はそのまま）
  assert.deepEqual(
    shop.resolveReservationWindows({ reservationSlots: ["19:00", "18:00"], seatsPerSlot: 12 }),
    [{ from: "18:00", to: "19:00", seats: 12 }, { from: "19:00", to: "20:00", seats: 12 }]);
  // 旧形式で設定を送っても枠へ移行される
  const legacy = shop.validateSettings({ reservationSlots: ["18:00"], seatsPerSlot: 12 });
  assert.deepEqual(legacy.value.reservationWindows, [{ from: "18:00", to: "19:00", seats: 12 }]);
  // 枠ごとの判定: endTime の無い旧予約は開始時刻で同じ枠に入る
  const w = { from: "17:00", to: "19:00", seats: 10 };
  assert.equal(shop.reservationInWindow({ time: "17:00", endTime: "19:00" }, w), true);
  assert.equal(shop.reservationInWindow({ time: "17:00" }, w), true);
  assert.equal(shop.reservationInWindow({ time: "17:00", endTime: "18:00" }, w), false);
  assert.equal(shop.reservationWindowLabel(w), "17:00〜19:00");
});

test("予約検証: 過去日・受付外時間・電話番号", () => {
  const s = { ...shop.DEFAULT_SETTINGS, reservationWindows: [
    { from: "18:00", to: "20:00", seats: 10 }, { from: "19:00", to: "21:00", seats: 10 }] };
  const now = new Date("2026-12-12T03:00:00Z"); // JST 12:00
  const good = { date: "2026-12-13", time: "18:00", partySize: 4, name: "山田", phone: "090-1234-5678" };
  const v = shop.validateReservation(good, s, now);
  assert.equal(v.ok, true);
  assert.equal(v.value.phone, "09012345678");
  assert.equal(v.value.endTime, "20:00"); // 枠の終了が付く
  assert.equal(shop.validateReservation({ ...good, date: "2026-12-11" }, s, now).ok, false);
  assert.equal(shop.validateReservation({ ...good, time: "17:00" }, s, now).ok, false);
  assert.equal(shop.validateReservation({ ...good, phone: "123" }, s, now).ok, false);
  assert.equal(shop.validateReservation({ ...good, partySize: 0 }, s, now).ok, false);
});

test("席数判定: キャンセル分は数えない", () => {
  const existing = [
    { status: "booked", partySize: 10 },
    { status: "arrived", partySize: 5 },
    { status: "cancelled", partySize: 8 },
  ];
  assert.equal(shop.seatsRemaining(existing, 20), 5);
});

test("状態遷移: 前進のみ、確定後は変更不可", () => {
  assert.equal(shop.canTransitionOrder("new", "preparing"), true);
  assert.equal(shop.canTransitionOrder("new", "paid"), true);
  assert.equal(shop.canTransitionOrder("served", "new"), false);
  assert.equal(shop.canTransitionOrder("paid", "cancelled"), false);
  assert.equal(shop.canTransitionReservation("booked", "arrived"), true);
  assert.equal(shop.canTransitionReservation("arrived", "booked"), false);
  assert.equal(shop.canTransitionReservation("cancelled", "booked"), false);
});

test("売上集計: paid のみ、支払い方法別", () => {
  const s = shop.summarizeOrders([
    { status: "paid", total: 1600, paymentMethod: "cash" },
    { status: "paid", total: 800, paymentMethod: "card" },
    { status: "new", total: 9999 },
    { status: "cancelled", total: 500 },
  ]);
  assert.equal(s.sales, 2400);
  assert.equal(s.paidOrders, 2);
  assert.deepEqual(s.byPaymentMethod, { cash: 1600, card: 800 });
});

test("Connect状態: 旧形式（V1）でも壊れない", () => {
  assert.deepEqual(shop.connectStateFromAccount(null), { connectStatus: "not_started", tapToPayEnabled: false });
  assert.equal(shop.connectStateFromAccount({ charges_enabled: true }).tapToPayEnabled, true);
  assert.equal(shop.connectStateFromAccount({ charges_enabled: false, requirements: {} }).connectStatus, "pending");
  assert.equal(shop.connectStateFromAccount({ charges_enabled: false, requirements: { disabled_reason: "requirements.past_due" } }).connectStatus, "restricted");
});

test("Connect V2: アカウント作成パラメータ（日本・手数料と負債はStripe側・type指定なし）", () => {
  const params = shop.buildConnectAccountParams({ displayName: "まるみ", contactEmail: "a@example.com" });
  assert.equal(params.identity.country, "jp");
  assert.equal(params.dashboard, "full");
  assert.equal(params.defaults.responsibilities.fees_collector, "stripe");
  assert.equal(params.defaults.responsibilities.losses_collector, "stripe");
  assert.equal(params.configuration.merchant.capabilities.card_payments.requested, true);
  assert.deepEqual(params.configuration.customer, {});
  assert.equal("type" in params, false);
  assert.equal(params.contact_email, "a@example.com");
});

test("Connect V2: オンボーディングリンクと状態判定", () => {
  const link = shop.buildAccountLinkParams("acct_1", "https://dx-taro.web.app", "site1");
  assert.equal(link.use_case.type, "account_onboarding");
  assert.deepEqual(link.use_case.account_onboarding.configurations, ["merchant", "customer"]);
  const active = { configuration: { merchant: { capabilities: { card_payments: { status: "active" } } } }, requirements: { summary: { minimum_deadline: { status: "eventually_due" } } } };
  assert.deepEqual(shop.connectStateFromAccount(active), { connectStatus: "active", tapToPayEnabled: true });
  const due = { configuration: { merchant: { capabilities: { card_payments: { status: "pending" } } } }, requirements: { summary: { minimum_deadline: { status: "currently_due" } } } };
  assert.equal(shop.connectStateFromAccount(due).connectStatus, "restricted");
  const pastDue = { configuration: { merchant: { capabilities: { card_payments: { status: "active" } } } }, requirements: { summary: { minimum_deadline: { status: "past_due" } } } };
  assert.equal(shop.connectStateFromAccount(pastDue).connectStatus, "restricted");
});

test("席会計Checkout: direct charge用パラメータ（手数料なし・成功URLで戻る）", () => {
  const params = shop.buildSeatCheckoutParams({ siteName: "まるみ", seatName: "カウンター1", total: 2400, base: "https://dx-taro.web.app", siteId: "s1", seatId: "counter1", orderIds: ["o1", "o2"] });
  assert.equal(params.mode, "payment");
  assert.equal(params.line_items[0].price_data.unit_amount, 2400);
  assert.equal(params.line_items[0].price_data.currency, "jpy");
  assert.equal("payment_intent_data" in params, false);
  assert.match(params.success_url, /cardPaid=1&session_id=\{CHECKOUT_SESSION_ID\}/);
  assert.equal(params.metadata.orderIds, "o1,o2");
});

test("日付ユーティリティ", () => {
  assert.equal(shop.isValidDateStr("2026-02-29"), false);
  assert.equal(shop.isValidDateStr("2026-12-12"), true);
  assert.equal(shop.todayJst(new Date("2026-12-12T16:00:00Z")), "2026-12-13");
});

test("番号席: QRを番号で幾つでも、登録なしでも注文できる", () => {
  assert.deepEqual(shop.parseNumberSeat("n12"), { id: "n12", name: "12番", number: 12 });
  assert.equal(shop.parseNumberSeat("n0"), null);
  assert.equal(shop.parseNumberSeat("n10000"), null);
  assert.equal(shop.parseNumberSeat("n012"), null);
  assert.equal(shop.parseNumberSeat("box1"), null);
  const s = { seats: [{ id: "box1", name: "ボックス1" }] };
  const v = shop.validateOrderRequest({ seatId: "n9999" }, s, { source: "mobile" });
  assert.equal(v.ok, true);
  assert.deepEqual([v.value.seatId, v.value.seatName], ["n9999", "9999番"]);
  assert.equal(shop.resolveSeat(s, "box1").name, "ボックス1");
  assert.equal(shop.resolveSeat(s, "n3").name, "3番");
  assert.equal(shop.resolveSeat(s, "nope"), null);
});

test("領収書希望: 宛名空欄は上様、但し書き初期値、長さ上限", () => {
  assert.equal(shop.validateReceiptRequest({}).value, null);
  assert.deepEqual(shop.validateReceiptRequest({ receipt: true }).value, { name: "上様", note: "飲食代として" });
  assert.deepEqual(
    shop.validateReceiptRequest({ receipt: true, receiptName: "山田商事", receiptNote: "会食代として" }).value,
    { name: "山田商事", note: "会食代として" });
  assert.equal(shop.validateReceiptRequest({ receipt: true, receiptName: "あ".repeat(51) }).ok, false);
});

test("レシート: 明細合算と合計、領収書は明細なし", () => {
  const d = shop.buildReceipt({
    siteName: "まる八食堂", seatName: "12番", paymentMethod: "cash",
    paidAt: "2026-12-12T03:00:00.000Z", checkoutId: "AbC123xyz999",
    orders: [
      { total: 1200, items: [{ name: "ラーメン", price: 800, qty: 1 }, { name: "餃子", price: 400, qty: 1 }] },
      { total: 800, items: [{ name: "ラーメン", price: 800, qty: 1 }] },
    ],
    receipt: { name: "上様", note: "飲食代として" },
  });
  assert.equal(d.receiptNo, "R-ABC123XY");
  assert.equal(d.total, 2000);
  assert.deepEqual(d.items.find(i => i.name === "ラーメン"), { name: "ラーメン", price: 800, qty: 2, subtotal: 1600 });
  assert.equal(d.ryoshusho.total, 2000);
  assert.equal(d.ryoshusho.name, "上様");
  assert.equal("items" in d.ryoshusho, false);
  const noReceipt = shop.buildReceipt({ siteName: "店", orders: [], checkoutId: "x1" });
  assert.equal(noReceipt.ryoshusho, null);
});

test("画面ベース: 注文用3種・レジ用3種、設定で選べる", () => {
  assert.deepEqual(shop.ORDER_THEMES.map(t => t.id), ["simple", "dark", "colorful"]);
  assert.deepEqual(shop.POS_THEMES.map(t => t.id), ["simple", "dark", "colorful"]);
  assert.equal(shop.DEFAULT_SETTINGS.orderTheme, "simple");
  assert.equal(shop.DEFAULT_SETTINGS.posTheme, "simple");
  const v = shop.validateSettings({ orderTheme: "dark", posTheme: "colorful" });
  assert.equal(v.ok, true);
  assert.equal(v.value.orderTheme, "dark");
  assert.equal(v.value.posTheme, "colorful");
  assert.equal(shop.validateSettings({ orderTheme: "neon" }).ok, false);
  assert.equal(shop.validateSettings({ posTheme: 123 }).ok, false);
  assert.equal(shop.resolveTheme(shop.ORDER_THEMES, "unknown"), "simple");
});

test("配置スタイル: 色と分けて3種ずつ、自由に組み合わせられる", () => {
  assert.deepEqual(shop.ORDER_LAYOUTS.map(t => t.id), ["list", "grid", "big"]);
  assert.deepEqual(shop.POS_LAYOUTS.map(t => t.id), ["list", "grid", "big"]);
  assert.equal(shop.DEFAULT_SETTINGS.orderLayout, "grid");
  assert.equal(shop.DEFAULT_SETTINGS.posLayout, "list");
  // 白い色で配置は大きなボタン型、という組み合わせ
  const v = shop.validateSettings({ orderTheme: "simple", orderLayout: "big", posTheme: "simple", posLayout: "grid" });
  assert.equal(v.ok, true);
  assert.equal(v.value.orderTheme, "simple");
  assert.equal(v.value.orderLayout, "big");
  assert.equal(v.value.posLayout, "grid");
  assert.equal(shop.validateSettings({ orderLayout: "circle" }).ok, false);
  assert.equal(shop.validateSettings({ posLayout: 123 }).ok, false);
  // 旧設定（配置未設定）の移行: カラフルはbig、それ以外は標準配置
  assert.equal(shop.defaultLayoutFor("order", "colorful"), "big");
  assert.equal(shop.defaultLayoutFor("pos", "colorful"), "big");
  assert.equal(shop.defaultLayoutFor("order", "dark"), "grid");
  assert.equal(shop.defaultLayoutFor("pos", "simple"), "list");
  assert.equal(shop.resolveLayout(shop.ORDER_LAYOUTS, undefined, "grid"), "grid");
  assert.equal(shop.resolveLayout(shop.POS_LAYOUTS, "big", "list"), "big");
});

test("自由変形CSS: 色・大きさ・配置は自由、必須要素を消す記述は拒否", () => {
  const okCss = "body{--orange:#c0392b;font-size:18px} .menu-item{border-radius:24px;padding:20px} .qty button{width:48px;height:48px} .menu-grid{grid-template-columns:1fr 1fr}";
  assert.equal(shop.validateCustomCss(okCss).ok, true);
  assert.equal(shop.validateCustomCss("").ok, true);
  assert.equal(shop.validateSettings({ customCss: okCss }).ok, true);
  for (const bad of [
    "#submitOrder{display:none}",
    "button{visibility:hidden}",
    "button{opacity:0}",
    "button{pointer-events:none}",
    "button{font-size:0}",
    "button{width:0;height:0}",
    "button{transform:scale(0)}",
    "button{margin-left:-9999px}",
    "@import url(https://example.com/x.css);",
    "body{background:url(https://example.com/x.png)}",
    "</style><script>alert(1)</script>",
  ]) {
    assert.equal(shop.validateCustomCss(bad).ok, false, bad);
    assert.equal(shop.validateSettings({ customCss: bad }).ok, false, bad);
  }
  assert.equal(shop.validateCustomCss("a{color:red}".repeat(3000)).ok, false); // 長さ上限
});

test("画面の色・配置: shop.htmlのテーマとガード、選択は画面編集だけ（画面のベース欄は無い）", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");
  assert.match(shopHtml, /body\[data-theme="dark"\]/);
  assert.match(shopHtml, /body\[data-theme="colorful"\]/);
  assert.match(shopHtml, /applyScreenDesignTracked\(data\.theme\)/);
  assert.match(shopHtml, /applyTheme\(settings\.posTheme/);
  assert.match(shopHtml, /#submitOrder.*pointer-events:auto !important/s);
  const indexHtml = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
  // 「画面のベース」欄は削除済み。色・配置の選択欄はコンソールに無く、画面編集で選ぶ。
  assert.doesNotMatch(indexHtml, /画面のベース（見た目の出発点）/);
  assert.doesNotMatch(indexHtml, /id="shopThemeSection"/);
  assert.doesNotMatch(indexHtml, /id="shopOrderTheme"/);
  assert.doesNotMatch(indexHtml, /id="shopPosTheme"/);
  assert.match(shopHtml, /body\[data-layout="list"\]/);
  assert.match(shopHtml, /body\[data-layout="big"\]/);
  assert.match(shopHtml, /orderTabletLayout/);
  assert.match(shopHtml, /settings\.posLayout/);
  assert.doesNotMatch(indexHtml, /id="shopOrderLayout"/);
  assert.doesNotMatch(indexHtml, /id="shopPosLayout"/);
  // 画面編集は保存済み設定の色・配置から開き、保存も画面編集側で行う。
  assert.match(indexHtml, /saved\.orderTheme/);
  assert.match(indexHtml, /saved\[t\.layoutField\]/);
  assert.match(indexHtml, /id="shopPreviewSaveBtn"/);
  const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
  assert.match(manual, /customCss/);
  assert.match(manual, /まずイメージに近い色と配置を選んでから手直し/);
  assert.match(manual, /管理画面に色・配置だけの選択欄はありません/);
  assert.doesNotMatch(manual, /画面のベース／Stripe連携/);
  assert.match(manual, /orderLayout/);
  assert.match(manual, /色と配置は自由に組み合わせ/);
});

test("注文履歴: seat-statusが未会計＋直近会計済みと合計を返し、他席は混ざらない", async () => {
  const store = require("../lib/shop-store");
  const ts = d => ({ toDate: () => d });
  const now = new Date();
  const docs = [
    { id: "o1", data: () => ({ seatId: "s1", status: "served", total: 800, items: [{ name: "ラーメン", price: 800, qty: 1 }], createdAt: ts(now) }) },
    { id: "o2", data: () => ({ seatId: "s1", status: "preparing", total: 800, items: [{ name: "餃子", price: 400, qty: 2 }], createdAt: ts(now) }) },
    { id: "o3", data: () => ({ seatId: "s1", status: "paid", total: 500, paymentMethod: "cash", checkoutId: "c1", items: [{ name: "ドリンク", price: 500, qty: 1 }], createdAt: ts(now), paidAt: ts(now) }) },
    // 3時間より前の会計済みは履歴に出さない
    { id: "o4", data: () => ({ seatId: "s1", status: "paid", total: 999, items: [], createdAt: ts(new Date(now - 4 * 3600 * 1000)), paidAt: ts(new Date(now - 4 * 3600 * 1000)) }) },
  ];
  const db = { collection: () => ({ where: (f, op, v) => ({ get: async () => ({ docs: docs.filter(d => d.data()[f] === v) }) }) }) };
  const settings = { seats: [{ id: "s1", name: "カウンター1" }, { id: "s2", name: "ボックス1" }] };
  const r = await store.seatStatus(db, "site1", settings, "s1", "居酒屋まるみ");
  assert.equal(r.status, 200);
  assert.equal(r.body.openOrders.length, 2);
  assert.equal(r.body.openTotal, 1600);
  assert.equal(r.body.paidOrders.length, 1);
  assert.equal(r.body.paidTotal, 500);
  assert.equal(r.body.paidOrders[0].items[0].name, "ドリンク");
  // 未登録の席はエラー（他席の履歴を覗けない）
  const bad = await store.seatStatus(db, "site1", settings, "nope", "居酒屋まるみ");
  assert.equal(bad.status, 422);
});

test("注文履歴画面: メニューに小さな合計＋履歴ボタン、別画面に切り替えて戻れる", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");
  // メニュー画面: 小さな合計表示と注文履歴ボタン
  assert.match(shopHtml, /class="card order-summary"/);
  assert.match(shopHtml, /現在の合計/);
  assert.match(shopHtml, /id="historyBtn">注文履歴</);
  assert.match(shopHtml, /id="seatTotal"/);
  // 履歴は別画面で、戻るボタンがある
  assert.match(shopHtml, /id="historyView" class="hidden"/);
  assert.match(shopHtml, /id="historyBackBtn">← メニューに戻る</);
  assert.match(shopHtml, /historyHtml\(st\.openOrders, st\.openTotal, myPaid, myPaidTotal, st\.visitFun/);
  // 会計済み履歴はこの端末で注文した分だけ
  assert.match(shopHtml, /myPaid = orderedAt \?/);
  // customCssで履歴ボタンが消えないガード
  assert.match(shopHtml, /#historyBtn, #historyBackBtn\{[^}]*pointer-events:auto !important/);
});
