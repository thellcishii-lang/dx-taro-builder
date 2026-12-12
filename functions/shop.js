// お店機能のHTTP窓口（/shop-api/**）。
// 公開: /shop-api/public/{siteId}/menu|orders|reservations|reserve-info（公開中サイト＋お店機能ONのみ）
// 所有者: /shop-api/sites/{siteId}/...（Firebase IDトークン認証）
// AI窓口（dxk_）側は index.js の /api/v1/sites/{id}/shop/** を参照。
// タッチ決済は Stripe Connect 審査通過（charges_enabled）後に有効化する前提で、
// ここでは連携入口・状態表示まで。決済実行は審査後に足す。
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const shop = require("./lib/shop");
const store = require("./lib/shop-store");
const plans = require("./lib/plans");

const STRIPE_SECRET_KEY = defineSecret("STRIPE_SECRET_KEY");

function db() { return admin.firestore(); }
function stripeClient() {
  const key = plans.stripeSecretKey();
  return key ? require("stripe")(key) : null;
}

async function ownerUid(req) {
  const m = (req.headers.authorization || "").match(/^Bearer\s+(.+)$/);
  if (!m) return null;
  try {
    const decoded = await admin.auth().verifyIdToken(m[1]);
    return decoded.uid;
  } catch (_) { return null; }
}

// 公開側の前提: サイト公開中＋お店機能ON
async function publicSite(siteId) {
  const site = await store.getSite(db(), siteId);
  if (!site || site.status !== "published") return null;
  const settings = await store.getSettings(db(), siteId);
  if (!settings.enabled) return null;
  return { site, settings };
}

