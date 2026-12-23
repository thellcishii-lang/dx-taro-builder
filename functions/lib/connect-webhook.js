// 連結アカウント（お店側）Stripe webhook のイベント解釈（純粋関数）。
// V2 アカウントも v1 イベント（snapshot）を送るので、既存の課金 webhook と同じ
// constructEvent で検証し、ここでは中身の取り出しだけを行う。
// 受けるのは3つだけ:
//   checkout.session.completed … 席会計カード決済の確定（画面を閉じられても反映）
//   payment_intent.amount_capturable_updated … タッチ決済の承認完了（capture＋確定）
//   account.updated            … 連携・審査状態（connectStatus）の同期
const shop = require("./shop");

const CONNECT_WEBHOOK_EVENTS = ["checkout.session.completed", "payment_intent.amount_capturable_updated", "account.updated"];

// 席会計の Checkout 完了イベントから、確定に必要な情報を取り出す。
// 席会計でないセッション（metadata に siteId/orderIds が無い、サブスク等）は null。
function seatCheckoutFromEvent(event) {
  if (!event || event.type !== "checkout.session.completed") return null;
  const session = (event.data && event.data.object) || {};
  if (session.mode && session.mode !== "payment") return null;
  const meta = session.metadata || {};
  const orderIds = String(meta.orderIds || "").split(",").filter(Boolean);
  if (!meta.siteId || !orderIds.length) return null;
  return {
    // お店の特定は event.account（連結アカウントID）。metadata だけでは信用しない。
    accountId: event.account || null,
    sessionId: session.id || null,
    siteId: String(meta.siteId),
    seatId: meta.seatId ? String(meta.seatId) : null,
    orderIds,
    paymentStatus: session.payment_status || null,
    amountTotal: typeof session.amount_total === "number" ? session.amount_total : null,
  };
}

// タッチ決済（Stripe Terminal）の承認完了イベントから、確定に必要な情報を取り出す。
// metadata.kind が terminal_seat のものだけが対象（他の PaymentIntent は無視）。
function terminalSeatFromEvent(event) {
  if (!event || event.type !== "payment_intent.amount_capturable_updated") return null;
  const pi = (event.data && event.data.object) || {};
  const meta = pi.metadata || {};
  if (meta.kind !== "terminal_seat" || !meta.siteId) return null;
  const orderIds = String(meta.orderIds || "").split(",").filter(Boolean);
  if (!orderIds.length) return null;
  return {
    accountId: event.account || null,
    paymentIntentId: pi.id || null,
    siteId: String(meta.siteId),
    seatId: meta.seatId ? String(meta.seatId) : null,
    orderIds,
    status: pi.status || null,
    amount: typeof pi.amount === "number" ? pi.amount : null,
  };
}

// account.updated から連携状態を取り出す。状態の判定は既存の
// connectStateFromAccount（V2/V1 両対応）に寄せる。
function accountStateFromEvent(event) {
  if (!event || event.type !== "account.updated") return null;
  const account = (event.data && event.data.object) || {};
  const accountId = event.account || account.id || null;
  if (!accountId) return null;
  return { accountId, ...shop.connectStateFromAccount(account) };
}

module.exports = { CONNECT_WEBHOOK_EVENTS, seatCheckoutFromEvent, terminalSeatFromEvent, accountStateFromEvent };
