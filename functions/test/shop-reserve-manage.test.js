// 予約管理（左カレンダー・右一覧）と予約のSMS認証（一通8円・デポジット式）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const shop = require("../lib/shop");
const smsAuth = require("../lib/sms-auth");

const read = f => fs.readFileSync(path.join(__dirname, "..", "..", f), "utf8");

test("カレンダー選択: ドラッグ期間の展開と選択日の正規化", () => {
  assert.deepEqual(shop.expandDateRange("2026-12-13", "2026-12-15"),
    ["2026-12-13", "2026-12-14", "2026-12-15"]);
  // 逆向きドラッグ（後ろから前へ）でも同じ期間になる
  assert.deepEqual(shop.expandDateRange("2026-12-15", "2026-12-13"),
    ["2026-12-13", "2026-12-14", "2026-12-15"]);
  assert.deepEqual(shop.expandDateRange("x", "2026-12-13"), []);
  assert.ok(shop.expandDateRange("2026-01-01", "2026-12-31").length <= shop.RESERVATION_SELECT_MAX_DAYS);
  // Shiftで足した日は重複除去・日付順
  assert.deepEqual(shop.normalizeSelectedDates(["2026-12-20", "2026-12-13", "2026-12-20", "bad"]),
    ["2026-12-13", "2026-12-20"]);
});

test("予約一覧は上が新しい順", () => {
  const list = [
    { date: "2026-12-13", time: "11:30", createdAt: "2026-12-10T00:00:00Z" },
    { date: "2026-12-15", time: "18:00", createdAt: "2026-12-11T00:00:00Z" },
    { date: "2026-12-15", time: "18:00", createdAt: "2026-12-12T00:00:00Z" },
    { date: "2026-12-14", time: "19:00", createdAt: "2026-12-12T00:00:00Z" },
  ];
  const sorted = shop.sortReservationsNewestFirst(list);
  assert.deepEqual(sorted.map(r => `${r.date} ${r.createdAt}`), [
    "2026-12-15 2026-12-12T00:00:00Z",
    "2026-12-15 2026-12-11T00:00:00Z",
    "2026-12-14 2026-12-12T00:00:00Z",
    "2026-12-13 2026-12-10T00:00:00Z",
  ]);
});

test("SMS認証: 一通8円・デポジット金額・残高と残り通数", () => {
  assert.equal(smsAuth.SMS_AUTH_PRICE_YEN, 8);
  assert.equal(smsAuth.validateSmsDepositAmount(800).ok, true); // 100通分
  assert.equal(smsAuth.validateSmsDepositAmount(100).ok, false);
  const state = smsAuth.smsAuthState({ smsAuthEnabled: true, smsDepositBalance: 800 }, true);
  assert.equal(state.active, true);
  assert.equal(state.remainingMessages, 100);
  // 事業者未設定の間は有効にならない（予約は今まで通り）
  assert.equal(smsAuth.smsAuthState({ smsAuthEnabled: true, smsDepositBalance: 800 }, false).active, false);
  assert.equal(smsAuth.smsAuthState({ smsAuthEnabled: false, smsDepositBalance: 800 }, true).active, false);
  assert.equal(smsAuth.smsAuthState({}, true).depositBalance, 0);
});

test("SMS認証: コード生成とハッシュ照合、電話番号の正規化", () => {
  assert.equal(smsAuth.generateSmsCode(() => 42), "000042");
  const hash = smsAuth.hashSmsCode("site1", "09012345678", "000042");
  assert.equal(smsAuth.smsCodeMatches("site1", "09012345678", "000042", hash), true);
  assert.equal(smsAuth.smsCodeMatches("site1", "09012345678", "000043", hash), false);
  assert.equal(smsAuth.smsCodeMatches("site1", "09099999999", "000042", hash), false);
  assert.equal(smsAuth.normalizePhone("090-1234-5678"), "09012345678");
  assert.equal(smsAuth.normalizePhone("abc"), null);
});

test("設定検証: smsAuthEnabled は受け付けるが残高は書けない", () => {
  assert.deepEqual(shop.validateSettings({ smsAuthEnabled: true }).value, { smsAuthEnabled: true });
  assert.equal(shop.validateSettings({ smsAuthEnabled: "yes" }).ok, false);
  // 残高（smsDepositBalance）はサーバーだけが書く。送っても無視される
  assert.equal(shop.validateSettings({ smsDepositBalance: 99999 }).ok, false);
  assert.equal(shop.DEFAULT_SETTINGS.smsAuthEnabled, false);
  assert.equal(shop.DEFAULT_SETTINGS.smsDepositBalance, 0);
});

