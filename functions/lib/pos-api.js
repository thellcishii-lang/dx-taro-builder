// POS連携API（既存POS側から叩く口）。こちらから各POSへ繋ぎに行かず、
// AI連携と同じ接続キー（dxk_）で叩ける口を渡す形。
// POST /api/v1/sites/{siteId}/pos/member        { customerId } 会員確認
// POST /api/v1/sites/{siteId}/pos/purchase      { customerId, amountYen, receiptId, items? }
//   購入金額連携: 金額条件でスタンプ付与＋購入記録（ポイント連携の土台）。receiptIdで冪等。
// POST /api/v1/sites/{siteId}/pos/stamp         { customerId, count, eventId } スタンプ付与
// POST /api/v1/sites/{siteId}/pos/coupon/redeem { code } クーポン消し込み
// POST /api/v1/sites/{siteId}/pos/coupon/issue  { customerId, text?, validDays? } クーポン発行
const stamp = require("./stamp");

function validateMember(body) {
  const customerId = body && typeof body.customerId === "string" ? body.customerId.trim() : "";
  if (!stamp.isCustomerId(customerId)) {
    return { ok: false, messages: ["customerId（お客さん画面の会員コード）が必要です。"] };
  }
  return { ok: true, value: { customerId } };
}
function validatePurchase(body) {
  const m = validateMember(body);
  if (!m.ok) return m;
  const amountYen = body.amountYen;
  if (!Number.isInteger(amountYen) || amountYen < 0 || amountYen > 10000000) {
    return { ok: false, messages: ["amountYen は0以上の整数（円）で送ってください。"] };
  }
  const receiptId = typeof body.receiptId === "string" ? body.receiptId.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(receiptId)) {
    return { ok: false, messages: ["receiptId（レシート番号等、二重付与防止のキー）が必要です。"] };
  }
  const items = Array.isArray(body.items) ? body.items.slice(0, 200).map(i => ({
    name: String(i && i.name || "").slice(0, 100),
    priceYen: Number.isInteger(i && i.priceYen) ? i.priceYen : null,
    qty: Number.isInteger(i && i.qty) ? i.qty : 1,
  })) : null;
  return { ok: true, value: { customerId: m.value.customerId, amountYen, receiptId, items } };
}
function validateStampAward(body) {
  const m = validateMember(body);
  if (!m.ok) return m;
  const count = body.count === undefined ? 1 : body.count;
  if (!Number.isInteger(count) || count < 1 || count > 100) {
    return { ok: false, messages: ["count は1〜100の整数で送ってください。"] };
  }
  const eventId = typeof body.eventId === "string" ? body.eventId.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(eventId)) {
    return { ok: false, messages: ["eventId（二重付与防止のキー）が必要です。"] };
  }
  return { ok: true, value: { customerId: m.value.customerId, count, eventId } };
}
// 購入金額から付与スタンプ数（金額条件の設定に従う。未設定なら0）
function stampsForAmount(settings, amountYen) {
  const t = stamp.resolveStampTriggers(settings && settings.stampTriggers);
  if (!t.amount) return 0;
  if (t.amountMode === "per") return Math.floor(amountYen / t.amountYen) * t.amountCount;
  return amountYen >= t.amountYen ? t.amountCount : 0;
}
module.exports = { validateMember, validatePurchase, validateStampAward, stampsForAmount };
