// 申し込み → 決済 → 有効化 の裏側（見積・請求書システムの申込フローと同じ作り）。
//
// 流れ:
//   1. POST /billing/signup        申し込み受付。Firebase Auth ユーザーと
//                                  applications / users(billingStatus: "pending") を作成し、
//                                  ①受付メール → ②決済案内メール（Checkoutリンク）を送る。
//   2. Stripe Checkout で決済。
//   3. POST /billing/webhook       checkout.session.completed で users を有効化し、
//                                  ③利用開始メールを送る。以後のイベントで契約状態を同期。
//
// users/{uid}.billingStatus: pending / active / suspended / cancelled
//   ※ billingStatus フィールド自体が無いアカウントは「レガシー（申し込み経由でない）」
//     として扱い、課金ゲートの対象にしない（運営者本人のアカウントを含む）。
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const plans = require("./lib/plans");
const industries = require("./lib/industries");
const mail = require("./lib/mail");
const errorlog = require("./lib/errorlog");
const shopStore = require("./lib/shop-store");
const smsAuth = require("./lib/sms-auth");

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
  };
  if (data.claimUrl && !/^https:\/\/dx-taro\.com\//.test(data.claimUrl) && !data.claimUrl.startsWith("お母さんのライスカレー")) {
    errors.push("引き継ぎ希望には、引き継ぎたいページのURL（https://dx-taro.com/…）を書いてください。");
  }
  if (!data.companyName) errors.push("会社名（屋号）を入力してください。");
  if (!data.contactName) errors.push("ご担当者名を入力してください。");
  if (!EMAIL_RE.test(data.email)) errors.push("メールアドレスの形式が正しくありません。");
  if (data.password.length < 6) errors.push("パスワードは6文字以上で入力してください。");
  if (!plans.getPlan(data.plan)) errors.push("プランの指定が正しくありません。");
  // 業種: ライトは業種別プランで契約時に必須。他プランは任意
  // （スタンダード以上はサイトごとに業種を選べる）。
  const industryCheck = industries.validateSignupIndustry(data.plan, data.industry);
  data.industry = industryCheck.industry;
  errors.push(...industryCheck.errors);
  if (!data.agreedToTerms) errors.push("利用規約への同意が必要です。");
  return { data, errors };
}

// GET /billing/plans — 申し込み画面に出すプランと業種一覧を返す。
// 決済設定済みのプランだけ。comingSoon のプラン（会員予約付き）は表示しない。
async function handlePlans(req, res) {
  const industryList = industries.INDUSTRIES.map((ind) => ({
    id: ind.id,
    name: ind.name,
    note: ind.note,
    // 機能プリセット。status "coming" は近日（未実装）。
    features: industries.industryPreset(ind.id),
    presetLabel: industries.industryPresetLabel(ind.id),
  }));
  return res.status(200).send(JSON.stringify({ plans: plans.availablePlans(), industries: industryList }));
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

  // 既にアカウントがあるメールアドレスは受け付けない
  try {
    await admin.auth().getUserByEmail(data.email);
    return send(409, { error: "email_in_use", message: "このメールアドレスは既に登録されています。ログインしてご利用ください。" });
  } catch (e) {
    if (e.code !== "auth/user-not-found") throw e;
  }

  const plan = plans.getPlan(data.plan);
  const userRecord = await admin.auth().createUser({
    email: data.email,
    password: data.password,
    displayName: data.contactName,
  });
  const uid = userRecord.uid;
  const now = admin.firestore.FieldValue.serverTimestamp();

  const appRef = db().collection("applications").doc();
  const application = {
    uid,
    companyName: data.companyName,
    contactName: data.contactName,
    email: data.email,
    plan: data.plan,
    industry: data.industry,
    claimUrl: data.claimUrl,
    status: "pending",
    stripeCheckoutSessionId: null,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    createdAt: now,
    updatedAt: now,
  };
  await appRef.set(application);
  await db().doc(`users/${uid}`).set({
    email: data.email,
    companyName: data.companyName,
    contactName: data.contactName,
    plan: data.plan,
    industry: data.industry,
    claimUrl: data.claimUrl,
    billingStatus: "pending",
    // お客様アカウントとして明示（自社用フラグ。運営管理画面で切替可能。
    // 集計除外の判定は operator.js の isInternalUser を参照）
    internal: false,
    applicationId: appRef.id,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    apiEnabled: false,
    createdAt: now,
  });

  const appView = { ...application, planName: plan.name, industryName: industries.industryName(data.industry) };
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

  // ② 決済案内（Stripe が設定済みのときだけ Checkout を作る）
  let checkoutUrl = null;
  const stripe = stripeClient();
  if (stripe && plans.checkoutConfigured(data.plan)) {
    const base = plans.publicBaseUrl();
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer_email: data.email,
      line_items: [{ price: plans.priceId(data.plan), quantity: 1 }],
      client_reference_id: appRef.id,
      metadata: { applicationId: appRef.id, uid, plan: data.plan, ...(data.industry ? { industry: data.industry } : {}) },
      subscription_data: { metadata: { applicationId: appRef.id, uid, plan: data.plan, ...(data.industry ? { industry: data.industry } : {}) } },
      success_url: `${base}/signup-complete.html`,
      cancel_url: `${base}/signup.html?canceled=1`,
    });
    checkoutUrl = session.url;
    await appRef.update({ stripeCheckoutSessionId: session.id, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    await mail.sendMail(mail.checkoutMail(appView, checkoutUrl));
  } else {
    console.log(`[billing] checkout skipped (stripe not configured for plan=${data.plan}): application=${appRef.id}`);
  }

  return send(201, { ok: true, applicationId: appRef.id, checkoutUrl });
}

