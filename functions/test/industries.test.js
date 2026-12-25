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
  // 申し込みでは業種を保存しない（旧idが送られても同じ）
  assert.deepStrictEqual(industries.validateSignupIndustry("light", "salon"), { industry: null, errors: [] });
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "standard", userIndustry: null, requested: "office" }),
    { ok: true, industry: "reservation", fixIndustry: false }
  );
  // ライトの契約業種が旧idでも、同じタイプの新id指定は通る
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "light", userIndustry: "beauty", requested: "reservePayNomination", kind: "production" }),
    { ok: true, industry: "reservePayNomination", fixIndustry: false }
  );
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "light", userIndustry: "beauty", requested: undefined, kind: "production" }),
    { ok: true, industry: "reservePayNomination", fixIndustry: false }
  );
});

test("申し込み: 業種は選ばせない（ライト含め任意・送られても保存しない）", () => {
  assert.deepStrictEqual(industries.validateSignupIndustry("light", ""), { industry: null, errors: [] });
  assert.deepStrictEqual(industries.validateSignupIndustry("light", undefined), { industry: null, errors: [] });
  assert.deepStrictEqual(industries.validateSignupIndustry("light", "restaurant"), { industry: null, errors: [] });
  assert.deepStrictEqual(industries.validateSignupIndustry("standard", ""), { industry: null, errors: [] });
  assert.deepStrictEqual(industries.validateSignupIndustry("pro", "reservePay"), { industry: null, errors: [] });
});

test("実効プラン: レガシーはプロ相当（サイトごとに選べる）", () => {
  assert.strictEqual(industries.effectivePlanId({ plan: "light", billingStatus: "active" }), "light");
  assert.strictEqual(industries.effectivePlanId({ plan: "light" }), "pro");
  assert.strictEqual(industries.effectivePlanId({}), "pro");
  assert.strictEqual(industries.canChooseSiteIndustry("light"), false);
  assert.strictEqual(industries.canChooseSiteIndustry("standard"), true);
  assert.strictEqual(industries.canChooseSiteIndustry("promax"), true);
});

test("サイト作成: ライトは最初の本番で業種を決めて固定、試作では固定しない", () => {
  // 未固定の本番は業種指定が必須で、その業種で固定する
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "light", userIndustry: null, requested: "restaurant", kind: "production" }),
    { ok: true, industry: "restaurant", fixIndustry: true }
  );
  const missing = industries.resolveSiteIndustry({ planId: "light", userIndustry: null, requested: undefined, kind: "production" });
  assert.strictEqual(missing.ok, false);
  assert.strictEqual(missing.code, "industry_required");
  // 試作は未指定でも、違う業種でも作れて固定しない
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "light", userIndustry: null, requested: undefined, kind: "trial" }),
    { ok: true, industry: null, fixIndustry: false }
  );
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "light", userIndustry: "restaurant", requested: "reservePay", kind: "trial" }),
    { ok: true, industry: "reservePay", fixIndustry: false }
  );
  // 固定済みの本番は固定業種が自動で付き、違う業種は拒否
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "light", userIndustry: "restaurant", requested: undefined, kind: "production" }),
    { ok: true, industry: "restaurant", fixIndustry: false }
  );
  const fixed = industries.resolveSiteIndustry({ planId: "light", userIndustry: "restaurant", requested: "reservePay", kind: "production" });
  assert.strictEqual(fixed.ok, false);
  assert.strictEqual(fixed.code, "industry_fixed");
});

test("サイト作成: スタンダード以上はサイトごとに選べる（未設定も可）", () => {
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "standard", userIndustry: "restaurant", requested: "reservePayNomination" }),
    { ok: true, industry: "reservePayNomination", fixIndustry: false }
  );
  assert.deepStrictEqual(
    industries.resolveSiteIndustry({ planId: "pro", userIndustry: null, requested: undefined }),
    { ok: true, industry: null, fixIndustry: false }
  );
  assert.strictEqual(
    industries.resolveSiteIndustry({ planId: "pro", userIndustry: null, requested: "nope" }).ok,
    false
  );
});

