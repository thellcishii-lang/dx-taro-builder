const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const shop = require("../lib/shop");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
const shopJs = fs.readFileSync(path.join(__dirname, "../shop.js"), "utf8");
const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");

test("タッチ決済端末: 推奨端末と条件", () => {
  assert.equal(shop.TERMINAL_RECOMMENDED_READER, "Stripe Reader S700");
  assert.equal(shop.TERMINAL_READER_PRICE_YEN, 46480);
  assert.equal(shop.TERMINAL_FEE_PERCENT, 3.24);
  assert.equal(shop.DEFAULT_SETTINGS.terminalLocationId, null);
  assert.equal(shop.DEFAULT_SETTINGS.terminalReaderId, null);
});

test("タッチ決済端末: 初回登録は登録コードと日本住所が必要", () => {
  const ok = shop.validateTerminalReaderRegistration({
    registrationCode: " pairing-code ",
    label: "レジ横",
    address: {
      postalCode: "100-0001",
      state: "東京都",
      city: "千代田区",
      town: "丸の内",
      line1: "1-1",
      phone: "050-0000-0000",
    },
  });
  assert.equal(ok.ok, true, ok.errors.join(" / "));
  assert.equal(ok.value.registrationCode, "pairing-code");
  assert.equal(ok.value.label, "レジ横");

  const bad = shop.validateTerminalReaderRegistration({ registrationCode: "", address: {} });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some(e => e.includes("登録コード")));
  assert.ok(bad.errors.some(e => e.includes("郵便番号")));

  // Location登録済みなら住所なしで追加できる
  const add = shop.validateTerminalReaderRegistration(
    { registrationCode: "next-code" },
    { hasLocation: true }
  );
  assert.equal(add.ok, true, add.errors.join(" / "));
});

test("タッチ決済端末: LocationとReaderの登録パラメータ", () => {
  const location = shop.buildTerminalLocationParams({
    siteName: "テスト店",
    address: {
      postalCode: "100-0001",
      state: "東京都",
      city: "千代田区",
      town: "丸の内",
      line1: "1-1",
      line2: "",
      phone: "050-0000-0000",
    },
  });
  assert.equal(location.display_name_kanji, "テスト店");
  assert.equal(location.address_kanji.country, "JP");
  assert.equal(location.address_kanji.postal_code, "100-0001");
  assert.equal(location.address_kanji.town, "丸の内");
  assert.equal(location.phone, "050-0000-0000");
  assert.equal("address" in location, false);

  assert.deepEqual(
    shop.buildTerminalReaderParams({ registrationCode: "code", label: "レジ横", locationId: "tml_123" }),
    { registration_code: "code", location: "tml_123", label: "レジ横" }
  );
});

test("タッチ決済端末: 管理画面へ返す端末の形", () => {
  const shape = shop.terminalReaderShape({
    id: "tmr_123",
    label: "レジ横",
    device_type: "stripe_reader_s700",
    serial_number: "S700-001",
    status: "online",
    location: "tml_123",
  }, "tmr_123");
  assert.deepEqual(shape, {
    id: "tmr_123",
    label: "レジ横",
    deviceType: "stripe_reader_s700",
    serialNumber: "S700-001",
    status: "online",
    locationId: "tml_123",
    selected: true,
  });
});

test("タッチ決済端末: 管理画面に登録窓口と一覧・状態表示がある", () => {
  for (const id of [
    "terminalBox", "terminalRegistrationCode", "terminalReaderLabel",
    "terminalAddressDetails", "terminalPostalCode", "terminalState",
    "terminalCity", "terminalTown", "terminalLine1", "terminalLine2",
    "terminalPhone", "terminalRegisterBtn", "terminalReloadBtn",
    "terminalReadersList", "terminalMsg",
  ]) assert.ok(index.includes(id), id);
  for (const text of [
    "タッチ決済端末",
    "Stripe Reader S700",
    "端末価格46,480円",
    "対面決済の手数料は3.24%",
    "iD・QUICPay・交通系は使えず",
    "国際ブランドの非接触決済のみ対応です",
    "オンラインのカード決済（決済画面へ進む形）は手数料3.6%",
    "POSレジの席会計とレジ会計で「タッチ決済」ボタンが使えます",
    "使う端末にする",
    "登録を解除",
  ]) assert.ok(index.includes(text), text);
});

