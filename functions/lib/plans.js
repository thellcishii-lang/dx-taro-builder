// プラン定義と課金まわりの設定。
// Stripe price ID は秘密情報ではないので、コード側に既定値（defaultPriceId）を持つ。
// 環境変数 STRIPE_PRICE_ID_* があればそちらで上書きできる。
// （2026-12-26: functions/.env 依存で本番のプラン一覧が空になり、
//   申し込み画面に「受け付けているプランがありません」と出たため既定値化）
// 既定値は本番 Stripe（Everyone's合同会社）で有効・月額・税込金額を照合済み:
//   ライト ¥3,800税別→¥4,180 / スタンダード ¥8,800→¥9,680 /
//   プロ ¥12,800→¥14,080 / プロマックス ¥29,800→¥32,780。
// STRIPE_SECRET_KEY は秘密なのでコードに書かない。secret が欠けている場合は
// プラン一覧は表示したまま checkoutConfigured=false を返し、画面側で
// 「決済設定が未完了」を正直に出す（静かに全プランが消える形にしない）。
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
    defaultPriceId: "price_1UleVOFyfbGzxpuyjgU0sQYg",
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
    defaultPriceId: "price_1UleXbFyfbGzxpuydZusvt6T",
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
    defaultPriceId: "price_1UlMKyFyfbGzxpuyApZNWRrS",
    // 旧「通常プラン」price（税込¥14,080／旧¥12,800）で契約した既存購読の逆引き用
    legacyPriceIds: ["price_1UlMFPFyfbGzxpuy1b26ByR3", "price_1UkMZxFyfbGzxpuynZ8YyO36"],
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
    defaultPriceId: "price_1UlebDFyfbGzxpuyG8o1wH6N",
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
  return process.env[plan.priceEnv] || plan.defaultPriceId || null;
}

function priceLabel(planId) {
  const plan = getPlan(planId);
  if (!plan) return "";
  return process.env[plan.priceLabelEnv] || plan.defaultPriceLabel;
}

// price ID からプランを逆引き（Webhook の subscription.updated で使う）
function planIdForPrice(price) {
  if (!price) return null;
  for (const plan of Object.values(PLANS)) {
    if (priceId(plan.id) === price) return plan.id;
    if ((plan.legacyPriceIds || []).includes(price)) return plan.id;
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
// comingSoon のプラン（会員予約付き）は定義を眠らせたまま表示しない。
// 通常プランは決済設定（secret等）が欠けていても消さず、
// checkoutConfigured=false 付きで返す。画面側はその場合プランを表示したまま
// 申し込みボタンを止め、決済設定が未完了であることを正直に出す。
function availablePlans() {
  return Object.values(PLANS)
    .filter((plan) => !plan.comingSoon)
    .map((plan) => ({
      id: plan.id,
      name: plan.name,
      description: plan.description,
      priceLabel: priceLabel(plan.id),
      comingSoon: !!plan.comingSoon,
      checkoutConfigured: checkoutConfigured(plan.id),
    }));
}

function publicBaseUrl() {
  return (process.env.PUBLIC_BASE_URL || "https://dx-taro.web.app").replace(/\/+$/, "");
}

module.exports = { PLANS, limitsForUser, hasPromaxEarlyContractBonus, isPromaxEarlyContractDate, PROMAX_EARLY_CONTRACT_MAX_SITES, getPlan, isComingSoon, priceId, priceLabel, planIdForPrice, stripeSecretKey, checkoutConfigured, availablePlans, publicBaseUrl };
