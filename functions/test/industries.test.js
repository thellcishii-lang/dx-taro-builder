const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const industries = require("../lib/industries");

test("業種リスト: 5タイプ、idは英字スラッグ、表示は日本語、重複なし", () => {
  const ids = industries.INDUSTRIES.map((i) => i.id);
  assert.deepStrictEqual(ids, ["restaurant", "reservePay", "reservePayNomination", "reservation", "siteonly"]);
  for (const ind of industries.INDUSTRIES) {
    assert.match(ind.id, /^[a-zA-Z]+$/);
    assert.ok(ind.name.length > 0);
    assert.ok(ind.note.length > 0);
    for (const fid of ind.features) assert.ok(industries.FEATURES[fid], fid);
  }
  assert.strictEqual(industries.industryName("restaurant"), "飲食型");
  assert.strictEqual(industries.industryName("reservePayNomination"), "予約会計型・指名あり");
  assert.strictEqual(industries.industryName(null), null);
  assert.strictEqual(industries.industryName("unknown"), null);
});

test("機能プリセット: タイプごとに必要な物だけ", () => {
  assert.strictEqual(industries.industryPresetLabel("restaurant"), "予約・POSレジ・モバイルオーダー・分析・スタンプ・通知・クーポン・チャット");
  assert.strictEqual(industries.industryPresetLabel("reservePay"), "予約・POSレジ・分析・スタンプ・通知・クーポン・チャット");
  assert.strictEqual(industries.industryPresetLabel("reservePayNomination"), "予約・担当指名・POSレジ・分析・スタンプ・通知・クーポン・チャット");
  assert.strictEqual(industries.industryPresetLabel("reservation"), "予約");
  assert.strictEqual(industries.industryPresetLabel("siteonly"), "サイトのみ");
  assert.deepStrictEqual(industries.industryPreset("siteonly"), []);
  assert.deepStrictEqual(industries.industryPreset(null), []);
  // 前面に出さない業種の機能（物販・サブスク・コース・都度払い）は近日で、プリセットに入らない
  for (const fid of ["retail", "subscription", "course", "payPerUse"]) {
    assert.strictEqual(industries.FEATURES[fid].status, "coming");
    for (const ind of industries.INDUSTRIES) assert.ok(!ind.features.includes(fid), `${ind.id}:${fid}`);
  }
  // タイプに合わない機能は使わない。未設定は従来どおり全部可。
  assert.strictEqual(industries.industryAllows("reservePay", "mobileOrder"), false);
  assert.strictEqual(industries.industryAllows("reservePayNomination", "staffNomination"), true);
  assert.strictEqual(industries.industryAllows("reservation", "pos"), false);
  assert.strictEqual(industries.industryAllows("siteonly", "reservation"), false);
  assert.strictEqual(industries.industryAllows(null, "pos"), true);
});

test("旧業種の移行: 保存済み旧idを5タイプへ読み替える", () => {
  assert.strictEqual(industries.migrateIndustryId("beauty"), "reservePayNomination");
  assert.strictEqual(industries.migrateIndustryId("salon"), "reservePayNomination");
  assert.strictEqual(industries.migrateIndustryId("esthetics"), "reservePay");
  assert.strictEqual(industries.migrateIndustryId("school"), "reservePay");
  assert.strictEqual(industries.migrateIndustryId("retail"), "reservePay");
  assert.strictEqual(industries.migrateIndustryId("hotel"), "reservation");
  assert.strictEqual(industries.migrateIndustryId("clinic"), "reservation");
  assert.strictEqual(industries.migrateIndustryId("office"), "reservation");
  assert.strictEqual(industries.migrateIndustryId("construction"), "siteonly");
  assert.strictEqual(industries.migrateIndustryId("other"), "siteonly");
  assert.strictEqual(industries.migrateIndustryId("restaurant"), "restaurant");
  assert.strictEqual(industries.migrateIndustryId(null), null);
  assert.strictEqual(industries.migrateIndustryId("unknown"), null);
  assert.strictEqual(industries.industryName("salon"), "予約会計型・指名あり");
  assert.strictEqual(industries.industryName("clinic"), "予約だけ型");
  // 旧idで申し込み・作成されても新idで保存される
  assert.deepStrictEqual(industries.validateSignupIndustry("light", "salon"), { industry: "reservePayNomination", errors: [] });
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "standard", userIndustry: null, requested: "office" }),
    { ok: true, industry: "reservation" }
  );
  // ライトの契約業種が旧idでも、同じタイプの新id指定は通る
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "light", userIndustry: "beauty", requested: "reservePayNomination" }),
    { ok: true, industry: "reservePayNomination" }
  );
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "light", userIndustry: "beauty", requested: undefined }),
    { ok: true, industry: "reservePayNomination" }
  );
});

