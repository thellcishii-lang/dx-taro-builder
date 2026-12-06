// メール送信（全製品共通: Zoho Mail SMTP / 差出人 admin@agent-partners.space）。
// 認証情報は Firebase シークレット INFOMAIL_USER / INFOMAIL_PASS から読む。
// 未設定の場合は送信だけをスキップし、処理全体は止めない（ログに残す）。
// 形式は HTML + テキストのマルチパート。長いURLは HTML ではボタンにし、
// テキストでは説明＋URL1行だけに整理する。
const nodemailer = require("nodemailer");

const PRODUCT_NAME = "DX-taro じぶんでサイト作成";
const LOGIN_URL = "https://dx-taro.web.app/";
const ACCENT = "#f97316"; // DX-taro のオレンジ

function mailConfigured() {
  return !!(process.env.INFOMAIL_USER && process.env.INFOMAIL_PASS);
}

// opts.skipErrorLog: アラートメール自身の送信など、失敗をエラー記録しない場合に使う
async function sendMail({ to, subject, text, html }, opts = {}) {
  if (!mailConfigured()) {
    console.log(`[mail] skipped (INFOMAIL_USER/PASS not set): to=${to} subject=${subject}`);
    return { sent: false, reason: "not_configured" };
  }
  const from = process.env.MAIL_FROM || process.env.INFOMAIL_USER;
  const transporter = nodemailer.createTransport({
    host: "smtp.zoho.jp",
    port: 465,
    secure: true,
    auth: { user: process.env.INFOMAIL_USER, pass: process.env.INFOMAIL_PASS },
  });
  try {
    const message = { from: `"${PRODUCT_NAME}" <${from}>`, to, subject, text };
    if (html) message.html = html;
    await transporter.sendMail(message);
    console.log(`[mail] sent: to=${to} subject=${subject}`);
    return { sent: true };
  } catch (e) {
    // 送信失敗でも申し込み・課金処理は止めない
    console.error(`[mail] failed: to=${to} subject=${subject}`, e);
    if (!opts.skipErrorLog) {
      // エラー記録（管理画面で見られるように）。記録の失敗でも戻り値は変えない。
      // errorlog は mail を参照するため、循環参照を避けて遅延 require する。
      try {
        await require("./errorlog").logError({
          type: "mail",
          source: "lib/mail.sendMail",
          summary: `メール送信に失敗しました（件名: ${subject}）`,
          detail: String((e && e.message) || e),
          email: to,
        });
      } catch (_) {}
    }
    return { sent: false, reason: String((e && e.message) || e) };
  }
}

// ---- HTML 組み立て（テーブル＋インラインCSSのみ。スマホでも崩れない素朴な構成） ----

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function layout(bodyHtml) {
  return `<!DOCTYPE html>
<html lang="ja">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:0;background-color:#f5f5f4;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f5f5f4;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:8px;">
<tr><td style="padding:20px 28px;border-bottom:3px solid ${ACCENT};font-size:18px;font-weight:bold;color:#1c1917;">${PRODUCT_NAME}</td></tr>
<tr><td style="padding:24px 28px;font-size:15px;line-height:1.8;color:#292524;">${bodyHtml}</td></tr>
<tr><td style="padding:16px 28px;background-color:#fafaf9;font-size:12px;color:#78716c;">Everyone's合同会社</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function p(html) {
  return `<p style="margin:0 0 16px;">${html}</p>`;
}

function button(url, label) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 20px;"><tr><td style="background-color:${ACCENT};border-radius:6px;"><a href="${esc(url)}" style="display:inline-block;padding:12px 28px;color:#ffffff;font-size:15px;font-weight:bold;text-decoration:none;">${label}</a></td></tr></table>`;
}

function detailTable(rows) {
  const trs = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:8px 12px;background-color:#fafaf9;font-size:14px;color:#57534e;white-space:nowrap;">${esc(label)}</td><td style="padding:8px 12px;font-size:14px;color:#292524;">${esc(value)}</td></tr>`
    )
    .join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 20px;border-collapse:collapse;">${trs}</table>`;
}

const CONTACT_LINE = "ご不明な点がございましたら、お気軽にお問い合わせください。";

