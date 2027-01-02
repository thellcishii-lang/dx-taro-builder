// お店機能のHTTP窓口（/shop-api/**）。
// 公開: /shop-api/public/{siteId}/menu|orders|staff-call|reservations|reserve-info（公開中サイト＋お店機能ONのみ）
// 所有者: /shop-api/sites/{siteId}/...（Firebase IDトークン認証。
//   お問い合わせ受信一覧 inquiries もここ。POSレジ画面用で、コンソールには置かない）
// AI窓口（dxk_）側は index.js の /api/v1/sites/{id}/shop/** を参照。
// Stripe Connect は V2 API（v2.core.accounts / accountLinks）を使う。
// お金はお店自身のアカウントへ直接入り、運営は預からない・手数料も取らない。
// 席会計のカード決済は direct charge の Checkout。サブスクは土台のみ。
// 連結アカウント用 webhook: POST /shop-api/connect-webhook
//   Stripe ダッシュボードで「Connected accounts」スコープの送信先を1つ作り、
//   checkout.session.completed と payment_intent.amount_capturable_updated と
//   account.updated を送る。署名シークレットは
//   課金側（STRIPE_WEBHOOK_SECRET）とは別で、STRIPE_CONNECT_WEBHOOK_SECRET。
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const shop = require("./lib/shop");
const store = require("./lib/shop-store");
const plans = require("./lib/plans");
const connectWebhook = require("./lib/connect-webhook");
const square = require("./lib/square");
const smsAuth = require("./lib/sms-auth");
const contactStore = require("./lib/contact-store");
const industries = require("./lib/industries");
const stampLib = require("./lib/stamp");
const stampStore = require("./lib/stamp-store");
const { ensureVapid } = require("./lib/vapid-store");
const errorlog = require("./lib/errorlog");
const webhookGuard = require("./lib/stripe-webhook-guard");
const accountGate = require("./lib/account-gate");
const tcLib = require("./lib/transfer-credit");
const tcStore = require("./lib/transfer-credit-store");

const STRIPE_SECRET_KEY = defineSecret("STRIPE_SECRET_KEY");
const STRIPE_CONNECT_WEBHOOK_SECRET = defineSecret("STRIPE_CONNECT_WEBHOOK_SECRET");
// エラーアラート（lib/errorlog.js）はメールで送るため、メール認証情報も宣言する。
// これが無いとお店機能側のエラーアラートは絶対に届かなかった（2026-12-26修正）。
const INFOMAIL_USER = defineSecret("INFOMAIL_USER");
const INFOMAIL_PASS = defineSecret("INFOMAIL_PASS");

// サブスク（サブスク-taro）の価格ID既定値。価格IDは秘密情報ではない。
// Stripe で料金を作ったらここに price_... を書く（.env 依存で静かに
// 「準備中」に戻らないため）。環境変数があれば上書きが勝つ。
const DEFAULT_SHOP_SUBSCRIPTION_PRICE_ID = "";

function db() { return admin.firestore(); }
function stripeClient() {
  const key = plans.stripeSecretKey();
  return key ? require("stripe")(key) : null;
}

async function ownerAuth(req) {
  const m = (req.headers.authorization || "").match(/^Bearer\s+(.+)$/);
  if (!m) return null;
  try {
    const decoded = await admin.auth().verifyIdToken(m[1]);
    return { uid: decoded.uid, email: decoded.email || null };
  } catch (_) { return null; }
}

// 公開側の前提: サイト公開中＋お店機能ON。
// 業種タイプが決まっているサイトは、そのタイプに無い機能の公開受付をしない
// （例: 予約だけ型でモバイルオーダー、サイトだけ型で予約）。未設定は従来どおり全部可。
async function publicSite(siteId, feature) {
  const site = await store.getSite(db(), siteId);
  if (!site || site.status !== "published") return null;
  if (feature && !industries.industryAllows(site.industry, feature)) return null;
  const settings = await store.getSettings(db(), siteId);
  if (!settings.enabled) return null;
  return { site, settings };
}

// サイト毎オプションで使える機能 { stamp, push, coupon, chat }。契約（オプション）か、
// 課金ゲート対象外アカウント（運営者自身のドッグフード）で決まる。
async function featuresFor(site, settings) {
  let owner = null;
  if (site && site.ownerId) {
    const snap = await db().doc(`users/${site.ownerId}`).get();
    owner = snap.exists ? snap.data() : null;
    // users ドキュメントが無い／直接作成された未決済アカウントは
    // レガシー（全機能相当）にしない。刻みもここで入れる。
    if (!owner || !("billingStatus" in owner)) {
      const { status, userData } = await accountGate.ensureAccountMark(db(), admin, site.ownerId, owner);
      owner = status === "legacy" ? (userData || owner || {}) : { ...(userData || {}), billingStatus: status };
    }
  }
  return stampLib.entitledFeatures(settings, owner);
}
async function creditGate(siteId, settings, action, count = 1, kind = "customer") {
  const r = await tcStore.consume(db(), siteId, settings, null, action, count, kind).catch(() => ({ ok: true }));
  return r.ok ? null : { error: "credit_exhausted", message: "ただいま混み合ってます。時間をおいてもう一度お試しください。" };
}
function stampPublicShape(site, settings, features, targetItemNames = []) {
  const s = stampLib.resolveStampSettings(settings);
  const f = stampLib.normalizeFeatures(features);
  return {
    siteName: site.name || "",
    enabled: s.stampEnabled && f.stamp,
    features: f,
    chatEnabled: s.chatEnabled && f.chat,
    // 種類ごとのオン/オフ（オフの入口は客向け画面に出さない）
    couponKinds: f.coupon ? s.couponKinds : null,
    // 公開サイトの「問い合わせチャット」入口。チャットオプション契約＋チャットON＋
    // 入口ONの時だけ true（未契約では付けられない・出ない）。
    chatSiteWidget: !!(s.chatEnabled && f.chat && s.chatSiteWidgetEnabled),
    chatWidgetLabel: s.chatWidgetLabel,
    goal: s.stampGoal,
    goalMode: s.stampGoalMode,
    kindUnit: s.stampKindUnit,
    rewardText: s.stampRewardText,
    design: s.stampDesign,
    pushDesign: s.pushDesign,
    customerDesign: s.customerDesign,
    siteUrl: `/s/${site.id}/`,
    dailyLimit: s.stampDailyLimit,
    triggers: s.stampTriggers,
    guide: s.stampEnabled && f.stamp ? stampLib.stampTriggerGuide(settings, targetItemNames) : [],
    todayKind: stampLib.kindForDate(s.stampDesign, shop.todayJst()),
    vapidPublicKey: stampLib.vapidConfig().publicKey,
    pushConfigured: stampLib.vapidConfig().configured,
  };
}
async function stampTargetItemNames(siteId, settings) {
  const t = stampLib.resolveStampTriggers(settings && settings.stampTriggers);
  if (!t.orderItem) return [];
  const items = await store.listItems(db(), siteId).catch(() => []);
  return items.filter(i => i.stampTarget && i.available !== false).map(i => i.name);
}

