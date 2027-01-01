// 転送クレジットの残量・消費（サイト単位）。
// sites/{siteId}/transferCredit/current:
//   { month, used, purchasedCredits, monthlyExtraCredits, monthlyExtraStatus,
//     monthlyExtraSubscriptionId, updatedAt }
// used は当月消費。月が変わったら used は0に戻る（基本料金に含む分は毎月付与）。
// purchasedCredits は単発購入分（繰り越し可）。monthlyExtraCredits は継続追加分（毎月の枠）。
const admin = require("firebase-admin");
const tc = require("./transfer-credit");
const stamp = require("./stamp");

function ref(db, siteId) { return db.doc(`sites/${siteId}/transferCredit/current`); }
function activeOptionIds(settings) {
  return Object.entries(stamp.resolveOptions(settings))
    .filter(([, e]) => e.status === "active").map(([id]) => id);
}
function shape(settings, data, ownerUser) {
  const month = tc.monthKeyJst();
  const d = data || {};
  const used = d.month === month ? Number(d.used) || 0 : 0;
  const included = tc.includedCredits(activeOptionIds(settings));
  const monthlyExtra = d.monthlyExtraStatus === "active" ? Number(d.monthlyExtraCredits) || 0 : 0;
  const purchased = Number(d.purchasedCredits) || 0;
  // 課金対象外（運営自社）は止めない
  const exempt = !!(ownerUser && !("billingStatus" in ownerUser));
  const allowance = included + monthlyExtra + purchased;
  const percent = allowance > 0 ? Math.round(used / allowance * 1000) / 10 : (used > 0 ? 100 : 0);
  return {
    month, used: Math.round(used), included, monthlyExtra, purchased,
    allowance, remaining: Math.max(0, Math.round(allowance - used)),
    percent, level: tc.gaugeLevel(percent), exempt,
    stopped: !exempt && allowance > 0 && used >= allowance,
    sendStopped: !exempt && allowance > 0 && used >= allowance * 2,
    monthlyExtraStatus: d.monthlyExtraStatus || null,
    guide: tc.actionGuide(),
    pack: { credits: tc.CREDIT_PACK.credits, priceYenExTax: tc.CREDIT_PACK.priceYenExTax },
  };
}
async function readState(db, siteId, settings, ownerUser) {
  const snap = await ref(db, siteId).get();
  return shape(settings, snap.exists ? snap.data() : null, ownerUser);
}
// 消費する。枠いっぱい（100%）なら { ok:false, stopped:true } で止める。
// kind="send"（プッシュ送信・クーポン発行）は200%まで通す。
async function consume(db, siteId, settings, ownerUser, action, count = 1, kind = "customer") {
  const per = tc.ACTION_CREDITS[action];
  if (!per) return { ok: true, credits: 0 };
  const credits = per * count;
  const state = await readState(db, siteId, settings, ownerUser);
  if (state.exempt || state.allowance === 0) return { ok: true, credits, state };
  if (kind === "send" ? state.sendStopped : state.stopped) {
    return { ok: false, stopped: true, credits, state };
  }
  const month = tc.monthKeyJst();
  await ref(db, siteId).set({
    month,
    used: state.month === month && state.used ? admin.firestore.FieldValue.increment(credits) : credits,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  }, { merge: true }).catch(() => {});
  return { ok: true, credits, state };
}
async function addPurchased(db, siteId, credits) {
  await ref(db, siteId).set({
    purchasedCredits: admin.firestore.FieldValue.increment(credits),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  }, { merge: true });
}
async function setMonthlyExtra(db, siteId, status, subscriptionId) {
  await ref(db, siteId).set({
    monthlyExtraCredits: status === "active" ? tc.CREDIT_PACK.credits : 0,
    monthlyExtraStatus: status,
    monthlyExtraSubscriptionId: subscriptionId || null,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  }, { merge: true });
}
module.exports = { readState, consume, addPurchased, setMonthlyExtra, shape, activeOptionIds };
