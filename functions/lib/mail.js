// メール送信（全製品共通: Zoho Mail SMTP / 差出人 admin@agent-partners.space）。
// 認証情報は Firebase シークレット INFOMAIL_USER / INFOMAIL_PASS から読む。
// 未設定の場合は送信だけをスキップし、処理全体は止めない（ログに残す）。
const nodemailer = require("nodemailer");

const PRODUCT_NAME = "DX-taro じぶんでサイト作成";
const LOGIN_URL = "https://dx-taro.web.app/";

function mailConfigured() {
  return !!(process.env.INFOMAIL_USER && process.env.INFOMAIL_PASS);
}

async function sendMail({ to, subject, text }) {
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
    await transporter.sendMail({ from: `"${PRODUCT_NAME}" <${from}>`, to, subject, text });
    console.log(`[mail] sent: to=${to} subject=${subject}`);
    return { sent: true };
  } catch (e) {
    // 送信失敗でも申し込み・課金処理は止めない
    console.error(`[mail] failed: to=${to} subject=${subject}`, e);
    return { sent: false, reason: String((e && e.message) || e) };
  }
}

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
  };
}

module.exports = { sendMail, receivedMail, checkoutMail, activatedMail, mailConfigured, PRODUCT_NAME, LOGIN_URL };
