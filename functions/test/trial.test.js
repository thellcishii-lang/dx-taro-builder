const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const trial = require("../lib/trial");
const plans = require("../lib/plans");

const consoleHtml = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
const rules = fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8");
const api = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");

test("試作枠: ライト1・スタンダード1・プロ3・プロマックス5", () => {
  assert.strictEqual(plans.getPlan("light").trialSites, 1);
  assert.strictEqual(plans.getPlan("standard").trialSites, 1);
  assert.strictEqual(plans.getPlan("pro").trialSites, 3);
  assert.strictEqual(plans.getPlan("promax").trialSites, 5);
  assert.deepStrictEqual(
    plans.limitsForUser({ plan: "light", billingStatus: "active" }),
    { maxSites: 1, maxPages: 30, trialSites: 1 }
  );
  // レガシーはプロ相当（試作3つ）
  assert.deepStrictEqual(plans.limitsForUser({}), { maxSites: 5, maxPages: 200, trialSites: 3 });
});

test("kind判定: kind無しの既存サイトは本番", () => {
  assert.strictEqual(trial.kindOf({}), "production");
  assert.strictEqual(trial.kindOf({ kind: "trial" }), "trial");
  assert.strictEqual(trial.isTrial({ kind: "trial" }), true);
  assert.deepStrictEqual(trial.validateKind(undefined), { ok: true, kind: "production" });
  assert.deepStrictEqual(trial.validateKind("trial"), { ok: true, kind: "trial" });
  assert.strictEqual(trial.validateKind("draft").ok, false);
});

test("作成可否: 本番枠と試作枠は別々に数える", () => {
  const limits = { maxSites: 1, trialSites: 1 };
  const sites = [{ id: "a", kind: "production" }];
  assert.strictEqual(trial.canCreate(sites, limits, "production"), false);
  // 本番が埋まっていても試作は作れる
  assert.strictEqual(trial.canCreate(sites, limits, "trial"), true);
  const both = [...sites, { id: "b", kind: "trial" }];
  assert.strictEqual(trial.canCreate(both, limits, "trial"), false);
  assert.deepStrictEqual(trial.usage(both), { production: 1, trial: 1 });
  assert.match(trial.limitMessage(limits, "trial"), /MY書庫に入れる/);
});

test("昇格・降格: 切り替え先の枠に空きが要る", () => {
  const limits = { maxSites: 1, trialSites: 1 };
  const prod = { id: "a", kind: "production" };
  const tr = { id: "b", kind: "trial" };
  // 本番が埋まっていると試作を本番にできない
  const up = trial.canChangeKind([prod, tr], tr, limits, "production");
  assert.strictEqual(up.ok, false);
  assert.strictEqual(up.code, "site_limit");
  // 試作が埋まっていると本番を試作に戻せない
  const down = trial.canChangeKind([prod, tr], prod, limits, "trial");
  assert.strictEqual(down.ok, false);
  assert.strictEqual(down.code, "trial_limit");
  // 空きがあればできる。同じkindへの変更も可
  assert.strictEqual(trial.canChangeKind([tr], tr, limits, "production").ok, true);
  assert.strictEqual(trial.canChangeKind([prod], prod, limits, "trial").ok, true);
  assert.strictEqual(trial.canChangeKind([prod], prod, limits, "production").ok, true);
});

