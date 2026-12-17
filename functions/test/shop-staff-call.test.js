const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const shop = require("../lib/shop");

const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");
const indexHtml = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
const apiShop = fs.readFileSync(path.join(__dirname, "../shop.js"), "utf8");
const apiIndex = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const store = fs.readFileSync(path.join(__dirname, "../lib/shop-store.js"), "utf8");

const settings = (over = {}) => ({
  seats: [{ id: "counter1", name: "カウンター1" }, { id: "box1", name: "ボックス1" }],
  ...over,
});

test("店員呼び出し: 既定はオンで4種（店員を呼ぶ／お水／お会計／その他）", () => {
  const r = shop.resolveStaffCall(settings());
  assert.equal(r.enabled, true);
  assert.deepEqual(r.kinds.map(k => k.label),
    ["店員を呼ぶ", "お水ください", "お会計お願いします", "その他"]);
  assert.deepEqual(shop.publicStaffCall(settings()).kinds.map(k => k.id),
    ["staff", "water", "check", "other"]);
  // オフにした種類は客側に出ない。ボタン自体のオフも効く
  const custom = settings({ staffCallKinds: [
    { id: "staff", label: "店員を呼ぶ", enabled: true },
    { id: "check", label: "お会計お願いします", enabled: false },
    { id: "cold", label: "お冷やください", enabled: true },
  ] });
  assert.deepEqual(shop.publicStaffCall(custom).kinds.map(k => k.label),
    ["店員を呼ぶ", "お冷やください"]);
  assert.equal(shop.resolveStaffCall(settings({ staffCallEnabled: false })).enabled, false);
  // 保存値が不正なら既定に寄せる（客席からボタンが消えない）
  assert.equal(shop.resolveStaffCall(settings({ staffCallKinds: "x" })).kinds.length, 4);
});

test("店員呼び出し: 種類の検証（文言・重複・上限・enabled）", () => {
  assert.equal(shop.validateStaffCallKinds([{ id: "a", label: "呼ぶ" }]).ok, true);
  assert.equal(shop.validateStaffCallKinds([{ id: "a", label: "" }]).ok, false);
  assert.equal(shop.validateStaffCallKinds([{ id: "a", label: "あ".repeat(21) }]).ok, false);
  assert.equal(shop.validateStaffCallKinds([
    { id: "a", label: "呼ぶ" }, { id: "a", label: "水" }]).ok, false);
  assert.equal(shop.validateStaffCallKinds([
    { id: "a", label: "呼ぶ" }, { id: "b", label: "呼ぶ" }]).ok, false);
  assert.equal(shop.validateStaffCallKinds(
    Array.from({ length: 9 }, (_, i) => ({ id: `k${i}`, label: `種類${i}` }))).ok, false);
  assert.equal(shop.validateStaffCallKinds([{ id: "a", label: "呼ぶ", enabled: "yes" }]).ok, false);
  // id 省略は位置から振る。enabled 省略は出す
  const v = shop.validateStaffCallKinds([{ label: "呼ぶ" }]);
  assert.deepEqual(v.value, [{ id: "call1", label: "呼ぶ", enabled: true }]);
  // 設定保存の検証にも入っている
  assert.equal(shop.validateSettings({ staffCallEnabled: false }, settings()).ok, true);
  assert.equal(shop.validateSettings({ staffCallEnabled: "off" }, settings()).ok, false);
  assert.equal(shop.validateSettings(
    { staffCallKinds: [{ id: "water", label: "お水ください", enabled: false }] }, settings()).ok, true);
});

test("店員呼び出し: 席とONの種類だけ受け付け、文言は設定が正", () => {
  const ok = shop.validateStaffCallRequest({ seatId: "box1", kindId: "water", label: "改ざん" }, settings());
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, { seatId: "box1", seatName: "ボックス1", kindId: "water", label: "お水ください" });
  // 番号席も可
  assert.equal(shop.validateStaffCallRequest({ seatId: "n12", kindId: "staff" }, settings()).value.seatName, "12番");
  // 登録にない席・OFFの種類・ボタン自体オフは弾く
  assert.equal(shop.validateStaffCallRequest({ seatId: "zzz", kindId: "staff" }, settings()).ok, false);
  assert.equal(shop.validateStaffCallRequest({ seatId: "box1", kindId: "check" },
    settings({ staffCallKinds: [{ id: "check", label: "お会計", enabled: false }] })).ok, false);
  assert.equal(shop.validateStaffCallRequest({ seatId: "box1", kindId: "staff" },
    settings({ staffCallEnabled: false })).ok, false);
});

