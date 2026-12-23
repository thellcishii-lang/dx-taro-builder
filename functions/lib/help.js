// ヘルプ（コンソールのヘルプ入口）の共通部品。
// 形（2026-12-23 ユーザー決定）: まず客のAI（Muse等）接続を案内し、
// AIを繋いでいない人向けにFAQと運営宛て問い合わせフォームを置く。
// システムがAI APIを呼ぶ形にはしない（AI利用料は客のAI側）。

const HELP_CATEGORIES = [
  { id: "howto", label: "使い方" },
  { id: "billing", label: "料金・契約・解約" },
  { id: "payment", label: "カード決済（Square・Stripe）" },
  { id: "trouble", label: "不具合・うまくいかない" },
  { id: "other", label: "その他" },
];

const CATEGORY_LABELS = Object.fromEntries(HELP_CATEGORIES.map((c) => [c.id, c.label]));

// 問い合わせ内容の検証。送信者はログイン済みアカウント（メールは認証側のものを使う）。
function validateHelpInquiry(body) {
  const category = String((body && body.category) || "other");
  const message = String((body && body.message) || "").trim();
  if (!(category in CATEGORY_LABELS)) {
    return { error: "種別を選んでください。" };
  }
  if (!message) return { error: "お問い合わせ内容を書いてください。" };
  if (message.length > 2000) return { error: "お問い合わせ内容は2000文字以内で書いてください。" };
  return { category, categoryLabel: CATEGORY_LABELS[category], message };
}

module.exports = { HELP_CATEGORIES, CATEGORY_LABELS, validateHelpInquiry };
