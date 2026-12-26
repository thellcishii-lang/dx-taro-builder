// 2026-12-26 入口洗い出し対応のテスト。
// - ログイン画面「新規登録」の決済迂回を塞ぐ（未決済判定・申込み誘導）
// - メール未設定・送信失敗を記録し、問い合わせ未通知を拾える形
// - 計測（決済完了側 sign_up / purchase）、非秘密値のコード既定値
// - 申込み画面のプラン初期選択・言語別プラン一覧、コンソール読み込み失敗表示
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const accountGate = require("../lib/account-gate");
const square = require("../lib/square");
const stamp = require("../lib/stamp");
const i18n = require("../../public/i18n.js");

const BEFORE = Date.parse("2026-12-20T00:00:00+09:00");
const AFTER = Date.parse("2026-12-27T00:00:00+09:00");

test("未決済判定: 既存レガシーは対象外、直接作成された新規は未決済", () => {
  // billingStatus があるアカウントはその値どおり
  assert.equal(accountGate.classifyAccount({ billingStatus: "active" }, AFTER), "active");
  assert.equal(accountGate.classifyAccount({ billingStatus: "pending" }, BEFORE), "pending");
  // billingStatus 無し・基準日より前 = レガシー（運営の testo 等を締め出さない）
  assert.equal(accountGate.classifyAccount({ plan: "pro" }, BEFORE), "legacy");
  // billingStatus 無し・基準日以後 = 直接作成された未決済
  assert.equal(accountGate.classifyAccount({ plan: "pro" }, AFTER), "unpaid");
  // users ドキュメント自体が無い = 未決済
  assert.equal(accountGate.classifyAccount(null, BEFORE), "unpaid");
  assert.equal(accountGate.classifyAccount(null, AFTER), "unpaid");
  // 作成日時不明でドキュメントがある場合は既存利用者を締め出さない
  assert.equal(accountGate.classifyAccount({ plan: "pro" }, null), "legacy");
  assert.equal(accountGate.needsUnpaidMark({ plan: "pro" }, AFTER), true);
  assert.equal(accountGate.needsUnpaidMark({ plan: "pro" }, BEFORE), false);
  const fields = accountGate.unpaidMarkFields();
  assert.equal(fields.billingStatus, "pending");
  assert.equal(fields.apiEnabled, false);
  assert.equal(fields.internal, false);
});

test("ログイン画面に直接登録が無く、申込み導線へ誘導する", () => {
  const index = read("public/index.html");
  assert.ok(!index.includes("createUserWithEmailAndPassword"));
  assert.ok(!index.includes('id="signupBtn"'));
  assert.ok(index.includes("お申し込みはこちら"));
  assert.ok(index.includes("/billing/ensure-account"));
});

test("Firestoreルール: users作成はサーバーのみ、未決済はAI窓口・サイト作成不可", () => {
  const rules = read("firestore.rules");
  // users ドキュメントのクライアント作成を塞ぐ
  assert.ok(/match \/users\/\{userId\} \{[^}]*allow create: if false;/.test(rules));
  // ドキュメントが無い場合は billingOk にならない
  assert.ok(rules.includes("return exists(/databases/$(database)/documents/users/$(ownerId))"));
  // apiKeys / connectLinks 発行にも課金ゲート
  assert.ok((rules.match(/billingOk\(request\.auth\.uid\)/g) || []).length >= 2);
});

test("申込み: 直接作成された未決済アカウントも再申込み誘導に入る", () => {
  const billing = read("functions/billing.js");
  assert.ok(billing.includes("accountGate.classifyAccount(userData, existingCreationMs)"));
  assert.ok(billing.includes('req.path.endsWith("/ensure-account")'));
});

test("Checkout作成失敗は受付メール前に止め、再申込み誘導を返す", () => {
  const billing = read("functions/billing.js");
  const checkoutAt = billing.indexOf("checkout.sessions.create");
  const receivedAt = billing.indexOf("mail.receivedMail(appView)");
  assert.ok(checkoutAt > 0 && receivedAt > checkoutAt, "Checkout作成が受付メールより前");
  assert.ok(billing.includes('error: "checkout_failed"'));
  const signup = read("public/signup.html");
  assert.ok(signup.includes('"checkout_failed"'));
});