// ---- 予約のSMS認証（一通8円・デポジット式）----
// 送信事業者は未定のため、SMS_PROVIDER_URL / SMS_PROVIDER_API_KEY（functions/.env）が
// 設定されるまでは有効にならない（予約は今まで通り受け付ける）。
function smsProviderConfigured() {
  return !!(process.env.SMS_PROVIDER_URL && process.env.SMS_PROVIDER_API_KEY);
}
async function sendSms(phone, text) {
  const res = await fetch(process.env.SMS_PROVIDER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.SMS_PROVIDER_API_KEY}` },
    body: JSON.stringify({ to: phone, text }),
  });
  if (!res.ok) throw new Error(`sms provider ${res.status}`);
}

// ---- 連結アカウント用 Stripe webhook ----
// 決済後にお客さんが画面を閉じても席会計が確定し、連携・審査状態の変化も
// コンソールを開かなくても connectStatus に反映される。
async function handleConnectWebhook(req, res) {
  const stripe = stripeClient();
  const secret = (process.env.STRIPE_CONNECT_WEBHOOK_SECRET || "").trim();
  // 課金側と同じく、明らかに Stripe でないリクエストは静かに400で落とし、
  // エラー通知しない。Stripe らしいのに落ちた時だけ通知する。
  const requestInfo = webhookGuard.inspectWebhookRequest(req);
  if (!stripe || !secret) {
    if (!requestInfo.stripeLike) {
      console.warn("[shop] non-stripe connect webhook request ignored (stripe not configured)\n" +
        webhookGuard.describeWebhookRequest(requestInfo));
      return res.status(400).send("invalid signature");
    }
    console.error("[shop] connect webhook called but stripe is not configured");
    await errorlog.logError({
      type: "webhook",
      source: "shop.connect-webhook",
      summary: "連結アカウント用Webhookが呼ばれましたが Stripe が未設定です",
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
      console.warn("[shop] non-stripe connect webhook request ignored\n" +
        webhookGuard.describeWebhookRequest(requestInfo));
      return res.status(400).send("invalid signature");
    }
    console.error("[shop] connect webhook signature verification failed", e);
    await errorlog.logError({
      type: "webhook",
      source: "shop.connect-webhook",
      summary: "連結アカウント用Webhookの署名検証に失敗しました",
      detail: `${String((e && e.message) || e)}\n${webhookGuard.describeWebhookRequest(requestInfo)}`,
      stripeEventType: requestInfo.event ? requestInfo.event.type || null : null,
    });
    return res.status(400).send("invalid signature");
  }

  // 対象外イベントは受け取って終わり（Stripe の再送を止める）。
  if (!connectWebhook.CONNECT_WEBHOOK_EVENTS.includes(event.type)) {
    return res.status(200).send(JSON.stringify({ received: true, ignored: event.type }));
  }

  try {
    if (event.type === "checkout.session.completed") {
      const info = connectWebhook.seatCheckoutFromEvent(event);
      // 席会計でないセッション、未払い（非同期決済の途中など）は確定しない。
      if (!info || info.paymentStatus !== "paid") {
        return res.status(200).send(JSON.stringify({ received: true, ignored: "not_seat_checkout" }));
      }
      const site = await store.getSite(db(), info.siteId);
      const settings = site ? await store.getSettings(db(), info.siteId) : null;
      // お店の特定は event.account。metadata の siteId と連携アカウントが
      // 一致しないものは、他店の決済として確定しない。
      if (!site || !settings || !info.accountId || settings.connectAccountId !== info.accountId) {
        await errorlog.logError({
          type: "webhook",
          source: "shop.connect-webhook checkout.session.completed",
          summary: "席会計の決済完了を受けましたが、サイトと連携アカウントが一致しません",
          detail: `siteId: ${info.siteId} / session: ${info.sessionId || "-"}`,
          stripeEventType: event.type,
        });
        return res.status(200).send(JSON.stringify({ received: true, ignored: "account_mismatch" }));
      }
      const claim = await store.claimStripeEvent(db(), info.siteId, event.id, event.type);
      if (claim === "done") return res.status(200).send(JSON.stringify({ received: true, duplicate: true }));
      if (claim === "processing") return res.status(500).send("already processing"); // 再送で確定させる
      try {
        const result = await store.paySeatOrders(db(), info.siteId, {
          seatId: info.seatId,
          orderIds: info.orderIds,
          paymentMethod: "card",
        }, site.name || "");
        // 成功画面からの確定が先に済んでいた場合も成功として扱う（冪等）。
        const alreadyPaid = result.status === 409 && result.body.error === "no_open_orders";
        if (result.status !== 200 && !alreadyPaid) {
          throw new Error(`paySeatOrders failed: ${result.status} ${JSON.stringify(result.body)}`);
        }
        await store.finishStripeEvent(db(), info.siteId, event.id, alreadyPaid ? "already_paid" : "paid");
      } catch (e) {
        await store.releaseStripeEvent(db(), info.siteId, event.id);
        throw e;
      }
      return res.status(200).send(JSON.stringify({ received: true }));
    }

    // payment_intent.amount_capturable_updated: タッチ決済の承認完了。
    // POS画面が閉じられていても、capture して席会計を確定する（安全網。
    // 通常はPOS画面のポーリングが先に確定する）。
    if (event.type === "payment_intent.amount_capturable_updated") {
      const info = connectWebhook.terminalSeatFromEvent(event);
      if (!info) return res.status(200).send(JSON.stringify({ received: true, ignored: "not_terminal_seat" }));
      const site = await store.getSite(db(), info.siteId);
      const settings = site ? await store.getSettings(db(), info.siteId) : null;
      if (!site || !settings || !info.accountId || settings.connectAccountId !== info.accountId) {
        await errorlog.logError({
          type: "webhook",
          source: "shop.connect-webhook payment_intent.amount_capturable_updated",
          summary: "タッチ決済の承認完了を受けましたが、サイトと連携アカウントが一致しません",
          detail: `siteId: ${info.siteId} / paymentIntent: ${info.paymentIntentId || "-"}`,
          stripeEventType: event.type,
        });
        return res.status(200).send(JSON.stringify({ received: true, ignored: "account_mismatch" }));
      }
      const claim = await store.claimStripeEvent(db(), info.siteId, event.id, event.type);
      if (claim === "done") return res.status(200).send(JSON.stringify({ received: true, duplicate: true }));
      if (claim === "processing") return res.status(500).send("already processing");
      try {
        const pi = await stripe.paymentIntents.retrieve(info.paymentIntentId, { stripeAccount: settings.connectAccountId });
        if (pi.status === "requires_capture") {
          // 承認額と未会計注文の合計が合わない時は capture しない
          // （途中で取消・現金会計された分まで取らないため。承認は期限で消える）。
          const open = (await store.openSeatOrders(db(), info.siteId, info.seatId))
            .filter(o => !o.test && info.orderIds.includes(o.id));
          const openTotal = open.reduce((sum, o) => sum + (o.total || 0), 0);
          if (openTotal !== pi.amount) {
            await errorlog.logError({
              type: "webhook",
              source: "shop.connect-webhook payment_intent.amount_capturable_updated",
              summary: "タッチ決済の承認額と未会計注文の合計が合わないため確定しませんでした",
              detail: `siteId: ${info.siteId} / paymentIntent: ${info.paymentIntentId} / 承認額: ${pi.amount} / 未会計合計: ${openTotal}`,
              stripeEventType: event.type,
            });
            await store.finishStripeEvent(db(), info.siteId, event.id, "amount_mismatch");
            return res.status(200).send(JSON.stringify({ received: true, ignored: "amount_mismatch" }));
          }
          await stripe.paymentIntents.capture(info.paymentIntentId, {}, { stripeAccount: settings.connectAccountId });
        } else if (pi.status !== "succeeded") {
          await store.finishStripeEvent(db(), info.siteId, event.id, `ignored_${pi.status}`);
          return res.status(200).send(JSON.stringify({ received: true, ignored: pi.status }));
        }
        const result = await store.paySeatOrders(db(), info.siteId, {
          seatId: info.seatId, orderIds: info.orderIds, paymentMethod: "card",
        }, site.name || "");
        const alreadyPaid = result.status === 409 && result.body.error === "no_open_orders";
        if (result.status !== 200 && !alreadyPaid) {
          throw new Error(`paySeatOrders failed: ${result.status} ${JSON.stringify(result.body)}`);
        }
        await store.finishStripeEvent(db(), info.siteId, event.id, alreadyPaid ? "already_paid" : "paid");
      } catch (e) {
        await store.releaseStripeEvent(db(), info.siteId, event.id);
        throw e;
      }
      return res.status(200).send(JSON.stringify({ received: true }));
    }

    // account.updated: 連携・審査状態を connectStatus に同期する。
    const state = connectWebhook.accountStateFromEvent(event);
    if (!state) return res.status(200).send(JSON.stringify({ received: true, ignored: "no_account" }));
    const siteIds = await store.findSiteIdsByConnectAccount(db(), state.accountId);
    if (!siteIds.length) {
      // このシステムのサイトに紐付いていないアカウント（他所の連携等）は無視する。
      return res.status(200).send(JSON.stringify({ received: true, ignored: "unknown_account" }));
    }
    for (const siteId of siteIds) {
      const claim = await store.claimStripeEvent(db(), siteId, event.id, event.type);
      if (claim === "done") continue;
      if (claim === "processing") return res.status(500).send("already processing");
      try {
        await store.updateSettings(db(), siteId, {
          connectStatus: state.connectStatus,
          tapToPayEnabled: state.tapToPayEnabled,
          connectError: null,
        });
        await store.finishStripeEvent(db(), siteId, event.id, state.connectStatus);
      } catch (e) {
        await store.releaseStripeEvent(db(), siteId, event.id);
        throw e;
      }
    }
    return res.status(200).send(JSON.stringify({ received: true }));
  } catch (e) {
    console.error(`[shop] connect webhook handler failed: type=${event.type}`, e);
    await errorlog.logError({
      type: "webhook",
      source: "shop.connect-webhook",
      summary: `連結アカウント用Webhook処理に失敗しました（${event.type}）`,
      detail: String((e && e.message) || e),
      stripeEventType: event.type,
    });
    return res.status(500).send("handler failed");
  }
}

exports.shop = onRequest({ region: "asia-northeast1", secrets: [STRIPE_SECRET_KEY, STRIPE_CONNECT_WEBHOOK_SECRET, INFOMAIL_USER, INFOMAIL_PASS] }, async (req, res) => {
  const send = (code, obj) => { res.set("Content-Type", "application/json"); return res.status(code).send(JSON.stringify(obj)); };
  const seg = req.path.split("/").filter(Boolean); // shop-api ...
  const r = seg.slice(1);
  const body = req.body || {};
  try {
    // 連結アカウント用 Stripe webhook（認証は署名検証のみ）
    if (req.method === "POST" && r[0] === "connect-webhook" && r.length === 1) {
      return await handleConnectWebhook(req, res);
    }
    // QRコード画像（SVG）。自サイトの shop.html URL だけ生成する（任意URL生成の悪用防止）。
    if (req.method === "GET" && r[0] === "qr" && r.length === 1) {
      const text = typeof req.query.text === "string" ? req.query.text : "";
      const base = plans.publicBaseUrl();
      const ownSiteUrl = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/s/[A-Za-z0-9_-]+/?$`).test(text);
      const memberCode = /^c_[A-Za-z0-9_-]{10,40}$/.test(text); // お客さん画面の会員コード（レジのQRリーダー用）
      const couponCode = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(text); // お客さん画面のクーポンコード（店用タブレットのカメラ消し込み用）
      if (!(text.startsWith(`${base}/shop.html?site=`) || text.startsWith(`${base}/stamp.html?site=`) || ownSiteUrl || memberCode || couponCode) || text.length > 300) {
        return send(400, { error: "qr_text_invalid", message: "QRにできるのはお店機能と公開サイトのURLだけです。" });
      }
      const svg = await require("qrcode").toString(text, { type: "svg", margin: 1, width: 320 });
      res.set("Content-Type", "image/svg+xml");
      res.set("Cache-Control", "public, max-age=86400");
      return res.status(200).send(svg);
    }

    // ---- 公開エンドポイント: ガチャを開く ----
    // POST /shop-api/public/{siteId}/orders/{orderId}/gacha/{drawId} { seatId }
    if (r[0] === "public" && r.length === 6 && r[2] === "orders" && r[4] === "gacha" && req.method === "POST") {
      const found = await publicSite(r[1], "mobileOrder");
      if (!found) return send(404, { error: "shop_not_available", message: "このお店の注文・予約は現在受け付けていません。" });
      const result = await store.revealGacha(db(), r[1], r[3], r[5], typeof body.seatId === "string" ? body.seatId : "");
      return send(result.status, result.body);
    }
    // ---- 公開エンドポイント: 来店ガチャを開く ----
    // POST /shop-api/public/{siteId}/visit/{visitId}/gacha/{drawId} { seatId }
    if (r[0] === "public" && r.length === 6 && r[2] === "visit" && r[4] === "gacha" && req.method === "POST") {
      const found = await publicSite(r[1], "mobileOrder");
      if (!found) return send(404, { error: "shop_not_available", message: "このお店の注文・予約は現在受け付けていません。" });
      const result = await store.revealVisitGacha(db(), r[1], r[3], r[5], typeof body.seatId === "string" ? body.seatId : "");
      return send(result.status, result.body);
    }
    // ---- 公開エンドポイント: 予約のSMS認証コード送信 ----
    // POST /shop-api/public/{siteId}/reservations/sms-code { phone }
    if (r[0] === "public" && r.length === 4 && r[2] === "reservations" && r[3] === "sms-code" && req.method === "POST") {
      const found = await publicSite(r[1], "reservation");
      if (!found) return send(404, { error: "shop_not_available", message: "このお店の注文・予約は現在受け付けていません。" });
      const state = smsAuth.smsAuthState(found.settings, smsProviderConfigured());
      if (!state.active) return send(409, { error: "sms_auth_not_active", message: "このお店ではSMS認証を使っていません。" });
      const phone = smsAuth.normalizePhone(body.phone);
      if (!phone) return send(422, { error: "validation", messages: ["電話番号を正しく送ってください。"] });
      const reserved = await store.reserveSmsCode(db(), r[1], phone);
      if (!reserved.ok) return send(reserved.status, { error: reserved.error, message: reserved.message });
      try {
        await sendSms(phone, `【${found.site.name || "お店"}】予約の認証コードは ${reserved.code} です（10分間有効）。`);
      } catch (e) {
        console.error("[shop] sms send failed", e && e.message);
        await store.refundSmsCode(db(), r[1], reserved.verificationId);
        return send(502, { error: "sms_send_failed", message: "認証コードを送れませんでした。時間をおいてもう一度お試しください。" });
      }
      return send(200, { ok: true, verificationId: reserved.verificationId, expiresInMinutes: 10 });
    }

    // プッシュ通知の鍵は初回に自動生成して保管する（env設定があればそちら）
    if (r.includes("stamp") || r.includes("stamp-manifest")) {
      await ensureVapid(db()).catch(() => null);
    }
    // ---- 公開: サイト毎オプション（お客さん画面 stamp.html）----
    // GET  /shop-api/public/{siteId}/stamp           店の設定と今日の種類・使える機能
    // POST /shop-api/public/{siteId}/stamp/claim     QRコードでスタンプを押す（スタンプ契約時）
    // POST /shop-api/public/{siteId}/stamp/state     自分のスタンプ帳
    // POST /shop-api/public/{siteId}/stamp/customer  匿名の控え（ID+トークン）の発行/確認
    // POST /shop-api/public/{siteId}/stamp/subscribe プッシュ購読の登録/解除（通知契約時）
    // POST /shop-api/public/{siteId}/stamp/birth-month 誕生月の自己申告（誕生日クーポン用）
    // POST /shop-api/public/{siteId}/stamp/chat      チャットの履歴（既読になる。チャット契約時）
    // POST /shop-api/public/{siteId}/stamp/chat/send チャットを送る（控えが無ければ発行）
    // GET  /shop-api/public/{siteId}/stamp-manifest  ホーム画面用manifest
    if (r[0] === "public" && r.length >= 3 && (r[2] === "stamp" || r[2] === "stamp-manifest")) {
      const siteId = r[1];
      const found = await publicSite(siteId, "stampPush");
      if (!found) return send(404, { error: "shop_not_available", message: "このお店のスタンプは現在受け付けていません。" });
      const { site, settings } = found;
      const features = await featuresFor(site, settings);
      const targetNames = await stampTargetItemNames(siteId, settings);
      const shape = () => stampPublicShape(site, settings, features, targetNames);
      if (r[2] === "stamp-manifest" && r.length === 3 && req.method === "GET") {
        const pd = stampLib.resolvePushDesign(settings.pushDesign);
        const cd = stampLib.resolveCustomerDesign(settings.customerDesign);
        const name = site.name || "お店";
        res.set("Content-Type", "application/manifest+json");
        return res.status(200).send(JSON.stringify({
          name, short_name: name.slice(0, 12),
          start_url: `/stamp.html?site=${siteId}`,
          scope: "/", display: "standalone",
          background_color: cd.splashBackgroundColor,
          theme_color: cd.accentColor,
          icons: cd.homeIconUrl
            ? [{ src: cd.homeIconUrl, sizes: "512x512", type: "image/png", purpose: "any" },
               { src: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }]
            : [
              { src: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
              { src: "/favicon-32.png", sizes: "32x32", type: "image/png" },
            ],
        }));
      }
      if (r.length === 3 && req.method === "GET") {
        return send(200, shape());
      }
      if (r.length === 4 && r[3] === "claim" && req.method === "POST") {
        if (!settings.stampEnabled || !features.stamp) {
          return send(409, { error: "stamp_not_active", message: "このお店では今スタンプを押していません。" });
        }
        const gate = await creditGate(siteId, settings, "stampClaim");
        if (gate) return send(503, gate);
        const result = await stampStore.claimStamp(db(), siteId, settings, features, body);
        // 開いた記録（毎日ログイン達成・ガチャ登場）も付ける
        const activity = result.body.customerId
          ? await stampStore.touchCustomerActivity(db(), siteId, settings, features, result.body.customerId)
            .catch(() => ({ issuedCoupons: [], loginStreakDays: 0, loginCount: 0, gachaOffers: [] }))
          : { issuedCoupons: [], loginStreakDays: 0, loginCount: 0, gachaOffers: [] };
        return send(result.status, { ...result.body, shop: shape(),
          issuedCoupons: [...(result.body.issuedCoupons || []), ...activity.issuedCoupons],
          loginStreakDays: activity.loginStreakDays, loginCount: activity.loginCount || 0,
          gachaOffers: activity.gachaOffers });
      }
      if (r.length === 4 && r[3] === "state" && req.method === "POST") {
        // poll はスタンプカードを開いている間の読み直し（店がQRを押したら
        // その場で増える形）。画面を開く分は最初の1回で数えているので、
        // 読み直しでは転送クレジットも開いた記録も数えない。
        const isPoll = body.poll === true;
        if (!isPoll) {
          const gate = await creditGate(siteId, settings, "customerOpen");
          if (gate) return send(503, gate);
        }
        const customer = await stampStore.findCustomer(db(), siteId, body.customerId, body.token);
        if (!customer) return send(200, { shop: shape(), state: null });
        // スタンプ帳を開いた記録（毎日ログイン達成クーポン・休眠判定用）
        const activity = isPoll
          ? { issuedCoupons: [], loginStreakDays: 0, loginCount: 0, gachaOffers: [] }
          : await stampStore.touchCustomerActivity(db(), siteId, settings, features, customer.id)
            .catch(() => ({ issuedCoupons: [], loginStreakDays: 0, loginCount: 0, gachaOffers: [] }));
        const state = await stampStore.customerState(db(), siteId, settings, customer.id);
        return send(200, { shop: shape(), state,
          birthMonth: Number.isInteger(customer.birthMonth) ? customer.birthMonth : null,
          profile: {
            birthMonth: Number.isInteger(customer.birthMonth) ? customer.birthMonth : null,
            birthDay: Number.isInteger(customer.birthDay) ? customer.birthDay : null,
            anniversaryMonth: Number.isInteger(customer.anniversaryMonth) ? customer.anniversaryMonth : null,
            anniversaryDay: Number.isInteger(customer.anniversaryDay) ? customer.anniversaryDay : null,
            authenticatorLinked: !!customer.totpSecret,
          },
          issuedCoupons: activity.issuedCoupons, loginStreakDays: activity.loginStreakDays,
          loginCount: activity.loginCount || 0,
          gachaOffers: activity.gachaOffers || [] });
      }
      // 匿名の控えの発行。スタンプ未契約でも、通知・チャット契約の店では
      // 購読やチャットのために控えを持てる（ホーム画面の入口）。
      if (r.length === 4 && r[3] === "customer" && req.method === "POST") {
        if (!features.stamp && !features.push && !features.chat && !features.coupon) {
          return send(409, { error: "option_not_active", message: "このお店では今この機能を使っていません。" });
        }
        const gate = await creditGate(siteId, settings, "register");
        if (gate) return send(503, gate);
        const { customer, issued } = await stampStore.ensureCustomer(db(), siteId, body.customerId, body.token);
        const welcomeCoupons = issued
          ? await stampStore.issueWelcomeCoupons(db(), siteId, settings, features, customer.id) : [];
        const referralCoupons = issued && body.refCustomerId
          ? await stampStore.issueReferralCoupons(db(), siteId, settings, features, customer.id, body.refCustomerId) : [];
        return send(200, { ok: true, customerId: customer.id,
          ...(issued ? { token: issued.token } : {}), shop: shape(),
          issuedCoupons: [...welcomeCoupons, ...referralCoupons] });
      }
      // ランダム登場ガチャを回す（登場した日だけ・1日1回。当選判定はサーバー側）
      if (r.length === 4 && r[3] === "gacha" && req.method === "POST") {
        const customer = await stampStore.findCustomer(db(), siteId, body.customerId, body.token);
        if (!customer) return send(401, { error: "unauthorized", message: "控えが確認できませんでした。QRコードから開き直してください。" });
        const gate = await creditGate(siteId, settings, "gachaPlay");
        if (gate) return send(503, gate);
        const result = await stampStore.playGacha(db(), siteId, settings, features,
          customer.id, typeof body.ruleId === "string" ? body.ruleId : "");
        const state = await stampStore.customerState(db(), siteId, settings, customer.id);
        return send(result.status, { ...result.body, shop: shape(), state });
      }
      // 誕生月の自己申告（月だけ。生年月日は持たない）。誕生月ならその場で発行判定。
      if (r.length === 4 && r[3] === "birth-month" && req.method === "POST") {
        const customer = await stampStore.findCustomer(db(), siteId, body.customerId, body.token);
        if (!customer) return send(401, { error: "unauthorized", message: "控えが確認できませんでした。QRコードから開き直してください。" });
        const birthMonth = body.birthMonth;
        if (!Number.isInteger(birthMonth) || birthMonth < 1 || birthMonth > 12) {
          return send(422, { error: "validation", messages: ["誕生月（birthMonth）は1〜12の整数で送ってください。"] });
        }
        await stampStore.setBirthMonth(db(), siteId, customer.id, birthMonth);
        const issuedCoupons = await stampStore.issueBirthdayCoupons(
          db(), siteId, settings, features, customer.id, shop.todayJst(), { birthMonth });
        return send(200, { ok: true, birthMonth, issuedCoupons, shop: shape() });
      }
      // マイページ: 誕生日・記念日（何月何日だけ）の登録
      if (r.length === 4 && r[3] === "profile-dates" && req.method === "POST") {
        const customer = await stampStore.findCustomer(db(), siteId, body.customerId, body.token);
        if (!customer) return send(401, { error: "unauthorized", message: "控えが確認できませんでした。QRコードから開き直してください。" });
        const dates = {};
        for (const [field, max] of [["birthMonth", 12], ["birthDay", 31], ["anniversaryMonth", 12], ["anniversaryDay", 31]]) {
          if (body[field] === undefined) continue;
          if (body[field] === null) { dates[field] = null; continue; }
          if (!Number.isInteger(body[field]) || body[field] < 1 || body[field] > max) {
            return send(422, { error: "validation", messages: [`${field} は1〜${max}の整数で送ってください。`] });
          }
          dates[field] = body[field];
        }
        await stampStore.setProfileDates(db(), siteId, customer.id, dates);
        const cust = { ...customer, ...dates };
        const issuedCoupons = [
          ...await stampStore.issueBirthdayCoupons(db(), siteId, settings, features, customer.id, shop.todayJst(), cust),
          ...await stampStore.issueAnniversaryCoupons(db(), siteId, settings, features, customer.id, shop.todayJst(), cust),
        ];
        return send(200, { ok: true, profile: {
          birthMonth: cust.birthMonth ?? null, birthDay: cust.birthDay ?? null,
          anniversaryMonth: cust.anniversaryMonth ?? null, anniversaryDay: cust.anniversaryDay ?? null,
          authenticatorLinked: !!customer.totpSecret,
        }, issuedCoupons, shop: shape() });
      }
      // オーセンティケーター連携（任意・機種変更対応）
      if (r.length === 5 && r[3] === "authenticator" && r[4] === "setup" && req.method === "POST") {
        const customer = await stampStore.findCustomer(db(), siteId, body.customerId, body.token);
        if (!customer) return send(401, { error: "unauthorized", message: "控えが確認できませんでした。QRコードから開き直してください。" });
        const setup = await stampStore.startAuthenticatorSetup(db(), siteId, customer.id, site.name || "お店");
        return send(200, { ok: true, otpauthUrl: setup.otpauthUrl, secret: setup.secret });
      }
      if (r.length === 5 && r[3] === "authenticator" && r[4] === "confirm" && req.method === "POST") {
        const customer = await stampStore.findCustomer(db(), siteId, body.customerId, body.token);
        if (!customer) return send(401, { error: "unauthorized", message: "控えが確認できませんでした。QRコードから開き直してください。" });
        const result = await stampStore.confirmAuthenticator(db(), siteId, customer.id, body.code);
        if (!result.ok) return send(422, { error: result.error, message: "コードが合いませんでした。オーセンティケーターの6桁コードを入れてください。" });
        return send(200, { ok: true, authenticatorLinked: true });
      }
      // 機種変更の引き継ぎ（会員コード＋6桁コード）
      if (r.length === 5 && r[3] === "authenticator" && r[4] === "recover" && req.method === "POST") {
        const gate = await creditGate(siteId, settings, "register");
        if (gate) return send(503, gate);
        const recovered = await stampStore.recoverWithAuthenticator(db(), siteId, body.customerId, body.code);
        if (!recovered) return send(401, { error: "unauthorized", message: "会員コードか6桁コードが合いませんでした。" });
        return send(200, { ok: true, customerId: recovered.customerId, token: recovered.token, shop: shape() });
      }
      if (r.length === 4 && r[3] === "subscribe" && req.method === "POST") {
        if (body.unsubscribe === true) {
          await stampStore.removeSubscription(db(), siteId, body.endpoint);
          return send(200, { ok: true, subscribed: false });
        }
        if (!features.push) return send(409, { error: "push_not_active", message: "このお店では今プッシュ通知を使っていません。" });
        const v = stampLib.validatePushSubscription(body);
        if (!v.ok) return send(422, { error: "validation", messages: v.errors });
        const customer = await stampStore.findCustomer(db(), siteId, body.customerId, body.token);
        const gate = await creditGate(siteId, settings, "pushRegister");
        if (gate) return send(503, gate);
        await stampStore.saveSubscription(db(), siteId, customer ? customer.id : null, v.value);
        return send(200, { ok: true, subscribed: true });
      }
      // チャット（お客さんと店の1:1）。チャット契約＋オンの店だけ。
      const chatOn = settings.chatEnabled === true && features.chat;
      if (r.length === 4 && r[3] === "chat" && req.method === "POST") {
        if (!chatOn) return send(409, { error: "chat_not_active", message: "このお店では今チャットを使っていません。" });
        const customer = await stampStore.findCustomer(db(), siteId, body.customerId, body.token);
        if (!customer) return send(200, { shop: shape(), messages: [], unread: 0 });
        const gate = await creditGate(siteId, settings, "chatMessage");
        if (gate) return send(503, gate);
        const messages = await stampStore.listChatMessages(db(), siteId, customer.id);
        await stampStore.markChatRead(db(), siteId, customer.id, "customer");
        return send(200, { shop: shape(), messages, unread: 0 });
      }
      if (r.length === 5 && r[3] === "chat" && r[4] === "send" && req.method === "POST") {
        if (!chatOn) return send(409, { error: "chat_not_active", message: "このお店では今チャットを使っていません。" });
        const v = stampLib.validateChatMessage(body);
        if (!v.ok) return send(422, { error: "validation", messages: v.errors });
        const { customer, issued } = await stampStore.ensureCustomer(db(), siteId, body.customerId, body.token);
        if (issued) {
          await stampStore.issueWelcomeCoupons(db(), siteId, settings, features, customer.id);
          if (body.refCustomerId) {
            await stampStore.issueReferralCoupons(db(), siteId, settings, features, customer.id, body.refCustomerId);
          }
        }
        const gate = await creditGate(siteId, settings, "chatMessage");
        if (gate) return send(503, gate);
        const result = await stampStore.sendChatMessage(db(), siteId, customer.id, "customer", v.value.text);
        const messages = await stampStore.listChatMessages(db(), siteId, customer.id);
        return send(200, { ok: true, message: result.message, messages, shop: shape(),
          customerId: customer.id, ...(issued ? { token: issued.token } : {}) });
      }
      return send(404, { error: "not_found" });
    }

    // ---- 公開エンドポイント ----
    if (r[0] === "public" && r.length === 3) {
      const siteId = r[1];
      const found = await publicSite(siteId);
      if (!found) return send(404, { error: "shop_not_available", message: "このお店の注文・予約は現在受け付けていません。" });
      const { site, settings } = found;
      const featureFor = { menu: "mobileOrder", orders: "mobileOrder", visit: "mobileOrder", "staff-call": "mobileOrder",
        "seat-status": "mobileOrder", "reserve-info": "reservation", reservations: "reservation" }[r[2]];
      if (featureFor && !industries.industryAllows(site.industry, featureFor)) {
        return send(404, { error: "shop_not_available", message: "このお店の注文・予約は現在受け付けていません。" });
      }
      if (req.method === "GET" && r[2] === "menu") {
        const funFeatures = shop.resolveFunFeatures(settings);
        // オフの機能の設定はお客さん向けメニューに出さない（バッジも出ない）
        const items = (await store.listItems(db(), siteId)).filter(i => i.available)
          .map(i => shop.publicMenuItem(i, funFeatures));
        const features = await featuresFor(site, settings);
        const stampOn = settings.stampEnabled && features.stamp;
        const stampTrg = stampLib.resolveStampTriggers(settings.stampTriggers);
        return send(200, { siteName: site.name || "", tables: settings.tables, seats: settings.seats, items,
          // メニューページはオプション。未契約（準備中）の間はお客さん画面に出さない
          menuPages: shop.publicMenuPages(settings, features.menu),
          // モバイルオーダーのスタイルと、今メインに出す季節・期間（リッチスタイル）
          orderStyle: shop.resolveOrderStyle(settings),
          richMenu: shop.publicRichMenu(settings),
          staffCall: shop.publicStaffCall(settings),
          // モバイルオーダーの立ち上げ・トップの全画面スクラブ（お客さん画面と共用設定）
          customerDesign: (() => { const cd = stampLib.resolveCustomerDesign(settings.customerDesign);
            return { splashImages: cd.splashImages, splashImageUrl: cd.splashImageUrl,
              splashText: cd.splashText, splashBackgroundColor: cd.splashBackgroundColor,
              backgroundColor: cd.backgroundColor, textColor: cd.textColor }; })(),
          funFeatures: { atariEnabled: funFeatures.atari, gachaEnabled: funFeatures.gacha, couponEnabled: funFeatures.coupon,
            stampOrderItem: !!(stampOn && stampTrg.orderItem) },
          theme: { orderTheme: settings.orderTheme, orderLayout: settings.orderLayout, orderPhoneTheme: settings.orderPhoneTheme, orderPhoneLayout: settings.orderPhoneLayout, orderTabletTheme: settings.orderTabletTheme, orderTabletLayout: settings.orderTabletLayout, kitchenTheme: settings.kitchenTheme, kitchenLayout: settings.kitchenLayout, customCss: settings.customCss } });
      }
      if (req.method === "GET" && r[2] === "reserve-info") {
        // 指名あり: 担当一覧と、date 指定時はその日の枠ごとの指名の空き
        // （埋まっている担当idだけ。予約した人の情報は出さない）。
        const staffMembers = industries.industryAllows(site.industry, "staffNomination")
          ? shop.resolveStaffMembers(settings) : [];
        let staffAvailability = null;
        const date = typeof req.query.date === "string" && shop.isValidDateStr(req.query.date) ? req.query.date : null;
        if (date && staffMembers.length) {
          const reservations = await store.listReservations(db(), siteId, { date });
          staffAvailability = shop.staffAvailability(settings, reservations)
            .map(a => ({ from: a.from, to: a.to, label: a.label, bookedStaffIds: a.bookedStaffIds, remaining: a.remaining }));
        }
        return send(200, { siteName: site.name || "", industry: industries.migrateIndustryId(site.industry), reservationWindows: settings.reservationWindows, reservationSlots: settings.reservationSlots, seatsPerSlot: settings.seatsPerSlot, staffMembers, staffAvailability, closedWeekdays: shop.resolveClosedWeekdays(settings), closedDates: shop.resolveClosedDates(settings), closed: date ? shop.closedDayInfo(settings, date) : null, courseSelectionEnabled: settings.courseSelectionEnabled === true, courses: shop.publicCourses(settings), smsAuth: smsAuth.smsAuthState(settings, smsProviderConfigured()), theme: { orderTheme: settings.orderTheme, orderLayout: settings.orderLayout, orderPhoneTheme: settings.orderPhoneTheme, orderPhoneLayout: settings.orderPhoneLayout, orderTabletTheme: settings.orderTabletTheme, orderTabletLayout: settings.orderTabletLayout, kitchenTheme: settings.kitchenTheme, kitchenLayout: settings.kitchenLayout, customCss: settings.customCss } });
      }
      if (req.method === "GET" && r[2] === "seat-status") {
        // お客さん画面: 席の注文状況と直近のレシート（会計後3時間以内のみ）
        const result = await store.seatStatus(db(), siteId, settings, typeof req.query.seat === "string" ? req.query.seat : "", site.name || "");
        return send(result.status, result.body);
      }
      if (req.method === "GET" && r[2] === "visit") {
        // 来店お楽しみ: 引けるものと、既に引いた分（1席・1来店で1回）
        const result = await store.visitFunStatus(db(), siteId, settings, typeof req.query.seat === "string" ? req.query.seat : "");
        return send(result.status, result.body);
      }
      if (req.method === "POST" && r[2] === "visit") {
        const result = await store.claimVisitFun(db(), siteId, settings, typeof body.seatId === "string" ? body.seatId : "");
        return send(result.status, result.body);
      }
      if (req.method === "POST" && r[2] === "orders") {
        const result = await store.createOrder(db(), siteId, settings, body, "mobile", site.name || "");
        return send(result.status, result.body);
      }
      if (req.method === "POST" && r[2] === "staff-call") {
        // 店員呼び出し: 厨房・配膳・レジ・店員画面の全てに出る
        const result = await store.createStaffCall(db(), siteId, settings, body);
        return send(result.status, result.body);
      }
      if (req.method === "POST" && r[2] === "reservations") {
        const state = smsAuth.smsAuthState(settings, smsProviderConfigured());
        const result = await store.createReservation(db(), siteId, settings, body, { smsAuthRequired: state.active });
        // 電話番号は公開レスポンスに返さない
        if (result.status === 201) { const { phone, ...rest } = result.body; return send(201, rest); }
        return send(result.status, result.body);
      }
      return send(404, { error: "not_found" });
    }

    // ---- 所有者エンドポイント ----
    if (r[0] === "sites" && r.length >= 3) {
      const auth = await ownerAuth(req);
      if (!auth) return send(401, { error: "unauthorized", message: "ログインが必要です。" });
      const uid = auth.uid;
      const siteId = r[1];
      const site = await store.getSite(db(), siteId);
      if (!site || site.ownerId !== uid) return send(404, { error: "site_not_found", message: "サイトが見つかりません。" });
      const settings = await store.getSettings(db(), siteId);
      const rest = r.slice(2);

      if (rest[0] === "settings" && rest.length === 1) {
        if (req.method === "GET") return send(200, { siteName: site.name || "", siteStatus: site.status, industry: industries.migrateIndustryId(site.industry), settings, features: await featuresFor(site, settings), squareConfigured: square.squareConfigured() });
        if (req.method === "PUT") {
          const v = shop.validateSettings(body, settings);
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          if (v.value.stampEnabled === true || v.value.chatEnabled === true
              || v.value.chatSiteWidgetEnabled === true
              || v.value.menuPages !== undefined || v.value.menuPagesEnabled === true
              || v.value.pushDesign !== undefined) {
            const features = await featuresFor(site, settings);
            if (v.value.stampEnabled === true && !features.stamp) {
              return send(403, { error: "stamp_option_required", message: "スタンプは別料金オプション（月額700円・税別／セット月額5,000円・税別）です。先にオプションをお申し込みください。" });
            }
            if ((v.value.chatEnabled === true || v.value.chatSiteWidgetEnabled === true) && !features.chat) {
              return send(403, { error: "chat_option_required", message: "チャット（問い合わせチャット・AI連携のチャット対応を含む）は別料金オプション（月額1,500円・税別・料金は見直し中）です。先にオプションをお申し込みください。" });
            }
            if ((v.value.menuPages !== undefined || v.value.menuPagesEnabled === true) && !features.menu) {
              return send(403, { error: "menu_option_required", message: "メニューページは別料金オプションです（現在準備中・価格未定）。開始後に申し込めるようになります。" });
            }
            if (v.value.pushDesign !== undefined && !features.push) {
              return send(403, { error: "push_option_required", message: "通知画面の編集はプッシュ通知オプション（月額1,800円・税別）の機能です。先にオプションをお申し込みください。" });
            }
          }
          return send(200, { settings: await store.updateSettings(db(), siteId, v.value) });
        }
      }
      if (rest[0] === "items" && rest.length === 1) {
        if (req.method === "GET") return send(200, { items: await store.listItems(db(), siteId) });
        if (req.method === "POST") {
          const v = shop.validateItem(body);
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          return send(201, await store.createItem(db(), siteId, v.value));
        }
      }
      if (rest[0] === "items" && rest.length === 2) {
        if (req.method === "PATCH") {
          const v = shop.validateItem(body, { partial: true });
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          const item = await store.updateItem(db(), siteId, rest[1], v.value);
          return item ? send(200, item) : send(404, { error: "item_not_found", message: "商品が見つかりません。" });
        }
        if (req.method === "DELETE") {
          const ok = await store.deleteItem(db(), siteId, rest[1]);
          return ok ? send(200, { ok: true }) : send(404, { error: "item_not_found", message: "商品が見つかりません。" });
        }
      }
      if (rest[0] === "orders" && rest.length === 1) {
        if (req.method === "GET") {
          return send(200, { orders: await store.listOrders(db(), siteId, { date: req.query.date, status: req.query.status }) });
        }
        if (req.method === "POST") {
          // POSレジ／店員用オーダーからの注文（会計済み即売上はPOSの paid: true のみ。
          // 店員用は席を選んで注文を入れるだけで、会計はPOSで席ごとにまとめて行う）
          const source = body.source === "staff" ? "staff" : body.source === "mobile" ? "mobile" : "pos";
          // テスト注文: 明示指定、またはサイト未公開・お店機能OFFの間の注文は自動でテスト扱い
          // （設計を保存すれば公開前でも試せて、売上には混ざらない）。
          const test = body.test === true || site.status !== "published" || !settings.enabled;
          const result = await store.createOrder(db(), siteId, settings, body, source, site.name || "", { test });
          return send(result.status, result.body);
        }
      }
      if (rest[0] === "orders" && rest.length === 2 && rest[1] === "pay-seat" && req.method === "POST") {
        // 席単位の会計（その席の未会計注文をまとめて paid に）
        const result = await store.paySeatOrders(db(), siteId, body, site.name || "");
        return send(result.status, result.body);
      }
      if (rest[0] === "orders" && rest.length === 2 && req.method === "PATCH") {
        const result = await store.updateOrder(db(), siteId, rest[1], body);
        return send(result.status, result.body);
      }
      // 店員呼び出し: 店側画面（厨房・配膳・レジ・店員）がポーリングで拾い、
      // 対応済みはどの画面からでも消せる（他画面からも消える）。
      if (rest[0] === "staff-calls" && rest.length === 1) {
        if (req.method === "GET") return send(200, { staffCalls: await store.listStaffCalls(db(), siteId) });
        if (req.method === "POST") {
          // テスト注文画面からの呼び出し。未公開・OFFの間も自動でテスト扱い（注文と同じ）
          const test = body.test === true || site.status !== "published" || !settings.enabled;
          const result = await store.createStaffCall(db(), siteId, settings, body, { test });
          return send(result.status, result.body);
        }
      }
      if (rest[0] === "staff-calls" && rest.length === 2 && req.method === "PATCH") {
        const result = await store.updateStaffCall(db(), siteId, rest[1], body);
        return send(result.status, result.body);
      }
      if (rest[0] === "reservations" && rest.length === 1 && req.method === "GET") {
        const from = typeof req.query.from === "string" && shop.isValidDateStr(req.query.from) ? req.query.from : null;
        const to = typeof req.query.to === "string" && shop.isValidDateStr(req.query.to) ? req.query.to : null;
        const dates = typeof req.query.dates === "string"
          ? shop.normalizeSelectedDates(req.query.dates.split(",")) : [];
        // all=1 は顧客台帳用に全期間（新しい順・直近1000件）
        const all = req.query.all === "1";
        const date = all || dates.length || from || to ? null : (typeof req.query.date === "string" ? req.query.date : shop.todayJst());
        const reservations = await store.listReservations(db(), siteId, { date, from, to, dates, all });
        // 予約枠（何時〜何時）ごとの残席（予約管理画面の席数確認用）
        const slots = settings.reservationWindows.map(w => {
          const inWindow = reservations.filter(x => shop.reservationInWindow(x, w));
          const bookedStaffIds = [...new Set(inWindow
            .filter(x => x.status === "booked" || x.status === "arrived")
            .map(x => x.staffId).filter(Boolean))];
          return {
            from: w.from, to: w.to, time: w.from, label: shop.reservationWindowLabel(w),
            seats: w.seats, seatsPerSlot: w.seats,
            remaining: shop.seatsRemaining(inWindow, w.seats),
            bookedStaffIds,
            freeStaff: shop.resolveStaffMembers(settings).filter(m => !bookedStaffIds.includes(m.id)),
          };
        });
        return send(200, { date, from, to, dates, reservations, slots, staffMembers: shop.resolveStaffMembers(settings) });
      }
      if (rest[0] === "reservations" && rest.length === 2 && req.method === "PATCH") {
        const result = await store.updateReservation(db(), siteId, rest[1], body);
        return send(result.status, result.body);
      }
      // ---- 予約のSMS認証: 状態・残高・デポジット入金 ----
      if (rest[0] === "sms-auth" && rest.length === 1 && req.method === "GET") {
        return send(200, {
          smsAuth: smsAuth.smsAuthState(settings, smsProviderConfigured()),
          depositAmounts: smsAuth.SMS_DEPOSIT_AMOUNTS,
          ledger: await store.listSmsLedger(db(), siteId),
        });
      }
      if (rest[0] === "sms-auth" && rest.length === 2 && rest[1] === "deposit-checkout" && req.method === "POST") {
        // 送信事業者が未設定の間は買えない（「買ったのに送れない」を防ぐ。準備中扱い）
        if (!smsProviderConfigured()) {
          return send(503, { error: "sms_provider_not_configured", message: "SMS認証は準備中です。送信の設定が終わるまで、デポジットは入れられません。" });
        }
        const v = smsAuth.validateSmsDepositAmount(body.amount);
        if (!v.ok) return send(422, { error: "validation", messages: v.errors });
        const stripe = stripeClient();
        if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済の準備がまだできていません。" });
        try {
          const base = plans.publicBaseUrl();
          const session = await stripe.checkout.sessions.create({
            mode: "payment",
            line_items: [{
              price_data: {
                currency: "jpy", unit_amount: v.value,
                product_data: { name: `SMS認証デポジット（${site.name || "お店"}）`, description: `一通${smsAuth.SMS_AUTH_PRICE_YEN}円・${v.value / smsAuth.SMS_AUTH_PRICE_YEN}通分` },
              },
              quantity: 1,
            }],
            success_url: `${base}/?smsDeposit=done&site=${siteId}`,
            cancel_url: `${base}/?smsDeposit=cancel&site=${siteId}`,
            metadata: { kind: "sms_deposit", siteId, amount: String(v.value) },
          });
          return send(200, { url: session.url, sessionId: session.id, amount: v.value });
        } catch (e) {
          console.error("sms deposit checkout failed", e && e.message);
          return send(502, { error: "deposit_checkout_failed", message: "デポジットの決済画面を作れませんでした。", detail: String(e && e.message || e).slice(0, 300) });
        }
      }
      if (rest[0] === "visit-fun" && rest.length === 1 && req.method === "GET") {
        // POSレジ用: その日の来店お楽しみ（当たり・ガチャ待ち・クーポン発行が分かる）
        return send(200, { visitFun: await store.listVisitFun(db(), siteId, { date: req.query.date }) });
      }
      // ---- お問い合わせ受信一覧（POSレジ画面。コンソールには置かない）----
      // 運用はPOSに寄せる。本文・メールアドレスまで返すのは所有者認証済みのここだけ
      // （AI窓口は名前・件名のみ）。
      if (rest[0] === "inquiries" && rest.length === 1 && req.method === "GET") {
        const inquiries = await contactStore.listInquiries(db(), siteId, { limit: req.query.limit });
        return send(200, { inquiries, unreadCount: await contactStore.unreadCount(db(), siteId) });
      }
      if (rest[0] === "inquiries" && rest.length === 2 && req.method === "PATCH") {
        if (body.status !== "read" && body.status !== "unread") {
          return send(422, { error: "validation", messages: ["status は read / unread で送ってください。"] });
        }
        const inquiry = await contactStore.setInquiryStatus(db(), siteId, rest[1], body.status);
        return inquiry ? send(200, inquiry) : send(404, { error: "inquiry_not_found", message: "お問い合わせが見つかりません。" });
      }
      if (rest[0] === "summary" && rest.length === 1 && req.method === "GET") {
        // 分析のベース集計: ?range=today|week|month / ?from=&to= / ?date=（その日だけ）
        return send(200, await store.summary(db(), siteId, req.query));
      }

      // ---- Stripe Connect（V2）連携入口・状態 ----
      // お金はお店自身の Stripe アカウントへ直接入る（運営は預からない）。
      // 審査中などでアカウント作成が失敗しても、エラー状態を保存して画面に返すだけ。
      if (rest[0] === "connect" && rest.length === 2 && rest[1] === "start" && req.method === "POST") {
        const stripe = stripeClient();
        if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済の準備がまだできていません。" });
        try {
          let accountId = settings.connectAccountId;
          if (!accountId) {
            // V2 アカウント作成。type: "express" 等は使わず configuration で表す。
            const account = await stripe.v2.core.accounts.create(
              shop.buildConnectAccountParams({ displayName: site.name || "お店", contactEmail: auth.email })
            );
            accountId = account.id;
            await store.updateSettings(db(), siteId, { connectAccountId: accountId, connectStatus: "pending", connectError: null });
          }
          const base = plans.publicBaseUrl();
          const link = await stripe.v2.core.accountLinks.create(
            shop.buildAccountLinkParams(accountId, base, siteId)
          );
          return send(200, { url: link.url, connectAccountId: accountId, connectStatus: "pending" });
        } catch (e) {
          console.error("connect start failed", e && e.message);
          await store.updateSettings(db(), siteId, { connectStatus: "error", connectError: String(e && e.message || e).slice(0, 300) });
          return send(502, { error: "connect_start_failed", message: "Stripe連携を開始できませんでした。審査の状況を確認して、時間をおいてもう一度お試しください。", detail: String(e && e.message || e).slice(0, 300) });
        }
      }
      if (rest[0] === "connect" && rest.length === 2 && rest[1] === "status" && req.method === "GET") {
        if (!settings.connectAccountId) {
          return send(200, { connectStatus: settings.connectStatus, tapToPayEnabled: false, connectError: settings.connectError });
        }
        const stripe = stripeClient();
        if (!stripe) return send(200, { connectStatus: settings.connectStatus, tapToPayEnabled: settings.tapToPayEnabled, connectError: settings.connectError });
        try {
          // V2: merchant 構成と requirements を含めて状態を読む。
          let account;
          try {
            account = await stripe.v2.core.accounts.retrieve(settings.connectAccountId, {
              include: ["configuration.merchant", "requirements"],
            });
          } catch (_) {
            // 旧形式で作られたアカウントでも壊れないよう V1 で読み直す。
            account = await stripe.accounts.retrieve(settings.connectAccountId);
          }
          const state = shop.connectStateFromAccount(account);
          const updated = await store.updateSettings(db(), siteId, { ...state, connectError: null });
          return send(200, {
            connectStatus: updated.connectStatus,
            tapToPayEnabled: updated.tapToPayEnabled,
            cardPaymentsActive: state.connectStatus === "active",
            onboardingComplete: state.connectStatus !== "restricted",
          });
        } catch (e) {
          console.error("connect status failed", e && e.message);
          return send(200, { connectStatus: settings.connectStatus, tapToPayEnabled: settings.tapToPayEnabled, connectError: String(e && e.message || e).slice(0, 300) });
        }
      }

      // ---- タッチ決済端末（Stripe Terminal）----
      // 推奨端末 Stripe Reader S700 を、お店自身の連携アカウントへ登録する。
      // 登録・一覧・状態・使う端末の選択と、POSでの対面決済実行（下の
      // terminal-pay-seat / terminal-pay-status / terminal-pay-cancel）。
      if (rest[0] === "connect" && rest.length === 2 && rest[1] === "terminal-readers" && req.method === "GET") {
        if (!settings.connectAccountId) {
          return send(200, { connected: false, locationId: settings.terminalLocationId || null, selectedReaderId: settings.terminalReaderId || null, readers: [] });
        }
        const stripe = stripeClient();
        if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済の準備がまだできていません。" });
        try {
          const list = await stripe.terminal.readers.list(
            { limit: 100 },
            { stripeAccount: settings.connectAccountId }
          );
          const readers = (list.data || []).map(r => shop.terminalReaderShape(r, settings.terminalReaderId));
          return send(200, {
            connected: true,
            locationId: settings.terminalLocationId || null,
            selectedReaderId: settings.terminalReaderId || null,
            readers,
          });
        } catch (e) {
          console.error("terminal readers list failed", e && e.message);
          return send(502, { error: "terminal_readers_failed", message: "登録済み端末を読み取れませんでした。Stripe連携の状態を確認してください。", detail: String(e && e.message || e).slice(0, 300) });
        }
      }
      if (rest[0] === "connect" && rest.length === 2 && rest[1] === "terminal-readers" && req.method === "POST") {
        const stripe = stripeClient();
        if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済の準備がまだできていません。" });
        if (!settings.connectAccountId) {
          return send(409, { error: "connect_not_active", message: "先にStripe連携を完了してください。" });
        }
        const v = shop.validateTerminalReaderRegistration(body, { hasLocation: !!settings.terminalLocationId });
        if (!v.ok) return send(422, { error: "validation", messages: v.errors });
        try {
          let locationId = settings.terminalLocationId || null;
          if (!locationId) {
            const location = await stripe.terminal.locations.create(
              shop.buildTerminalLocationParams({ siteName: site.name || "お店", address: v.value.address }),
              { stripeAccount: settings.connectAccountId }
            );
            locationId = location.id;
            await store.updateSettings(db(), siteId, { terminalLocationId: locationId });
          }
          const reader = await stripe.terminal.readers.create(
            shop.buildTerminalReaderParams({
              registrationCode: v.value.registrationCode,
              label: v.value.label,
              locationId,
            }),
            { stripeAccount: settings.connectAccountId }
          );
          const updated = await store.updateSettings(db(), siteId, {
            terminalLocationId: locationId,
            terminalReaderId: reader.id,
          });
          const list = await stripe.terminal.readers.list(
            { limit: 100 },
            { stripeAccount: settings.connectAccountId }
          );
          return send(201, {
            reader: shop.terminalReaderShape(reader, updated.terminalReaderId),
            locationId,
            selectedReaderId: updated.terminalReaderId,
            readers: (list.data || []).map(r => shop.terminalReaderShape(r, updated.terminalReaderId)),
          });
        } catch (e) {
          console.error("terminal reader register failed", e && e.message);
          return send(502, { error: "terminal_reader_register_failed", message: "端末を登録できませんでした。登録コードと店舗住所、Stripe連携の状態を確認してください。", detail: String(e && e.message || e).slice(0, 300) });
        }
      }
      if (rest[0] === "connect" && rest.length === 2 && rest[1] === "terminal-reader-select" && req.method === "POST") {
        const stripe = stripeClient();
        if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済の準備がまだできていません。" });
        if (!settings.connectAccountId) return send(409, { error: "connect_not_active", message: "先にStripe連携を完了してください。" });
        const readerId = typeof body.readerId === "string" ? body.readerId.trim() : "";
        if (!readerId) return send(422, { error: "validation", messages: ["使う端末を選んでください。"] });
        try {
          const reader = await stripe.terminal.readers.retrieve(readerId, { stripeAccount: settings.connectAccountId });
          const updated = await store.updateSettings(db(), siteId, { terminalReaderId: reader.id });
          return send(200, {
            reader: shop.terminalReaderShape(reader, updated.terminalReaderId),
            selectedReaderId: updated.terminalReaderId,
          });
        } catch (e) {
          console.error("terminal reader select failed", e && e.message);
          return send(502, { error: "terminal_reader_select_failed", message: "その端末を選べませんでした。登録済み端末かどうか確認してください。", detail: String(e && e.message || e).slice(0, 300) });
        }
      }
      if (rest[0] === "connect" && rest.length === 3 && rest[1] === "terminal-readers" && req.method === "DELETE") {
        const stripe = stripeClient();
        if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済の準備がまだできていません。" });
        if (!settings.connectAccountId) return send(409, { error: "connect_not_active", message: "先にStripe連携を完了してください。" });
        const readerId = decodeURIComponent(rest[2] || "");
        try {
          await stripe.terminal.readers.del(readerId, { stripeAccount: settings.connectAccountId });
          const patch = settings.terminalReaderId === readerId ? { terminalReaderId: null } : {};
          if (Object.keys(patch).length) await store.updateSettings(db(), siteId, patch);
          return send(200, { ok: true, selectedReaderId: patch.terminalReaderId === null ? null : settings.terminalReaderId || null });
        } catch (e) {
          console.error("terminal reader delete failed", e && e.message);
          return send(502, { error: "terminal_reader_delete_failed", message: "端末の登録を解除できませんでした。", detail: String(e && e.message || e).slice(0, 300) });
        }
      }

      // ---- 席会計のタッチ決済（Stripe Terminal / direct charge）----
      // サーバー駆動: PaymentIntent（card_present・manual capture）を作って
      // 選択中の端末に処理させる。端末がお客さんにタッチを促し、承認されたら
      // POS画面が terminal-pay-status をポーリングして capture＋会計確定する。
      // 画面が閉じられた場合は webhook（amount_capturable_updated）が確定する。
      if (rest[0] === "connect" && rest.length === 2 && rest[1] === "terminal-pay-seat" && req.method === "POST") {
        const stripe = stripeClient();
        if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済の準備がまだできていません。" });
        if (!settings.connectAccountId || !settings.tapToPayEnabled) {
          return send(409, { error: "connect_not_active", message: "Stripe連携が有効になっていません。サイト設定で連携を完了してください。" });
        }
        if (!settings.terminalReaderId) {
          return send(409, { error: "terminal_reader_not_selected", message: "タッチ決済端末が選ばれていません。管理画面「POS」タブの「カード決済（Stripe連携）」欄で端末を登録して、使う端末を選んでください。" });
        }
        const seatId = typeof body.seatId === "string" && body.seatId ? body.seatId : null;
        let orders = (await store.openSeatOrders(db(), siteId, seatId)).filter(o => !o.test);
        // レジ会計（カート分だけ）など、対象注文を指定されたらその分だけ決済する
        if (Array.isArray(body.orderIds) && body.orderIds.length) {
          const ids = new Set(body.orderIds.filter(x => typeof x === "string"));
          orders = orders.filter(o => ids.has(o.id));
        }
        if (!orders.length) return send(409, { error: "no_open_orders", message: "その席に未会計の注文はありません。" });
        const total = orders.reduce((sum, o) => sum + (o.total || 0), 0);
        if (!(total > 0)) return send(422, { error: "validation", messages: ["合計金額が0円のためタッチ決済できません。"] });
        let paymentIntent = null;
        try {
          const reader = await stripe.terminal.readers.retrieve(settings.terminalReaderId, { stripeAccount: settings.connectAccountId });
          if (reader.status !== "online") {
            return send(409, { error: "terminal_reader_offline", message: "タッチ決済端末が接続されていません。端末の電源とWi-Fiを確認してください。" });
          }
          paymentIntent = await stripe.paymentIntents.create(
            shop.buildTerminalPaymentIntentParams({
              siteName: site.name || "", seatName: orders.find(o => o.seatName)?.seatName || null,
              total, siteId, seatId, orderIds: orders.map(o => o.id),
            }),
            { stripeAccount: settings.connectAccountId } // direct charge: お店のアカウントで決済
          );
          await stripe.terminal.readers.processPaymentIntent(
            settings.terminalReaderId,
            { payment_intent: paymentIntent.id },
            { stripeAccount: settings.connectAccountId }
          );
          return send(200, { paymentIntentId: paymentIntent.id, total, readerId: settings.terminalReaderId, state: "processing" });
        } catch (e) {
          console.error("terminal pay seat failed", e && e.message);
          if (paymentIntent) {
            await stripe.paymentIntents.cancel(paymentIntent.id, {}, { stripeAccount: settings.connectAccountId }).catch(() => {});
          }
          return send(502, { error: "terminal_pay_failed", message: "タッチ決済を開始できませんでした。端末の状態を確認してください。", detail: String(e && e.message || e).slice(0, 300) });
        }
      }
      // タッチ決済の進行確認。承認済み（requires_capture）なら capture して
      // 会計済みに反映し、レシート情報を返す。失敗・取消もここで分かる。
      if (rest[0] === "connect" && rest.length === 2 && rest[1] === "terminal-pay-status" && req.method === "POST") {
        const stripe = stripeClient();
        if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済の準備がまだできていません。" });
        if (!settings.connectAccountId) return send(409, { error: "connect_not_active", message: "Stripe連携がありません。" });
        const paymentIntentId = typeof body.paymentIntentId === "string" ? body.paymentIntentId : "";
        if (!paymentIntentId) return send(422, { error: "validation", messages: ["paymentIntentId が必要です。"] });
        try {
          let pi = await stripe.paymentIntents.retrieve(paymentIntentId, { stripeAccount: settings.connectAccountId });
          const meta = pi.metadata || {};
          if (meta.kind !== "terminal_seat" || meta.siteId !== siteId) {
            return send(403, { error: "payment_mismatch", message: "このサイトのタッチ決済ではありません。" });
          }
          const seatId = meta.seatId || null;
          const orderIds = String(meta.orderIds || "").split(",").filter(Boolean);
          let state = shop.terminalPaymentState(pi, null);
          if (state.state === "processing") {
            // 端末側の失敗（拒否等）は reader.action で分かる
            const reader = settings.terminalReaderId
              ? await stripe.terminal.readers.retrieve(settings.terminalReaderId, { stripeAccount: settings.connectAccountId }).catch(() => null)
              : null;
            state = shop.terminalPaymentState(pi, reader);
          }
          if (state.state === "authorized") {
            // 承認額と未会計注文の合計が合わない時は capture せず承認を取り消す
            const open = (await store.openSeatOrders(db(), siteId, seatId))
              .filter(o => !o.test && orderIds.includes(o.id));
            const openTotal = open.reduce((sum, o) => sum + (o.total || 0), 0);
            if (openTotal !== pi.amount) {
              await stripe.paymentIntents.cancel(paymentIntentId, {}, { stripeAccount: settings.connectAccountId }).catch(() => {});
              return send(200, { state: "failed", message: "注文の合計が変わったため、タッチ決済を取り消しました。もう一度会計してください。" });
            }
            pi = await stripe.paymentIntents.capture(paymentIntentId, {}, { stripeAccount: settings.connectAccountId });
            state = shop.terminalPaymentState(pi, null);
          }
          if (state.state === "paid") {
            const result = await store.paySeatOrders(db(), siteId, {
              seatId, orderIds, paymentMethod: "card",
              receipt: body.receipt, receiptName: body.receiptName, receiptNote: body.receiptNote,
            }, site.name || "");
            if (result.status === 409 && result.body.error === "no_open_orders") {
              return send(200, { state: "paid", alreadyPaid: true });
            }
            if (result.status !== 200) return send(result.status, result.body);
            return send(200, { state: "paid", ...result.body });
          }
          if (state.state === "failed") {
            // 失敗した PaymentIntent は片付けて、再試行は新しい決済で始める
            await stripe.paymentIntents.cancel(paymentIntentId, {}, { stripeAccount: settings.connectAccountId }).catch(() => {});
          }
          return send(200, { state: state.state, message: state.message });
        } catch (e) {
          console.error("terminal pay status failed", e && e.message);
          return send(502, { error: "terminal_pay_status_failed", message: "タッチ決済の確認に失敗しました。", detail: String(e && e.message || e).slice(0, 300) });
        }
      }
      // タッチ決済の取消（端末の待ち受けを止めて PaymentIntent を取り消す）。
      if (rest[0] === "connect" && rest.length === 2 && rest[1] === "terminal-pay-cancel" && req.method === "POST") {
        const stripe = stripeClient();
        if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済の準備がまだできていません。" });
        if (!settings.connectAccountId) return send(409, { error: "connect_not_active", message: "Stripe連携がありません。" });
        const paymentIntentId = typeof body.paymentIntentId === "string" ? body.paymentIntentId : "";
        if (!paymentIntentId) return send(422, { error: "validation", messages: ["paymentIntentId が必要です。"] });
        try {
          const pi = await stripe.paymentIntents.retrieve(paymentIntentId, { stripeAccount: settings.connectAccountId });
          const meta = pi.metadata || {};
          if (meta.kind !== "terminal_seat" || meta.siteId !== siteId) {
            return send(403, { error: "payment_mismatch", message: "このサイトのタッチ決済ではありません。" });
          }
          if (pi.status === "succeeded") {
            return send(409, { error: "already_paid", message: "決済が完了しているため取り消せません。" });
          }
          if (settings.terminalReaderId) {
            await stripe.terminal.readers.cancelAction(settings.terminalReaderId, { stripeAccount: settings.connectAccountId }).catch(() => {});
          }
          if (pi.status !== "canceled") {
            await stripe.paymentIntents.cancel(paymentIntentId, {}, { stripeAccount: settings.connectAccountId });
          }
          return send(200, { state: "cancelled", message: "タッチ決済を取り消しました。" });
        } catch (e) {
          console.error("terminal pay cancel failed", e && e.message);
          return send(502, { error: "terminal_pay_cancel_failed", message: "タッチ決済を取り消せませんでした。端末の画面を確認してください。", detail: String(e && e.message || e).slice(0, 300) });
        }
      }

      // ---- Square対面決済（Point of Sale API / リンクだけ）----
      // Stripe決済とは別枠。POSから Square POS アプリへ金額付きリンクで飛び、
      // お店自身の Square アカウント・Square Reader で決済する。結果は固定の
      // コールバックURL（/square-callback.html）へ戻り、POS画面が square/confirm で確定する。
      // 運営の Square アプリ（SQUARE_POS_CLIENT_ID）が未設定の間は準備中。
      if (rest[0] === "square" && rest.length === 2 && rest[1] === "pay-seat" && req.method === "POST") {
        if (!square.squareConfigured()) {
          return send(503, { error: "square_not_configured", message: "Square決済は準備中です。" });
        }
        if (!settings.squareEnabled) {
          return send(409, { error: "square_not_enabled", message: "Square決済がオンになっていません。管理画面「POS」タブの「Square決済」欄でオンにしてください。" });
        }
        const seatId = typeof body.seatId === "string" && body.seatId ? body.seatId : null;
        // テスト注文（下書き・試作サイトの注文）も対象にする。店の人がPOSで
        // 明示的に押した決済で、実機確認も下書きのままできる。売上集計からの
        // 除外は注文の test フラグ側で効いたまま。
        let orders = await store.openSeatOrders(db(), siteId, seatId);
        if (Array.isArray(body.orderIds) && body.orderIds.length) {
          const ids = new Set(body.orderIds.filter(x => typeof x === "string"));
          orders = orders.filter(o => ids.has(o.id));
        }
        if (!orders.length) return send(409, { error: "no_open_orders", message: "その席に未会計の注文はありません。" });
        const total = orders.reduce((sum, o) => sum + (o.total || 0), 0);
        if (!(total > 0)) return send(422, { error: "validation", messages: ["合計金額が0円のためSquare決済できません。"] });
        const payment = await store.createSquarePayment(db(), siteId, {
          seatId, orderIds: orders.map(o => o.id), total,
        });
        const seatName = orders.find(o => o.seatName)?.seatName || null;
        const links = square.buildSquarePosLinks({
          clientId: square.squareClientId(),
          callbackUrl: square.squareCallbackUrl(plans.publicBaseUrl()),
          total,
          state: square.squareState(siteId, payment.id),
          note: [site.name || "", seatName].filter(Boolean).join(" "),
        });
        return send(200, { paymentId: payment.id, total, ...links });
      }
      // Squareから戻ってきた結果の確定。支払い記録は一度だけ使える。
      // 金額が開始時と変わっていたら会計済みにしない（Square側の返金・再会計を案内）。
      if (rest[0] === "square" && rest.length === 2 && rest[1] === "confirm" && req.method === "POST") {
        const parsed = square.parseSquareState(body.state);
        if (!parsed || parsed.siteId !== siteId) {
          return send(403, { error: "payment_mismatch", message: "このサイトのSquare決済ではありません。" });
        }
        const payment = await store.getSquarePayment(db(), siteId, parsed.paymentId);
        if (!payment) return send(404, { error: "payment_not_found", message: "Square決済の記録が見つかりません。" });
        if (payment.status === "paid") return send(200, { state: "paid", alreadyPaid: true });
        if (body.ok !== true) {
          await store.finishSquarePayment(db(), siteId, parsed.paymentId, "failed", {
            errorCode: typeof body.errorCode === "string" ? body.errorCode.slice(0, 100) : null,
          });
          return send(200, { state: "failed", message: square.squareErrorMessage(body.errorCode) });
        }
        if (!body.transactionId && !body.clientTransactionId) {
          return send(422, { error: "validation", messages: ["Square決済の取引IDがありません。"] });
        }
        const claim = await store.claimSquarePayment(db(), siteId, parsed.paymentId, {
          transactionId: body.transactionId || null,
          clientTransactionId: body.clientTransactionId || null,
        });
        if (claim === "done") return send(200, { state: "paid", alreadyPaid: true });
        if (!claim) return send(404, { error: "payment_not_found", message: "Square決済の記録が見つかりません。" });
        const open = (await store.openSeatOrders(db(), siteId, payment.seatId || null))
          .filter(o => (payment.orderIds || []).includes(o.id));
        const openTotal = open.reduce((sum, o) => sum + (o.total || 0), 0);
        if (openTotal !== payment.total) {
          await store.finishSquarePayment(db(), siteId, parsed.paymentId, "amount_mismatch", { openTotal });
          return send(200, { state: "failed", message: "注文の合計が変わったため、会計済みにしていません。Square側の決済を確認して、必要ならSquareで返金してください。" });
        }
        const result = await store.paySeatOrders(db(), siteId, {
          seatId: payment.seatId || null, orderIds: payment.orderIds,
          paymentMethod: "square",
          receipt: body.receipt, receiptName: body.receiptName, receiptNote: body.receiptNote,
        }, site.name || "");
        if (result.status === 409 && result.body.error === "no_open_orders") {
          await store.finishSquarePayment(db(), siteId, parsed.paymentId, "paid", {});
          return send(200, { state: "paid", alreadyPaid: true });
        }
        if (result.status !== 200) {
          await store.finishSquarePayment(db(), siteId, parsed.paymentId, "failed", {});
          return send(result.status, result.body);
        }
        await store.finishSquarePayment(db(), siteId, parsed.paymentId, "paid", {});
        return send(200, { state: "paid", ...result.body });
      }

      // ---- 席会計のカード決済（Stripe Checkout / direct charge）----
      // 連携が有効な場合のみ。application_fee は付けない（運営は手数料を取らない）。
      if (rest[0] === "connect" && rest.length === 2 && rest[1] === "checkout-seat" && req.method === "POST") {
        const stripe = stripeClient();
        if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済の準備がまだできていません。" });
        if (!settings.connectAccountId || !settings.tapToPayEnabled) {
          return send(409, { error: "connect_not_active", message: "Stripe連携が有効になっていません。サイト設定で連携を完了してください。" });
        }
        const seatId = typeof body.seatId === "string" && body.seatId ? body.seatId : null;
        const orders = (await store.openSeatOrders(db(), siteId, seatId)).filter(o => !o.test);
        if (!orders.length) return send(409, { error: "no_open_orders", message: "その席に未会計の注文はありません。" });
        const total = orders.reduce((sum, o) => sum + (o.total || 0), 0);
        if (!(total > 0)) return send(422, { error: "validation", messages: ["合計金額が0円のためカード決済できません。"] });
        try {
          const session = await stripe.checkout.sessions.create(
            shop.buildSeatCheckoutParams({
              siteName: site.name || "", seatName: orders.find(o => o.seatName)?.seatName || null,
              total, base: plans.publicBaseUrl(), siteId, seatId, orderIds: orders.map(o => o.id),
            }),
            { stripeAccount: settings.connectAccountId } // direct charge: お店のアカウントで決済
          );
          return send(200, { url: session.url, sessionId: session.id, total });
        } catch (e) {
          console.error("connect checkout failed", e && e.message);
          return send(502, { error: "checkout_failed", message: "カード決済画面を作れませんでした。", detail: String(e && e.message || e).slice(0, 300) });
        }
      }
      // Checkout 成功URLから戻った時の確定。session を確認してから会計済みに反映する。
      if (rest[0] === "connect" && rest.length === 2 && rest[1] === "checkout-confirm" && req.method === "POST") {
        const stripe = stripeClient();
        if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済の準備がまだできていません。" });
        if (!settings.connectAccountId) return send(409, { error: "connect_not_active", message: "Stripe連携がありません。" });
        const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
        if (!sessionId) return send(422, { error: "validation", messages: ["sessionId が必要です。"] });
        try {
          const session = await stripe.checkout.sessions.retrieve(sessionId, { stripeAccount: settings.connectAccountId });
          if (session.payment_status !== "paid") {
            return send(409, { error: "not_paid", message: "決済が完了していません。" });
          }
          const meta = session.metadata || {};
          if (meta.siteId !== siteId) return send(403, { error: "session_mismatch", message: "このサイトの決済ではありません。" });
          const result = await store.paySeatOrders(db(), siteId, {
            seatId: meta.seatId || null,
            orderIds: String(meta.orderIds || "").split(",").filter(Boolean),
            paymentMethod: "card",
            receipt: body.receipt, receiptName: body.receiptName, receiptNote: body.receiptNote,
          }, site.name || "");
          // 既に会計済み（戻り画面の再読み込み等）なら成功として扱う
          if (result.status === 409 && result.body.error === "no_open_orders") {
            return send(200, { ok: true, alreadyPaid: true });
          }
          return send(result.status, result.body);
        } catch (e) {
          console.error("connect checkout confirm failed", e && e.message);
          return send(502, { error: "checkout_confirm_failed", message: "決済の確認に失敗しました。", detail: String(e && e.message || e).slice(0, 300) });
        }
      }

      // ---- サブスク（サブスク-taro）土台 ----
      // 連携アカウント向け月額課金の Checkout と、オン/オフ状態APIの骨格。
      // 価格IDは秘密ではないのでコード既定値を持てる形にする（下の定数）。
      // 環境変数 SHOP_SUBSCRIPTION_PRICE_ID があればそちらで上書き。
      if (rest[0] === "connect" && rest.length === 2 && rest[1] === "subscription-checkout" && req.method === "POST") {
        const stripe = stripeClient();
        if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済の準備がまだできていません。" });
        const priceId = process.env.SHOP_SUBSCRIPTION_PRICE_ID || DEFAULT_SHOP_SUBSCRIPTION_PRICE_ID || null;
        if (!priceId) return send(503, { error: "subscription_price_not_configured", message: "サブスクの価格がまだ設定されていません（SHOP_SUBSCRIPTION_PRICE_ID）。" });
        if (!settings.connectAccountId) return send(409, { error: "connect_not_active", message: "先にStripe連携を完了してください。" });
        try {
          const base = plans.publicBaseUrl();
          const session = await stripe.checkout.sessions.create({
            customer_account: settings.connectAccountId, // V2: 顧客と連携アカウントは同じID
            mode: "subscription",
            line_items: [{ price: priceId, quantity: 1 }],
            success_url: `${base}/?subscription=return&site=${siteId}`,
            cancel_url: `${base}/?subscription=cancel&site=${siteId}`,
          });
          return send(200, { url: session.url, sessionId: session.id });
        } catch (e) {
          console.error("subscription checkout failed", e && e.message);
          return send(502, { error: "subscription_checkout_failed", message: "サブスク申込画面を作れませんでした。", detail: String(e && e.message || e).slice(0, 300) });
        }
      }
      if (rest[0] === "connect" && rest.length === 2 && rest[1] === "subscription-status" && req.method === "GET") {
        // 決済完了でオン、不履行でオフ、の判定APIの骨格。
        if (!settings.connectAccountId) return send(200, { active: false, status: "not_connected" });
        const stripe = stripeClient();
        if (!stripe) return send(200, { active: false, status: "stripe_not_configured" });
        try {
          const subs = await stripe.subscriptions.list({ customer_account: settings.connectAccountId, limit: 10 });
          const sub = (subs.data || []).find(x => ["active", "trialing", "past_due"].includes(x.status));
          return send(200, {
            active: !!sub && sub.status !== "past_due",
            status: sub ? sub.status : "none",
            subscriptionId: sub ? sub.id : null,
            currentPeriodEnd: sub && sub.current_period_end ? new Date(sub.current_period_end * 1000).toISOString() : null,
          });
        } catch (e) {
          console.error("subscription status failed", e && e.message);
          return send(200, { active: false, status: "error", detail: String(e && e.message || e).slice(0, 300) });
        }
      }

      // ---- サイト毎オプション（店側）----
      // GET  stamp            契約・使える機能・概況・QRコード・送信履歴・クーポン一覧
      // POST stamp/rotate-code 店頭QRコードを作り直す（古い印刷QRは使えなくなる）
      // POST stamp/push       プッシュ通知を送る { title, body, url? }（通知契約時）
      // POST stamp/redeem     クーポン消し込み { code }（クーポン契約時）
      // POST stamp/award-visit お客さん画面のQRを読んで来店スタンプを押す { customerId }
      // POST stamp/coupon-issue 通常／休眠復活クーポンの発行 { kind, ruleId?, text?, days?, notify? }
      // POST stamp/option-checkout オプション申込 { option: "stamp"|"push"|"coupon"|"chat"|"full" }
      if (rest[0] === "stamp" && rest.length <= 2) {
        const features = await featuresFor(site, settings);
        const contracted = stampLib.resolveOptions(settings);
        if (rest.length === 1 && req.method === "GET") {
          const [codes, summary, messages, coupons, couponSchedules, chat] = await Promise.all([
            stampStore.stampCodes(db(), siteId),
            stampStore.ownerSummary(db(), siteId),
            stampStore.listPushMessages(db(), siteId),
            stampStore.listCoupons(db(), siteId),
            stampStore.listCouponSchedules(db(), siteId).catch(() => []),
            stampStore.listChatThreads(db(), siteId, 1).catch(() => ({ unreadCount: 0 })),
          ]);
          const base = plans.publicBaseUrl();
          return send(200, {
            features,
            options: Object.values(stampLib.STAMP_OPTIONS).map(o => ({
              id: o.id, name: o.name, priceLabel: o.priceLabel,
              priceYenExTax: o.priceYenExTax, priceYenInTax: o.priceYenInTax,
              optionFeatures: o.features, comingSoon: o.comingSoon === true,
              status: contracted[o.id] ? contracted[o.id].status : null,
              active: !!(contracted[o.id] && contracted[o.id].status === "active"),
              canCancel: !!(contracted[o.id] && contracted[o.id].status === "active"
                && contracted[o.id].subscriptionId),
              checkoutConfigured: !!(plans.stripeSecretKey() && stampLib.stampOptionPriceId(o.id)),
            })),
            settings: stampLib.resolveStampSettings(settings),
            codes: {
              ...codes,
              printUrl: `${base}/stamp.html?site=${siteId}&code=${codes.printCode}`,
              dailyUrl: `${base}/stamp.html?site=${siteId}&code=${codes.dailyCode}`,
            },
            siteName: site.name || "",
            siteStatus: site.status || "",
            posterUrls: {
              customer: `${base}/stamp.html?site=${siteId}`,
              stamp: `${base}/stamp.html?site=${siteId}&code=${codes.printCode}`,
              site: `${base}/s/${siteId}/`,
            },
            summary, messages, coupons, couponSchedules,
            transferCredit: await tcStore.readState(db(), siteId, settings, null).catch(() => null),
            chatUnreadCount: chat.unreadCount || 0,
            pushConfigured: stampLib.vapidConfig().configured,
          });
        }
        if (rest.length === 2 && rest[1] === "rotate-code" && req.method === "POST") {
          await stampStore.rotateSecret(db(), siteId);
          const codes = await stampStore.stampCodes(db(), siteId);
          const base = plans.publicBaseUrl();
          return send(200, { ok: true, codes: { ...codes,
            printUrl: `${base}/stamp.html?site=${siteId}&code=${codes.printCode}`,
            dailyUrl: `${base}/stamp.html?site=${siteId}&code=${codes.dailyCode}` } });
        }
        if (rest.length === 2 && rest[1] === "push" && req.method === "POST") {
          if (!features.push) return send(403, { error: "push_option_required", message: "プッシュ通知は別料金オプション（月額1,800円・税別）です。先にオプションをお申し込みください。" });
          if (!stampLib.vapidConfig().configured) {
            return send(503, { error: "push_not_configured", message: "プッシュ通知の鍵（VAPID）がまだ設定されていません。運営側の設定後に使えます。" });
          }
          const v = stampLib.validatePushMessage(body);
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          const subs = await stampStore.listSubscriptions(db(), siteId).catch(() => []);
          const gate = await creditGate(siteId, settings, "pushSend", subs.length, "send");
          if (gate) return send(409, { error: "credit_exhausted", message: "転送クレジットが上限（200%）に達しています。追加購入してください。" });
          const result = await stampStore.sendPushToAll(db(), siteId, v.value, "owner");
          return send(200, { ok: true, message: result });
        }
        if (rest.length === 2 && rest[1] === "redeem" && req.method === "POST") {
          if (!features.coupon) {
            return send(403, { error: "coupon_option_required", message: "クーポンの消し込みはクーポン11（月額3,000円・税別）かセット（月額5,000円・税別）の機能です。" });
          }
          const result = await stampStore.redeemCoupon(db(), siteId, body.code);
          return send(result.status, result.body);
        }
        if (rest.length === 2 && rest[1] === "award-visit" && req.method === "POST") {
          const result = await stampStore.awardVisitByShop(db(), siteId, settings, features, body);
          return send(result.status, result.body);
        }
        if (rest.length === 2 && rest[1] === "coupon-issue" && req.method === "POST") {
          const result = await stampStore.issueCouponsByRequest(db(), siteId, settings, features, body);
          return send(result.status, result.body);
        }
        if (rest.length === 2 && rest[1] === "coupon-schedule" && req.method === "POST") {
          const result = await stampStore.createCouponSchedule(db(), siteId, settings, features, body);
          return send(result.status, result.body);
        }
        if (rest.length === 2 && rest[1] === "coupon-schedule-cancel" && req.method === "POST") {
          const result = await stampStore.cancelCouponSchedule(db(), siteId, body.id);
          return send(result.status, result.body);
        }
        if (rest.length === 2 && rest[1] === "option-cancel" && req.method === "POST") {
          const option = stampLib.stampOption(body.option || body.tier);
          if (!option) return send(422, { error: "validation", messages: ["option を送ってください。"] });
          const entry = contracted[option.id];
          if (!entry || entry.status !== "active" || !entry.subscriptionId) {
            return send(409, { error: "option_not_active", message: `${option.name}は契約中ではありません。` });
          }
          const stripe = stripeClient();
          if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済設定がまだできていません。" });
          try {
            // 次回お支払い日で止まる（それまでは使える）。webhookで cancelled に同期される
            const sub = await stripe.subscriptions.update(entry.subscriptionId,
              { cancel_at_period_end: true });
            return send(200, { ok: true, option: option.id, cancelAtPeriodEnd: true,
              currentPeriodEnd: sub.current_period_end
                ? new Date(sub.current_period_end * 1000).toISOString() : null });
          } catch (e) {
            console.error("stamp option cancel failed", e && e.message);
            return send(502, { error: "stamp_option_cancel_failed", message: "解約手続きができませんでした。", detail: String(e && e.message || e).slice(0, 300) });
          }
        }
        if (rest.length === 2 && rest[1] === "option-checkout" && req.method === "POST") {
          const option = stampLib.stampOption(body.option || body.tier);
          if (!option) return send(422, { error: "validation", messages: ["option は stamp（月額700円・税別）/ push（月額1,800円・税別）/ coupon（クーポン11・月額3,000円・税別）/ chat（月額1,500円・税別・料金見直し中）/ menu（メニューページ・価格未定・準備中）/ transfer30（転送量追加30GB・月額1,800円・税別）/ transfer100（転送量追加100GB・月額4,500円・税別）/ full（セット: スタンプ＋クーポン＋プッシュ通知＋チャット・月額5,000円・税別）で送ってください。"] });
          if (option.comingSoon) {
            return send(409, { error: "option_coming_soon",
              message: `${option.name}は準備中です。開始後に申し込めるようになります。` });
          }
          if (contracted[option.id] && contracted[option.id].status === "active") {
            return send(409, { error: "option_already_active", message: `${option.name}は既に契約中です。` });
          }
          if (option.id !== "full" && option.id !== "menu" && !option.features.includes("transfer") && contracted.full && contracted.full.status === "active") {
            return send(409, { error: "option_already_active", message: "セット契約中なので、バラのオプションは不要です。" });
          }
          if (option.id === "full") {
            const singles = ["stamp", "coupon", "push", "chat"].filter(id => contracted[id] && contracted[id].status === "active");
            if (singles.length) {
              return send(409, { error: "option_already_active",
                message: "スタンプ・クーポン・プッシュ通知・チャットのバラ契約があるため、セットを重ねると二重払いになります。先にバラ契約を解約してからセットをお申し込みください（セットは月額5,000円・税別、バラ合計7,000円より2,000円安くなります）。" });
            }
          }
          const stripe = stripeClient();
          const priceId = stampLib.stampOptionPriceId(option.id);
          if (!stripe || !priceId) {
            return send(503, { error: "stamp_option_not_configured",
              message: `オプションの価格がまだ設定されていません（${option.priceEnv}）。運営側でStripeの価格を作成して設定後に申し込めます。` });
          }
          try {
            const base = plans.publicBaseUrl();
            const userSnap = await db().doc(`users/${uid}`).get();
            const user = userSnap.exists ? userSnap.data() : {};
            const session = await stripe.checkout.sessions.create({
              mode: "subscription",
              ...(user.stripeCustomerId ? { customer: user.stripeCustomerId } : { customer_email: auth.email || undefined }),
              line_items: [{ price: priceId, quantity: 1 }],
              metadata: { kind: "stamp_option", siteId, option: option.id, tier: option.id, uid },
              subscription_data: { metadata: { kind: "stamp_option", siteId, option: option.id, tier: option.id, uid } },
              success_url: `${base}/?stampOption=done&site=${siteId}`,
              cancel_url: `${base}/?stampOption=cancel&site=${siteId}`,
            });
            return send(200, { url: session.url, sessionId: session.id, option: option.id });
          } catch (e) {
            console.error("stamp option checkout failed", e && e.message);
            return send(502, { error: "stamp_option_checkout_failed", message: "オプション申込画面を作れませんでした。", detail: String(e && e.message || e).slice(0, 300) });
          }
        }
        // 転送クレジット追加購入 { mode: "once" | "monthly" } 100万クレジット=2,500円（税別）単位。
        // 継続は加入月だけ日割り請求＋満額クレジット、翌月1日から月額。
        if (rest.length === 2 && rest[1] === "credit-checkout" && req.method === "POST") {
          const mode = body.mode === "monthly" ? "monthly" : "once";
          const stripe = stripeClient();
          if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済設定がまだできていません。" });
          try {
            const base = plans.publicBaseUrl();
            const userSnap = await db().doc(`users/${uid}`).get();
            const user = userSnap.exists ? userSnap.data() : {};
            const customerPart = user.stripeCustomerId ? { customer: user.stripeCustomerId } : { customer_email: auth.email || undefined };
            let session;
            if (mode === "once") {
              session = await stripe.checkout.sessions.create({
                mode: "payment", ...customerPart,
                line_items: [{ price: tcLib.CREDIT_PACK.oneTimePriceId, quantity: 1 }],
                metadata: { kind: "credit_pack", siteId, uid },
                success_url: `${base}/?credit=done&site=${siteId}`,
                cancel_url: `${base}/?credit=cancel&site=${siteId}`,
              });
            } else {
              const pro = tcLib.proratedFirstMonthYenInTax();
              session = await stripe.checkout.sessions.create({
                mode: "subscription", ...customerPart,
                line_items: [
                  { price: tcLib.CREDIT_PACK.monthlyPriceId, quantity: 1 },
                  { price_data: { currency: "jpy", product_data: { name: "転送クレジット追加（加入月・日割り）" }, unit_amount: pro.yenInTax }, quantity: 1 },
                ],
                subscription_data: {
                  trial_end: Math.floor(Date.parse(pro.nextMonthStartIso) / 1000),
                  metadata: { kind: "credit_monthly", siteId, uid },
                },
                metadata: { kind: "credit_monthly", siteId, uid },
                success_url: `${base}/?credit=done&site=${siteId}`,
                cancel_url: `${base}/?credit=cancel&site=${siteId}`,
              });
            }
            return send(200, { url: session.url, sessionId: session.id, mode });
          } catch (e) {
            console.error("credit checkout failed", e && e.message);
            return send(502, { error: "credit_checkout_failed", message: "追加購入画面を作れませんでした。", detail: String(e && e.message || e).slice(0, 300) });
          }
        }
        return send(404, { error: "not_found" });
      }

      // ---- チャット（店側。POSレジ／コンソール）----
      // GET  chat/threads                     スレッド一覧＋未読数（未契約でも形は返す）
      // GET  chat/threads/{customerId}        履歴（店側の既読になる）
      // POST chat/threads/{customerId}/reply  返信 { text }（通知契約時はプッシュでも知らせる）
      // POST chat/threads/{customerId}/draft/send  AIの下書きを送る { text? }（直して送れる）
      // DELETE chat/threads/{customerId}/draft     AIの下書きを捨てる
      if (rest[0] === "chat" && rest.length >= 2 && rest[1] === "threads") {
        const features = await featuresFor(site, settings);
        const entitled = features.chat;
        if (rest.length === 2 && req.method === "GET") {
          if (!entitled) return send(200, { entitled: false, chatEnabled: settings.chatEnabled === true, threads: [], unreadCount: 0 });
          const { threads, unreadCount } = await stampStore.listChatThreads(db(), siteId);
          return send(200, { entitled: true, chatEnabled: settings.chatEnabled === true, threads, unreadCount });
        }
        if (rest.length === 3 && req.method === "GET") {
          if (!entitled) return send(403, { error: "chat_option_required", message: "チャットは別料金オプション（月額1,500円・税別・料金は見直し中）です。" });
          if (!stampLib.isCustomerId(rest[2])) return send(404, { error: "thread_not_found", message: "スレッドが見つかりません。" });
          const messages = await stampStore.listChatMessages(db(), siteId, rest[2]);
          await stampStore.markChatRead(db(), siteId, rest[2], "shop");
          const thread = await stampStore.getChatThread(db(), siteId, rest[2]);
          return send(200, { customerId: rest[2], messages, aiDraft: thread ? thread.aiDraft : null,
            chatAiMode: stampLib.resolveStampSettings(settings).chatAiMode });
        }
        if (rest.length === 4 && rest[3] === "reply" && req.method === "POST") {
          if (!entitled) return send(403, { error: "chat_option_required", message: "チャットは別料金オプション（月額1,500円・税別・料金は見直し中）です。先にオプションをお申し込みください。" });
          if (!stampLib.isCustomerId(rest[2])) return send(404, { error: "thread_not_found", message: "スレッドが見つかりません。" });
          const v = stampLib.validateChatMessage(body);
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
          const result = await stampStore.sendChatMessage(db(), siteId, rest[2], "shop", v.value.text);
          await stampStore.clearChatDraft(db(), siteId, rest[2]).catch(() => {});
          // 通知オプションも契約していれば、そのお客さんへプッシュでも知らせる
          let pushResult = null;
          if (features.push && stampLib.vapidConfig().configured) {
            pushResult = await stampStore.sendPushToCustomer(db(), siteId, rest[2], {
              title: `${site.name || "お店"}からメッセージ`,
              body: v.value.text.slice(0, 100),
            }).catch(() => null);
          }
          const messages = await stampStore.listChatMessages(db(), siteId, rest[2]);
          return send(200, { ok: true, message: result.message, messages, push: pushResult, aiDraft: null });
        }
        if (rest.length === 5 && rest[3] === "draft" && rest[4] === "send" && req.method === "POST") {
          if (!entitled) return send(403, { error: "chat_option_required", message: "チャットは別料金オプション（月額1,500円・税別・料金は見直し中）です。先にオプションをお申し込みください。" });
          if (!stampLib.isCustomerId(rest[2])) return send(404, { error: "thread_not_found", message: "スレッドが見つかりません。" });
          const thread = await stampStore.getChatThread(db(), siteId, rest[2]);
          const draftText = thread && thread.aiDraft ? thread.aiDraft.text : "";
          const v = stampLib.validateChatMessage({ text: typeof body.text === "string" && body.text.trim() ? body.text : draftText });
          if (!v.ok) return send(422, { error: "validation", messages: ["送れる下書きがありません。"] });
          const result = await stampStore.sendChatMessage(db(), siteId, rest[2], "shop", v.value.text);
          await stampStore.clearChatDraft(db(), siteId, rest[2]).catch(() => {});
          let pushResult = null;
          if (features.push && stampLib.vapidConfig().configured) {
            pushResult = await stampStore.sendPushToCustomer(db(), siteId, rest[2], {
              title: `${site.name || "お店"}からメッセージ`,
              body: v.value.text.slice(0, 100),
            }).catch(() => null);
          }
          const messages = await stampStore.listChatMessages(db(), siteId, rest[2]);
          return send(200, { ok: true, message: result.message, messages, push: pushResult, aiDraft: null });
        }
        if (rest.length === 4 && rest[3] === "draft" && req.method === "DELETE") {
          if (!entitled) return send(403, { error: "chat_option_required", message: "チャットは別料金オプション（月額1,500円・税別・料金は見直し中）です。" });
          if (!stampLib.isCustomerId(rest[2])) return send(404, { error: "thread_not_found", message: "スレッドが見つかりません。" });
          await stampStore.clearChatDraft(db(), siteId, rest[2]);
          return send(200, { ok: true, aiDraft: null });
        }
        return send(404, { error: "not_found" });
      }
      return send(404, { error: "not_found" });
    }

    return send(404, { error: "not_found" });
  } catch (e) {
    console.error(e);
    return send(500, { error: "internal", message: String(e && e.message || e) });
  }
});
