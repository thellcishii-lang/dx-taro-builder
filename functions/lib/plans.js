// プラン定義と課金まわりの設定。
// 金額（Stripe price ID）は環境変数から読む。
// price ID が未設定のプランは申し込み画面に出さず、申し込みも受け付けない。
// price ID を設定すれば、そのプランは自動で申し込み画面に現れる。
// ただし comingSoon: true のプラン（会員予約付きプラン）は表示を眠らせている
// （2026-12-12: 予約は全プラン入りになったため、申し込み画面に出さない）。
// 定義自体は残し、price ID が設定されていても申し込み画面には出さず、
// サーバー側でも申し込みを受け付けない。再度出すときは comingSoon を外す。
//
// 環境変数（functions/.env に書く。秘密ではないが .env はコミットしない）:
//   STRIPE_PRICE_ID_LIGHT     ライトの price ID (price_...)
//   STRIPE_PRICE_ID_STANDARD  スタンダードの price ID
//   STRIPE_PRICE_ID_PRO       プロの price ID
//   STRIPE_PRICE_ID_PROMAX    プロマックスの price ID
//   STRIPE_PRICE_ID_EC        会員予約付きプランの price ID（内部IDは ec のまま） (price_...)
//   PLAN_PRICE_LABEL_<PLAN>   申し込み画面に出す料金表記（任意。未設定なら下の既定表記）
//   PUBLIC_BASE_URL           公開側の基底URL（既定: https://dx-taro.web.app）

const PLANS = {
  light: {
    id: "light",
    name: "ライト",
    description: "1サイト・30ページまで＋試作1つ",
    maxSites: 1,
    trialSites: 1,
    maxPages: 30,
    priceEnv: "STRIPE_PRICE_ID_LIGHT",
    priceLabelEnv: "PLAN_PRICE_LABEL_LIGHT",
    defaultPriceLabel: "月額 3,800円（税別）",
  },
  standard: {
    id: "standard",
    name: "スタンダード",
    description: "最大3サイト・合計120ページまで＋試作1つ",
    maxSites: 3,
    trialSites: 1,
    maxPages: 120,
    priceEnv: "STRIPE_PRICE_ID_STANDARD",
    priceLabelEnv: "PLAN_PRICE_LABEL_STANDARD",
    defaultPriceLabel: "月額 8,800円（税別）",
  },
  pro: {
    id: "pro",
    name: "プロ",
    description: "最大5サイト・合計200ページまで＋試作3つ",
    maxSites: 5,
    trialSites: 3,
    maxPages: 200,
    priceEnv: "STRIPE_PRICE_ID_PRO",
    priceLabelEnv: "PLAN_PRICE_LABEL_PRO",
    defaultPriceLabel: "月額 12,800円（税別）",
  },
  promax: {
    id: "promax",
    name: "プロマックス",
    description: "最大20サイト・合計1,000ページまで＋試作5つ（2026年内契約なら、ずっと25サイト）",
    maxSites: 20,
    trialSites: 5,
    maxPages: 1000,
    priceEnv: "STRIPE_PRICE_ID_PROMAX",
    priceLabelEnv: "PLAN_PRICE_LABEL_PROMAX",
    defaultPriceLabel: "月額 29,800円（税別）",
  },
  ec: {
    id: "ec",
    name: "会員予約付きプラン",
    description: "最大5サイト・合計200ページまで＋会員登録・予約ページ（予約が命の店向け）",
    maxSites: 5,
    trialSites: 3,
    maxPages: 200,
    priceEnv: "STRIPE_PRICE_ID_EC",
    priceLabelEnv: "PLAN_PRICE_LABEL_EC",
    defaultPriceLabel: "月額 16,800円（税別）",
    comingSoon: true,
  },
};