test("申し込み: ライトは業種必須、他プランは任意", () => {
  assert.deepStrictEqual(industries.validateSignupIndustry("light", "restaurant"), { industry: "restaurant", errors: [] });
  const missing = industries.validateSignupIndustry("light", "");
  assert.strictEqual(missing.industry, null);
  assert.strictEqual(missing.errors.length, 1);
  assert.match(missing.errors[0], /業種別/);
  assert.deepStrictEqual(industries.validateSignupIndustry("standard", ""), { industry: null, errors: [] });
  assert.deepStrictEqual(industries.validateSignupIndustry("pro", "reservePay"), { industry: "reservePay", errors: [] });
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
  const fixed = industries.resolveSiteIndustry({ planId: "light", userIndustry: "restaurant", requested: "reservePay" });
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
    industries.resolveSiteIndustry({ planId: "standard", userIndustry: "restaurant", requested: "reservePayNomination" }),
    { ok: true, industry: "reservePayNomination" }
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
  const fixed = industries.validateSiteIndustryChange({ planId: "light", userIndustry: "restaurant", requested: "reservePay" });
  assert.strictEqual(fixed.ok, false);
  assert.strictEqual(fixed.code, "industry_fixed");
  assert.deepStrictEqual(
    industries.validateSiteIndustryChange({ planId: "standard", userIndustry: null, requested: "reservation" }),
    { ok: true, industry: "reservation" }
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
  assert.match(signup, /industryPreset/); // 選んだ業種の機能（近日含む）を表示
  const consoleHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.match(consoleHtml, /siteIndustry/);
  assert.match(consoleHtml, /契約時の業種で固定です/);
  assert.match(consoleHtml, /サイトごとに業種を選べます/);
  // サイト作成モーダルは名前だけ。業種はサイト詳細で選ぶ（ライトは契約業種が自動で付く）。
  assert.match(consoleHtml, /id="createSiteModal"/);
  assert.doesNotMatch(consoleHtml, /createSiteIndustry/);
  assert.doesNotMatch(consoleHtml, /industry-option/);
  assert.doesNotMatch(consoleHtml, /選んだ業種/);
  assert.match(consoleHtml, /const industry = userPlan === "light" \? userIndustry : null;/);
  assert.doesNotMatch(consoleHtml, /番号で入力/);
  assert.doesNotMatch(consoleHtml, /業種の番号が正しくありません/);
  // 5タイプ＋タイプごとに要らない設定を出さない。旧業種の選択肢は残っていない。
  for (const id of ["restaurant", "reservePay", "reservePayNomination", "reservation", "siteonly"]) {
    assert.match(consoleHtml, new RegExp(`id: "${id}"`));
  }
  assert.doesNotMatch(consoleHtml, /id: "(beauty|school|retail|hotel|esthetics|salon|clinic|office|construction|other)"/);
  assert.doesNotMatch(consoleHtml, /shopShowAll/);
  assert.match(consoleHtml, /applyShopTypeVisibility/);
  assert.match(consoleHtml, /要らない設定は出していません/);
  assert.match(consoleHtml, /id="shopStaffSection"/); // 指名ありの担当登録欄
  assert.match(consoleHtml, /担当スタッフ（指名）/);
  assert.match(consoleHtml, /id="shopOrderEditBtn"/); // 入口は予約の下の画面編集2ボタンに寄せる
  // お店機能カードはセクション分け: 予約／席とモバイルオーダー／QRコード（まとめて）／Stripe連携。
  // 色・配置の「画面のベース」欄は無く、画面編集で選ぶ。
  // QRは「QRコード（まとめて）」に集める（席QRだけ席の下）。一番下のPOSレジ欄は重複するので置かない。
  assert.doesNotMatch(consoleHtml, /id="shopThemeSection"/);
  for (const id of ["shopReserveSection", "shopSeatSection", "shopQrSection", "shopConnectSection",
    "shopReserveUrls", "shopSeatUrls", "shopAllQrUrls", "shopWindowRows", "shopWindowAddBtn"]) {
    assert.match(consoleHtml, new RegExp(`id="${id}"`));
  }
  assert.doesNotMatch(consoleHtml, /id="shopUrls"/);
  assert.doesNotMatch(consoleHtml, /id="shopPosSection"/);
  assert.doesNotMatch(consoleHtml, /id="shopPosUrls"/);
  assert.doesNotMatch(consoleHtml, /id="shopSlots"/);
  assert.match(consoleHtml, /予約枠を追加/);
  assert.match(consoleHtml, /何時何分から〜何時何分まで/);
  assert.match(consoleHtml, /shop-preview-panel/); // 右から半分幅のプレビュー
  assert.match(consoleHtml, /サイトだけ型/);
  assert.match(consoleHtml, /エステ・教室はサブスク後、小売はバーコード後、宿泊は泊数型後/);
  const manual = fs.readFileSync(path.join(root, "public/ai-manual.html"), "utf8");
  assert.match(manual, /GET +\/industries/);
  assert.match(manual, /ライトプランは業種別です/);
  assert.match(manual, /reservePayNomination（予約会計型・指名あり/);
  assert.match(manual, /近日機能を「使えます」と案内しないでください/);
  const rules = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");
  assert.match(rules, /industryCreateOk/);
  assert.match(rules, /industryUpdateOk/);
  assert.match(rules, /function migrateIndustry/); // 旧id保存でもライト作成が通る
});