test("メール未設定でもエラー記録を残す形になっている", async () => {
  const mailSrc = read("functions/lib/mail.js");
  const notConfigured = mailSrc.slice(mailSrc.indexOf("if (!mailConfigured())"));
  assert.ok(notConfigured.includes("logError"));
  assert.ok(notConfigured.includes("INFOMAIL_USER/PASS"));
  // 実送信なしで、未設定時は sent:false を返す（例外を投げない）
  const savedUser = process.env.INFOMAIL_USER;
  const savedPass = process.env.INFOMAIL_PASS;
  delete process.env.INFOMAIL_USER;
  delete process.env.INFOMAIL_PASS;
  try {
    const mail = require("../lib/mail");
    const r = await mail.sendMail({ to: "a@example.com", subject: "テスト", text: "x" });
    assert.equal(r.sent, false);
    assert.equal(r.reason, "not_configured");
  } finally {
    if (savedUser !== undefined) process.env.INFOMAIL_USER = savedUser;
    if (savedPass !== undefined) process.env.INFOMAIL_PASS = savedPass;
  }
});

test("お店機能側のエラーアラート用にメールシークレットが宣言されている", () => {
  const shop = read("functions/shop.js");
  assert.ok(shop.includes('defineSecret("INFOMAIL_USER")'));
  assert.ok(shop.includes('defineSecret("INFOMAIL_PASS")'));
  assert.ok(shop.includes("secrets: [STRIPE_SECRET_KEY, STRIPE_CONNECT_WEBHOOK_SECRET, INFOMAIL_USER, INFOMAIL_PASS]"));
});