test("コンソール: 本番/試作の使用状況・作成時の選択・切り替えボタン", () => {
  assert.match(consoleHtml, /本番 <span id="siteCount">/);
  assert.match(consoleHtml, /試作 <span id="trialCount">0<\/span> \/ <span id="trialLimit">/);
  assert.match(consoleHtml, /name="createSiteKind" value="production"/);
  assert.match(consoleHtml, /name="createSiteKind" value="trial"/);
  assert.match(consoleHtml, /試作サイト（公開できません。MY書庫に貯められます）/);
  assert.match(consoleHtml, /data-promote-site=/);
  // 一覧の本番行に「試作に戻す」は出さない（試作は行として並ぶ）。切り替えはサイト設定側。
  assert.doesNotMatch(consoleHtml, /data-demote-site=/);
  assert.match(consoleHtml, /id="siteKindBtn"/);
  assert.match(consoleHtml, /async function changeSiteKind\(siteId, toKind\)/);
  assert.match(consoleHtml, /const PLAN_LIMITS = \{ light: \[1, 30, 1\], standard: \[3, 120, 1\], pro: \[5, 200, 3\], promax: \[20, 1000, 5\]/);
});

test("コンソール: 試作は本番の他に、空き枠も含めてプランの数だけ並ぶ", () => {
  // 試作サイト自体が本番と同じ一覧（siteList）に試作バッジ付きで並ぶ
  assert.match(consoleHtml, /badge trial">試作（公開できません）/);
  // 空き枠も含めて試作枠の数だけ常時並べる（プロプランなら試作が3つ並ぶ）
  assert.match(consoleHtml, /const trialEmptyCount = Math\.max\(0, MAX_TRIAL - trials\.length\);/);
  assert.match(consoleHtml, /Array\.from\(\{ length: trialEmptyCount \}/);
  assert.match(consoleHtml, /site-item trial-slot/);
  assert.match(consoleHtml, /試作枠・空き/);
  assert.match(consoleHtml, /production\.map\(siteRow\)\.join\(""\) \+ trials\.map\(siteRow\)\.join\(""\) \+ trialSlotRows;/);
  assert.match(consoleHtml, /空き枠も含めて最初から全部この一覧に並びます（プロプランなら試作が3つ並びます）/);
  // 並び順: 新しいサイトが一番上に出て、試作はその下に下がって表示される
  assert.match(consoleHtml, /sort\(\(a,b\) => createdAtValue\(b\) - createdAtValue\(a\)\)/);
  assert.match(consoleHtml, /サイトを作ると一番上に出て、試作はその下に下がって並びます/);
  // 空き行のボタン（複数）から試作を初期選択にして作成モーダルを開く
  assert.match(consoleHtml, /querySelectorAll\("\[data-create-trial\]"\)/);
  assert.match(consoleHtml, /openCreateSiteModal\("trial"\)/);
  assert.match(consoleHtml, /function openCreateSiteModal\(preferredKind\)/);
  // 本番1サイトの契約でも試作が作れることが画面文言で分かる
  assert.match(consoleHtml, /本番1サイトの契約でも、本番とは別に試作を作れます/);
  assert.match(consoleHtml, /本番サイトの枠とは別なので、本番が上限でも作れます/);
});

test("コンソール: 試作は公開できず、書庫は種類を覚えて取り出す", () => {
  assert.match(consoleHtml, /試作は公開できません/);
  assert.match(consoleHtml, /\$\("publishBtn"\)\.disabled = billingRestricted \|\| siteKind\(s\) === "trial"/);
  assert.match(consoleHtml, /kindBeforeArchive: siteKind\(site\)/);
  assert.match(consoleHtml, /const restoreKind = archived\.kindBeforeArchive === "trial" \? "trial" : "production"/);
  assert.match(consoleHtml, /kind: restoreKind,/);
});

test("AI窓口: 試作の作成・昇格・公開ガード", () => {
  assert.match(api, /trialLib\.validateKind\(body\.kind\)/);
  assert.match(api, /trialLib\.canCreate\(existing, limits, kindV\.kind\)/);
  assert.match(api, /trialLib\.canChangeKind\(existing, me, limits, kindV\.kind\)/);
  assert.match(api, /error: "trial_site"/);
  assert.match(api, /usage: trialLib\.usage\(list\)/);
});

test("Firestoreルール: 試作は公開状態にできず公開読み取りも不可", () => {
  assert.match(rules, /function kindOk\(\)/);
  assert.match(rules, /request\.resource\.data\.get\("kind", "production"\) == "trial"/);
  assert.match(rules, /allow get: if resource\.data\.status == "published"\s*\n\s*&& resource\.data\.get\("kind", "production"\) != "trial"/);
});

test("AI説明書: 試作枠の説明がある", () => {
  assert.match(manual, /<h2>試作枠<\/h2>/);
  assert.match(manual, /ライト1つ、スタンダード1つ、プロ3つ、プロマックス5つ/);
  assert.match(manual, /"kind": "trial"/);
  assert.match(manual, /書庫の中では何個でも貯められます/);
});
