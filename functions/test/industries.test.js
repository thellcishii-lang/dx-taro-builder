const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const industries = require("../lib/industries");

test("業種リスト: idは英字スラッグ、表示は日本語、重複なし", () => {
  const ids = industries.INDUSTRIES.map((i) => i.id);
  assert.strictEqual(new Set(ids).size, ids.length);
  for (const ind of industries.INDUSTRIES) {
    assert.match(ind.id, /^[a-z]+$/);
    assert.ok(ind.name.length > 0);
  }
  assert.strictEqual(industries.industryName("restaurant"), "飲食店");
  assert.strictEqual(industries.industryName("esthetics"), "エステサロン");
  assert.strictEqual(industries.industryName(null), null);
  assert.strictEqual(industries.industryName("unknown"), null);
});

test("申し込み: ライトは業種必須、他プランは任意", () => {
  assert.deepStrictEqual(industries.validateSignupIndustry("light", "restaurant"), { industry: "restaurant", errors: [] });
  const missing = industries.validateSignupIndustry("light", "");
  assert.strictEqual(missing.industry, null);
  assert.strictEqual(missing.errors.length, 1);
  assert.match(missing.errors[0], /業種別/);
  assert.deepStrictEqual(industries.validateSignupIndustry("standard", ""), { industry: null, errors: [] });
  assert.deepStrictEqual(industries.validateSignupIndustry("pro", "salon"), { industry: "salon", errors: [] });
  assert.strictEqual(industries.validateSignupIndustry("standard", "nope").errors.length, 1);
  assert.strictEqual(industries.validateSignupIndustry("light", 123).errors.length, 1);
});

test("実効プラン: レガシーはプロ相当（サイトごとに選べる）", () => {
  assert.strictEqual(industries.effectivePlanId({ plan: "light", billingStatus: "active" }), "light");
  assert.strictEqual(industries.effectivePlanId({ plan: "light" }), "pro");
  assert.strictEqual(industries.effectivePlanId({}), "pro");
  assert.strictEqual(industries.canChooseSiteIndustry("light"), false);
  assert.strictEqual(industries.canChooseSiteIndustry("standard"), true);
  assert.strictEqual(industries.canChooseSiteIndustry("promax"), true);
});

test("サイト作成: ライトは契約業種が自動で付き、違う業種は拒否", () => {
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "light", userIndustry: "restaurant", requested: undefined }),
    { ok: true, industry: "restaurant" }
  );
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "light", userIndustry: "restaurant", requested: "restaurant" }),
    { ok: true, industry: "restaurant" }
  );
  const fixed = industries.resolveSiteIndustry({ planId: "light", userIndustry: "restaurant", requested: "salon" });
  assert.strictEqual(fixed.ok, false);
  assert.strictEqual(fixed.code, "industry_fixed");
  // 契約業種が未設定の既存ライトは未設定のまま作れる（壊さない）
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "light", userIndustry: null, requested: undefined }),
    { ok: true, industry: null }
  );
});

test("サイト作成: スタンダード以上はサイトごとに選べる（未設定も可）", () => {
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "standard", userIndustry: "restaurant", requested: "esthetics" }),
    { ok: true, industry: "esthetics" }
  );
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "pro", userIndustry: null, requested: undefined }),
    { ok: true, industry: null }
  );
  assert.strictEqual(
    industries.resolveSiteIndustry({ planId: "pro", userIndustry: null, requested: "nope" }).ok,
    false
  );
});

test("業種変更: ライトは不可、スタンダード以上は可（nullで未設定に戻せる）", () => {
  const fixed = industries.validateSiteIndustryChange({ planId: "light", userIndustry: "restaurant", requested: "salon" });
  assert.strictEqual(fixed.ok, false);
  assert.strictEqual(fixed.code, "industry_fixed");
  assert.deepStrictEqual(
    industries.validateSiteIndustryChange({ planId: "standard", userIndustry: null, requested: "clinic" }),
    { ok: true, industry: "clinic" }
  );
  assert.deepStrictEqual(
    industries.validateSiteIndustryChange({ planId: "standard", userIndustry: null, requested: null }),
    { ok: true, industry: null }
  );
});

test("画面・窓口に業種が入っている（申し込み必須表示／コンソール固定表示／AI窓口）", () => {
  const root = path.join(__dirname, "..", "..");
  const signup = fs.readFileSync(path.join(root, "public/signup.html"), "utf8");
  assert.match(signup, /id="industry"/);
  assert.match(signup, /ライトプランは業種別です/);
  const consoleHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.match(consoleHtml, /siteIndustry/);
  assert.match(consoleHtml, /契約時の業種で固定です/);
  assert.match(consoleHtml, /サイトごとに業種を選べます/);
  const manual = fs.readFileSync(path.join(root, "public/ai-manual.html"), "utf8");
  assert.match(manual, /GET +\/industries/);
  assert.match(manual, /ライトプランは業種別です/);
  const rules = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");
  assert.match(rules, /industryCreateOk/);
  assert.match(rules, /industryUpdateOk/);
});
