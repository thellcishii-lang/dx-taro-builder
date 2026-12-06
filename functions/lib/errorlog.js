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

// エラー通知専用レイアウト（push-taro のシステムエラーメールに寄せたダーク基調）。
// 通常メール（lib/mail.js の layout）とは全く違う見た目にして、
// 開いた瞬間に異常系だと分かるようにする。
// ダーク背景が効かないクライアントでも読めるよう、文字色は全て明示する。
const DARK = {
  pageBg: "#14100e", // ほぼ黒に近いダークブラウン
  cardBg: "#26201d",
  border: "#dc2626", // カードを囲む赤枠
  heading: "#ff6b5e", // 見出し・エラーメッセージ用の明るい赤
  labelBg: "#3a332e",
  labelText: "#d6d3d1",
  valueText: "#f5f5f4",
  subText: "#a8a29e",
  codeBg: "#171310", // 追加情報ボックス
  codeText: "#d6d3d1",
};

function escHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function alertLayout(bodyHtml) {
  return `<!DOCTYPE html>
<html lang="ja">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:0;background-color:${DARK.pageBg};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:${DARK.pageBg};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background-color:${DARK.cardBg};border:2px solid ${DARK.border};border-radius:10px;">
<tr><td style="padding:24px 28px;">${bodyHtml}</td></tr>
</table>
<div style="max-width:600px;margin:12px auto 0;font-size:12px;color:${DARK.subText};">Everyone's合同会社</div>
</td></tr>
</table>
</body>
</html>`;
}

// rows: [ラベル, 値, エラーメッセージ列なら true（赤字・太字にする）]
function alertDetailTable(rows) {
  const trs = rows
    .map(([label, value, isError]) => {
      const valueStyle = isError
        ? `color:${DARK.heading};font-weight:bold;`
        : `color:${DARK.valueText};`;
      return `<tr><td style="padding:10px 14px;background-color:${DARK.labelBg};font-size:14px;color:${DARK.labelText};white-space:nowrap;width:130px;">${escHtml(label)}</td><td style="padding:10px 14px;font-size:14px;${valueStyle}">${escHtml(value)}</td></tr>`;
    })
    .join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:0 0 20px;border-collapse:separate;border-spacing:0 4px;">${trs}</table>`;
}

function alertHtml(entry, label) {
  const occurredAt = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
  const rows = [
    ["発生日時", `${occurredAt}（日本時間）`],
    ["種別", `${label}（${entry.type}）`],
    ["発生箇所", entry.source || "-"],
    ["エラーメッセージ", entry.summary || "-", true],
  ];
  if (entry.applicationId) rows.push(["申し込みID", entry.applicationId]);
  if (entry.uid) rows.push(["ユーザーID", entry.uid]);
  if (entry.email) rows.push(["メール", entry.email]);
  if (entry.stripeEventType) rows.push(["Stripeイベント", entry.stripeEventType]);

  let body =
    `<div style="font-size:22px;font-weight:bold;color:${DARK.heading};margin:0 0 18px;">🚨 DX-taro サイト作成 システムエラー発生</div>` +
    alertDetailTable(rows);

  if (entry.detail) {
    const detailHtml = escHtml(entry.detail).replace(/\n/g, "<br>");
    body +=
      `<div style="font-size:15px;font-weight:bold;color:${DARK.valueText};margin:0 0 8px;">📋 追加情報</div>` +
      `<div style="background-color:${DARK.codeBg};border-radius:6px;padding:14px 16px;font-family:Menlo,Consolas,'Courier New',monospace;font-size:13px;line-height:1.7;color:${DARK.codeText};word-break:break-all;">${detailHtml}</div>`;
  }

  body += `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:20px 0 0;"><tr><td style="background-color:${DARK.border};border-radius:6px;"><a href="${ADMIN_URL}" style="display:inline-block;padding:12px 28px;color:#ffffff;font-size:15px;font-weight:bold;text-decoration:none;">管理画面を開く</a></td></tr></table>`;

  return alertLayout(body);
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