test("タッチ決済端末: APIは連携アカウント側へ登録・一覧・選択・解除する", () => {
  for (const text of [
    'rest[1] === "terminal-readers" && req.method === "GET"',
    'rest[1] === "terminal-readers" && req.method === "POST"',
    'rest[1] === "terminal-reader-select" && req.method === "POST"',
    'rest[1] === "terminal-readers" && req.method === "DELETE"',
    "stripe.terminal.locations.create",
    "stripe.terminal.readers.create",
    "stripe.terminal.readers.list",
    "stripe.terminal.readers.retrieve",
    "stripe.terminal.readers.del",
    "stripeAccount: settings.connectAccountId",
    "terminalLocationId: locationId",
    "terminalReaderId: reader.id",
  ]) assert.ok(shopJs.includes(text), text);
});

test("タッチ決済: PaymentIntentはcard_present・manual capture・direct charge用metadata", () => {
  const params = shop.buildTerminalPaymentIntentParams({
    siteName: "テスト店", seatName: "カウンター1", total: 2400,
    siteId: "s1", seatId: "counter1", orderIds: ["o1", "o2"],
  });
  assert.equal(params.amount, 2400);
  assert.equal(params.currency, "jpy");
  assert.deepEqual(params.payment_method_types, ["card_present"]);
  assert.equal(params.capture_method, "manual");
  assert.deepEqual(params.metadata, { kind: "terminal_seat", siteId: "s1", seatId: "counter1", orderIds: "o1,o2" });
  // application_fee は付けない（運営は手数料を取らない）
  assert.equal("application_fee_amount" in params, false);
});

test("タッチ決済: 進行状態の判定（かざす前を失敗にしない）", () => {
  // かざす前・処理中
  assert.equal(shop.terminalPaymentState({ status: "requires_payment_method" }, { action: { status: "in_progress" } }).state, "processing");
  assert.equal(shop.terminalPaymentState({ status: "processing" }, null).state, "processing");
  // 承認済み（capture待ち）と完了
  assert.equal(shop.terminalPaymentState({ status: "requires_capture" }, null).state, "authorized");
  assert.equal(shop.terminalPaymentState({ status: "succeeded" }, null).state, "paid");
  assert.equal(shop.terminalPaymentState({ status: "canceled" }, null).state, "cancelled");
  // 端末側の失敗（拒否等）は理由付きで失敗
  const failed = shop.terminalPaymentState(
    { status: "requires_payment_method", last_payment_error: { message: "カードが拒否されました" } },
    { action: { status: "failed", failure_message: "カードが拒否されました" } });
  assert.equal(failed.state, "failed");
  assert.ok(failed.message.includes("拒否"));
});

test("タッチ決済: POS実行API（開始・確認・取消）が連携アカウント側で動く", () => {
  for (const text of [
    'rest[1] === "terminal-pay-seat" && req.method === "POST"',
    'rest[1] === "terminal-pay-status" && req.method === "POST"',
    'rest[1] === "terminal-pay-cancel" && req.method === "POST"',
    "stripe.terminal.readers.processPaymentIntent",
    "stripe.terminal.readers.cancelAction",
    "stripe.paymentIntents.create",
    "stripe.paymentIntents.capture",
    "stripe.paymentIntents.cancel",
    "terminal_reader_not_selected",
    "terminal_reader_offline",
    'paymentMethod: "card"',
  ]) assert.ok(shopJs.includes(text), text);
  // POS画面: 席ごと・レジ会計の両方にボタン、待ち受けと取消、準備中表示なし
  for (const text of [
    "data-touch-seat", "posTouchBtn", "タッチ決済で会計",
    "connect/terminal-pay-seat", "connect/terminal-pay-status", "connect/terminal-pay-cancel",
    "端末にカード・スマホをかざしてください",
  ]) assert.ok(shopHtml.includes(text), text);
  assert.equal(shopHtml.includes("タッチ決済（準備中）"), false);
});

test("タッチ決済端末: AI説明書は登録からPOS実行まで案内する", () => {
  assert.ok(manual.includes("Stripeのタッチ決済端末も残っています。管理画面の「POS」タブ"));
  assert.ok(manual.includes("Stripe Reader S700"));
  assert.ok(manual.includes("対面決済手数料は3.24%"));
  assert.ok(manual.includes("端末を登録して「使う端末」に選ぶと、POSレジの席会計とレジ会計に「タッチ決済」ボタンが出ます"));
  assert.ok(manual.includes("お客さんがカード・スマホをかざすと承認・確定して会計済みになり"));
  assert.ok(manual.includes("ネット決済（カード入力の決済画面）はStripe連携です。Stripe連携が有効になってから"));
  assert.ok(manual.includes("店（対面）はSquare、ネットはStripe"));
  assert.equal(manual.includes("どちらか一方を本筋と決めつけず"), false);
  assert.ok(manual.includes("手数料は3.6%"));
});
