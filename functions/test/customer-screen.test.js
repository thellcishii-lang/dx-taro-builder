const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const stamp = require("../lib/stamp");
const authenticator = require("../lib/authenticator");

test("お客さん画面デザイン: メイン9種類・アイコン形・案内文の検証", () => {
  assert.equal(stamp.CUSTOMER_MAIN_TYPES.length, 9);
  const ok = stamp.validateCustomerDesign(
    { mainType: "dark-big", iconShape: "circle", birthdayMessage: "特典あります" }, null);
  assert.equal(ok.ok, true);
  assert.equal(ok.value.mainType, "dark-big");
  assert.equal(ok.value.iconShape, "circle");
  assert.equal(stamp.validateCustomerDesign({ mainType: "x" }, null).ok, false);
  assert.equal(stamp.validateCustomerDesign({ iconShape: "square" }, null).ok, false);
  const def = stamp.resolveCustomerDesign(null);
  assert.equal(def.mainType, "simple-standard");
  assert.match(def.birthdayMessage, /お誕生日もしくは記念日/);
  const patch = stamp.validateStampSettingsPatch(
    { customerDesign: { mainType: "colorful-photo" } }, {});
  assert.equal(patch.ok, true);
  assert.equal(patch.value.customerDesign.mainType, "colorful-photo");
});

test("記念日クーポン種類がある", () => {
  assert.ok(stamp.COUPON_KINDS.anniversary);
  assert.equal(stamp.resolveCouponKinds({}).anniversary, true);
  const rules = stamp.validateCouponRules(
    [{ id: "ann1", kind: "anniversary", text: "記念日特典" }]);
  assert.equal(rules.ok, true);
});

test("オーセンティケーター TOTP: 発行コードで検証できる", () => {
  const secret = authenticator.newTotpSecret();
  const now = 1700000000000;
  const code = authenticator.totpCode(secret, now);
  assert.match(code, /^\d{6}$/);
  assert.equal(authenticator.verifyTotp(secret, code, now), true);
  assert.equal(authenticator.verifyTotp(secret, code, now + 30000), true);
  assert.equal(authenticator.verifyTotp(secret, "000000", now + 3600000), false);
  assert.match(authenticator.otpauthUrl(secret, "店", "c_x"), /^otpauth:\/\/totp\//);
});

test("お客さん画面: ヘッダー・毎日ログイン・アイコン並び・マイページ・インフレーム", () => {
  const html = fs.readFileSync(path.join(__dirname, "../../public/stamp.html"), "utf8");
  for (const needle of ["shopNameBtn", "refreshBtn", "dailyLogin", "iconGrid",
    "cols3Btn", "cols4Btn", "customerIconCols", "siteFrame", "siteFrameBack",
    "mypagePanel", "birthDay", "anniversaryMonth", "authStartBtn", "recoverBtn",
    "registerBtn", "installBtn", "beforeinstallprompt", "ホーム画面に登録してください",
    "splash", "マイページ"]) {
    assert.ok(html.includes(needle), needle);
  }
});

test("管理画面: プッシュは送信だけ・お客さん画面編集は別ボタン", () => {
  const html = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
  assert.ok(html.includes('id="shopCustomerDesignSection"'));
  assert.ok(html.includes('label: "お客さん画面編集"'));
  assert.ok(html.includes('id="customerMainType"'));
  const pushStart = html.indexOf('id="shopPushSection"');
  const pushEnd = html.indexOf('id="shopCouponSection"');
  const pushSection = html.slice(pushStart, pushEnd);
  assert.ok(pushSection.includes("プッシュ通知を送る"));
  assert.ok(!pushSection.includes("pushDesignTitle"), "プッシュ欄に画面デザインが残っていない");
});

test("誕生日・記念日の案内文はクーポン設定の所にある", () => {
  const html = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
  assert.ok(!html.includes('id="customerBirthdayMessage"'), "お客さん画面編集に案内文が残っていない");
  assert.ok(html.includes("誕生日・記念日の案内文（マイページに出ます）"));
  assert.ok(html.includes('kind === "birthday" || kind === "anniversary"'));
});

test("お客さん画面: 淡いアイコン・浮かせる・戻るボタン", () => {
  const html = fs.readFileSync(path.join(__dirname, "../../public/stamp.html"), "utf8");
  for (const needle of ["backBtn", "panelBar", "#f6ddd3", "#fbe8c8", "#d9ece5", "#dde3f2", "COUPON_ICONS"]) {
    assert.ok(html.includes(needle), needle);
  }
  assert.ok(!html.includes('color: "#c0392b"'), "原色アイコンが残っていない");
});
