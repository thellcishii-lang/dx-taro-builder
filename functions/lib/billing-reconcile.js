// 決済完了webhookが届かない/失敗した場合の照合判定（2026-12-22）。
//
// 有効化は checkout.session.completed のみだったため、webhook未登録・署名不一致・
// 途中失敗で「払ったのにpending」のまま自己回復しなかった。
// ログイン/コンソール表示時に pending アカウントを Stripe 側と照合し、
// 支払い済みなら有効化する。その判定だけをここに切り出す（テスト可能にするため）。

// Checkoutセッションが「支払い済みで完了」か。
// subscription モードでは payment_status が paid（初回請求が0円等なら
// no_payment_required）で status が complete の時だけ有効化してよい。
function sessionPaid(session) {
  if (!session) return false;
  if (session.status !== "complete") return false;
  return session.payment_status === "paid" || session.payment_status === "no_payment_required";
}

// subscription が利用可能な状態か（有効化してよいか）。
function subscriptionActive(subscription) {
  if (!subscription) return false;
  return subscription.status === "active" || subscription.status === "trialing";
}

// 照合で見つけた subscription が本人の申込のものか。
// メール検索で他人の契約を拾わないよう、申込時に付けた metadata の
// uid / applicationId が一致するものだけを本人のものとする。
function subscriptionBelongsTo(subscription, uid, applicationId) {
  const meta = (subscription && subscription.metadata) || {};
  if (uid && meta.uid === uid) return true;
  if (applicationId && meta.applicationId === applicationId) return true;
  return false;
}

// 有効化処理を再実行してよいか（冪等な再処理の判定）。
// 申込が completed でも users が active でなければ途中失敗なので再処理する。
// 利用開始メールが未送信（activationMailSentAt 無し）の場合も再処理して
// 送り直す（旗は送信成功時のみ立つため、失敗分がここで拾える）。
// 申込 completed かつ users active かつメール送信済みなら何もしない。
function activationNeeded(app, user) {
  if (!app) return false;
  if (app.status !== "completed") return true;
  if (!(user && user.billingStatus === "active")) return true;
  return !app.activationMailSentAt;
}

module.exports = { sessionPaid, subscriptionActive, subscriptionBelongsTo, activationNeeded };
