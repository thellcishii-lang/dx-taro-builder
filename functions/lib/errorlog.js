// エラー記録＋運営者アラート。
// 決済・Webhook・メール送信などの失敗を Firestore の errorLogs に残し、
// 運営用管理画面（/admin/）と運営API（GET /operator-api/v1/errors）から見られるようにする。
// あわせて運営者宛にアラートメールを送る（push-taro と同じ運用）。
// 同一種別は一定時間に1通まで（settings/errorAlerts に最終送信時刻を持ち、簡易抑制）。
//
// ★ 記録・アラートの失敗で本処理を絶対に落とさないこと。全て握りつぶす。
const admin = require("firebase-admin");
const mail = require("./mail");

const ALERT_TO = process.env.OPERATOR_ALERT_EMAIL || "admin@agent-partners.space";
const ALERT_INTERVAL_MS = 15 * 60 * 1000; // 同一種別は15分に1通まで

const TYPE_LABELS = {
  webhook: "Webhook処理失敗",
  mail: "メール送信失敗",
  payment: "決済失敗",
  signup: "申し込み処理失敗",
  internal: "内部エラー",
};

function typeLabel(type) {
  return TYPE_LABELS[type] || "エラー";
}

// アラート送信が抑制時間内かどうかを確認し、送る場合は最終送信時刻を更新する。
// 戻り値: true = 送信してよい
async function claimAlertSlot(type) {
  const ref = admin.firestore().doc("settings/errorAlerts");
  const snap = await ref.get();
  const byType = (snap.exists && snap.data().byType) || {};
  const last = byType[type] || 0;
  const now = Date.now();
  if (now - last < ALERT_INTERVAL_MS) return false;
  byType[type] = now;
  await ref.set({ byType }, { merge: true });
  return true;
}

async function sendAlert(entry) {
  const label = typeLabel(entry.type);
  const lines = [
    "DX-taro じぶんでサイト作成でエラーが発生しました。",
    "",
    `種別: ${label}（${entry.type}）`,
    `発生箇所: ${entry.source || "-"}`,
    `概要: ${entry.summary || "-"}`,
  ];
  if (entry.detail) lines.push(`詳細: ${entry.detail}`);
  if (entry.applicationId) lines.push(`申し込みID: ${entry.applicationId}`);
  if (entry.uid) lines.push(`ユーザーID: ${entry.uid}`);
  if (entry.email) lines.push(`メール: ${entry.email}`);
  if (entry.stripeEventType) lines.push(`Stripeイベント: ${entry.stripeEventType}`);
  lines.push("", "管理画面: https://dx-taro.web.app/admin/");
  return mail.sendMail(
    {
      to: ALERT_TO,
      subject: `[DX-taro サイト作成] エラー: ${label}`,
      text: lines.join("\n") + "\n",
    },
    { skipErrorLog: true } // アラート送信の失敗で再帰しない
  );
}

// logError({ type, source, summary, detail, applicationId, uid, email, stripeEventType })
// 戻り値: { logged: boolean, alertSent: boolean }（失敗しても throw しない）
async function logError(input) {
  const entry = {
    type: input.type || "internal",
    source: input.source || null,
    summary: String(input.summary || "").slice(0, 500),
    detail: input.detail ? String(input.detail).slice(0, 2000) : null,
    applicationId: input.applicationId || null,
    uid: input.uid || null,
    email: input.email || null,
    stripeEventType: input.stripeEventType || null,
    alertSent: false,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  try {
    // アラート（抑制チェック込み）。メール送信の成否は alertSent に反映する。
    try {
      if (await claimAlertSlot(entry.type)) {
        const r = await sendAlert(entry);
        entry.alertSent = !!(r && r.sent);
      }
    } catch (e) {
      console.error("[errorlog] alert failed", e);
    }
    await admin.firestore().collection("errorLogs").add(entry);
    return { logged: true, alertSent: entry.alertSent };
  } catch (e) {
    console.error("[errorlog] failed to record error", e, entry);
    return { logged: false, alertSent: entry.alertSent };
  }
}

module.exports = { logError, typeLabel, ALERT_TO };
