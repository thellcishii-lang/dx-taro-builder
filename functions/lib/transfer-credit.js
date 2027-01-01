// 転送クレジット: 登録者・配信は無制限、読み取り等の利用量で測る枠。
// 換算: 100万クレジット＝原価1,000円分（1クレジット＝原価0.001円）。
// 追加購入は100万クレジット＝2,500円（税別）単位（単発／継続）。
// アクション毎クレジットは実コードの読み書き回数と単価から出した原価を
// 切り上げたもの（単価・前提・計算は docs/transfer-credit-cost.md）。
// 目安の言い方: 「1,000人がクーポンを開いたら約4,000クレジット」。
const CREDIT_PACK = {
  credits: 1000000,
  priceYenExTax: 2500,
  priceYenInTax: 2750,
  oneTimePriceId: process.env.STRIPE_PRICE_ID_CREDIT_PACK || "price_1Ut4ZsFyfbGzxpuy4nNFb0bR",
  monthlyPriceId: process.env.STRIPE_PRICE_ID_CREDIT_MONTHLY || "price_1Ut4ZtFyfbGzxpuyViAj9pjF",
};
// オプション基本料金に含む月間クレジット（1サイトで合算。セットは単品合計）。
const INCLUDED_CREDITS = {
  stamp: 500000,
  coupon: 1000000,
  push: 500000,
  chat: 500000,
  full: 2500000, // スタンプ＋クーポン＋プッシュ＋チャット
};
// アクション毎の消費クレジット（1回あたり。pushSend / couponIssue は1人あたり）。
const ACTION_CREDITS = {
  customerOpen: 4,    // お客さん画面を開く（スタンプ帳・クーポン表示・毎日ログイン・ガチャ判定込み）
  stampClaim: 5,      // スタンプ押印1回
  couponRedeem: 2,    // クーポン消し込み1枚
  couponIssue: 0.3,   // クーポン発行1人分
  register: 2,        // 新規登録1人
  pushRegister: 2,    // プッシュ購読登録1人
  pushSend: 0.1,      // プッシュ配信1人分（50,000人で5,000クレジット）
  chatMessage: 8,     // チャット1往復の片道（往復16）
  gachaPlay: 4,       // ガチャを回す1回
};
const ACTION_LABELS = {
  customerOpen: "1,000人がクーポン・スタンプ帳を開く",
  stampClaim: "スタンプ押印1,000回",
  couponRedeem: "クーポン使用1,000枚",
  couponIssue: "クーポン発行1,000人分",
  register: "新規登録1,000人",
  pushRegister: "プッシュ登録1,000人",
  pushSend: "プッシュ配信50,000人",
  chatMessage: "チャット1,000往復",
  gachaPlay: "ガチャ1,000回",
};
function actionGuide() {
  return Object.entries(ACTION_CREDITS).map(([action, credits]) => ({
    action,
    label: ACTION_LABELS[action],
    creditsPer1000: action === "pushSend" ? credits * 50000
      : action === "chatMessage" ? credits * 2 * 1000 : credits * 1000,
  }));
}
function includedCredits(activeOptionIds) {
  const ids = new Set(activeOptionIds || []);
  // セット契約時は単品分を二重に数えない
  if (ids.has("full")) return INCLUDED_CREDITS.full;
  let total = 0;
  for (const id of ids) total += INCLUDED_CREDITS[id] || 0;
  return total;
}
function gaugeLevel(percent) {
  if (percent >= 100) return "full";
  if (percent > 75) return "red";
  if (percent > 50) return "yellow";
  return "ok";
}
function monthKeyJst(date = new Date()) {
  const jst = new Date(date.getTime() + 9 * 3600 * 1000);
  return `${jst.getUTCFullYear()}-${String(jst.getUTCMonth() + 1).padStart(2, "0")}`;
}
// 継続追加の加入月: 料金は日割り、クレジットは満額。
function proratedFirstMonthYenInTax(date = new Date()) {
  const jst = new Date(date.getTime() + 9 * 3600 * 1000);
  const y = jst.getUTCFullYear(), m = jst.getUTCMonth();
  const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const remaining = daysInMonth - jst.getUTCDate() + 1;
  return {
    yenInTax: Math.ceil(CREDIT_PACK.priceYenInTax * remaining / daysInMonth),
    remainingDays: remaining, daysInMonth,
    nextMonthStartIso: new Date(Date.UTC(y, m + 1, 1) - 9 * 3600 * 1000).toISOString(),
  };
}
module.exports = {
  CREDIT_PACK, INCLUDED_CREDITS, ACTION_CREDITS, ACTION_LABELS,
  actionGuide, includedCredits, gaugeLevel, monthKeyJst, proratedFirstMonthYenInTax,
};