async function findUserByCustomer(customerId) {
  if (!customerId) return null;
  const snap = await db().collection("users").where("stripeCustomerId", "==", customerId).limit(1).get();
  return snap.empty ? null : snap.docs[0];
}

async function handleCheckoutCompleted(session) {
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
  if (app.status === "completed") return; // Webhook の再送に対して冪等にする

  const now = admin.firestore.FieldValue.serverTimestamp();
  await appRef.update({
    status: "completed",
    stripeCustomerId: session.customer || null,
    stripeSubscriptionId: session.subscription || null,
    completedAt: now,
    updatedAt: now,
  });
  const userPatch = {
    billingStatus: "active",
    stripeCustomerId: session.customer || null,
    stripeSubscriptionId: session.subscription || null,
    contractedAt: now,
  };
  // プロマックス年内契約特典（2026年内契約はずっと25サイト）を契約時点で記録する
  if (app.plan === "promax") {
    userPatch.promaxEarlyContractBonus = plans.isPromaxEarlyContractDate(Date.now());
  }
  await db().doc(`users/${app.uid}`).update(userPatch);

  const plan = plans.getPlan(app.plan);
  // ③ 決済完了・利用開始メール
  await mail.sendMail(mail.activatedMail({ ...app, planName: plan ? plan.name : app.plan, industryName: industries.industryName(app.industry) }));

  // 運営者への決済完了・利用開始通知（info@dx-taro.com と everyone.s.ishii@gmail.com）。
  // 上の status==="completed" チェックで Webhook 再送時の二重通知は防いでいる。
  // 失敗しても有効化処理は止めない（notifyOperator 内で握りつぶす）。
  await mail.notifyOperator("activated", {
    ...app,
    planName: plan ? plan.name : app.plan,
    industryName: industries.industryName(app.industry),
    applicationId: appRef.id,
    amountLabel: mail.formatAmount(session.amount_total, session.currency),
  });
  console.log(`[billing] activated: application=${appRef.id} uid=${app.uid}`);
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
  const userDoc = await findUserByCustomer(subscription.customer);
  if (!userDoc) return;
  const patch = { stripeSubscriptionId: subscription.id };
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
  const userDoc = await findUserByCustomer(subscription.customer);
  if (!userDoc) return;
  const patch = { billingStatus: "cancelled" };
  if (!userDoc.data().contractEndedAt) patch.contractEndedAt = admin.firestore.FieldValue.serverTimestamp();
  await userDoc.ref.update(patch);
}

async function handleInvoice(invoice, failed) {
  const userDoc = await findUserByCustomer(invoice.customer);
  if (!userDoc) return;
  const current = userDoc.data().billingStatus;
  if (current === "cancelled") return;
  if (failed) {
    await userDoc.ref.update({ billingStatus: "suspended" });
    await errorlog.logError({
      type: "payment",
      source: "billing.webhook invoice.payment_failed",
      summary: "請求の支払いに失敗し、契約を停止しました",
      detail: `invoice: ${invoice.id || "-"}`,
      uid: userDoc.id,
      email: userDoc.data().email || null,
      stripeEventType: "invoice.payment_failed",
    });
  } else if (current === "suspended") {
    // 支払いが回復したら有効に戻す（見積・請求書システムの invoice.paid と同じ）
    const patch = { billingStatus: "active" };
    if (invoice.subscription && userDoc.data().stripeSubscriptionId !== invoice.subscription) {
      patch.stripeSubscriptionId = invoice.subscription;
    }
    await userDoc.ref.update(patch);
  }
}

async function handleWebhook(req, res) {
  const stripe = stripeClient();
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!stripe || !secret) {
    console.error("[billing] webhook called but stripe is not configured");
    await errorlog.logError({
      type: "webhook",
      source: "billing.webhook",
      summary: "Webhookが呼ばれましたが Stripe が未設定です",
    });
    return res.status(500).send("stripe not configured");
  }
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.rawBody, req.headers["stripe-signature"], secret);
  } catch (e) {
    console.error("[billing] webhook signature verification failed", e);
    await errorlog.logError({
      type: "webhook",
      source: "billing.webhook",
      summary: "Webhookの署名検証に失敗しました",
      detail: String((e && e.message) || e),
    });
    return res.status(400).send("invalid signature");
  }

  try {
    switch (event.type) {
      case "checkout.session.completed":
        await handleCheckoutCompleted(event.data.object);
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

exports.billing = onRequest({ region: "asia-northeast1", secrets: BILLING_SECRETS }, async (req, res) => {
  res.set("Content-Type", "application/json");
  try {
    if (req.method === "GET" && req.path.endsWith("/plans")) return await handlePlans(req, res);
    if (req.method === "POST" && req.path.endsWith("/signup")) return await handleSignup(req, res);
    if (req.method === "POST" && req.path.endsWith("/webhook")) return await handleWebhook(req, res);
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
