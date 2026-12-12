const { test } = require("node:test");
const assert = require("node:assert");
const plans = require("../lib/plans");

test("4段プラン＋会員予約（近日リリース）", () => {
  assert.deepStrictEqual(Object.keys(plans.PLANS), ["light", "standard", "pro", "promax", "ec"]);
  assert.strictEqual(plans.getPlan("light").maxSites, 1);
  assert.strictEqual(plans.getPlan("light").maxPages, 30);
  assert.strictEqual(plans.getPlan("standard").maxSites, 3);
  assert.strictEqual(plans.getPlan("standard").maxPages, 120);
  assert.strictEqual(plans.getPlan("pro").maxSites, 5);
  assert.strictEqual(plans.getPlan("pro").maxPages, 200);
  assert.strictEqual(plans.getPlan("promax").maxSites, 25);
  assert.strictEqual(plans.getPlan("promax").maxPages, 600);
  assert.strictEqual(plans.isComingSoon("ec"), true);
  assert.strictEqual(plans.priceLabel("light"), "月額 3,800円（税別）");
  assert.strictEqual(plans.priceLabel("promax"), "月額 29,800円（税別）");
});

test("上限判定: プラン別／レガシーはプロ相当", () => {
  assert.deepStrictEqual(plans.limitsForUser({ plan: "light", billingStatus: "active" }), { maxSites: 1, maxPages: 30, trialSites: 1 });
  assert.deepStrictEqual(plans.limitsForUser({ plan: "promax", billingStatus: "active" }), { maxSites: 25, maxPages: 600, trialSites: 5 });
  assert.deepStrictEqual(plans.limitsForUser({ plan: "standard" }), { maxSites: 5, maxPages: 200, trialSites: 3 });
  assert.deepStrictEqual(plans.limitsForUser({}), { maxSites: 5, maxPages: 200, trialSites: 3 });
  assert.deepStrictEqual(plans.limitsForUser({ plan: "unknown", billingStatus: "active" }), { maxSites: 5, maxPages: 200, trialSites: 3 });
});