// プロマックス年内契約特典: 2026年内（日本時間）にプロマックスを契約した
// アカウントは、通常20サイトのところ、ずっと25サイトまで使える。
// 判定は users/{uid}.promaxEarlyContractBonus（契約完了時に billing.js が記録）。
// フラグが無い既存アカウントは契約日（contractedAt、無ければ createdAt）で判定する。
const PROMAX_EARLY_CONTRACT_CUTOFF_MS = Date.parse("2026-12-31T23:59:59.999+09:00");
const PROMAX_EARLY_CONTRACT_MAX_SITES = 25;

function toMillis(v) {
  if (v == null) return null;
  if (typeof v === "number") return v;
  if (v instanceof Date) return v.getTime();
  if (typeof v.toDate === "function") return v.toDate().getTime();
  if (typeof v._seconds === "number") return v._seconds * 1000;
  if (typeof v.seconds === "number") return v.seconds * 1000;
  const ms = Date.parse(String(v));
  return Number.isNaN(ms) ? null : ms;
}

// その日時にプロマックスを契約したら年内契約特典の対象か
function isPromaxEarlyContractDate(ms) {
  return typeof ms === "number" && ms <= PROMAX_EARLY_CONTRACT_CUTOFF_MS;
}

function hasPromaxEarlyContractBonus(userData) {
  const d = userData || {};
  if (d.promaxEarlyContractBonus === true) return true;
  if (d.promaxEarlyContractBonus === false) return false;
  const ms = toMillis(d.contractedAt);
  return isPromaxEarlyContractDate(ms != null ? ms : toMillis(d.createdAt));
}

// アカウントのサイト/ページ上限。billingStatus が無いレガシーアカウント
// （申し込み経由でない既存アカウント）は従来どおりプロ相当（5サイト・200ページ・試作3つ）。
// プラン不明の場合もプロ相当に倒す（既存利用者を締め出さないため）。
// 試作枠（trialSites）は本番サイト枠とは別で、試作サイトは公開できない。
function limitsForUser(userData) {
  const d = userData || {};
  const pro = { maxSites: PLANS.pro.maxSites, maxPages: PLANS.pro.maxPages, trialSites: PLANS.pro.trialSites };
  if (!("billingStatus" in d)) return pro;
  const plan = PLANS[d.plan];
  if (!plan) return pro;
  const maxSites = plan.id === "promax" && hasPromaxEarlyContractBonus(d)
    ? PROMAX_EARLY_CONTRACT_MAX_SITES
    : plan.maxSites;
  return { maxSites, maxPages: plan.maxPages, trialSites: plan.trialSites || 0 };
}

function getPlan(planId) {
  return PLANS[planId] || null;
}

// 表示を眠らせた（申し込めない）プランか
function isComingSoon(planId) {
  const plan = getPlan(planId);
  return !!(plan && plan.comingSoon);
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
  return (process.env.STRIPE_SECRET_KEY || "").trim() || null;
}

// そのプランで Stripe Checkout を作れる状態か。
// 眠らせたプランは price ID があっても不可（申し込みも受け付けない）。
function checkoutConfigured(planId) {
  return !isComingSoon(planId) && !!(stripeSecretKey() && priceId(planId));
}

// 申し込み画面に出すプランの一覧。
// 決済設定が済んだプランだけを返す。comingSoon のプラン（会員予約付きプラン）は
// 定義を眠らせたまま表示しない。price ID 未設定の通常プランも表示されない。
function availablePlans() {
  return Object.values(PLANS)
    .filter((plan) => checkoutConfigured(plan.id))
    .map((plan) => ({
      id: plan.id,
      name: plan.name,
      description: plan.description,
      priceLabel: priceLabel(plan.id),
      comingSoon: !!plan.comingSoon,
    }));
}

function publicBaseUrl() {
  return (process.env.PUBLIC_BASE_URL || "https://dx-taro.web.app").replace(/\/+$/, "");
}

module.exports = { PLANS, limitsForUser, hasPromaxEarlyContractBonus, isPromaxEarlyContractDate, PROMAX_EARLY_CONTRACT_MAX_SITES, getPlan, isComingSoon, priceId, priceLabel, planIdForPrice, stripeSecretKey, checkoutConfigured, availablePlans, publicBaseUrl };
