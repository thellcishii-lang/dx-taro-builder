// プラン定義と課金まわりの設定。
// 金額（Stripe price ID）は未決定のため、すべて環境変数から読む。
// price ID が未設定のプランは「決済未設定」として扱い、申し込み受付だけを行う。
//
// 環境変数（functions/.env に書く。秘密ではないが .env はコミットしない）:
//   STRIPE_PRICE_ID_STANDARD  通常プランの price ID (price_...)
//   STRIPE_PRICE_ID_EC        ECプランの price ID (price_...)
//   PLAN_PRICE_LABEL_STANDARD 申し込み画面に出す料金表記（任意）
//   PLAN_PRICE_LABEL_EC       同上
//   PUBLIC_BASE_URL           公開側の基底URL（既定: https://dx-taro.web.app）

const PLANS = {
  standard: {
    id: "standard",
    name: "通常プラン",
    description: "5サイト・合計200ページまで",
    priceEnv: "STRIPE_PRICE_ID_STANDARD",
    priceLabelEnv: "PLAN_PRICE_LABEL_STANDARD",
    defaultPriceLabel: "料金は正式リリース時に確定します",
  },
  ec: {
    id: "ec",
    name: "ECプラン",
    description: "5サイト・合計500ページまで（販売サイト向け）",
    priceEnv: "STRIPE_PRICE_ID_EC",
    priceLabelEnv: "PLAN_PRICE_LABEL_EC",
    defaultPriceLabel: "料金は正式リリース時に確定します",
  },
};

function getPlan(planId) {
  return PLANS[planId] || null;
}

function priceId(planId) {
  const plan = getPlan(planId);
  if (!plan) return null;
  return process.env[plan.priceEnv] || null;
}

function priceLabel(planId) {
  const plan = getPlan(planId);
  if (!plan) return "";
  return process.env[plan.priceLabelEnv] || plan.defaultPriceLabel;
}

// price ID からプランを逆引き（Webhook の subscription.updated で使う）
function planIdForPrice(price) {
  for (const plan of Object.values(PLANS)) {
    if (process.env[plan.priceEnv] && process.env[plan.priceEnv] === price) return plan.id;
  }
  return null;
}

function stripeSecretKey() {
  return process.env.STRIPE_SECRET_KEY || null;
}

// そのプランで Stripe Checkout を作れる状態か
function checkoutConfigured(planId) {
  return !!(stripeSecretKey() && priceId(planId));
}

function publicBaseUrl() {
  return (process.env.PUBLIC_BASE_URL || "https://dx-taro.web.app").replace(/\/+$/, "");
}

module.exports = { PLANS, getPlan, priceId, priceLabel, planIdForPrice, stripeSecretKey, checkoutConfigured, publicBaseUrl };
