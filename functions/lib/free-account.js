// 無課金枠アカウント（2026-12-27）。
//
// 形: 登録は通常のメール＋パスワード（申し込み／ログイン画面）。
// 運営画面で登録済みアカウントの「無課金枠」ボタンを押すと無課金枠になり、
// Stripe 契約があればその場で止める（operator.js が subscriptions.cancel）。
// オン中はライト相当（1サイト・30ページ・試作1つ）で使え、請求は発生しない。
// オフにすると使えなくなる（billingStatus:"suspended"）。止めた Stripe 契約は
// 自動では戻らない。有料に戻る場合は通常の申し込みをやり直す
// （lib/signup-retry.js が無課金枠オフのアカウントだけ再申込を許す）。
//
// users/{uid} の形:
//   accountType: "free"      … 無課金枠であること（有料・レガシーは未設定）
//   freeEnabled: true|false  … オン／オフ
//   plan: "light"            … ライト相当に固定
//   billingStatus: "active"（オン）/ "suspended"（オフ）
//     既存の課金ゲート（コンソール・AI窓口・Firestoreルール）をそのまま使う。
//   internal: true           … 売上・契約数・サイト数の集計から除外する
//     （表示は「自社用」ではなく「無課金枠」と出す。operator.js / admin.html）

function isFreeAccount(userData) {
  return !!(userData && userData.accountType === "free");
}

function isFreeEnabled(userData) {
  return isFreeAccount(userData) && userData.freeEnabled === true;
}

// 無課金枠をオンにする時の users 更新内容。
// previousPlan は戻す時ではなく記録用（何のプランから変えたか分かるように）。
function freeOnFields(userData) {
  const d = userData || {};
  return {
    accountType: "free",
    freeEnabled: true,
    plan: "light",
    billingStatus: "active",
    internal: true,
    cancelAtPeriodEnd: false,
    freePreviousPlan: isFreeAccount(d) ? (d.freePreviousPlan || null) : (d.plan || null),
  };
}

// 無課金枠をオフにする時の users 更新内容。データは消さない。
// 公開済みサイトは既存の停止・解約と同じく公開のまま残る
// （配信はサイトの status だけで判定していて、契約状態では止めていない）。
function freeOffFields() {
  return {
    accountType: "free",
    freeEnabled: false,
    plan: "light",
    billingStatus: "suspended",
    internal: true,
    cancelAtPeriodEnd: false,
  };
}

module.exports = { isFreeAccount, isFreeEnabled, freeOnFields, freeOffFields };
