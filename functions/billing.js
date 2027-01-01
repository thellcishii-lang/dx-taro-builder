// 申し込み → 決済 → 有効化 の裏側（見積・請求書システムの申込フローと同じ作り）。
//
// 流れ:
//   1. POST /billing/signup        申し込み受付。Firebase Auth ユーザーと
//                                  applications / users(billingStatus: "pending") を作成し、
//                                  ①受付メール → ②決済案内メール（Checkoutリンク）を送る。
//   2. Stripe Checkout で決済。
//   3. POST /billing/webhook       checkout.session.completed で users を有効化し、
//                                  ③利用開始メールを送る。以後のイベントで契約状態を同期。
//   4. POST /billing/reconcile     webhookが届かなかった場合の照合。コンソール表示時に
//                                  pending を Stripe 側と照合し、支払い済みなら有効化する。
//
// users/{uid}.billingStatus: pending / active / suspended / cancelled
//   ※ billingStatus フィールド自体が無いアカウントは、Auth 作成日時が
//     2026-12-26 より前なら「レガシー（申し込み経由でない既存アカウント）」
//     として課金ゲート対象外（運営者本人を含む）。以後に直接作られた
//     未決済アカウントは pending を刻んでゲートにかける（lib/account-gate.js）。
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const plans = require("./lib/plans");
const industries = require("./lib/industries");
const mail = require("./lib/mail");
const i18n = require("./lib/i18n");
const errorlog = require("./lib/errorlog");
const webhookGuard = require("./lib/stripe-webhook-guard");
const shopStore = require("./lib/shop-store");
const smsAuth = require("./lib/sms-auth");
const cancelLib = require("./lib/cancel");
const helpLib = require("./lib/help");
const stampLib = require("./lib/stamp");
const stampStore = require("./lib/stamp-store");
const signupRetry = require("./lib/signup-retry");
const reconcileLib = require("./lib/billing-reconcile");
const accountGate = require("./lib/account-gate");
const freeAccount = require("./lib/free-account");
const tcLib = require("./lib/transfer-credit");
const tcStore = require("./lib/transfer-credit-store");

const STRIPE_SECRET_KEY = defineSecret("STRIPE_SECRET_KEY");
const STRIPE_WEBHOOK_SECRET = defineSecret("STRIPE_WEBHOOK_SECRET");
const INFOMAIL_USER = defineSecret("INFOMAIL_USER");
const INFOMAIL_PASS = defineSecret("INFOMAIL_PASS");
const BILLING_SECRETS = [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, INFOMAIL_USER, INFOMAIL_PASS];

function db() {
  return admin.firestore();
}

