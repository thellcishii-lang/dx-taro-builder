// 申し込み離脱（Checkout未決済）の復帰判定。
//
// アカウント作成後に決済をやめると billingStatus:"pending" のアカウントが残り、
// 同じメールでの再申込が409で詰んでいた（2026-12-22）。
// pending（未決済・契約なし）の場合だけ「再度申し込みし直しますか？」と誘導し、
// 承諾で Checkout を再発行できるようにする。
// active / suspended / cancelled / レガシー（billingStatus無し）は従来通り弾く。
//
// 本人確認の扱い: 再申込ではパスワードを変更しない。
// 未認証の申込フォームからパスワードを上書きできると、他人のpendingアカウントを
// 乗っ取れてしまうため。pendingは課金ゲートで利用不可（サイト等のデータは無い）
// なので、第三者が再申込しても得られるのは「そのメール宛てのアカウントの決済を
// 代わりに払う」ことだけで、ログインはできない（パスワードは前回申込時のまま。
// 忘れた場合はログイン画面のパスワード再設定で本人メール経由で直せる）。

const PENDING_RETRY_MESSAGE =
  "以前このアドレスから申し込みがあり、重複しないようになっております。再度申し込みし直しますか？";

// users/{uid} のデータ（無ければ null）から、既存メールの扱いを決める。
//   "pending_retry" … 未決済の申込が残っている。再申込を誘導できる
//   "in_use"        … 決済済み・契約中・レガシー等。再申込は受け付けない
function classifyExistingUser(userData) {
  if (!userData) return "in_use"; // Authだけあってusersが無い等は安全側に倒す
  // 無課金枠オフのアカウントは、通常申し込みで有料に戻れる（パスワード不変）。
  // 無課金枠オンの間は再申込を受け付けない（Stripe請求を復活させない）。
  if (userData.accountType === "free") {
    return userData.freeEnabled === true ? "in_use" : "pending_retry";
  }
  if (userData.billingStatus === "pending" && !userData.stripeSubscriptionId) {
    return "pending_retry";
  }
  return "in_use";
}

module.exports = { PENDING_RETRY_MESSAGE, classifyExistingUser };
