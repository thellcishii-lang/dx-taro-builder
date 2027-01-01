const { test } = require("node:test");
const assert = require("node:assert/strict");
const tc = require("../lib/transfer-credit");
const tcStore = require("../lib/transfer-credit-store");

test("転送クレジット: 換算と含む枠（セットは4機能分）", () => {
  assert.equal(tc.CREDIT_PACK.credits, 1000000);
  assert.equal(tc.CREDIT_PACK.priceYenExTax, 2500);
  assert.equal(tc.includedCredits(["full"]), 2500000);
  assert.equal(tc.includedCredits(["stamp", "coupon"]), 1500000);
  assert.equal(tc.includedCredits([]), 0);
});
test("ゲージ: 50%超で黄色、75%超で赤、100%で full", () => {
  assert.equal(tc.gaugeLevel(50), "ok");
  assert.equal(tc.gaugeLevel(51), "yellow");
  assert.equal(tc.gaugeLevel(75), "yellow");
  assert.equal(tc.gaugeLevel(76), "red");
  assert.equal(tc.gaugeLevel(100), "full");
});
test("目安: 1,000人が開くと約4,000、プッシュ50,000人で約5,000、チャット1,000往復で約16,000", () => {
  const g = Object.fromEntries(tc.actionGuide().map(x => [x.action, x.creditsPer1000]));
  assert.equal(g.customerOpen, 4000);
  assert.equal(g.stampClaim, 5000);
  assert.equal(g.pushSend, 5000);
  assert.equal(g.chatMessage, 16000);
});
test("継続追加の加入月は日割り・満額（翌月1日から月額）", () => {
  const pro = tc.proratedFirstMonthYenInTax(new Date("2027-01-16T03:00:00Z")); // JST 1/16
  assert.equal(pro.daysInMonth, 31);
  assert.equal(pro.remainingDays, 16);
  assert.equal(pro.yenInTax, Math.ceil(2750 * 16 / 31));
});
test("枠いっぱいで止まる。送信は200%まで。月替わりで使用量リセット", () => {
  const settings = { options: { full: { status: "active" } } };
  const month = tc.monthKeyJst();
  const full = tcStore.shape(settings, { month, used: 2500000 }, { billingStatus: "active" });
  assert.equal(full.stopped, true);
  assert.equal(full.sendStopped, false);
  const over = tcStore.shape(settings, { month, used: 5000000 }, { billingStatus: "active" });
  assert.equal(over.sendStopped, true);
  const old = tcStore.shape(settings, { month: "2000-01", used: 9999999 }, { billingStatus: "active" });
  assert.equal(old.used, 0);
  assert.equal(old.stopped, false);
});

const posApi = require("../lib/pos-api");
test("POS連携API: 検証と金額条件のスタンプ数", () => {
  assert.equal(posApi.validateMember({ customerId: "c_abcdefghijklmnop" }).ok, true);
  assert.equal(posApi.validateMember({ customerId: "x" }).ok, false);
  assert.equal(posApi.validatePurchase({ customerId: "c_abcdefghijklmnop", amountYen: 2500, receiptId: "R-1" }).ok, true);
  assert.equal(posApi.validatePurchase({ customerId: "c_abcdefghijklmnop", amountYen: 2500 }).ok, false);
  const per = { stampTriggers: { amount: true, amountMode: "per", amountYen: 1000, amountCount: 1 } };
  assert.equal(posApi.stampsForAmount(per, 2500), 2);
  const th = { stampTriggers: { amount: true, amountMode: "threshold", amountYen: 3000, amountCount: 2 } };
  assert.equal(posApi.stampsForAmount(th, 2500), 0);
  assert.equal(posApi.stampsForAmount(th, 3000), 2);
  assert.equal(posApi.stampsForAmount({}, 10000), 0);
});