exports.shop = onRequest({ region: "asia-northeast1", secrets: [STRIPE_SECRET_KEY] }, async (req, res) => {
  const send = (code, obj) => { res.set("Content-Type", "application/json"); return res.status(code).send(JSON.stringify(obj)); };
  const seg = req.path.split("/").filter(Boolean); // shop-api ...
  const r = seg.slice(1);
  const body = req.body || {};
  try {
    // QRコード画像（SVG）。自サイトの shop.html URL だけ生成する（任意URL生成の悪用防止）。
    if (req.method === "GET" && r[0] === "qr" && r.length === 1) {
      const text = typeof req.query.text === "string" ? req.query.text : "";
      const base = plans.publicBaseUrl();
      if (!text.startsWith(`${base}/shop.html?site=`) || text.length > 300) {
        return send(400, { error: "qr_text_invalid", message: "QRにできるのはお店機能のURLだけです。" });
      }
      const svg = await require("qrcode").toString(text, { type: "svg", margin: 1, width: 320 });
      res.set("Content-Type", "image/svg+xml");
      res.set("Cache-Control", "public, max-age=86400");
      return res.status(200).send(svg);
    }

    // ---- 公開エンドポイント ----
    if (r[0] === "public" && r.length === 3) {
      const siteId = r[1];
      const found = await publicSite(siteId);
      if (!found) return send(404, { error: "shop_not_available", message: "このお店の注文・予約は現在受け付けていません。" });
      const { site, settings } = found;
      if (req.method === "GET" && r[2] === "menu") {
        const items = (await store.listItems(db(), siteId)).filter(i => i.available);
        return send(200, { siteName: site.name || "", tables: settings.tables, seats: settings.seats, items, theme: { orderTheme: settings.orderTheme, orderLayout: settings.orderLayout, customCss: settings.customCss } });
      }
      if (req.method === "GET" && r[2] === "reserve-info") {
        return send(200, { siteName: site.name || "", reservationWindows: settings.reservationWindows, reservationSlots: settings.reservationSlots, seatsPerSlot: settings.seatsPerSlot, theme: { orderTheme: settings.orderTheme, orderLayout: settings.orderLayout, customCss: settings.customCss } });
      }
      if (req.method === "GET" && r[2] === "seat-status") {
        // お客さん画面: 席の注文状況と直近のレシート（会計後3時間以内のみ）
        const result = await store.seatStatus(db(), siteId, settings, typeof req.query.seat === "string" ? req.query.seat : "", site.name || "");
        return send(result.status, result.body);
      }
      if (req.method === "POST" && r[2] === "orders") {
        const result = await store.createOrder(db(), siteId, settings, body, "mobile", site.name || "");
        return send(result.status, result.body);
      }
      if (req.method === "POST" && r[2] === "reservations") {
        const result = await store.createReservation(db(), siteId, settings, body);
        // 電話番号は公開レスポンスに返さない
        if (result.status === 201) { const { phone, ...rest } = result.body; return send(201, rest); }
        return send(result.status, result.body);
      }
      return send(404, { error: "not_found" });
    }

    // ---- 所有者エンドポイント ----
    if (r[0] === "sites" && r.length >= 3) {
      const uid = await ownerUid(req);
      if (!uid) return send(401, { error: "unauthorized", message: "ログインが必要です。" });
      const siteId = r[1];
      const site = await store.getSite(db(), siteId);
      if (!site || site.ownerId !== uid) return send(404, { error: "site_not_found", message: "サイトが見つかりません。" });
      const settings = await store.getSettings(db(), siteId);
      const rest = r.slice(2);

      if (rest[0] === "settings" && rest.length === 1) {
        if (req.method === "GET") return send(200, { siteName: site.name || "", siteStatus: site.status, settings });
        if (req.method === "PUT") {
          const v = shop.validateSettings(body);
          if (!v.ok) return send(422, { error: "validation", messages: v.errors });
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
          // POSレジからの注文（会計済みなら paid: true で即売上に）
          const result = await store.createOrder(db(), siteId, settings, body, "pos", site.name || "");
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
      if (rest[0] === "reservations" && rest.length === 1 && req.method === "GET") {
        const from = typeof req.query.from === "string" && shop.isValidDateStr(req.query.from) ? req.query.from : null;
        const to = typeof req.query.to === "string" && shop.isValidDateStr(req.query.to) ? req.query.to : null;
        const date = from || to ? null : (typeof req.query.date === "string" ? req.query.date : shop.todayJst());
        const reservations = await store.listReservations(db(), siteId, { date, from, to });
        // 予約枠（何時〜何時）ごとの残席（予約管理画面の席数確認用）
        const slots = settings.reservationWindows.map(w => ({
          from: w.from, to: w.to, time: w.from, label: shop.reservationWindowLabel(w),
          seats: w.seats, seatsPerSlot: w.seats,
          remaining: shop.seatsRemaining(reservations.filter(x => shop.reservationInWindow(x, w)), w.seats),
        }));
        return send(200, { date, from, to, reservations, slots });
      }
      if (rest[0] === "reservations" && rest.length === 2 && req.method === "PATCH") {
        const result = await store.updateReservation(db(), siteId, rest[1], body);
        return send(result.status, result.body);
      }
      if (rest[0] === "summary" && rest.length === 1 && req.method === "GET") {
        return send(200, await store.summary(db(), siteId, req.query.date));
      }

      // ---- Stripe Connect 連携入口・状態 ----
      // お金はお店自身の Stripe アカウントへ直接入る（運営は預からない）。
      // 審査中などでアカウント作成が失敗しても、エラー状態を保存して画面に返すだけ。
      if (rest[0] === "connect" && rest.length === 2 && rest[1] === "start" && req.method === "POST") {
        const stripe = stripeClient();
        if (!stripe) return send(503, { error: "stripe_not_configured", message: "決済の準備がまだできていません。" });
        try {
          let accountId = settings.connectAccountId;
          if (!accountId) {
            const account = await stripe.accounts.create({
              type: "standard",
              country: "JP",
              capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
              metadata: { siteId, ownerId: uid },
            });
            accountId = account.id;
            await store.updateSettings(db(), siteId, { connectAccountId: accountId, connectStatus: "pending", connectError: null });
          }
          const base = plans.publicBaseUrl();
          const link = await stripe.accountLinks.create({
            account: accountId,
            refresh_url: `${base}/?connect=refresh&site=${siteId}`,
            return_url: `${base}/?connect=return&site=${siteId}`,
            type: "account_onboarding",
          });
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
          const account = await stripe.accounts.retrieve(settings.connectAccountId);
          const state = shop.connectStateFromAccount(account);
          const updated = await store.updateSettings(db(), siteId, { ...state, connectError: null });
          return send(200, { connectStatus: updated.connectStatus, tapToPayEnabled: updated.tapToPayEnabled, chargesEnabled: !!account.charges_enabled, detailsSubmitted: !!account.details_submitted });
        } catch (e) {
          console.error("connect status failed", e && e.message);
          return send(200, { connectStatus: settings.connectStatus, tapToPayEnabled: settings.tapToPayEnabled, connectError: String(e && e.message || e).slice(0, 300) });
        }
      }
      return send(404, { error: "not_found" });
    }

    return send(404, { error: "not_found" });
  } catch (e) {
    console.error(e);
    return send(500, { error: "internal", message: String(e && e.message || e) });
  }
});
