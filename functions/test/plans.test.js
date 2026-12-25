const { test } = require("node:test");
const assert = require("node:assert");
const plans = require("../lib/plans");

test("4段プラン＋会員予約（定義は眠らせて表示しない）", () => {
  assert.deepStrictEqual(Object.keys(plans.PLANS), ["light", "standard", "pro", "promax", "ec"]);
  assert.strictEqual(plans.getPlan("light").maxSites, 1);
  assert.strictEqual(plans.getPlan("light").maxPages, 30);
  assert.strictEqual(plans.getPlan("standard").maxSites, 3);
  assert.strictEqual(plans.getPlan("standard").maxPages, 120);
  assert.strictEqual(plans.getPlan("pro").maxSites, 5);
  assert.strictEqual(plans.getPlan("pro").maxPages, 200);
  assert.strictEqual(plans.getPlan("promax").maxSites, 20);
  assert.strictEqual(plans.getPlan("promax").maxPages, 1000);
  assert.strictEqual(plans.isComingSoon("ec"), true);
  assert.strictEqual(plans.priceLabel("light"), "月額 3,800円（税別）");
  assert.strictEqual(plans.priceLabel("promax"), "月額 29,800円（税別）");
});

test("申し込み画面: 会員予約プランは price ID があっても出さない", () => {
  const prev = { ...process.env };
  process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
  process.env.STRIPE_PRICE_ID_LIGHT = "price_light";
  process.env.STRIPE_PRICE_ID_EC = "price_ec";
  try {
    const ids = plans.availablePlans().map((p) => p.id);
    assert.ok(ids.includes("light"));
    assert.ok(!ids.includes("ec"));
    assert.strictEqual(plans.checkoutConfigured("ec"), false);
    // 定義自体は残り、既存アカウントの上限判定も従来どおり
    assert.deepStrictEqual(plans.limitsForUser({ plan: "ec", billingStatus: "active" }), { maxSites: 5, maxPages: 200, trialSites: 3 });
  } finally {
    process.env = prev;
  }
});

test("上限判定: プラン別／レガシーはプロ相当", () => {
  assert.deepStrictEqual(plans.limitsForUser({ plan: "light", billingStatus: "active" }), { maxSites: 1, maxPages: 30, trialSites: 1 });
  assert.deepStrictEqual(plans.limitsForUser({ plan: "promax", billingStatus: "active" }), { maxSites: 20, maxPages: 1000, trialSites: 5 });
  assert.deepStrictEqual(plans.limitsForUser({ plan: "standard" }), { maxSites: 5, maxPages: 200, trialSites: 3 });
  assert.deepStrictEqual(plans.limitsForUser({}), { maxSites: 5, maxPages: 200, trialSites: 3 });
  assert.deepStrictEqual(plans.limitsForUser({ plan: "unknown", billingStatus: "active" }), { maxSites: 5, maxPages: 200, trialSites: 3 });
});

test("プロマックス年内契約特典: 2026年内契約はずっと25サイト、通常は20サイト", () => {
  const base = { plan: "promax", billingStatus: "active" };
  // フラグ記録あり
  assert.strictEqual(plans.limitsForUser({ ...base, promaxEarlyContractBonus: true }).maxSites, 25);
  assert.strictEqual(plans.limitsForUser({ ...base, promaxEarlyContractBonus: false, createdAt: new Date("2026-12-01T00:00:00+09:00") }).maxSites, 20);
  // フラグ無しの既存アカウントは契約日で判定（2026-12-31 23:59 JST まで対象）
  assert.strictEqual(plans.limitsForUser({ ...base, createdAt: new Date("2026-12-31T23:59:00+09:00") }).maxSites, 25);
  assert.strictEqual(plans.limitsForUser({ ...base, createdAt: new Date("2027-01-01T00:00:00+09:00") }).maxSites, 20);
  assert.strictEqual(plans.limitsForUser({ ...base, contractedAt: { _seconds: Date.parse("2026-12-14T00:00:00+09:00") / 1000 } }).maxSites, 25);
  // 日付もフラグも無ければ通常の20
  assert.strictEqual(plans.limitsForUser(base).maxSites, 20);
  // 他プランには効かない
  assert.strictEqual(plans.limitsForUser({ plan: "pro", billingStatus: "active", promaxEarlyContractBonus: true }).maxSites, 5);
});

test("環境変数が無くても4プランが消えない（2026-12-26 本番で全プラン消失した再発防止）", () => {
  const prev = { ...process.env };
  for (const k of Object.keys(process.env)) {
    if (k.startsWith("STRIPE_PRICE_ID_") || k === "STRIPE_SECRET_KEY") delete process.env[k];
  }
  try {
    const list = plans.availablePlans();
    assert.deepStrictEqual(list.map((p) => p.id), ["light", "standard", "pro", "promax"]);
    // secret が無い間は決済不可として正直に返す（プラン自体は表示される）
    assert.ok(list.every((p) => p.checkoutConfigured === false));
    assert.strictEqual(plans.checkoutConfigured("light"), false);
    // price ID はコード既定値で解決される
    assert.strictEqual(plans.priceId("light"), "price_1UleVOFyfbGzxpuyjgU0sQYg");
    assert.strictEqual(plans.priceId("standard"), "price_1UleXbFyfbGzxpuydZusvt6T");
    assert.strictEqual(plans.priceId("pro"), "price_1UlMKyFyfbGzxpuyApZNWRrS");
    assert.strictEqual(plans.priceId("promax"), "price_1UlebDFyfbGzxpuyG8o1wH6N");
    // secret があれば全プラン決済可になる
    process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
    assert.ok(plans.availablePlans().every((p) => p.checkoutConfigured === true));
    // 環境変数があれば既定値を上書きできる
    process.env.STRIPE_PRICE_ID_LIGHT = "price_override";
    assert.strictEqual(plans.priceId("light"), "price_override");
    delete process.env.STRIPE_PRICE_ID_LIGHT;
    // webhook逆引き: 既定priceと旧「通常プラン」priceの両方でプランが分かる
    assert.strictEqual(plans.planIdForPrice("price_1UleVOFyfbGzxpuyjgU0sQYg"), "light");
    assert.strictEqual(plans.planIdForPrice("price_1UlMFPFyfbGzxpuy1b26ByR3"), "pro");
    assert.strictEqual(plans.planIdForPrice("price_unknown"), null);
  } finally {
    process.env = prev;
  }
});
