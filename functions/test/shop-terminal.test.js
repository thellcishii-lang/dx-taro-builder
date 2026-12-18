const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const shop = require("../lib/shop");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
const shopJs = fs.readFileSync(path.join(__dirname, "../shop.js"), "utf8");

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
    "タッチ決済端末（対応予定）",
    "Stripe Reader S700",
    "端末価格46,480円",
    "対面決済の手数料は3.24%",
    "iD・QUICPay・交通系は使えず",
    "国際ブランドの非接触決済のみ対応予定",
    "現在のオンラインのカード決済（決済画面へ進む形）は手数料3.6%",
    "POSレジでのタッチ決済は対応予定",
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

test("タッチ決済端末: AI説明書は登録窓口と未実装範囲を分けて案内する", () => {
  assert.ok(manual.includes("タッチ決済端末は、管理画面の「POS」タブ"));
  assert.ok(manual.includes("Stripe Reader S700"));
  assert.ok(manual.includes("対面決済手数料は3.24%"));
  assert.ok(manual.includes("端末登録・一覧・状態確認・使う端末の選択はできます"));
  assert.ok(manual.includes("POSレジでのタッチ決済実行は対応予定"));
  assert.ok(manual.includes("現在のカード決済はStripe連携が有効になってから"));
  assert.ok(manual.includes("手数料は3.6%"));
});
