const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const shop = require("../lib/shop");
const square = require("../lib/square");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
const shopJs = fs.readFileSync(path.join(__dirname, "../shop.js"), "utf8");
const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");
const callbackHtml = fs.readFileSync(path.join(__dirname, "../../public/square-callback.html"), "utf8");

test("Square: 未設定なら準備中（configured=false）", () => {
  assert.equal(square.squareConfigured({}), false);
  assert.equal(square.squareConfigured({ SQUARE_POS_CLIENT_ID: "  " }), false);
  assert.equal(square.squareConfigured({ SQUARE_POS_CLIENT_ID: "sq0idp-test" }), true);
  assert.equal(shop.DEFAULT_SETTINGS.squareEnabled, false);
});

test("Square: リンクに金額・コールバック・state が入る", () => {
  const links = square.buildSquarePosLinks({
    clientId: "sq0idp-test",
    callbackUrl: square.squareCallbackUrl("https://dx-taro.web.app/"),
    total: 2540,
    state: square.squareState("site1", "pay1"),
    note: "テスト店 カウンター1",
  });
  assert.ok(links.iosUrl.startsWith("square-commerce-v1://payment/create?data="));
  const data = JSON.parse(decodeURIComponent(links.iosUrl.split("data=")[1]));
  assert.deepEqual(data.amount_money, { amount: 2540, currency_code: "JPY" });
  assert.equal(data.callback_url, "https://dx-taro.web.app/square-callback.html");
  assert.equal(data.client_id, "sq0idp-test");
  assert.equal(data.state, "site1.pay1");
  assert.ok(data.options.supported_tender_types.includes("CREDIT_CARD"));
  assert.ok(links.androidUrl.includes("i.com.squareup.pos.TOTAL_AMOUNT=2540"));
  assert.ok(links.androidUrl.includes("S.com.squareup.pos.REQUEST_METADATA=site1.pay1"));
  assert.equal(square.buildSquarePosLinks({ clientId: null, callbackUrl: "x", total: 100, state: "a.b" }), null);
});

test("Square: コールバック結果（iOS/Android）を読む", () => {
  const ios = square.parseSquareCallback({
    data: JSON.stringify({ status: "ok", transaction_id: "tx1", client_transaction_id: "ctx1", state: "site1.pay1" }),
  });
  assert.deepEqual(ios, { ok: true, transactionId: "tx1", clientTransactionId: "ctx1", errorCode: null, state: "site1.pay1" });
  const android = square.parseSquareCallback({
    "com.squareup.pos.SERVER_TRANSACTION_ID": "tx2",
    "com.squareup.pos.REQUEST_METADATA": "site1.pay2",
  });
  assert.equal(android.ok, true);
  assert.equal(android.transactionId, "tx2");
  const canceled = square.parseSquareCallback({
    data: JSON.stringify({ status: "error", error_code: "payment_canceled", state: "site1.pay3" }),
  });
  assert.equal(canceled.ok, false);
  assert.match(square.squareErrorMessage(canceled.errorCode), /取り消し/);
  assert.equal(square.parseSquareCallback({}), null);
  assert.deepEqual(square.parseSquareState("site1.pay1"), { siteId: "site1", paymentId: "pay1" });
  assert.equal(square.parseSquareState("nope"), null);
});

test("Square: 設定のオン/オフと支払方法", () => {
  const v = shop.validateSettings({ squareEnabled: true }, shop.DEFAULT_SETTINGS);
  assert.equal(v.ok, true, v.errors.join(" / "));
  assert.equal(v.value.squareEnabled, true);
  assert.ok(shop.PAYMENT_METHODS.includes("square"));
});

test("Square: 画面・窓口の配線（Stripeは残す）", () => {
  // サーバー窓口
  assert.ok(shopJs.includes('rest[0] === "square" && rest.length === 2 && rest[1] === "pay-seat"'));
  assert.ok(shopJs.includes('rest[0] === "square" && rest.length === 2 && rest[1] === "confirm"'));
  assert.ok(shopJs.includes("square_not_configured"));
  // 下書き・試作サイトのテスト注文でもSquare決済を開始できる（実機確認用）
  assert.ok(shopJs.includes("テスト注文（下書き・試作サイトの注文）も対象にする"));
  // エラーは表示位置までスクロールして見えるようにする
  assert.ok(shopHtml.includes("el.scrollIntoView"));
  // Stripe側は消していない
  assert.ok(shopJs.includes("terminal-pay-seat"));
  assert.ok(shopJs.includes("checkout-seat"));
  // POS画面
  assert.ok(shopHtml.includes("posSquareBtn"));
  assert.ok(shopHtml.includes("data-square-seat"));
  assert.ok(shopHtml.includes("Square（準備中）"));
  // 画面編集プレビューでも実画面と同じ条件でSquareボタンが出る
  assert.ok(shopHtml.includes("data-pv-act>Squareで会計"));
  assert.ok(shopHtml.includes("data-pv-act>Square ${yen(sampleItem(0).price)}"));
  assert.ok(shopHtml.includes("squareConfigured = s.squareConfigured === true"));
  assert.ok(shopHtml.includes("タッチ決済で会計")); // Stripeタッチ決済も残る
  // コンソール
  assert.ok(index.includes("squareToggle"));
  assert.ok(index.includes("Square POS アプリ"));
  assert.ok(index.includes("Stripe Reader S700")); // Stripe端末欄も残る
  // コールバックページと説明書
  assert.ok(callbackHtml.includes("squareResult"));
  assert.ok(manual.includes("店のPOS会計（対面）はSquareを基本として案内"));
  assert.ok(manual.includes("運営側のSquareアプリ設定は済んでいるので、オンにすれば使えます"));
  assert.ok(!manual.includes("準備中は「使える」と案内しない"));
  // Squareの始め方をAIが誘導する手順
  assert.ok(manual.includes("Square決済の始め方（誘導手順）"));
  assert.ok(manual.includes("画面を開いて見せながら1つずつ"));
  assert.ok(manual.includes("同じ端末のApple Pay等では自分自身に払う形になって払えない"));
  assert.ok(manual.includes("プレビューは見た目の確認用で、注文・会計は確定しません"));
  assert.ok(manual.includes("お店がSquareデータから有効化を申し込む形です（お客さん側の申請ではありません）"));
  assert.ok(manual.includes("年間キャッシュレス決済額3,000万円未満かつ中小企業など"));
});