function stripeClient() {
  const key = plans.stripeSecretKey();
  if (!key) return null;
  return require("stripe")(key);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateSignup(body) {
  const errors = [];
  const data = {
    companyName: String(body.companyName || "").trim(),
    contactName: String(body.contactName || "").trim(),
    email: String(body.email || "").trim().toLowerCase(),
    password: String(body.password || ""),
    plan: String(body.plan || "light"),
    industry: body.industry,
    // 引き継ぎ希望（任意）: まる八の市町村ページURL等。先着1店の管理は運営側で行う。
    claimUrl: String(body.claimUrl || "").trim().slice(0, 300) || null,
    agreedToTerms: body.agreedToTerms === true || body.agreedToTerms === "true",
    // 未決済（pending）の前回申込をやり直す承諾。申込画面の誘導で承諾した時だけ true。
    retryPending: body.retryPending === true || body.retryPending === "true",
    // 申込画面の言語（メール文面の出し分け用。不正値は ja）
    lang: i18n.normalizeLang(body.lang) || "ja",
  };
  if (data.claimUrl && !/^https:\/\/dx-taro\.com\//.test(data.claimUrl) && !data.claimUrl.startsWith("お母さんのライスカレー") && !data.claimUrl.startsWith("世界の餃子")) {
    errors.push("引き継ぎ希望には、引き継ぎたいページのURL（https://dx-taro.com/…）を書いてください。");
  }
  if (!data.companyName) errors.push("会社名（屋号）を入力してください。");
  if (!data.contactName) errors.push("ご担当者名を入力してください。");
  if (!EMAIL_RE.test(data.email)) errors.push("メールアドレスの形式が正しくありません。");
  if (data.password.length < 6) errors.push("パスワードは6文字以上で入力してください。");
  if (!plans.getPlan(data.plan)) errors.push("プランの指定が正しくありません。");
  // 業種は申し込みでは選ばせない。送られてきても保存せず、
  // 最初の本番サイト作成時に決める（ライトはそこで固定）。
  const industryCheck = industries.validateSignupIndustry(data.plan, data.industry);
  data.industry = industryCheck.industry;
  errors.push(...industryCheck.errors);
  if (!data.agreedToTerms) errors.push("利用規約への同意が必要です。");
  return { data, errors };
}

// GET /billing/plans — 申し込み画面に出すプラン一覧を返す（業種一覧は互換のため併せて返す）。
// comingSoon のプラン（会員予約付き）は表示しない。決済設定が欠けていても
// 通常プランは消さず checkoutConfigured=false で返す（画面で正直に出す）。
async function handlePlans(req, res) {
  const industryList = industries.INDUSTRIES.map((ind) => ({
    id: ind.id,
    name: ind.name,
    note: ind.note,
    // 機能プリセット。status "coming" は近日（未実装）。
    features: industries.industryPreset(ind.id),
    presetLabel: industries.industryPresetLabel(ind.id),
  }));
  const planList = plans.availablePlans();
  if (!planList.some((p) => p.checkoutConfigured)) {
    // 決済設定（STRIPE_SECRET_KEY secret等）が欠けている。プランは表示されるが
    // 申し込みは受け付けられない状態なので、運営がログで気づけるよう大きく残す。
    console.error("[billing] WARNING: no plan is checkout-configured (STRIPE_SECRET_KEY secret missing?). Signup is blocked.");
  }
  return res.status(200).send(JSON.stringify({ plans: planList, industries: industryList }));
}

async function handleSignup(req, res) {
  const send = (code, obj) => res.status(code).send(JSON.stringify(obj));
  const { data, errors } = validateSignup(req.body || {});
  if (errors.length) return send(422, { error: "validation", messages: errors });

  // 表示を眠らせたプランは受け付けない（price ID が設定されていても不可）
  if (plans.isComingSoon(data.plan)) {
    const plan = plans.getPlan(data.plan);
    return send(422, { error: "plan_coming_soon", messages: [`${plan.name}は現在お申し込みを受け付けておりません。`] });
  }

  // 決済設定が済んでいないプランは受け付けない（申し込み画面にも出していない）
  if (!plans.checkoutConfigured(data.plan)) {
    return send(422, { error: "plan_unavailable", messages: ["選択されたプランは現在お申し込みを受け付けておりません。"] });
  }

  // 既にアカウントがあるメールアドレスの扱い:
  //   未決済（pending）の前回申込が残っている場合は、申込画面で
  //   「再度申し込みし直しますか？」と誘導し、承諾（retryPending）で
  //   Checkout を再発行する。決済済み等は従来通り受け付けない。
  //   再申込でもパスワードは変更しない（理由は lib/signup-retry.js）。
  let existingUid = null;
  let existingCreationMs = null;
  try {
    const existing = await admin.auth().getUserByEmail(data.email);
    existingUid = existing.uid;
    const t = existing.metadata && existing.metadata.creationTime;
    existingCreationMs = t ? Date.parse(t) : null;
    if (Number.isNaN(existingCreationMs)) existingCreationMs = null;
  } catch (e) {
    if (e.code !== "auth/user-not-found") throw e;
  }
  let retrying = false;
  if (existingUid) {
    const userSnap = await db().doc(`users/${existingUid}`).get();
    const userData = userSnap.exists ? userSnap.data() : null;
    let kind = signupRetry.classifyExistingUser(userData);
    // ログイン画面の旧「新規登録」やクライアントSDKで直接作られた未決済
    // アカウント（billingStatus 無し・2026-12-26以後の作成）も、申込みを
    // やり直せる形にする。刻み（pending）は再申込み処理の中で入る。
    // それより前のレガシーアカウントは従来どおり受け付けない。
    if (kind !== "pending_retry"
        && accountGate.classifyAccount(userData, existingCreationMs) === "unpaid") {
      kind = "pending_retry";
    }
    if (kind !== "pending_retry") {
      return send(409, { error: "email_in_use", message: "このメールアドレスは既に登録されています。ログインしてご利用ください。" });
    }
    if (!data.retryPending) {
      return send(409, { error: "pending_application", canRetry: true, message: signupRetry.PENDING_RETRY_MESSAGE });
    }
    retrying = true;
  }

  const plan = plans.getPlan(data.plan);
  let uid = existingUid;
  if (!retrying) {
    const userRecord = await admin.auth().createUser({
      email: data.email,
      password: data.password,
      displayName: data.contactName,
    });
    uid = userRecord.uid;
  }
  const now = admin.firestore.FieldValue.serverTimestamp();

  if (retrying) {
    // 前回の未決済申込は無効化し、今回の申込だけを有効にする
    // （申込履歴として、どれが最新の申込か分かるように）。
    const prev = await db().collection("applications")
      .where("uid", "==", uid).where("status", "==", "pending").get();
    const batch = db().batch();
    prev.docs.forEach((d) => batch.update(d.ref, { status: "superseded", updatedAt: now }));
    await batch.commit();
  }

  const appRef = db().collection("applications").doc();
  const application = {
    uid,
    companyName: data.companyName,
    contactName: data.contactName,
    email: data.email,
    plan: data.plan,
    industry: data.industry,
    claimUrl: data.claimUrl,
    lang: data.lang,
    status: "pending",
    stripeCheckoutSessionId: null,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    createdAt: now,
    updatedAt: now,
  };
  await appRef.set(application);
  const userFields = {
    email: data.email,
    companyName: data.companyName,
    contactName: data.contactName,
    plan: data.plan,
    industry: data.industry,
    claimUrl: data.claimUrl,
    lang: data.lang,
    billingStatus: "pending",
    // 無課金枠オフから有料へ戻る再申込では、無課金枠の印を外す
    accountType: null,
    freeEnabled: false,
    // お客様アカウントとして明示（自社用フラグ。運営管理画面で切替可能。
    // 集計除外の判定は operator.js の isInternalUser を参照）
    internal: false,
    applicationId: appRef.id,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
  };
  if (retrying) {
    // createdAt 等の既存項目は残す。直接作成された未決済アカウントでは
    // users ドキュメント自体が無いことがあるので merge で書く。
    // AI窓口は決済完了まで使えないため OFF に戻す。
    await db().doc(`users/${uid}`).set({ ...userFields, apiEnabled: false }, { merge: true });
  } else {
    await db().doc(`users/${uid}`).set({ ...userFields, apiEnabled: false, createdAt: now });
  }

  const appView = { ...application, planName: plan.name, industryName: industries.industryName(data.industry) };

  // 決済ページ（Checkout）を先に作る。失敗した時に「受付メールだけ届いて
  // 500」にならないよう、メールは Checkout 作成後に送る。失敗したら
  // 申込み自体は pending で残るので、同じメールで申し込みし直す誘導を返す
  // （再申込みで新しい Checkout が発行される）。
  let checkoutUrl = null;
  const stripe = stripeClient();
  if (stripe && plans.checkoutConfigured(data.plan)) {
    const base = plans.publicBaseUrl();
    let session;
    try {
      session = await stripe.checkout.sessions.create({
        mode: "subscription",
        customer_email: data.email,
        line_items: [{ price: plans.priceId(data.plan), quantity: 1 }],
        client_reference_id: appRef.id,
        metadata: { applicationId: appRef.id, uid, plan: data.plan, ...(data.industry ? { industry: data.industry } : {}) },
        subscription_data: { metadata: { applicationId: appRef.id, uid, plan: data.plan, ...(data.industry ? { industry: data.industry } : {}) } },
        // 完了ページの計測（sign_up / purchase）用にプランとセッションIDを渡す。
        // 個人情報は入れない。{CHECKOUT_SESSION_ID} は Stripe が置き換える。
        success_url: `${base}/signup-complete.html?plan=${data.plan}&session_id={CHECKOUT_SESSION_ID}${data.lang !== "ja" ? `&lang=${data.lang}` : ""}`,
        cancel_url: `${base}/signup.html?canceled=1${data.lang !== "ja" ? `&lang=${data.lang}` : ""}`,
      });
    } catch (e) {
      console.error("[billing] checkout session create failed", e && e.message);
      await errorlog.logError({
        type: "signup",
        source: "billing.signup checkout",
        summary: "決済ページ（Stripe Checkout）の作成に失敗しました",
        detail: String((e && e.message) || e),
        applicationId: appRef.id,
        uid,
        email: data.email,
      });
      return send(502, {
        error: "checkout_failed",
        canRetry: true,
        message: "決済ページを作れませんでした。お申し込みの受付は残っていますので、同じメールアドレスで再度申し込みし直してください（パスワードは今回設定したもののままです）。",
      });
    }
    checkoutUrl = session.url;
    await appRef.update({ stripeCheckoutSessionId: session.id, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
  } else {
    console.log(`[billing] checkout skipped (stripe not configured for plan=${data.plan}): application=${appRef.id}`);
  }

  // ① 申し込み受付メール
  await mail.sendMail(mail.receivedMail(appView));

  // 運営者への申し込み受付通知（info@dx-taro.com と everyone.s.ishii@gmail.com）。
  // 失敗しても申し込み処理は止めない（notifyOperator 内で握りつぶす）。
  const priceLabel = plans.priceLabel(data.plan);
  await mail.notifyOperator("received", {
    ...appView,
    applicationId: appRef.id,
    amountLabel: priceLabel && !priceLabel.includes("正式リリース時に確定") ? priceLabel : null,
  });

  // ② 決済案内メール
  if (checkoutUrl) {
    await mail.sendMail(mail.checkoutMail(appView, checkoutUrl));
  }

  return send(201, { ok: true, applicationId: appRef.id, checkoutUrl });
}

async function findUserByCustomer(customerId) {
  if (!customerId) return null;
  const snap = await db().collection("users").where("stripeCustomerId", "==", customerId).limit(1).get();
  return snap.empty ? null : snap.docs[0];
}

async function handleCheckoutCompleted(session) {
  // サイト毎オプションの申込。決済完了でそのオプションだけを有効化する
  // （他のオプション・本体契約は上書きしない）。
  if (session.metadata && session.metadata.kind === "stamp_option") {
    const siteId = session.metadata.siteId;
    const option = session.metadata.option || session.metadata.tier;
    if (!siteId || !stampLib.stampOption(option)) {
      console.error(`[billing] stamp option checkout invalid: session=${session.id}`);
      return;
    }
    await stampStore.activateOption(db(), siteId, option, session.subscription || null);
    console.log(`[billing] stamp option activated: site=${siteId} option=${option}`);
    return;
  }
  // 転送クレジット単発追加。決済完了で100万クレジットを足す。
  if (session.metadata && session.metadata.kind === "credit_pack") {
    if (session.metadata.siteId && session.payment_status === "paid") {
      await tcStore.addPurchased(db(), session.metadata.siteId, tcLib.CREDIT_PACK.credits);
    }
    return;
  }
  // 転送クレジット継続追加。加入月は日割り請求＋満額、翌月から月額。
  if (session.metadata && session.metadata.kind === "credit_monthly") {
    if (session.metadata.siteId) {
      await tcStore.setMonthlyExtra(db(), session.metadata.siteId, "active", session.subscription || null);
    }
    return;
  }
  // SMS認証デポジットの入金（お店機能）。決済完了で残高へ入れる（再送に対して冪等）。
  if (session.metadata && session.metadata.kind === "sms_deposit") {
    const siteId = session.metadata.siteId;
    const amount = parseInt(session.metadata.amount, 10);
    if (!siteId || !smsAuth.SMS_DEPOSIT_AMOUNTS.includes(amount) || session.payment_status !== "paid") {
      console.error(`[billing] sms deposit checkout invalid: session=${session.id}`);
      return;
    }
    const result = await shopStore.creditSmsDeposit(db(), siteId, amount, session.id);
    console.log(`[billing] sms deposit: site=${siteId} amount=${amount} credited=${result.credited}`);
    return;
  }
  const applicationId = (session.metadata && session.metadata.applicationId) || session.client_reference_id;
  let appRef = null;
  let app = null;
  if (applicationId) {
    appRef = db().doc(`applications/${applicationId}`);
    const snap = await appRef.get();
    if (snap.exists) app = snap.data();
  }
  if (!app) {
    const snap = await db().collection("applications").where("stripeCheckoutSessionId", "==", session.id).limit(1).get();
    if (!snap.empty) {
      appRef = snap.docs[0].ref;
      app = snap.docs[0].data();
    }
  }
  if (!app) {
    console.error(`[billing] checkout completed but application not found: session=${session.id}`);
    await errorlog.logError({
      type: "webhook",
      source: "billing.webhook checkout.session.completed",
      summary: "決済完了イベントに対応する申し込みが見つかりません",
      detail: `checkout session: ${session.id}`,
      stripeEventType: "checkout.session.completed",
    });
    return;
  }
  await activateApplication(appRef, app, {
    customerId: session.customer || null,
    subscriptionId: session.subscription || null,
    amountTotal: session.amount_total,
    currency: session.currency,
  });
}

// 申込の有効化（webhook と照合フォールバック共通）。
// 途中失敗しても再実行で直せるよう冪等にする:
//   申込 completed でも users が active でなければ再処理する
//   （以前は completed で早期returnし、users更新前に落ちると pending のまま詰んだ）。
//   利用開始メール・運営通知は activationMailSentAt を立てて二重送信を防ぐ。
async function activateApplication(appRef, app, payment) {
  const userSnap = await db().doc(`users/${app.uid}`).get();
  const user = userSnap.exists ? userSnap.data() : null;
  // 無課金枠オンの間に古いCheckoutリンクで決済された場合:
  // 有料契約として有効化せず、作られたStripe契約をその場で止める。
  // 利用開始メール・運営の売上通知も出さない（売上に数えない）。
  if (freeAccount.isFreeEnabled(user)) {
    let stopped = !payment.subscriptionId;
    if (payment.subscriptionId) {
      const stripe = stripeClient();
      if (stripe) {
        try {
          await stripe.subscriptions.cancel(payment.subscriptionId);
          stopped = true;
        } catch (e) {
          console.error("[billing] free account checkout subscription cancel failed", e && e.message);
        }
      }
    }
    await appRef.update({
      status: "completed",
      stripeCustomerId: payment.customerId || app.stripeCustomerId || null,
      stripeSubscriptionId: payment.subscriptionId || app.stripeSubscriptionId || null,
      completedAt: app.completedAt || admin.firestore.FieldValue.serverTimestamp(),
      activationMailSentAt: app.activationMailSentAt || admin.firestore.FieldValue.serverTimestamp(),
      freeCheckoutStoppedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    if (!stopped) {
      await errorlog.logError({
        type: "payment",
        source: "billing.activateApplication free account",
        summary: "無課金枠アカウントのCheckout決済で作られたStripe契約を止められませんでした",
        detail: `application: ${appRef.id} / subscription: ${payment.subscriptionId || "-"}`,
        uid: app.uid,
        email: app.email || null,
      });
    }
    console.log(`[billing] free account checkout stopped: application=${appRef.id} uid=${app.uid} stopped=${stopped}`);
    return false;
  }
  if (!reconcileLib.activationNeeded(app, user)) return false;

  const now = admin.firestore.FieldValue.serverTimestamp();
  await appRef.update({
    status: "completed",
    stripeCustomerId: payment.customerId || app.stripeCustomerId || null,
    stripeSubscriptionId: payment.subscriptionId || app.stripeSubscriptionId || null,
    completedAt: app.completedAt || now,
    updatedAt: now,
  });
  const userPatch = {
    billingStatus: "active",
    stripeCustomerId: payment.customerId || app.stripeCustomerId || null,
    stripeSubscriptionId: payment.subscriptionId || app.stripeSubscriptionId || null,
  };
  if (!(user && user.contractedAt)) userPatch.contractedAt = now;
  // プロマックス年内契約特典（2026年内契約はずっと25サイト）を契約時点で記録する
  if (app.plan === "promax" && !(user && user.promaxEarlyContractBonus === true)) {
    userPatch.promaxEarlyContractBonus = plans.isPromaxEarlyContractDate(Date.now());
  }
  await db().doc(`users/${app.uid}`).update(userPatch);

  if (!app.activationMailSentAt) {
    const plan = plans.getPlan(app.plan);
    // ③ 決済完了・利用開始メール。送信できた時だけ「送信済み」旗を立てる
    // （失敗したら旗を立てず、webhook再送・照合の再実行で送り直す）。
    const sent = await mail.sendMail(mail.activatedMail({ ...app, planName: plan ? plan.name : app.plan, industryName: industries.industryName(app.industry) }));
    if (sent.sent) {
      // 運営者への決済完了・利用開始通知（失敗しても有効化処理は止めない）。
      await mail.notifyOperator("activated", {
        ...app,
        planName: plan ? plan.name : app.plan,
        industryName: industries.industryName(app.industry),
        applicationId: appRef.id,
        amountLabel: mail.formatAmount(payment.amountTotal, payment.currency),
      });
      await appRef.update({ activationMailSentAt: admin.firestore.FieldValue.serverTimestamp() });
    }
  }
  console.log(`[billing] activated: application=${appRef.id} uid=${app.uid}`);
  return true;
}

// POST /billing/reconcile — ログイン/コンソール表示時の照合フォールバック。
// pending のままなのに Stripe 側では支払い済み（webhook未着・失敗）なら有効化する。
async function handleReconcile(req, res) {
  const send = (code, obj) => res.status(code).send(JSON.stringify(obj));
  const m = (req.headers.authorization || "").match(/^Bearer\s+(.+)$/);
  if (!m) return send(401, { error: "unauthorized", message: "ログインが必要です。" });
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(m[1]);
  } catch (_) {
    return send(401, { error: "unauthorized", message: "ログインを確認できませんでした。" });
  }
  const userSnap = await db().doc(`users/${decoded.uid}`).get();
  if (!userSnap.exists) return send(200, { ok: true, billingStatus: null });
  const user = userSnap.data();
  if (user.billingStatus !== "pending") {
    return send(200, { ok: true, billingStatus: user.billingStatus || null });
  }
  const stripe = stripeClient();
  if (!stripe) return send(200, { ok: true, billingStatus: "pending", reconciled: false });

  // 最新の未決済申込（再申込で superseded になったものは除く）
  let appRef = null;
  let app = null;
  if (user.applicationId) {
    const snap = await db().doc(`applications/${user.applicationId}`).get();
    if (snap.exists && snap.data().status === "pending") { appRef = snap.ref; app = snap.data(); }
  }
  if (!app) {
    const snap = await db().collection("applications")
      .where("uid", "==", decoded.uid).where("status", "==", "pending").get();
    if (!snap.empty) { appRef = snap.docs[0].ref; app = snap.docs[0].data(); }
  }
  if (!app) return send(200, { ok: true, billingStatus: "pending", reconciled: false });

  let payment = null;
  // 1) 申込に控えた Checkout セッションを照合
  if (app.stripeCheckoutSessionId) {
    try {
      const session = await stripe.checkout.sessions.retrieve(app.stripeCheckoutSessionId);
      if (reconcileLib.sessionPaid(session)) {
        payment = {
          customerId: session.customer || null,
          subscriptionId: session.subscription || null,
          amountTotal: session.amount_total,
          currency: session.currency,
        };
      } else if (session.subscription) {
        const sub = await stripe.subscriptions.retrieve(session.subscription);
        if (reconcileLib.subscriptionActive(sub)) {
          payment = { customerId: sub.customer || session.customer || null, subscriptionId: sub.id };
        }
      }
    } catch (e) {
      console.error("[billing] reconcile session retrieve failed", e && e.message);
    }
  }
  // 2) セッションIDが控えられていない等の場合、メール→顧客→契約をたどる。
  //    本人の申込（metadata の uid / applicationId 一致）の契約だけを対象にする。
  if (!payment && user.email) {
    try {
      const customers = await stripe.customers.list({ email: user.email, limit: 10 });
      for (const customer of customers.data) {
        const subs = await stripe.subscriptions.list({ customer: customer.id, status: "all", limit: 10 });
        const sub = subs.data.find((s) => reconcileLib.subscriptionActive(s)
          && reconcileLib.subscriptionBelongsTo(s, decoded.uid, appRef.id));
        if (sub) { payment = { customerId: customer.id, subscriptionId: sub.id }; break; }
      }
    } catch (e) {
      console.error("[billing] reconcile customer search failed", e && e.message);
    }
  }
  if (!payment) return send(200, { ok: true, billingStatus: "pending", reconciled: false });

  await activateApplication(appRef, app, payment);
  console.log(`[billing] reconciled pending -> active: uid=${decoded.uid} application=${appRef.id}`);
  return send(200, { ok: true, billingStatus: "active", reconciled: true });
}

function billingStatusForSubscription(status) {
  switch (status) {
    case "active":
    case "trialing":
      return "active";
    case "past_due":
    case "unpaid":
    case "paused":
      return "suspended";
    case "canceled":
    case "incomplete_expired":
      return "cancelled";
    default:
      return null;
  }
}

async function handleSubscriptionUpdated(subscription) {
  if (subscription.metadata && subscription.metadata.kind === "credit_monthly") {
    if (subscription.metadata.siteId) {
      const active = subscription.status === "active" || subscription.status === "trialing";
      await tcStore.setMonthlyExtra(db(), subscription.metadata.siteId,
        active ? "active" : "cancelled", subscription.id);
    }
    return;
  }
  // オプション契約は本体契約（users）を上書きしない。該当オプションだけ同期する。
  if (subscription.metadata && subscription.metadata.kind === "stamp_option") {
    const siteId = subscription.metadata.siteId;
    const option = subscription.metadata.option || subscription.metadata.tier;
    if (siteId && stampLib.stampOption(option)) {
      const status = subscription.status === "active" || subscription.status === "trialing" ? "active"
        : subscription.status === "past_due" || subscription.status === "unpaid" ? "past_due"
        : "cancelled";
      if (status === "active") await stampStore.activateOption(db(), siteId, option, subscription.id);
      else await stampStore.syncOptionStatus(db(), siteId, option, status);
    }
    return;
  }
  const userDoc = await findUserByCustomer(subscription.customer);
  if (!userDoc) return;
  // 無課金枠はStripe側の状態で契約状態・プランを上書きしない
  if (freeAccount.isFreeAccount(userDoc.data())) return;
  const patch = { stripeSubscriptionId: subscription.id };
  // 解約予約（cancel_at_period_end）と次回引落日をコンソール表示用に同期する。
  // 解約予約中も status は active のままなので billingStatus は変えない。
  patch.cancelAtPeriodEnd = subscription.cancel_at_period_end === true;
  const periodEnd = cancelLib.subscriptionPeriodEnd(subscription);
  if (periodEnd) patch.currentPeriodEndAt = admin.firestore.Timestamp.fromMillis(periodEnd * 1000);
  const status = billingStatusForSubscription(subscription.status);
  if (status && userDoc.data().billingStatus !== "cancelled") patch.billingStatus = status;
  const price = subscription.items && subscription.items.data[0] && subscription.items.data[0].price && subscription.items.data[0].price.id;
  const planId = price ? plans.planIdForPrice(price) : null;
  if (planId) patch.plan = planId;
  // プロマックスへ変更した時点で年内契約特典を判定する（一度得た特典は消さない）
  if (planId === "promax" && userDoc.data().plan !== "promax"
      && userDoc.data().promaxEarlyContractBonus !== true) {
    patch.promaxEarlyContractBonus = plans.isPromaxEarlyContractDate(Date.now());
  }
  await userDoc.ref.update(patch);
}

async function handleSubscriptionDeleted(subscription) {
  if (subscription.metadata && subscription.metadata.kind === "credit_monthly") {
    if (subscription.metadata.siteId) {
      await tcStore.setMonthlyExtra(db(), subscription.metadata.siteId, "cancelled", subscription.id);
    }
    return;
  }
  if (subscription.metadata && subscription.metadata.kind === "stamp_option") {
    const option = subscription.metadata.option || subscription.metadata.tier;
    if (subscription.metadata.siteId && stampLib.stampOption(option)) {
      await stampStore.syncOptionStatus(db(), subscription.metadata.siteId, option, "cancelled");
    }
    return;
  }
  const userDoc = await findUserByCustomer(subscription.customer);
  if (!userDoc) return;
  const user = userDoc.data();
  // 無課金枠への切替で止めた契約の削除イベント。契約終了扱いにせず、
  // 契約終了メールも送らない（無課金枠のオン／オフは運営画面で決める）。
  if (freeAccount.isFreeAccount(user)) {
    await userDoc.ref.update({
      stripeSubscriptionStoppedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return;
  }
  const patch = { billingStatus: "cancelled", cancelAtPeriodEnd: false };
  if (!user.contractEndedAt) patch.contractEndedAt = admin.firestore.FieldValue.serverTimestamp();
  // 契約終了メール（本人宛て・1回だけ）。未決済 pending のまま終わった場合は送らない。
  // 「送信済み」旗は送信できた時だけ立てる（失敗分は未送信として残り、見張りで拾える）。
  const sendEndedMail = user.email && user.billingStatus !== "pending" && !user.contractEndedMailSentAt;
  await userDoc.ref.update(patch);
  if (sendEndedMail) {
    const plan = plans.getPlan(user.plan);
    const endedMs = Date.now();
    const sent = await mail.sendMail(mail.contractEndedMail(
      {
        companyName: user.companyName || user.contactName || user.email,
        email: user.email,
        lang: user.lang || "ja",
        plan: user.plan,
        planName: plan ? plan.name : user.plan,
      },
      {
        endedLabel: cancelLib.formatJstDate(endedMs),
        deleteLabel: cancelLib.formatJstDate(endedMs + 30 * 24 * 3600 * 1000),
      }
    ));
    if (sent.sent) {
      await userDoc.ref.update({ contractEndedMailSentAt: admin.firestore.FieldValue.serverTimestamp() });
    }
  }
}

// Checkoutリンクの期限切れ（発行から24時間）で、未決済の申込者へ催促・再案内を1回だけ送る。
// 再申し込み導線（同じメールで再申込→新しいリンク発行、パスワード不変）を案内する。
async function handleCheckoutExpired(session) {
  if (session.metadata && session.metadata.kind) return; // オプション・デポジット等は対象外
  const applicationId = (session.metadata && session.metadata.applicationId) || session.client_reference_id;
  let appRef = null;
  let app = null;
  if (applicationId) {
    const snap = await db().doc(`applications/${applicationId}`).get();
    if (snap.exists) { appRef = snap.ref; app = snap.data(); }
  }
  if (!app) {
    const snap = await db().collection("applications").where("stripeCheckoutSessionId", "==", session.id).limit(1).get();
    if (!snap.empty) { appRef = snap.docs[0].ref; app = snap.docs[0].data(); }
  }
  if (!app || app.status !== "pending" || app.reminderMailSentAt || !app.email) return;
  // 既に支払い済み（別セッションで完了等）なら送らない
  const userSnap = await db().doc(`users/${app.uid}`).get();
  if (userSnap.exists && userSnap.data().billingStatus !== "pending") return;
  const plan = plans.getPlan(app.plan);
  const sent = await mail.sendMail(mail.checkoutReminderMail(
    { ...app, planName: plan ? plan.name : app.plan },
    `${plans.publicBaseUrl()}/signup.html`
  ));
  if (sent.sent) {
    await appRef.update({
      reminderMailSentAt: admin.firestore.FieldValue.serverTimestamp(),
      checkoutExpiredAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    console.log(`[billing] checkout reminder sent: application=${appRef.id}`);
  }
}

// 請求書から契約ユーザーを引く。初回請求では stripeCustomerId がまだ users に
// 控えられていないことがあるため、契約メタデータの uid でも引けるようにする。
async function findUserForInvoice(invoice) {
  const byCustomer = await findUserByCustomer(invoice.customer);
  if (byCustomer) return byCustomer;
  const meta =
    (invoice.subscription_details && invoice.subscription_details.metadata) ||
    (invoice.parent && invoice.parent.subscription_details && invoice.parent.subscription_details.metadata) ||
    null;
  if (meta && meta.uid) {
    const snap = await db().doc(`users/${meta.uid}`).get();
    if (snap.exists) return snap;
  }
  return null;
}

function invoiceAppView(user) {
  const plan = plans.getPlan(user.plan);
  return {
    companyName: user.companyName || user.contactName || user.email,
    email: user.email,
    lang: user.lang || "ja",
    plan: user.plan,
    planName: plan ? plan.name : user.plan,
  };
}

async function handleInvoice(invoice, failed) {
  // オプション分の請求で本体契約を停止・回復させない（価格IDで見分ける）。
  const linePrices = ((invoice.lines && invoice.lines.data) || [])
    .map(l => l.price && l.price.id).filter(Boolean);
  if (linePrices.length && linePrices.every(id => stampLib.stampTierForPrice(id))) return;
  const userDoc = await findUserForInvoice(invoice);
  if (!userDoc) return;
  const user = userDoc.data();
  // 無課金枠は請求イベントで停止・回復させない（領収書メールも出さない）
  if (freeAccount.isFreeAccount(user)) return;
  const current = user.billingStatus;
  if (current === "cancelled") return;
  if (failed) {
    await userDoc.ref.update({ billingStatus: "suspended" });
    await errorlog.logError({
      type: "payment",
      source: "billing.webhook invoice.payment_failed",
      summary: "請求の支払いに失敗し、契約を停止しました",
      detail: `invoice: ${invoice.id || "-"}`,
      uid: userDoc.id,
      email: user.email || null,
      stripeEventType: "invoice.payment_failed",
    });
    // 本人への案内メール。Stripe の自動再請求でも同じ請求書で何度も送らない。
    // 旗は送信できた時だけ立てる（失敗したら次の再請求イベントで送り直す）。
    if (user.email && invoice.id && user.lastPaymentFailedInvoiceId !== invoice.id) {
      const sent = await mail.sendMail(mail.paymentFailedMail(invoiceAppView(user), {
        amountLabel: mail.formatAmount(invoice.amount_due, invoice.currency),
        hostedInvoiceUrl: invoice.hosted_invoice_url || null,
        nextAttemptLabel: invoice.next_payment_attempt
          ? cancelLib.formatJstDate(invoice.next_payment_attempt * 1000)
          : null,
      }));
      if (sent.sent) {
        await userDoc.ref.update({ lastPaymentFailedInvoiceId: invoice.id });
      }
    }
  } else {
    if (current === "suspended") {
      // 支払いが回復したら有効に戻す（見積・請求書システムの invoice.paid と同じ）
      const patch = { billingStatus: "active" };
      if (invoice.subscription && user.stripeSubscriptionId !== invoice.subscription) {
        patch.stripeSubscriptionId = invoice.subscription;
      }
      await userDoc.ref.update(patch);
    }
    // 領収書メール（請求書ごとに1回）。Stripeダッシュボード側の領収書メールと
    // 二重にならないよう、そちらはOFFにする前提（コード側で必ず送る）。
    if (user.email && invoice.id && Number(invoice.amount_paid) > 0
        && user.lastReceiptInvoiceId !== invoice.id) {
      const sent = await mail.sendMail(mail.receiptMail(invoiceAppView(user), {
        amountLabel: mail.formatAmount(invoice.amount_paid, invoice.currency),
        invoiceNumber: invoice.number || null,
        hostedInvoiceUrl: invoice.hosted_invoice_url || null,
        invoicePdfUrl: invoice.invoice_pdf || null,
        paidLabel: cancelLib.formatJstDate(
          ((invoice.status_transitions && invoice.status_transitions.paid_at) || Math.floor(Date.now() / 1000)) * 1000
        ),
      }));
      // 旗は送信できた時だけ（失敗したら webhook 再送で送り直せる）
      if (sent.sent) {
        await userDoc.ref.update({ lastReceiptInvoiceId: invoice.id });
      }
    }
  }
}

async function handleWebhook(req, res) {
  const stripe = stripeClient();
  const secret = (process.env.STRIPE_WEBHOOK_SECRET || "").trim();
  // 公開URLなので Stripe でないものも来る。明らかに Stripe でないリクエストは
  // 静かに400で落とし、エラー通知しない（2026-12-18、Stripe側エラー率0%なのに
  // うちの通知だけ飛んだ件）。Stripe らしいのに落ちた時だけ通知する。
  const requestInfo = webhookGuard.inspectWebhookRequest(req);
  if (!stripe || !secret) {
    if (!requestInfo.stripeLike) {
      console.warn("[billing] non-stripe webhook request ignored (stripe not configured)\n" +
        webhookGuard.describeWebhookRequest(requestInfo));
      return res.status(400).send("invalid signature");
    }
    console.error("[billing] webhook called but stripe is not configured");
    await errorlog.logError({
      type: "webhook",
      source: "billing.webhook",
      summary: "Webhookが呼ばれましたが Stripe が未設定です",
      detail: webhookGuard.describeWebhookRequest(requestInfo),
      stripeEventType: requestInfo.event ? requestInfo.event.type || null : null,
    });
    return res.status(500).send("stripe not configured");
  }
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.rawBody, req.headers["stripe-signature"], secret);
  } catch (e) {
    if (!requestInfo.stripeLike) {
      console.warn("[billing] non-stripe webhook request ignored\n" +
        webhookGuard.describeWebhookRequest(requestInfo));
      return res.status(400).send("invalid signature");
    }
    console.error("[billing] webhook signature verification failed", e);
    await errorlog.logError({
      type: "webhook",
      source: "billing.webhook",
      summary: "Webhookの署名検証に失敗しました",
      detail: `${String((e && e.message) || e)}\n${webhookGuard.describeWebhookRequest(requestInfo)}`,
      stripeEventType: requestInfo.event ? requestInfo.event.type || null : null,
    });
    return res.status(400).send("invalid signature");
  }

  try {
    switch (event.type) {
      case "checkout.session.completed":
        await handleCheckoutCompleted(event.data.object);
        break;
      case "checkout.session.expired":
        await handleCheckoutExpired(event.data.object);
        break;
      case "customer.subscription.updated":
        await handleSubscriptionUpdated(event.data.object);
        break;
      case "customer.subscription.deleted":
        await handleSubscriptionDeleted(event.data.object);
        break;
      case "invoice.payment_failed":
        await handleInvoice(event.data.object, true);
        break;
      case "invoice.paid":
        await handleInvoice(event.data.object, false);
        break;
      default:
        break;
    }
  } catch (e) {
    console.error(`[billing] webhook handler failed: type=${event.type}`, e);
    await errorlog.logError({
      type: "webhook",
      source: "billing.webhook",
      summary: `Webhook処理に失敗しました（${event.type}）`,
      detail: String((e && e.message) || e),
      stripeEventType: event.type,
    });
    return res.status(500).send("handler failed");
  }
  return res.status(200).send(JSON.stringify({ received: true }));
}

// ---- 解約フロー（2026-12-15 ユーザー指定） ----
// 1. POST /billing/cancel-request  コンソール（IDトークン認証）から。
//    本人メールへ、期限付きトークン入りの解約リンクを送る。
// 2. POST /billing/cancel-info     解約ページ表示用。トークンを検証し契約情報を返す。
// 3. POST /billing/cancel-confirm  理由を受け取り、cancel_at_period_end で解約を確定する。
//    次回引落日まで利用可能で、以降の課金は止まる（利用規約第7条と同じ）。

async function loadCancellableUser(uid) {
  const snap = await db().doc(`users/${uid}`).get();
  if (!snap.exists) return { error: [404, "user_not_found", "アカウントが見つかりません。"] };
  const user = snap.data();
  if (freeAccount.isFreeAccount(user)) {
    return { error: [409, "free_account", "無課金枠のため、解約手続きはありません。"] };
  }
  if (!("billingStatus" in user) || !user.stripeSubscriptionId) {
    return { error: [409, "no_subscription", "解約できるご契約がありません。"] };
  }
  if (user.billingStatus === "cancelled") {
    return { error: [409, "already_cancelled", "ご契約は既に終了しています。"] };
  }
  if (user.billingStatus === "pending") {
    return { error: [409, "not_started", "お支払いが完了していないため、解約手続きは不要です。"] };
  }
  return { user };
}

async function handleCancelRequest(req, res) {
  const send = (code, obj) => res.status(code).send(JSON.stringify(obj));
  const m = (req.headers.authorization || "").match(/^Bearer\s+(.+)$/);
  if (!m) return send(401, { error: "unauthorized", message: "ログインが必要です。" });
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(m[1]);
  } catch (_) {
    return send(401, { error: "unauthorized", message: "ログインを確認できませんでした。" });
  }
  const { user, error } = await loadCancellableUser(decoded.uid);
  if (error) return send(error[0], { error: error[1], message: error[2] });
  if (user.cancelAtPeriodEnd) {
    return send(409, { error: "cancel_scheduled", message: "解約手続きは既に完了しています。" });
  }
  const email = user.email || decoded.email;
  if (!email) return send(409, { error: "no_email", message: "メールアドレスが登録されていません。" });

  // 前回の未使用リンクは無効化して、新しいリンクだけを有効にする。
  const prev = await db().collection("cancelRequests")
    .where("uid", "==", decoded.uid).where("status", "==", "pending").get();
  const batch = db().batch();
  prev.docs.forEach((d) => batch.update(d.ref, { status: "superseded" }));
  const token = cancelLib.newCancelToken();
  const expiresAtMs = Date.now() + cancelLib.CANCEL_TOKEN_TTL_HOURS * 3600 * 1000;
  batch.set(db().doc(`cancelRequests/${cancelLib.hashCancelToken(token)}`), {
    uid: decoded.uid,
    email,
    status: "pending",
    expiresAt: admin.firestore.Timestamp.fromMillis(expiresAtMs),
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await batch.commit();

  const cancelUrl = `${plans.publicBaseUrl()}/cancel.html?token=${encodeURIComponent(token)}`;
  const appView = { companyName: user.companyName || user.contactName || email, email, lang: user.lang || "ja" };
  const sent = await mail.sendMail(mail.cancelRequestMail(appView, cancelUrl, cancelLib.CANCEL_TOKEN_TTL_HOURS));
  if (!sent.sent) {
    return send(502, { error: "mail_failed", message: "解約手続きのメールを送れませんでした。少し時間を置いて、もう一度お試しください。" });
  }
  return send(200, { ok: true, email });
}

async function loadCancelRequest(token) {
  if (!token || typeof token !== "string" || token.length < 20) return null;
  const ref = db().doc(`cancelRequests/${cancelLib.hashCancelToken(token)}`);
  const snap = await ref.get();
  return snap.exists ? { ref, data: snap.data() } : null;
}

function cancelTokenState(data) {
  if (data.status === "completed") return "completed";
  if (data.status !== "pending") return "invalid";
  const exp = data.expiresAt && data.expiresAt.toMillis ? data.expiresAt.toMillis() : 0;
  return exp > Date.now() ? "pending" : "expired";
}

async function handleCancelInfo(req, res) {
  const send = (code, obj) => res.status(code).send(JSON.stringify(obj));
  const found = await loadCancelRequest((req.body || {}).token);
  if (!found) return send(404, { error: "invalid_token", message: "このリンクは無効です。管理画面からもう一度お手続きください。" });
  const state = cancelTokenState(found.data);
  if (state === "expired" || state === "invalid") {
    return send(410, { error: "expired_token", message: "このリンクの有効期限が切れています。管理画面からもう一度お手続きください。" });
  }
  const userSnap = await db().doc(`users/${found.data.uid}`).get();
  const user = userSnap.exists ? userSnap.data() : {};
  const plan = plans.getPlan(user.plan);
  let nextBillingMs = user.currentPeriodEndAt && user.currentPeriodEndAt.toMillis
    ? user.currentPeriodEndAt.toMillis() : null;
  const stripe = stripeClient();
  if (stripe && user.stripeSubscriptionId) {
    try {
      const sub = await stripe.subscriptions.retrieve(user.stripeSubscriptionId);
      const periodEnd = cancelLib.subscriptionPeriodEnd(sub);
      if (periodEnd) nextBillingMs = periodEnd * 1000;
    } catch (e) {
      console.error("[billing] cancel-info subscription retrieve failed", e);
    }
  }
  return send(200, {
    ok: true,
    state,
    companyName: user.companyName || null,
    planName: plan ? plan.name : null,
    reasons: cancelLib.CANCEL_REASONS,
    nextBillingDateLabel: cancelLib.formatJstDate(nextBillingMs),
    usableUntilLabel: cancelLib.formatJstDate(
      found.data.usableUntilAt && found.data.usableUntilAt.toMillis
        ? found.data.usableUntilAt.toMillis() : nextBillingMs),
  });
}

async function handleCancelConfirm(req, res) {
  const send = (code, obj) => res.status(code).send(JSON.stringify(obj));
  const body = req.body || {};
  const found = await loadCancelRequest(body.token);
  if (!found) return send(404, { error: "invalid_token", message: "このリンクは無効です。管理画面からもう一度お手続きください。" });
  const state = cancelTokenState(found.data);
  if (state === "completed") {
    // 二度押し・再送でも同じ完了画面を返す。
    const ms = found.data.usableUntilAt && found.data.usableUntilAt.toMillis
      ? found.data.usableUntilAt.toMillis() : null;
    return send(200, { ok: true, alreadyDone: true, usableUntilLabel: cancelLib.formatJstDate(ms) });
  }
  if (state !== "pending") {
    return send(410, { error: "expired_token", message: "このリンクの有効期限が切れています。管理画面からもう一度お手続きください。" });
  }
  const { user, error } = await loadCancellableUser(found.data.uid);
  if (error) return send(error[0], { error: error[1], message: error[2] });

  const stripe = stripeClient();
  if (!stripe) return send(500, { error: "stripe_not_configured", message: "解約手続きを受け付けられませんでした。お問い合わせください。" });

  // 次回引落日まで利用可能・以降の課金停止（即時解約ではない）。
  const sub = await stripe.subscriptions.update(user.stripeSubscriptionId, { cancel_at_period_end: true });
  const periodEnd = cancelLib.subscriptionPeriodEnd(sub);
  const usableUntilMs = periodEnd ? periodEnd * 1000 : null;
  const usableUntilLabel = cancelLib.formatJstDate(usableUntilMs);
  const { reasons, otherText } = cancelLib.validateCancelReasons(body);
  const now = admin.firestore.FieldValue.serverTimestamp();

  await found.ref.update({
    status: "completed",
    reasons,
    otherText: otherText || null,
    usableUntilAt: usableUntilMs ? admin.firestore.Timestamp.fromMillis(usableUntilMs) : null,
    completedAt: now,
  });
  await db().doc(`users/${found.data.uid}`).update({
    cancelAtPeriodEnd: true,
    cancelRequestedAt: now,
    cancelEffectiveAt: usableUntilMs ? admin.firestore.Timestamp.fromMillis(usableUntilMs) : null,
    ...(usableUntilMs ? { currentPeriodEndAt: admin.firestore.Timestamp.fromMillis(usableUntilMs) } : {}),
    cancelReasons: reasons,
    cancelOtherText: otherText || null,
  });

  const plan = plans.getPlan(user.plan);
  const appView = {
    companyName: user.companyName || user.contactName || found.data.email,
    contactName: user.contactName || null,
    email: found.data.email,
    lang: user.lang || "ja",
    plan: user.plan,
    planName: plan ? plan.name : user.plan,
  };
  // 解約完了メール（本人）＋運営通知（理由入り）。失敗しても解約確定は戻さない。
  await mail.sendMail(mail.cancelCompletedMail(appView, usableUntilLabel));
  await mail.notifyOperator("cancelled", {
    ...appView,
    usableUntilLabel,
    cancelReasonLabels: cancelLib.reasonLabels(reasons),
    cancelOtherText: otherText || null,
  });
  console.log(`[billing] cancelled (at period end): uid=${found.data.uid} usableUntil=${usableUntilLabel}`);
  return send(200, { ok: true, usableUntilLabel });
}

// ---- 解約の取り消し（解約予約中のみ。期間末前なら戻せる） ----
// POST /billing/cancel-undo  コンソール（IDトークン認証）から。
// Stripe の cancel_at_period_end を外し、課金・利用を通常に戻す。
async function handleCancelUndo(req, res) {
  const send = (code, obj) => res.status(code).send(JSON.stringify(obj));
  const m = (req.headers.authorization || "").match(/^Bearer\s+(.+)$/);
  if (!m) return send(401, { error: "unauthorized", message: "ログインが必要です。" });
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(m[1]);
  } catch (_) {
    return send(401, { error: "unauthorized", message: "ログインを確認できませんでした。" });
  }
  const { user, error } = await loadCancellableUser(decoded.uid);
  if (error) return send(error[0], { error: error[1], message: error[2] });
  if (!user.cancelAtPeriodEnd) {
    return send(409, { error: "not_scheduled", message: "解約予約は入っていません。" });
  }
  const stripe = stripeClient();
  if (!stripe) return send(500, { error: "stripe_not_configured", message: "手続きを受け付けられませんでした。お問い合わせください。" });
  const updatedSub = await stripe.subscriptions.update(user.stripeSubscriptionId, { cancel_at_period_end: false });
  const now = admin.firestore.FieldValue.serverTimestamp();
  await db().doc(`users/${decoded.uid}`).update({
    cancelAtPeriodEnd: false,
    cancelEffectiveAt: null,
    cancelUndoneAt: now,
  });
  const plan = plans.getPlan(user.plan);
  // 本人への取り消し完了メール（失敗しても取り消し確定は戻さない）
  const undoEmail = user.email || decoded.email || null;
  if (undoEmail) {
    const periodEnd = cancelLib.subscriptionPeriodEnd(updatedSub);
    await mail.sendMail(mail.cancelUndoneMail(
      { companyName: user.companyName || user.contactName || undoEmail, email: undoEmail, lang: user.lang || "ja" },
      cancelLib.formatJstDate(periodEnd ? periodEnd * 1000 : null)
    ));
  }
  await mail.notifyOperator("cancel_undone", {
    companyName: user.companyName || user.contactName || user.email || decoded.email,
    contactName: user.contactName || null,
    email: user.email || decoded.email || null,
    plan: user.plan,
    planName: plan ? plan.name : user.plan,
  });
  console.log(`[billing] cancel undone: uid=${decoded.uid}`);
  return send(200, { ok: true });
}

// ---- ヘルプ問い合わせ（コンソールのヘルプ入口から運営宛て） ----
// POST /billing/help-inquiry  コンソール（IDトークン認証）から。
// AIを繋いでいない人向けの受け皿。送信者メールは認証済みアカウントのものを使う。
async function handleHelpInquiry(req, res) {
  const send = (code, obj) => res.status(code).send(JSON.stringify(obj));
  const m = (req.headers.authorization || "").match(/^Bearer\s+(.+)$/);
  if (!m) return send(401, { error: "unauthorized", message: "ログインが必要です。" });
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(m[1]);
  } catch (_) {
    return send(401, { error: "unauthorized", message: "ログインを確認できませんでした。" });
  }
  const v = helpLib.validateHelpInquiry(req.body || {});
  if (v.error) return send(422, { error: "validation", message: v.error });
  const userSnap = await db().doc(`users/${decoded.uid}`).get();
  const user = userSnap.exists ? userSnap.data() : {};
  const email = user.email || decoded.email || null;
  if (!email) return send(409, { error: "no_email", message: "メールアドレスが登録されていません。" });
  const plan = plans.getPlan(user.plan);
  const inq = {
    uid: decoded.uid,
    email,
    companyName: user.companyName || null,
    contactName: user.contactName || null,
    plan: user.plan || null,
    planName: plan ? plan.name : null,
    category: v.category,
    categoryLabel: v.categoryLabel,
    message: v.message,
    lang: user.lang || "ja",
  };
  const inqRef = await db().collection("helpInquiries").add({
    ...inq,
    // 運営への通知メールが届いたかどうか。未送信分は運営画面・見張りで拾う。
    mailSent: false,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  const sent = await mail.sendMail(mail.helpInquiryMail(inq));
  if (!sent.sent) {
    await inqRef.update({
      mailError: String(sent.reason || "unknown").slice(0, 200),
      mailFailedAt: admin.firestore.FieldValue.serverTimestamp(),
    }).catch(() => {});
    return send(502, { error: "mail_failed", message: "送信できませんでした。少し時間を置いて、もう一度お試しください。" });
  }
  await inqRef.update({ mailSent: true }).catch(() => {});
  // 自動返信（送信者へ）。失敗しても受付自体は止めない。
  await mail.sendMail(mail.helpInquiryAutoReplyMail(inq));
  return send(200, { ok: true });
}

// POST /billing/ensure-account — コンソール表示時に呼ぶ。
// 直接作られた未決済アカウント（billingStatus 無し・2026-12-26以後作成）に
// pending の刻みを入れ、課金ゲートにかける。既存レガシーはそのまま。
// 判定の詳細は lib/account-gate.js。
async function handleEnsureAccount(req, res) {
  const send = (code, obj) => res.status(code).send(JSON.stringify(obj));
  const m = (req.headers.authorization || "").match(/^Bearer\s+(.+)$/);
  if (!m) return send(401, { error: "unauthorized", message: "ログインが必要です。" });
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(m[1]);
  } catch (_) {
    return send(401, { error: "unauthorized", message: "ログインを確認できませんでした。" });
  }
  const { status } = await accountGate.ensureAccountMark(db(), admin, decoded.uid);
  return send(200, { ok: true, billingStatus: status === "legacy" ? null : status, legacy: status === "legacy" });
}

exports.billing = onRequest({ region: "asia-northeast1", secrets: BILLING_SECRETS }, async (req, res) => {
  res.set("Content-Type", "application/json");
  try {
    if (req.method === "GET" && req.path.endsWith("/plans")) return await handlePlans(req, res);
    if (req.method === "POST" && req.path.endsWith("/signup")) return await handleSignup(req, res);
    if (req.method === "POST" && req.path.endsWith("/webhook")) return await handleWebhook(req, res);
    if (req.method === "POST" && req.path.endsWith("/reconcile")) return await handleReconcile(req, res);
    if (req.method === "POST" && req.path.endsWith("/ensure-account")) return await handleEnsureAccount(req, res);
    if (req.method === "POST" && req.path.endsWith("/cancel-request")) return await handleCancelRequest(req, res);
    if (req.method === "POST" && req.path.endsWith("/cancel-info")) return await handleCancelInfo(req, res);
    if (req.method === "POST" && req.path.endsWith("/cancel-confirm")) return await handleCancelConfirm(req, res);
    if (req.method === "POST" && req.path.endsWith("/cancel-undo")) return await handleCancelUndo(req, res);
    if (req.method === "POST" && req.path.endsWith("/help-inquiry")) return await handleHelpInquiry(req, res);
    return res.status(404).send(JSON.stringify({ error: "not_found" }));
  } catch (e) {
    console.error(e);
    await errorlog.logError({
      type: req.path && req.path.endsWith("/signup") ? "signup" : "internal",
      source: `billing ${req.method} ${req.path}`,
      summary: "申し込み・課金処理で予期しないエラーが発生しました",
      detail: String((e && e.message) || e),
      email: (req.body && req.body.email) || null,
    });
    return res.status(500).send(JSON.stringify({ error: "internal", message: String((e && e.message) || e) }));
  }
});
