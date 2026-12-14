// 解約フロー（2026-12-15 ユーザー指定）の共通部品。
// 流れ: コンソールの解約ボタン → 確認ポップアップ → 本人メールへ解約リンク送信
//       → 解約ページで理由チェック → 「この内容で解約する」で確定。
// 解約は即時停止ではなく、次回引落日まで利用可能で以降の課金を止める
// （Stripe cancel_at_period_end。利用規約第7条と同じ）。
const crypto = require("crypto");

// 解約ページの理由チェック選択肢（複数選択可）。
const CANCEL_REASONS = [
  { id: "price", label: "料金が高い" },
  { id: "hard_to_use", label: "使いこなせなかった" },
  { id: "no_longer_needed", label: "サイトが不要になった" },
  { id: "switching", label: "他社へ移る" },
  { id: "other", label: "その他" },
];

const REASON_LABELS = Object.fromEntries(CANCEL_REASONS.map((r) => [r.id, r.label]));

// 解約リンクの有効期限（時間）。期限切れはコンソールから再送してもらう。
const CANCEL_TOKEN_TTL_HOURS = 72;

// 本人確認用トークン。平文はメールリンクにだけ載せ、保存は SHA-256 のみ。
function newCancelToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function hashCancelToken(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

// 理由チェックの検証。未知の id は落とし、重複を除く。
// 理由は任意（未選択でも解約できる。引き止めで詰まらせない）。
function validateCancelReasons(body) {
  const raw = Array.isArray(body && body.reasons) ? body.reasons : [];
  const reasons = [...new Set(raw.map((r) => String(r)).filter((r) => r in REASON_LABELS))];
  const otherText = String((body && body.otherText) || "").trim().slice(0, 1000);
  return { reasons, otherText };
}

function reasonLabels(reasons) {
  return (reasons || []).map((r) => REASON_LABELS[r] || r);
}

// Stripe subscription から次回引落日（現在の請求期間の終わり）を取り出す。
// 新しい API では items 側に移っているので両方見る。戻り値は epoch 秒 or null。
function subscriptionPeriodEnd(subscription) {
  if (!subscription) return null;
  if (subscription.current_period_end) return subscription.current_period_end;
  const item = subscription.items && subscription.items.data && subscription.items.data[0];
  return (item && item.current_period_end) || null;
}

// epoch ミリ秒 → 「2027年1月15日」（日本時間）。
function formatJstDate(ms) {
  if (!ms || !Number.isFinite(Number(ms))) return null;
  const parts = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(new Date(Number(ms)));
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}年${get("month")}月${get("day")}日`;
}

module.exports = {
  CANCEL_REASONS,
  REASON_LABELS,
  CANCEL_TOKEN_TTL_HOURS,
  newCancelToken,
  hashCancelToken,
  validateCancelReasons,
  reasonLabels,
  subscriptionPeriodEnd,
  formatJstDate,
};
