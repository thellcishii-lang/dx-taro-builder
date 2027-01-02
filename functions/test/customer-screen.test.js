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
  // アイコンの色の付け方（既存データに無ければカラフル）
  assert.equal(stamp.validateCustomerDesign({ iconColorMode: "unified" }, null).value.iconColorMode, "unified");
  assert.equal(stamp.validateCustomerDesign({ iconColorMode: "mono" }, null).value.iconColorMode, "mono");
  assert.equal(stamp.validateCustomerDesign({ iconColorMode: "rainbow" }, null).ok, false);
  assert.equal(stamp.resolveCustomerDesign({}).iconColorMode, "colorful");
  assert.equal(stamp.resolveCustomerDesign({ iconColorMode: "x" }).iconColorMode, "colorful");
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
  assert.ok(html.includes('data-coupon-field="birthdayAnniversary:birthdayMessage"'));
});

test("お客さん画面: 淡いアイコン・浮かせる・戻るボタン", () => {
  const html = fs.readFileSync(path.join(__dirname, "../../public/stamp.html"), "utf8");
  for (const needle of ["backBtn", "panelBar", "#f6ddd3", "#fbe8c8", "#d9ece5", "#dde3f2", "COUPON_ICONS"]) {
    assert.ok(html.includes(needle), needle);
  }
  assert.ok(!html.includes('color: "#c0392b"'), "原色アイコンが残っていない");
});

test("クーポンタイルの並びと誕生日・記念日のまとめ", () => {
  const html = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
  const m = html.match(/const couponTiles = \[([\s\S]*?)\];/);
  assert.ok(m, "couponTiles がある");
  const tiles = [...m[1].matchAll(/"([A-Za-z]+)"/g)].map(x => x[1]);
  assert.deepEqual(tiles, ["welcome", "dailyLogin", "normal", "streak", "stepup", "achievement",
    "gacha", "rainy", "birthdayAnniversary", "referral", "reservation", "scheduled", "dormant"]);
  // まとめタイルの中に誕生日・記念日両方の設定があり、保存も両方分
  assert.ok(html.includes('sub("birthday")') && html.includes('sub("anniversary")'));
  assert.ok(html.includes('data-coupon-save="birthdayAnniversary"'));
  assert.ok(html.includes('["birthday", "anniversary"].map'));
  const help = fs.readFileSync(path.join(__dirname, "../../public/options-help.html"), "utf8");
  const heads = [...help.matchAll(/<h3>([^<]+)<\/h3>/g)].map(x => x[1]);
  const couponHeads = heads.slice(heads.indexOf("ウェルカム"), heads.indexOf("休眠復活") + 1);
  assert.deepEqual(couponHeads, ["ウェルカム", "毎日ログイン達成", "通常", "連続", "ステップアップ",
    "特別達成", "ランダム登場ガチャ", "雨の日", "誕生日と記念日", "紹介", "予約クーポン", "予約配信クーポン", "休眠復活"]);
});

test("立ち上げ画面: 全画面スクラブ画像5枚まで・旧1枚と互換", () => {
  const five = [1, 2, 3, 4, 5].map(n => `https://example.com/${n}.jpg`);
  const ok = stamp.validateCustomerDesign({ splashImages: five }, null);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.splashImages, five);
  assert.equal(ok.value.splashImageUrl, five[0], "1枚目が旧形式にも入る");
  assert.equal(stamp.validateCustomerDesign({ splashImages: [...five, five[0]] }, null).ok, false, "6枚は不可");
  assert.equal(stamp.validateCustomerDesign({ splashImages: ["javascript:x"] }, null).ok, false);
  assert.equal(stamp.validateCustomerDesign({ splashImages: "x" }, null).ok, false);
  // 旧形式（1枚だけ）で送るとスクラブもその1枚になる
  const legacy = stamp.validateCustomerDesign({ splashImageUrl: five[1] }, { splashImages: five });
  assert.deepEqual(legacy.value.splashImages, [five[1]]);
  // 空配列で画像なし
  const cleared = stamp.validateCustomerDesign({ splashImages: [] }, { splashImages: five });
  assert.deepEqual(cleared.value.splashImages, []);
  assert.equal(cleared.value.splashImageUrl, "");
  // 旧保存データ（splashImageUrlだけ）は1枚のスクラブとして読める
  assert.deepEqual(stamp.resolveCustomerDesign({ splashImageUrl: five[2] }).splashImages, [five[2]]);
  assert.deepEqual(stamp.resolveCustomerDesign({}).splashImages, []);
  assert.deepEqual(stamp.resolveCustomerDesign({ splashImages: [...five, five[0], "x"] }).splashImages, five);
});

test("立ち上げ画面: お客さん画面・モバイルオーダー・管理画面見本で共用スクラブ", () => {
  const scrub = fs.readFileSync(path.join(__dirname, "../../public/splash-scrub.js"), "utf8");
  for (const needle of ["DxSplashScrub", "rotateY", "タップでメイン画面へ", "pointermove", "slice(0, 5)"]) {
    assert.ok(scrub.includes(needle), needle);
  }
  const stampHtml = fs.readFileSync(path.join(__dirname, "../../public/stamp.html"), "utf8");
  assert.ok(stampHtml.includes("/splash-scrub.js"));
  assert.ok(stampHtml.includes("DxSplashScrub.mount"));
  assert.ok(stampHtml.includes("cd.splashImages"));
  const shopHtml = fs.readFileSync(path.join(__dirname, "../../public/shop.html"), "utf8");
  assert.ok(shopHtml.includes("/splash-scrub.js"));
  assert.ok(shopHtml.includes("showOrderSplash(data.customerDesign, data.siteName)"), "モバイルオーダーのトップに出る");
  assert.ok(shopHtml.includes('mode !== "order"'), "店員・レジ画面には出さない");
  const admin = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
  for (const needle of ["customerSplashImagesEditor", "renderCustomerSplashImagesEditor",
    "data-splash-move", "data-splash-remove", "data-splash-pick", "splashImages: customerSplashImages"]) {
    assert.ok(admin.includes(needle), needle);
  }
});