test("店員呼び出し: 保存側は対応待ちを全画面で共有し、対応済みで消える", () => {
  assert.ok(store.includes("sites/${siteId}/staffCalls"));
  assert.ok(store.includes("async function createStaffCall"));
  assert.ok(store.includes("async function listStaffCalls"));
  assert.ok(store.includes("async function updateStaffCall"));
  // 同じ席・同じ種類の連打は二重に鳴らさない
  assert.ok(store.includes("already: true"));
  // 客側の「呼び出し中」表示用に seat-status にも入る（テスト分は出さない）
  assert.ok(store.includes("staffCalls,"));
  assert.ok(store.includes("!c.test"));
});

test("店員呼び出し: 公開はモバイルオーダー扱い、店側はログイン必須", () => {
  assert.ok(apiShop.includes('"staff-call": "mobileOrder"'));
  assert.ok(apiShop.includes('r[2] === "staff-call"'));
  assert.ok(apiShop.includes("staffCall: shop.publicStaffCall(settings)"));
  assert.ok(apiShop.includes('rest[0] === "staff-calls"'));
  // テスト注文と同じ扱い: 未公開・OFFの間は自動でテスト
  assert.ok(apiShop.includes('site.status !== "published" || !settings.enabled'));
  // AI窓口の注文一覧にも対応待ちが入る
  assert.ok(apiIndex.includes("listStaffCalls"));
});

test("店員呼び出し: 客席ボタンと、店側全画面（厨房・配膳・レジ・店員）の表示・音・バイブ", () => {
  // 客席: 種類ごとのボタン、呼び出し中表示
  assert.ok(shopHtml.includes("data-staff-call="));
  assert.ok(shopHtml.includes("呼び出し中"));
  assert.ok(shopHtml.includes('publicApi("staff-call"'));
  // 店側: 共通カード＋ポーリング＋対応済み
  assert.ok(shopHtml.includes("function staffCallCardHtml()"));
  assert.ok(shopHtml.includes("function makeStaffCallWatcher(onFresh)"));
  assert.ok(shopHtml.includes("data-staff-call-done"));
  assert.ok(shopHtml.includes("VIBRATE_CALL"));
  assert.ok(shopHtml.includes("showStaffCallToast"));
  // 4画面すべてに入っている（店員・配膳は同じ描画、レジ、キッチンディスプレイ）
  assert.equal(shopHtml.split("${staffCallCardHtml()}").length - 1, 3);
  assert.equal(shopHtml.split("makeStaffCallWatcher(() =>").length - 1, 3);
  // テスト注文画面にもボタン（テスト扱い）
  assert.ok(shopHtml.includes("data-test-staff-call"));
  // プレビューでも見える（確定しない）
  assert.ok(shopHtml.includes("data-pv-call"));
});

test("店員呼び出し: コンソールで出す種類を選べる（オン/オフ・文言）", () => {
  assert.ok(indexHtml.includes("店員呼び出しボタン"));
  assert.ok(indexHtml.includes('id="shopStaffCallToggle"'));
  assert.ok(indexHtml.includes('id="shopStaffCallRows"'));
  assert.ok(indexHtml.includes("staffCallKinds: kinds"));
  assert.ok(manual.includes("店員呼び出しボタン"));
  assert.ok(manual.includes("staffCallKinds"));
});

test("キッチンディスプレイ: 表示名を揃え、内部IDと状態文言はそのまま", () => {
  assert.ok(shopHtml.includes('kitchen: "キッチンディスプレイ"'));
  assert.ok(shopHtml.includes('"kitchen": ["キッチンディスプレイ", "/shop-pos-icon.png"]'));
  assert.ok(shopHtml.includes("キッチンディスプレイを開く"));
  assert.ok(indexHtml.includes("キッチンディスプレイ編集"));
  assert.ok(indexHtml.includes("キッチンディスプレイ用（ホーム画面に貼る）"));
  assert.ok(manual.includes("キッチンディスプレイ"));
  // 旧表示名は残っていない。状態文言「注文入ったよ」と mode=kitchen はそのまま
  for (const html of [shopHtml, indexHtml, manual]) {
    assert.ok(!html.includes("厨房画面"));
    assert.ok(!html.includes("注文きたよ画面"));
  }
  assert.ok(shopHtml.includes("注文入ったよ"));
  assert.ok(shopHtml.includes('mode=kitchen'));
});