// ① 申し込み受付メール
function receivedMail(app) {
  return {
    to: app.email,
    subject: "お申し込みを受け付けました",
    text: `${app.companyName} 様

${PRODUCT_NAME}へのお申し込みありがとうございます。
以下の内容でお申し込みを受け付けました。

会社名（屋号）: ${app.companyName}
ご担当者名: ${app.contactName}
メールアドレス: ${app.email}
プラン: ${app.planName}

次に、お支払いのご案内メールをお送りします。
メールに記載のリンクからお支払い手続きをお願いいたします。
お支払いが完了すると、すぐにご利用を開始できます。

ご不明な点がございましたら、お気軽にお問い合わせください。
`,
    html: layout(
      p(`${esc(app.companyName)} 様`) +
        p(`${PRODUCT_NAME}へのお申し込みありがとうございます。<br>以下の内容でお申し込みを受け付けました。`) +
        detailTable([
          ["会社名（屋号）", app.companyName],
          ["ご担当者名", app.contactName],
          ["メールアドレス", app.email],
          ["プラン", app.planName],
        ]) +
        p(
          "次に、お支払いのご案内メールをお送りします。<br>メールに記載のリンクからお支払い手続きをお願いいたします。<br>お支払いが完了すると、すぐにご利用を開始できます。"
        ) +
        p(CONTACT_LINE)
    ),
  };
}

// ② 決済案内メール（Stripe Checkout へのリンク）
function checkoutMail(app, checkoutUrl) {
  return {
    to: app.email,
    subject: "お支払いのご案内",
    text: `${app.companyName} 様

${PRODUCT_NAME}のお支払いのご案内です。
以下のリンクからお支払い手続きをお願いいたします。

${checkoutUrl}

※リンクの有効期限は発行から24時間です。期限が切れた場合はお問い合わせください。
※お支払いが完了すると、ご登録のメールアドレスでログインしてご利用を開始できます。

ご不明な点がございましたら、お気軽にお問い合わせください。
`,
    html: layout(
      p(`${esc(app.companyName)} 様`) +
        p(`${PRODUCT_NAME}のお支払いのご案内です。<br>下のボタンからお支払い手続きをお願いいたします。`) +
        button(checkoutUrl, "決済ページを開く") +
        p(
          "※リンクの有効期限は発行から24時間です。期限が切れた場合はお問い合わせください。<br>※お支払いが完了すると、ご登録のメールアドレスでログインしてご利用を開始できます。"
        ) +
        p(CONTACT_LINE)
    ),
  };
}

// ③ 決済完了・利用開始メール（見積・請求書システムの招待メールと同じトーン）
function activatedMail(app) {
  return {
    to: app.email,
    subject: "お申し込みありがとうございます（ご利用開始のご案内）",
    text: `${app.companyName} 様

${PRODUCT_NAME}へのお申し込みありがとうございます。
ご契約が完了し、ご利用を開始できるようになりました。

以下のURLから、ご登録のメールアドレス（${app.email}）と
お申し込み時に設定したパスワードでログインしてください。

${LOGIN_URL}

ログイン後、あなたのAIにAPIキーと説明書のURLを渡すと、AIがサイトを作れるようになります。
（管理画面の「AI-DXシステム（AI窓口）」からキーを発行できます）

ご不明な点がございましたら、お気軽にお問い合わせください。
`,
    html: layout(
      p(`${esc(app.companyName)} 様`) +
        p(
          `${PRODUCT_NAME}へのお申し込みありがとうございます。<br>ご契約が完了し、ご利用を開始できるようになりました。`
        ) +
        p(
          `下のボタンから、ご登録のメールアドレス（${esc(app.email)}）と<br>お申し込み時に設定したパスワードでログインしてください。`
        ) +
        button(LOGIN_URL, "ログインする") +
        p(
          "ログイン後、あなたのAIにAPIキーと説明書のURLを渡すと、AIがサイトを作れるようになります。<br>（管理画面の「AI-DXシステム（AI窓口）」からキーを発行できます）"
        ) +
        p(CONTACT_LINE)
    ),
  };
}

module.exports = { sendMail, receivedMail, checkoutMail, activatedMail, mailConfigured, PRODUCT_NAME, LOGIN_URL };