test("主要メールの送信済み旗は成功時のみ立つ", () => {
  const billing = read("functions/billing.js");
  // 利用開始
  assert.ok(/const sent = await mail\.sendMail\(mail\.activatedMail/.test(billing));
  assert.ok(billing.indexOf("activationMailSentAt: admin.firestore") > billing.indexOf("if (sent.sent)"));
  // 契約終了・支払い失敗・領収書
  assert.ok(billing.includes("mail.contractEndedMail("));
  assert.ok(billing.includes("if (sent.sent) {\n      await userDoc.ref.update({ contractEndedMailSentAt:"));
  assert.ok(billing.includes("await userDoc.ref.update({ lastPaymentFailedInvoiceId: invoice.id });"));
  assert.ok(billing.includes("await userDoc.ref.update({ lastReceiptInvoiceId: invoice.id });"));
  // 旗を先に立てる旧形が残っていない
  assert.ok(!billing.includes("if (sendEndedMail) patch.contractEndedMailSentAt"));
  assert.ok(!billing.includes("await userDoc.ref.update({ lastPaymentFailedInvoiceId: invoice.id });\n      await mail.sendMail"));
  const operator = read("functions/operator.js");
  assert.ok(!operator.includes("if (sendCompletedMail) patch.completedMailSentAt"));
  assert.ok(operator.includes("if (completedMailSent) {"));
});

test("自社問い合わせを運営画面で一覧でき、未通知件数を数えられる", () => {
  const operator = read("functions/operator.js");
  assert.ok(operator.includes('r[0] === "inquiries"'));
  assert.ok(operator.includes("unnotifiedCount"));
  assert.ok(operator.includes('where("mailSent", "==", false).count()'));
  const admin = read("public/admin.html");
  assert.ok(admin.includes('id="inquiryList"'));
  assert.ok(admin.includes("通知メール未送信"));
  assert.ok(admin.includes('api("GET", "/inquiries")'));
  // 受付側は失敗理由を残す
  const index = read("functions/index.js");
  assert.ok(index.includes("markSiteInquiryMailFailed"));
  assert.ok(index.includes("markMailFailed"));
});

test("計測: 申込み送信は begin_signup、決済完了で sign_up / purchase", () => {
  const signup = read("public/signup.html");
  assert.ok(signup.includes('event: "begin_signup"'));
  assert.ok(!signup.includes('event: "sign_up"'));
  const complete = read("public/signup-complete.html");
  assert.ok(complete.includes('event: "sign_up"'));
  assert.ok(complete.includes('event: "purchase"'));
  assert.ok(complete.includes("transaction_id"));
  // 決済完了の戻り（session_id 付き）でだけ数える。?plan= だけでは数えない
  assert.ok(complete.includes("if (!sessionId) return;"));
  // GTM の GA4 purchase タグが読む ecommerce 形と、その前のクリア
  assert.ok(complete.includes("window.dataLayer.push({ ecommerce: null });"));
  assert.ok(complete.includes("ecommerce: {"));
  const billing = read("functions/billing.js");
  assert.ok(billing.includes("session_id={CHECKOUT_SESSION_ID}"));
});

test("非秘密値: Square Client ID は環境変数優先・コード既定値へフォールバック", () => {
  assert.equal(square.squareClientId({ SQUARE_POS_CLIENT_ID: "sq0idp-env" }, "sq0idp-default"), "sq0idp-env");
  assert.equal(square.squareClientId({}, "sq0idp-default"), "sq0idp-default");
  assert.equal(square.squareClientId({ SQUARE_POS_CLIENT_ID: "  " }, "sq0idp-default"), "sq0idp-default");
  assert.equal(square.squareClientId({}, ""), null);
});

test("非秘密値: オプション価格IDは環境変数優先・defaultPriceId へフォールバック", () => {
  const opt = stamp.STAMP_OPTIONS.stamp;
  const savedEnv = process.env[opt.priceEnv];
  const savedDefault = opt.defaultPriceId;
  try {
    delete process.env[opt.priceEnv];
    opt.defaultPriceId = "price_default_test";
    assert.equal(stamp.stampOptionPriceId("stamp"), "price_default_test");
    assert.equal(stamp.stampTierForPrice("price_default_test"), "stamp");
    process.env[opt.priceEnv] = "price_env_test";
    assert.equal(stamp.stampOptionPriceId("stamp"), "price_env_test");
  } finally {
    if (savedEnv === undefined) delete process.env[opt.priceEnv];
    else process.env[opt.priceEnv] = savedEnv;
    opt.defaultPriceId = savedDefault;
  }
});

test("VAPID: 公開鍵は既定値を持てるが、秘密鍵が無ければ未設定扱い", () => {
  assert.equal(stamp.vapidConfig({}).configured, false);
  const cfg = stamp.vapidConfig({ VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv" });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.publicKey, "pub");
  // 秘密鍵をコードに書いていない
  const src = read("functions/lib/stamp.js");
  assert.ok(!/VAPID_PRIVATE_KEY\s*=\s*"/.test(src));
});

test("申込み画面: ?plan= で初期選択、?lang= と併用できる形", () => {
  const signup = read("public/signup.html");
  assert.ok(signup.includes('new URLSearchParams(location.search).get("plan")'));
  assert.ok(signup.includes("initialIndex"));
});

test("申込み画面のプラン一覧が言語別に訳される", () => {
  assert.equal(i18n.translateString("en", "ライト"), "Light");
  assert.equal(i18n.translateString("en", "1サイト・30ページまで＋試作1つ"), "1 site, up to 30 pages + 1 trial site");
  assert.ok(i18n.translateString("de", "月額 3,800円（税別）・初期費用0円・最低契約期間はありません").includes("3.800"));
  assert.ok(i18n.translateString("ko", "プロマックス").length > 0);
  assert.notEqual(i18n.translateString("zh", "最大5サイト・合計200ページまで＋試作3つ"), "最大5サイト・合計200ページまで＋試作3つ");
});

test("コンソールの読み込み失敗がエラー表示になる", () => {
  const index = read("public/index.html");
  assert.ok(index.includes('id="loadErrorCard"'));
  assert.ok(index.includes("読み込みに失敗しました"));
  assert.ok(index.includes('id="loadRetryBtn"'));
});
