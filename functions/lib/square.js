// Square 対面決済（Point of Sale API / Mobile Web）の純粋ロジック。
// 形は「リンクだけ」: POS画面のボタンから Square POS アプリへ金額付きで飛び、
// お店自身の Square アカウント・Square Reader で決済し、結果がコールバックURLへ戻る。
// 運営側で必要なのは Square Developer Console のアプリ登録（Client ID）と
// コールバックURL登録だけ。未設定の間は「準備中」として扱い、使える形にしない。
// 参考: https://developer.squareup.com/docs/pos-api/web-technical-reference

// 運営の Square アプリ Client ID（sq0idp-…）。秘密情報ではない
// （POSリンクにそのまま入る公開識別子）ので、コード既定値を持つ。
// functions/.env の SQUARE_POS_CLIENT_ID があればそちらで上書きできる。
// ※ 実値はデプロイ機の .env にしか無く、ここには未記入（2026-12-26）。
//   .env の値を下の定数へ写せば、.env の無い機械からデプロイしても
//   黙って「準備中」に戻らなくなる。写すまでは従来どおり .env が正。
const DEFAULT_SQUARE_CLIENT_ID = "";
function squareClientId(env, defaultId) {
  const v = ((env || process.env).SQUARE_POS_CLIENT_ID || "").trim();
  if (v) return v;
  const d = String(defaultId == null ? DEFAULT_SQUARE_CLIENT_ID : defaultId).trim();
  return d || null;
}
function squareConfigured(env) {
  return !!squareClientId(env);
}
// Square Developer Console に登録するコールバックURL（全店共通の固定URL）。
// 結果はここへ戻り、state（siteId.支払いID）を見てPOS画面へ引き継ぐ。
function squareCallbackUrl(publicBaseUrl) {
  return `${String(publicBaseUrl || "").replace(/\/+$/, "")}/square-callback.html`;
}
function squareState(siteId, paymentId) {
  return `${siteId}.${paymentId}`;
}
function parseSquareState(state) {
  const s = typeof state === "string" ? state : "";
  const i = s.indexOf(".");
  if (i <= 0 || i === s.length - 1) return null;
  return { siteId: s.slice(0, i), paymentId: s.slice(i + 1) };
}

// POS画面から Square POS アプリを開くリンク（iOS / Android）。
// 金額は円（JPYは最小単位＝円）。tender はカード（電子マネー含む）とQR（PayPay等）。
function buildSquarePosLinks({ clientId, callbackUrl, total, state, note }) {
  if (!clientId || !callbackUrl || !(total > 0) || !state) return null;
  const iosData = {
    amount_money: { amount: total, currency_code: "JPY" },
    callback_url: callbackUrl,
    client_id: clientId,
    version: "1.3",
    state,
    notes: note || undefined,
    options: {
      supported_tender_types: ["CREDIT_CARD", "PAYPAY"],
      auto_return: true,
      clear_default_fees: true,
    },
  };
  const iosUrl = `square-commerce-v1://payment/create?data=${encodeURIComponent(JSON.stringify(iosData))}`;
  const androidUrl = "intent:#Intent;"
    + "action=com.squareup.pos.action.CHARGE;"
    + "package=com.squareup;"
    + `S.browser_fallback_url=${callbackUrl};`
    + `S.com.squareup.pos.WEB_CALLBACK_URI=${callbackUrl};`
    + `S.com.squareup.pos.CLIENT_ID=${clientId};`
    + "S.com.squareup.pos.API_VERSION=v2.1;"
    + `i.com.squareup.pos.TOTAL_AMOUNT=${total};`
    + "S.com.squareup.pos.CURRENCY_CODE=JPY;"
    + "S.com.squareup.pos.TENDER_TYPES=com.squareup.pos.TENDER_CARD,com.squareup.pos.TENDER_PAYPAY;"
    + `S.com.squareup.pos.REQUEST_METADATA=${state};`
    + (note ? `S.com.squareup.pos.NOTE=${encodeURIComponent(note)};` : "")
    + "end";
  return { iosUrl, androidUrl };
}

// Square からコールバックURLへ戻ってきた結果を読む。
// iOS: ?data={JSON}（status: ok/error, transaction_id, client_transaction_id, error_code, state）
// Android: ?com.squareup.pos.SERVER_TRANSACTION_ID=… / ERROR_CODE / REQUEST_METADATA
function parseSquareCallback(query) {
  const q = query || {};
  if (typeof q.data === "string" && q.data) {
    try {
      const d = JSON.parse(q.data);
      return {
        ok: d.status === "ok",
        transactionId: d.transaction_id || null,
        clientTransactionId: d.client_transaction_id || null,
        errorCode: d.error_code || null,
        state: d.state || null,
      };
    } catch (_) {
      return { ok: false, transactionId: null, clientTransactionId: null, errorCode: "invalid_callback", state: null };
    }
  }
  const errorCode = q["com.squareup.pos.ERROR_CODE"] || null;
  const transactionId = q["com.squareup.pos.SERVER_TRANSACTION_ID"] || null;
  const clientTransactionId = q["com.squareup.pos.CLIENT_TRANSACTION_ID"] || null;
  if (errorCode || transactionId || clientTransactionId) {
    return {
      ok: !errorCode && !!(transactionId || clientTransactionId),
      transactionId,
      clientTransactionId,
      errorCode,
      state: q["com.squareup.pos.REQUEST_METADATA"] || null,
    };
  }
  return null;
}

const SQUARE_ERROR_MESSAGES = {
  payment_canceled: "Square決済を取り消しました。",
  TRANSACTION_CANCELED: "Square決済を取り消しました。",
  user_not_logged_in: "Square POSアプリにログインしていません。お店のSquareアカウントでログインしてください。",
  USER_NOT_LOGGED_IN: "Square POSアプリにログインしていません。お店のSquareアカウントでログインしてください。",
  user_not_activated: "Squareアカウントでカード決済が有効になっていません。Square側の審査・設定を確認してください。",
  USER_NOT_ACTIVATED: "Squareアカウントでカード決済が有効になっていません。Square側の審査・設定を確認してください。",
  unauthorized_client_id: "Square連携の設定が合っていません。運営へお問い合わせください。",
  UNAUTHORIZED_CLIENT_ID: "Square連携の設定が合っていません。運営へお問い合わせください。",
};
function squareErrorMessage(errorCode) {
  return SQUARE_ERROR_MESSAGES[errorCode]
    || "Square決済が完了しませんでした。Square POSアプリの画面を確認してください。";
}

module.exports = {
  DEFAULT_SQUARE_CLIENT_ID,
  squareClientId, squareConfigured, squareCallbackUrl,
  squareState, parseSquareState, buildSquarePosLinks,
  parseSquareCallback, squareErrorMessage,
};