test("業種変更: ライトは試作で自由、本番で固定。スタンダード以上は可", () => {
  // 試作のままは自由に変えられる
  assert.deepStrictEqual(
    industries.validateSiteIndustryChange({ planId: "light", userIndustry: null, requested: "reservePay", siteKind: "trial", currentIndustry: "restaurant" }),
    { ok: true, industry: "reservePay", fixIndustry: false }
  );
  // 試作→本番で、その業種で固定される
  assert.deepStrictEqual(
    industries.validateSiteIndustryChange({ planId: "light", userIndustry: null, requested: undefined, siteKind: "trial", currentIndustry: "restaurant", toKind: "production" }),
    { ok: true, industry: "restaurant", fixIndustry: true }
  );
  // 業種未設定の試作は本番にできない
  const missing = industries.validateSiteIndustryChange({ planId: "light", userIndustry: null, requested: undefined, siteKind: "trial", currentIndustry: null, toKind: "production" });
  assert.strictEqual(missing.ok, false);
  assert.strictEqual(missing.code, "industry_required");
  // 固定済みで試作の違う業種を本番にすると固定業種に揃う
  assert.deepStrictEqual(
    industries.validateSiteIndustryChange({ planId: "light", userIndustry: "restaurant", requested: undefined, siteKind: "trial", currentIndustry: "reservePay", toKind: "production" }),
    { ok: true, industry: "restaurant", fixIndustry: false }
  );
  // 本番のままの変更は不可
  const fixed = industries.validateSiteIndustryChange({ planId: "light", userIndustry: "restaurant", requested: "reservePay", siteKind: "production", currentIndustry: "restaurant" });
  assert.strictEqual(fixed.ok, false);
  assert.strictEqual(fixed.code, "industry_fixed");
  // 業種未設定の既存本番は一度だけ選んで固定できる
  assert.deepStrictEqual(
    industries.validateSiteIndustryChange({ planId: "light", userIndustry: null, requested: "reservation", siteKind: "production", currentIndustry: null }),
    { ok: true, industry: "reservation", fixIndustry: true }
  );
  assert.deepStrictEqual(
    industries.validateSiteIndustryChange({ planId: "standard", userIndustry: null, requested: "reservation", siteKind: "production", currentIndustry: null }),
    { ok: true, industry: "reservation", fixIndustry: false }
  );
  assert.deepStrictEqual(
    industries.validateSiteIndustryChange({ planId: "standard", userIndustry: null, requested: null, siteKind: "production", currentIndustry: "reservation" }),
    { ok: true, industry: null, fixIndustry: false }
  );
});

test("画面・窓口に業種が入っている（申し込みに業種なし／コンソールで固定／AI窓口）", () => {
  const root = path.join(__dirname, "..", "..");
  const signup = fs.readFileSync(path.join(root, "public/signup.html"), "utf8");
  assert.doesNotMatch(signup, /id="industry"/); // 申し込み入口では業種を選ばせない
  assert.doesNotMatch(signup, /industryPreset/);
  const consoleHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.match(consoleHtml, /siteIndustry/);
  assert.match(consoleHtml, /最初の本番サイトで決めた業種で固定です/);
  assert.match(consoleHtml, /サイトごとに業種を選べます/);
  // サイト作成モーダルでライトは業種を決める（本番で固定、試作では固定しない）。
  assert.match(consoleHtml, /id="createSiteModal"/);
  assert.match(consoleHtml, /id="createSiteIndustry"/);
  assert.match(consoleHtml, /試作サイトでは業種は固定されません/);
  assert.doesNotMatch(consoleHtml, /industry-option/);
  assert.doesNotMatch(consoleHtml, /選んだ業種/);
  assert.match(consoleHtml, /syncCreateSiteIndustry/);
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
  assert.match(manual, /申し込み時には業種を選ばせていません/);
  assert.match(manual, /最初の本番サイトを作る時にタイプを決めて/);
  assert.match(manual, /reservePayNomination（予約会計型・指名あり/);
  assert.match(manual, /近日機能を「使えます」と案内しないでください/);
  const rules = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");
  assert.match(rules, /industryCreateOk/);
  assert.match(rules, /industryUpdateOk/);
  assert.match(rules, /industryFixOk/); // ライトの業種固定は一度だけ本人が書ける
  assert.match(rules, /function migrateIndustry/); // 旧id保存でもライト作成が通る
});
