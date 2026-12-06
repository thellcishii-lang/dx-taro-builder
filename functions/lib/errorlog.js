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

const ADMIN_URL = "https://dx-taro.web.app/admin/";
const ALERT_RED = "#dc2626"; // エラー通知専用の赤（通常メールの紺×オレンジとは分ける）

function escHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// エラー通知専用レイアウト。通常メール（lib/mail.js の layout）と混同しないよう、
// 赤いヘッダーバンドで開いた瞬間に異常系だと分かる見た目にする。
function alertLayout(bodyHtml) {
  return `<!DOCTYPE html>
<html lang="ja">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:0;background-color:#fef2f2;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#fef2f2;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:8px;border:1px solid #fecaca;">
<tr><td style="padding:20px 28px;background-color:${ALERT_RED};border-radius:8px 8px 0 0;color:#ffffff;"><div style="font-size:22px;font-weight:bold;">⚠ エラーが発生しました</div><div style="font-size:13px;margin-top:4px;">DX-taro じぶんでサイト作成（運営者アラート）</div></td></tr>
<tr><td style="padding:24px 28px;font-size:15px;line-height:1.8;color:#292524;">${bodyHtml}</td></tr>
<tr><td style="padding:16px 28px;background-color:#fafaf9;font-size:12px;color:#78716c;">Everyone's合同会社</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function alertDetailTable(rows) {
  const trs = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:8px 12px;background-color:#fef2f2;font-size:14px;color:#991b1b;white-space:nowrap;">${escHtml(label)}</td><td style="padding:8px 12px;font-size:14px;color:#292524;">${escHtml(value)}</td></tr>`
    )
    .join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 20px;border-collapse:collapse;">${trs}</table>`;
}

function alertHtml(entry, label) {
  const occurredAt = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
  const rows = [
    ["発生時刻", `${occurredAt}（日本時間）`],
    ["種別", `${label}（${entry.type}）`],
    ["発生箇所", entry.source || "-"],
    ["概要", entry.summary || "-"],
  ];
  if (entry.detail) rows.push(["詳細", entry.detail]);
  if (entry.applicationId) rows.push(["申し込みID", entry.applicationId]);
  if (entry.uid) rows.push(["ユーザーID", entry.uid]);
  if (entry.email) rows.push(["メール", entry.email]);
  if (entry.stripeEventType) rows.push(["Stripeイベント", entry.stripeEventType]);
  return alertLayout(
    `<p style="margin:0 0 8px;">種別: <strong style="font-size:17px;color:${ALERT_RED};">${escHtml(label)}</strong></p>` +
      `<p style="margin:0 0 16px;">DX-taro じぶんでサイト作成でエラーが発生しました。内容を確認してください。</p>` +
      alertDetailTable(rows) +
      `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 20px;"><tr><td style="background-color:${ALERT_RED};border-radius:6px;"><a href="${ADMIN_URL}" style="display:inline-block;padding:12px 28px;color:#ffffff;font-size:15px;font-weight:bold;text-decoration:none;">管理画面を開く</a></td></tr></table>`
  );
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
  lines.push("", `管理画面: ${ADMIN_URL}`);
  return mail.sendMail(
    {
      to: ALERT_TO,
      subject: `[DX-taro サイト作成] エラー: ${label}`,
      text: lines.join("\n") + "\n",
      html: alertHtml(entry, label),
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