test("画面・API・説明書・ルールの存在", () => {
  const shopHtml = read("public/shop.html");
  // 左カレンダー右一覧、ドラッグ期間、Shiftで足す、印刷
  assert.ok(shopHtml.includes('class="reserve-manage"'));
  assert.ok(shopHtml.includes("data-cal-date"));
  assert.ok(shopHtml.includes("pointerenter"));
  assert.ok(shopHtml.includes("e.shiftKey"));
  assert.ok(shopHtml.includes("Shiftを押しながら押すと、日にちを足していけます"));
  assert.ok(shopHtml.includes("予約一覧を印刷"));
  assert.ok(shopHtml.includes("reservations?dates="));
  // 予約フォームのSMS認証コード入力
  assert.ok(shopHtml.includes("rSmsSendBtn"));
  assert.ok(shopHtml.includes("reservations/sms-code"));
  const shopJs = read("functions/shop.js");
  assert.ok(shopJs.includes("deposit-checkout"));
  assert.ok(shopJs.includes("SMS_PROVIDER_URL"));
  assert.ok(shopJs.includes("smsAuthRequired: state.active"));
  const billing = read("functions/billing.js");
  assert.ok(billing.includes('kind === "sms_deposit"'));
  assert.ok(billing.includes("creditSmsDeposit"));
  const index = read("public/index.html");
  assert.ok(index.includes("SMS認証をつける"));
  assert.ok(index.includes("一通8円のデポジット式"));
  assert.ok(index.includes("shopSmsDepositBtn"));
  const manual = read("public/ai-manual.html");
  assert.ok(manual.includes("予約管理画面と予約のSMS認証"));
  assert.ok(manual.includes("一通8円のデポジット式"));
  const rules = read("firestore.rules");
  assert.ok(rules.includes("match /smsLedger/{docId}"));
  assert.ok(rules.includes("match /smsVerifications/{docId}"));
});

test("顧客台帳: 電話番号で集約し、名前・メールは最新、回数と履歴", () => {
  const customers = shop.aggregateReservationCustomers([
    { date: "2026-12-01", time: "18:00", name: "山田", phone: "090-1111-2222", email: "old@example.com", status: "arrived" },
    { date: "2026-12-10", time: "19:00", name: "山田 太郎", phone: "09011112222", email: "new@example.com", status: "booked" },
    { date: "2026-12-05", time: "12:00", name: "山田 太郎", phone: "09011112222", status: "cancelled" },
    { date: "2026-12-12", time: "12:00", name: "佐藤", phone: "08033334444", status: "arrived" },
  ]);
  assert.equal(customers.length, 2);
  const yamada = customers.find(c => c.phone === "09011112222");
  assert.equal(yamada.name, "山田 太郎");
  assert.equal(yamada.email, "new@example.com");
  assert.equal(yamada.reservationCount, 2); // キャンセル除く
  assert.equal(yamada.arrivedCount, 1);
  assert.equal(yamada.cancelledCount, 1);
  assert.equal(yamada.lastDate, "2026-12-10");
  assert.equal(yamada.reservations[0].date, "2026-12-10"); // 履歴は新しい順
  assert.equal(customers[0].name, "佐藤"); // 最終予約が新しい順
});

test("テーブル別タイムライン: 席の行・未割当・キャンセル除外", () => {
  const rows = shop.reservationTimelineRows(
    [{ id: "s1", name: "テーブル1" }, { id: "s2", name: "カウンター1" }],
    [
      { time: "19:00", seatId: "s1", status: "booked", name: "B" },
      { time: "17:00", seatId: "s1", status: "arrived", name: "A" },
      { time: "18:00", seatId: null, status: "booked", name: "C" },
      { time: "18:30", seatId: "gone", status: "booked", name: "D" },
      { time: "18:00", seatId: "s2", status: "cancelled", name: "E" },
    ]);
  assert.deepEqual(rows.map(r => r.seatName), ["テーブル1", "カウンター1", "未割当"]);
  assert.deepEqual(rows[0].reservations.map(r => r.name), ["A", "B"]); // 時間順
  assert.equal(rows[1].reservations.length, 0);
  assert.deepEqual(rows[2].reservations.map(r => r.name), ["C", "D"]);
});

test("予約のメールは任意・形式チェック、画面にタイムラインと顧客台帳", () => {
  const settings = { reservationWindows: [{ from: "17:00", to: "19:00", seats: 10 }] };
  const base = { date: shop.todayJst(), time: "17:00", partySize: 2, name: "山田", phone: "09011112222" };
  assert.equal(shop.validateReservation(base, settings).value.email, "");
  assert.equal(shop.validateReservation({ ...base, email: "a@example.com" }, settings).value.email, "a@example.com");
  assert.equal(shop.validateReservation({ ...base, email: "not-mail" }, settings).ok, false);
  const shopHtml = read("public/shop.html");
  assert.ok(shopHtml.includes("テーブル別タイムライン"));
  assert.ok(shopHtml.includes("顧客台帳"));
  assert.ok(shopHtml.includes("data-seat-for"));
  assert.ok(shopHtml.includes("reservations?all=1"));
  assert.ok(shopHtml.includes('id="rEmail"'));
  const store = read("functions/lib/shop-store.js");
  assert.ok(store.includes("patch.seatId = seat.id"));
  const manual = read("public/ai-manual.html");
  assert.ok(manual.includes("テーブル別タイムラインは席（テーブル）ごとに"));
});
