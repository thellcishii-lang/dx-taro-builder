// メール送信（Zoho Mail SMTP）。
// 差出人・返信先は DX-taro の窓口 info@dx-taro.com に揃える（2026-12-27）。
// SMTP認証は他製品共通の INFOMAIL_USER（admin@agent-partners.space）で、
// info@dx-taro.com はその別名として送る。環境変数で差出人が静かに
// 戻らないよう、差出人はコード固定にする（MAIL_FROM は使わない）。
// 認証情報は Firebase シークレット INFOMAIL_USER / INFOMAIL_PASS から読む。
// 未設定の場合は送信だけをスキップし、処理全体は止めない。ただし無言で
// 止まると気づけないため、エラー記録（errorLogs）にも残す（2026-12-26。
// 記録が溢れないよう、未設定の記録は15分に1回まで）。
// 形式は HTML + テキストのマルチパート。長いURLは HTML ではボタンにし、
// テキストでは説明＋URL1行だけに整理する。
const nodemailer = require("nodemailer");
const i18n = require("./i18n");

const MAIL_FROM_ADDRESS = "info@dx-taro.com";
const PRODUCT_NAME = "DX-taro じぶんでサイト作成";
const LOGIN_URL = "https://dx-taro.web.app/";
const ACCENT = "#f97316"; // DX-taro のオレンジ

function mailConfigured() {
  return !!(process.env.INFOMAIL_USER && process.env.INFOMAIL_PASS);
}

let lastNotConfiguredLogAt = 0;
const NOT_CONFIGURED_LOG_INTERVAL_MS = 15 * 60 * 1000;

// opts.skipErrorLog: アラートメール自身の送信など、失敗をエラー記録しない場合に使う
async function sendMail({ to, subject, text, html, replyTo }, opts = {}) {
  if (!mailConfigured()) {
    console.error(`[mail] skipped (INFOMAIL_USER/PASS not set): to=${to} subject=${subject}`);
    // 設定欠落で全メールが止まっていることに運営が気づけるようエラー記録を残す。
    // アラートメール自身（skipErrorLog）では記録しない（再帰防止）。
    if (!opts.skipErrorLog && Date.now() - lastNotConfiguredLogAt >= NOT_CONFIGURED_LOG_INTERVAL_MS) {
      lastNotConfiguredLogAt = Date.now();
      try {
        await require("./errorlog").logError({
          type: "mail",
          source: "lib/mail.sendMail",
          summary: "メール設定（INFOMAIL_USER/PASS）が未設定のため送信できません",
          detail: `件名: ${subject}`,
          email: Array.isArray(to) ? to.join(", ") : to,
        });
      } catch (_) {}
    }
    return { sent: false, reason: "not_configured" };
  }
  const transporter = nodemailer.createTransport({
    host: "smtp.zoho.jp",
    port: 465,
    secure: true,
    auth: { user: process.env.INFOMAIL_USER, pass: process.env.INFOMAIL_PASS },
  });
  // 返信先の指定が無いメール（申込・決済・領収書など）も窓口へ返るようにする。
  // 問い合わせ転送のように返信先＝送信者本人と指定されたものはそのまま。
  const message = {
    from: `"${PRODUCT_NAME}" <${MAIL_FROM_ADDRESS}>`,
    replyTo: replyTo || MAIL_FROM_ADDRESS,
    to,
    subject,
    text,
  };
  if (html) message.html = html;
  try {
    await transporter.sendMail(message);
    console.log(`[mail] sent: to=${to} subject=${subject}`);
    return { sent: true };
  } catch (e) {
    // Zoho側で別名（info@dx-taro.com）からの送信が許可されていないと
    // 差出人を理由に弾かれる。その場合だけ認証アドレスで再送して
    // メール自体は届け、エラー記録で運営が気づけるようにする
    // （全メールが静かに止まる形にしない）。
    const detail = String((e && e.message) || e);
    const senderRejected = /553|sender.*(reject|not allowed)|from address.*not allowed|not authorized to send/i.test(detail);
    if (senderRejected && process.env.INFOMAIL_USER && process.env.INFOMAIL_USER !== MAIL_FROM_ADDRESS) {
      try {
        await transporter.sendMail({ ...message, from: `"${PRODUCT_NAME}" <${process.env.INFOMAIL_USER}>` });
        console.error(`[mail] from ${MAIL_FROM_ADDRESS} rejected, resent as ${process.env.INFOMAIL_USER}: to=${to} subject=${subject}`, e);
        if (!opts.skipErrorLog) {
          try {
            await require("./errorlog").logError({
              type: "mail",
              source: "lib/mail.sendMail",
              summary: `差出人 ${MAIL_FROM_ADDRESS} で送信できず、認証アドレスで再送しました（件名: ${subject}）`,
              detail,
              email: Array.isArray(to) ? to.join(", ") : to,
            });
          } catch (_) {}
        }
        return { sent: true, fallbackFrom: process.env.INFOMAIL_USER };
      } catch (_) {
        // 再送も失敗したら下の通常の失敗処理へ
      }
    }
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
          email: Array.isArray(to) ? to.join(", ") : to,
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

function layout(bodyHtml, lang) {
  const l = i18n.normalizeLang(lang) || "ja";
  return `<!DOCTYPE html>
<html lang="${l === "zh" ? "zh-CN" : l}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:0;background-color:#f5f5f4;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f5f5f4;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:8px;">
<tr><td style="padding:20px 28px;border-bottom:3px solid ${ACCENT};font-size:18px;font-weight:bold;color:#1c1917;">${i18n.productName(lang)}</td></tr>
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

// 言語設定がある申込者向けの骨格メール（lib/i18n.js の辞書）。
// ja / 未対応言語は null を返し、呼び出し側は従来の日本語文面を使う。
function localizedMail(kind, app, vars, buttonUrl, extraLines) {
  const t = i18n.mailTemplate(app && app.lang, kind, {
    name: (app && (app.companyName || app.contactName)) || "",
    company: (app && app.companyName) || "",
    contact: (app && app.contactName) || "",
    email: (app && app.email) || "",
    plan: (app && (app.planName || app.plan)) || "-",
    ...(vars || {}),
  });
  if (!t) return null;
  const lines = [...t.lines, ...((extraLines || []).filter(Boolean))];
  const paras = lines.filter((line) => line !== "").map((line) => p(esc(line)));
  if (buttonUrl && t.button) paras.push(button(buttonUrl, esc(t.button)));
  paras.push(p(esc(t.contact)));
  return {
    to: app.email,
    subject: t.subject,
    text: lines.join("\n") + "\n\n" + t.contact + "\n",
    html: layout(paras.join(""), app.lang),
  };
}


// ① 申し込み受付メール
function receivedMail(app) {
  const loc = localizedMail("received", app, {}, null, [app.industryName ? `Industry: ${app.industryName}` : "", app.claimUrl ? `Takeover request: ${app.claimUrl}` : ""]); if (loc) return loc;
  return {
    to: app.email,
    subject: "お申し込みを受け付けました",
    text: `${app.companyName} 様

${PRODUCT_NAME}へのお申し込みありがとうございます。
以下の内容でお申し込みを受け付けました。

会社名（屋号）: ${app.companyName}
ご担当者名: ${app.contactName}
メールアドレス: ${app.email}
プラン: ${app.planName}${app.industryName ? `
業種: ${app.industryName}` : ""}${app.claimUrl ? `
引き継ぎ希望: ${app.claimUrl}` : ""}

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
          ...(app.industryName ? [["業種", app.industryName]] : []),
          ...(app.claimUrl ? [["引き継ぎ希望", app.claimUrl]] : []),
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
  const loc = localizedMail("checkout", app, { url: checkoutUrl }, checkoutUrl, [app.claimUrl ? `Takeover request: ${app.claimUrl}` : ""]); if (loc) return loc;
  return {
    to: app.email,
    subject: "お支払いのご案内",
    text: `${app.companyName} 様

${PRODUCT_NAME}のお支払いのご案内です。
以下のリンクからお支払い手続きをお願いいたします。

${checkoutUrl}
${app.claimUrl ? `
引き継ぎ希望: ${app.claimUrl}
` : ""}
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
  const loc = localizedMail("activated", app, { url: LOGIN_URL }, LOGIN_URL, [app.claimUrl ? `Takeover request: ${app.claimUrl}` : ""]); if (loc) return loc;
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
${app.claimUrl ? `
引き継ぎ希望のページ（${app.claimUrl}）については、運営で確認のうえ、引き継ぎの進め方を改めてご連絡いたします。
` : ""}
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
        (app.claimUrl
          ? p(`引き継ぎ希望のページ（${esc(app.claimUrl)}）については、運営で確認のうえ、引き継ぎの進め方を改めてご連絡いたします。`)
          : "") +
        p(CONTACT_LINE)
    ),
  };
}

// ---- 運営者への申し込み通知（申し込み受付 / 決済完了・利用開始） ----
// 宛先はサイトのメールと運営者のGmail（2026-12-09 ユーザー指示）に、
// dxtaro90@gmail.com を追加（2026-12-27 ユーザー指示。全製品の問い合わせ・申し込み通知をここにも届ける）。
const OPERATOR_NOTIFY_TO = [MAIL_FROM_ADDRESS, "everyone.s.ishii@gmail.com", "dxtaro90@gmail.com"];

const OPERATOR_EVENTS = {
  received: "申し込み受付",
  activated: "決済完了・利用開始",
  cancelled: "解約",
  cancel_undone: "解約取り消し",
};

// Stripe の amount_total（最小通貨単位）→ 表示用文字列。JPY は最小単位＝円。
function formatAmount(amountTotal, currency) {
  if (amountTotal == null || !Number.isFinite(Number(amountTotal))) return null;
  const cur = String(currency || "jpy").toUpperCase();
  const zeroDecimal = ["JPY", "KRW", "VND"].includes(cur);
  const value = zeroDecimal ? Number(amountTotal) : Number(amountTotal) / 100;
  try {
    return new Intl.NumberFormat("ja-JP", { style: "currency", currency: cur }).format(value);
  } catch (_) {
    return `${value.toLocaleString("ja-JP")} ${cur}`;
  }
}

function jstTimestamp(date) {
  const d = date instanceof Date ? date : new Date();
  return `${d.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}（日本時間）`;
}

// event: "received" | "activated"
// app: { companyName, contactName, email, plan, planName, applicationId,
//        amountLabel（任意）, occurredAt（任意・テスト用） }
function operatorSignupMail(event, app) {
  const eventLabel = OPERATOR_EVENTS[event] || event;
  const occurredAt = jstTimestamp(app.occurredAt);
  const planLabel = app.planName || app.plan || "-";
  const rows = [
    ["製品", "じぶんでサイト作成"],
    ["イベント", eventLabel],
    ["日時", occurredAt],
  ];
  if (app.companyName) rows.push(["会社名（屋号）", app.companyName]);
  if (app.contactName) rows.push(["ご担当者名", app.contactName]);
  if (app.email) rows.push(["メールアドレス", app.email]);
  rows.push(["プラン", planLabel]);
  if (app.industryName) rows.push(["業種", app.industryName]);
  if (app.claimUrl) rows.push(["引き継ぎ希望", app.claimUrl]);
  if (app.usableUntilLabel) rows.push(["ご利用可能期限", app.usableUntilLabel]);
  if (app.cancelReasonLabels && app.cancelReasonLabels.length) rows.push(["解約理由", app.cancelReasonLabels.join("、")]);
  if (app.cancelOtherText) rows.push(["解約理由（自由記述）", app.cancelOtherText]);
  if (app.amountLabel) rows.push(["金額", app.amountLabel]);
  if (app.applicationId) rows.push(["申し込みID", app.applicationId]);

  const who = app.companyName || app.contactName || app.email || "";
  const textLines = [
    `じぶんでサイト作成で「${eventLabel}」がありました。`,
    "",
    ...rows.map(([label, value]) => `${label}: ${value}`),
    "",
  ];
  return {
    to: [...OPERATOR_NOTIFY_TO],
    subject: `[じぶんでサイト作成] ${eventLabel}${who ? `: ${who}` : ""}`,
    text: textLines.join("\n"),
    html: layout(p(`じぶんでサイト作成で「${esc(eventLabel)}」がありました。`) + detailTable(rows)),
  };
}

// ---- 運営者へのテスト通知（POST /operator-api/v1/test-notification） ----
// 申し込み通知と同じ宛先・同じ送信経路（Zoho SMTP）が生きているかの確認用。
function operatorTestMail(occurredAt) {
  const sentAt = jstTimestamp(occurredAt);
  const rows = [
    ["製品", "じぶんでサイト作成"],
    ["種別", "テスト通知"],
    ["日時", sentAt],
    ["宛先", OPERATOR_NOTIFY_TO.join(", ")],
  ];
  return {
    to: [...OPERATOR_NOTIFY_TO],
    subject: "【テスト】[じぶんでサイト作成] 運営通知メール",
    text: [
      "これはテスト送信です。実際の申し込みではありません。",
      "",
      ...rows.map(([label, value]) => `${label}: ${value}`),
      "",
      "このメールが届いていれば、じぶんでサイト作成の運営通知メールの送信経路は正常です。",
      "",
    ].join("\n"),
    html: layout(
      p("これはテスト送信です。実際の申し込みではありません。") +
        detailTable(rows) +
        p("このメールが届いていれば、じぶんでサイト作成の運営通知メールの送信経路は正常です。")
    ),
    sentAt,
  };
}

// テスト通知の送信。申し込み通知と違い、失敗は呼び出し元（運営API）が
// レスポンスでそのまま返すので、ここでは握りつぶさず結果を返す。
// 結果を直接返すため、エラー記録・アラートメールは行わない
// （テスト送信の失敗でアラートを増やさない）。
async function sendOperatorTestNotification(occurredAt) {
  const msg = operatorTestMail(occurredAt);
  const r = await sendMail(msg, { skipErrorLog: true });
  return { ...r, to: msg.to, subject: msg.subject, sentAt: msg.sentAt };
}

// 運営通知の送信。失敗しても申し込み・決済処理を絶対に止めない。
// 送信失敗は sendMail 側でエラー記録される。組み立て等の例外もここで握りつぶし、
// エラー記録に残す（記録自体の失敗も無視する）。
async function notifyOperator(event, app) {
  try {
    return await sendMail(operatorSignupMail(event, app || {}));
  } catch (e) {
    console.error(`[mail] operator notify failed: event=${event}`, e);
    try {
      await require("./errorlog").logError({
        type: "mail",
        source: "lib/mail.notifyOperator",
        summary: `運営者への申し込み通知に失敗しました（${OPERATOR_EVENTS[event] || event}）`,
        detail: String((e && e.message) || e),
        email: (app && app.email) || null,
        applicationId: (app && app.applicationId) || null,
      });
    } catch (_) {}
    return { sent: false, reason: String((e && e.message) || e) };
  }
}

// 独自ドメイン申し込みの運営通知。失敗しても受付は止めない。
async function notifyDomainRequest(req) {
  try {
    const rows = [
      ["製品", "じぶんでサイト作成"],
      ["種別", "独自ドメイン申し込み"],
      ["ドメイン", req.domain || "-"],
      ["取りたい名前", req.desired || "-"],
      ["サイト", req.siteName || req.siteId || "-"],
      ["サイトID", req.siteId || "-"],
      ["ユーザーID", req.uid || "-"],
      ["申し込みID", req.id || "-"],
    ];
    if (req.email) rows.splice(5, 0, ["メールアドレス", req.email]);
    return await sendMail({
      to: [...OPERATOR_NOTIFY_TO],
      subject: `[じぶんでサイト作成] 独自ドメイン申し込み: ${req.domain || ""}`,
      text: ["独自ドメインの申し込みがありました。取得と設定をお願いします。", "", ...rows.map(([l, v]) => `${l}: ${v}`), ""].join("\n"),
      html: layout(p("独自ドメインの申し込みがありました。取得と設定をお願いします。") + detailTable(rows)),
    });
  } catch (e) {
    console.error("[mail] domain request notify failed", e);
    return { sent: false, reason: String((e && e.message) || e) };
  }
}

// サイトのお問い合わせフォームから届いた内容を、サイト所有者へ転送する。
// 返信先（Reply-To）は送信者本人なので、メールアプリでそのまま返信できる。
function contactInquiryMail({ siteName, to, inquiry }) {
  const subjectLabel = inquiry.subject || "お問い合わせ";
  const rows = [
    ["サイト", siteName || ""],
    ["お名前", inquiry.name || ""],
    ["メールアドレス", inquiry.email || ""],
    ["件名", subjectLabel],
  ];
  return {
    to,
    replyTo: inquiry.email || undefined,
    subject: `[お問い合わせ] ${subjectLabel}${siteName ? `（${siteName}）` : ""}`,
    text: [
      `${siteName || "あなたのサイト"} のお問い合わせフォームから送信がありました。`,
      "",
      ...rows.map(([label, value]) => `${label}: ${value}`),
      "",
      "---- お問い合わせ内容 ----",
      inquiry.message || "",
      "------------------------",
      "",
      "このメールに返信すると、送信者へ直接届きます。",
      "受信一覧はPOSレジ画面でも確認できます。",
      "",
    ].join("\n"),
    html: layout(
      p(`${esc(siteName || "あなたのサイト")} のお問い合わせフォームから送信がありました。`) +
        detailTable(rows) +
        p(esc(inquiry.message || "").replace(/\n/g, "<br>")) +
        p("このメールに返信すると、送信者へ直接届きます。<br>受信一覧はPOSレジ画面でも確認できます。")
    ),
  };
}

// 自社サイトのお問い合わせフォームから info@dx-taro.com へ届ける。
// 返信先（Reply-To）は送信者本人。

// お問い合わせの自動返信（送信者へ）。文面はサイト設定の autoReply、
// {name} {siteName} {subject} {message} を置き換える。返信先はお店の受信先。
function contactAutoReplyMail({ siteName, to, replyTo, autoReply, inquiry }) {
  const contact = require("./contact");
  const fill = (t) => String(t || "")
    .replaceAll("{name}", inquiry.name || "")
    .replaceAll("{siteName}", siteName || "当サイト")
    .replaceAll("{subject}", inquiry.subject || "お問い合わせ")
    .replaceAll("{message}", inquiry.message || "");
  const subject = fill((autoReply && autoReply.subject) || contact.AUTO_REPLY_DEFAULT_SUBJECT);
  const text = fill((autoReply && autoReply.body) || contact.AUTO_REPLY_DEFAULT_BODY);
  return {
    to,
    replyTo: replyTo || undefined,
    subject,
    text: text + "\n",
    html: layout(text.split(/\n{2,}/).map((para) => p(esc(para).replace(/\n/g, "<br>"))).join("")),
  };
}

function siteContactMail({ sourceLabel, to, inquiry }) {
  const rows = [
    ["送信元", sourceLabel || ""],
    ["お名前", inquiry.name || ""],
    ["メールアドレス", inquiry.email || ""],
  ];
  return {
    to,
    replyTo: inquiry.email || undefined,
    subject: `[お問い合わせ] ${sourceLabel || "DX-taro"}`,
    text: [
      `${sourceLabel || "DX-taro"} のお問い合わせフォームから送信がありました。`,
      "",
      ...rows.map(([label, value]) => `${label}: ${value}`),
      "",
      "---- お問い合わせ内容 ----",
      inquiry.message || "",
      "------------------------",
      "",
      "このメールに返信すると、送信者へ直接届きます。",
      "",
    ].join("\n"),
    html: layout(
      p(`${esc(sourceLabel || "DX-taro")} のお問い合わせフォームから送信がありました。`) +
        detailTable(rows) +
        p(esc(inquiry.message || "").replace(/\n/g, "<br>")) +
        p("このメールに返信すると、送信者へ直接届きます。")
    ),
  };
}

// 自社サイトのお問い合わせ自動返信（送信者へ）。返信先は受付窓口。
function siteContactAutoReplyMail({ sourceLabel, inquiry }) {
  const name = inquiry.name || "";
  return {
    to: inquiry.email,
    replyTo: MAIL_FROM_ADDRESS,
    subject: `お問い合わせを受け付けました（${sourceLabel || "DX-taro"}）`,
    text: [
      `${name} 様`,
      "",
      `${sourceLabel || "DX-taro"}へのお問い合わせありがとうございます。`,
      "以下の内容で受け付けました。内容を確認のうえ、改めてご連絡いたします。",
      "",
      "---- お問い合わせ内容 ----",
      inquiry.message || "",
      "------------------------",
      "",
      "※このメールは自動返信です。お心当たりがない場合は破棄してください。",
      "",
    ].join("\n"),
    html: layout(
      p(`${esc(name)} 様`) +
        p(`${esc(sourceLabel || "DX-taro")}へのお問い合わせありがとうございます。<br>以下の内容で受け付けました。内容を確認のうえ、改めてご連絡いたします。`) +
        p(esc(inquiry.message || "").replace(/\n/g, "<br>")) +
        p("※このメールは自動返信です。お心当たりがない場合は破棄してください。")
    ),
  };
}

// 解約手続きの案内メール（コンソールの解約ボタン → 確認ポップアップの後に送る）。
// リンクは本人確認用トークン付き・期限付き。押しただけでは解約にならない。
function cancelRequestMail(app, cancelUrl, ttlHours) {
  const loc = localizedMail("cancelRequest", app, { url: cancelUrl, ttl: ttlHours }, cancelUrl); if (loc) return loc;
  return {
    to: app.email,
    subject: "解約手続きのご案内",
    text: `${app.companyName} 様

${PRODUCT_NAME}の解約手続きのご案内です。
解約をご希望の場合は、以下のリンクから手続きをお願いいたします。

${cancelUrl}

※このリンクを開いただけでは解約になりません。解約ページで「この内容で解約する」を押すと解約が確定します。
※リンクの有効期限は発行から${ttlHours}時間です。期限が切れた場合は、管理画面からもう一度お手続きください。
※解約後も、次回お支払い日の前日までご利用いただけます。以降の課金は停止されます。

お心当たりがない場合は、このメールを破棄してください。

ご不明な点がございましたら、お気軽にお問い合わせください。
`,
    html: layout(
      p(`${esc(app.companyName)} 様`) +
        p(`${PRODUCT_NAME}の解約手続きのご案内です。<br>解約をご希望の場合は、下のボタンから手続きをお願いいたします。`) +
        button(cancelUrl, "解約はこちら") +
        p(
          `※このリンクを開いただけでは解約になりません。解約ページで「この内容で解約する」を押すと解約が確定します。<br>※リンクの有効期限は発行から${ttlHours}時間です。期限が切れた場合は、管理画面からもう一度お手続きください。<br>※解約後も、次回お支払い日の前日までご利用いただけます。以降の課金は停止されます。`
        ) +
        p("お心当たりがない場合は、このメールを破棄してください。") +
        p(CONTACT_LINE)
    ),
  };
}

// 解約完了メール。usableUntilLabel は次回引落日（「2027年1月15日」）。
function cancelCompletedMail(app, usableUntilLabel) {
  const loc = localizedMail("cancelCompleted", app, {}, null, [usableUntilLabel || ""]); if (loc) return loc;
  const until = usableUntilLabel ? `ご利用は、${usableUntilLabel}までご利用頂けます。` : "";
  return {
    to: app.email,
    subject: "解約手続きが完了しました",
    text: `${app.companyName} 様

今までご利用頂き誠に有難う御座いました。
また機会が御座いましたら、何卒宜しくお願い申し上げます。

今後ともDX-taroをよろしくお願いします。

解約手続きが完了しました。お支払い済みの期間はそのままご利用いただけて、次の支払い日で課金が止まります。
${until}
契約終了後30日間データを保持し、その後削除します。解約予約中は管理画面の契約欄から取り消しもできます。

ご不明な点がございましたら、お気軽にお問い合わせください。
`,
    html: layout(
      p(`${esc(app.companyName)} 様`) +
        p("今までご利用頂き誠に有難う御座いました。<br>また機会が御座いましたら、何卒宜しくお願い申し上げます。") +
        p("今後ともDX-taroをよろしくお願いします。") +
        p(`解約手続きが完了しました。お支払い済みの期間はそのままご利用いただけて、次の支払い日で課金が止まります。${until ? `<br>${esc(until)}` : ""}<br>契約終了後30日間データを保持し、その後削除します。解約予約中は管理画面の契約欄から取り消しもできます。`) +
        p(CONTACT_LINE)
    ),
  };
}

// ---- ヘルプ問い合わせ（コンソールのヘルプ入口から運営宛て） ----
// 送信者はログイン済みアカウント。返信先はそのアカウントのメールアドレス。
function helpInquiryMail(inq) {
  const rows = [
    ["製品", "じぶんでサイト作成"],
    ["種別", `ヘルプ問い合わせ（${inq.categoryLabel || inq.category || "その他"}）`],
    ["日時", jstTimestamp(inq.occurredAt)],
  ];
  if (inq.companyName) rows.push(["会社名（屋号）", inq.companyName]);
  if (inq.contactName) rows.push(["ご担当者名", inq.contactName]);
  if (inq.email) rows.push(["メールアドレス（返信先）", inq.email]);
  if (inq.planName || inq.plan) rows.push(["プラン", inq.planName || inq.plan]);
  const who = inq.companyName || inq.contactName || inq.email || "";
  return {
    to: [...OPERATOR_NOTIFY_TO],
    replyTo: inq.email || undefined,
    subject: `[じぶんでサイト作成] ヘルプ問い合わせ（${inq.categoryLabel || "その他"}）${who ? `: ${who}` : ""}`,
    text: [
      "コンソールのヘルプから問い合わせがありました。",
      "",
      ...rows.map(([label, value]) => `${label}: ${value}`),
      "",
      "---- 内容 ----",
      inq.message || "",
      "",
    ].join("\n"),
    html: layout(
      p("コンソールのヘルプから問い合わせがありました。") +
        detailTable(rows) +
        p(esc(inq.message || "").replace(/\n/g, "<br>"))
    ),
  };
}

// ヘルプ問い合わせの自動返信（送信者へ）。返信先は受付窓口。
function helpInquiryAutoReplyMail(inq) {
  const loc = localizedMail("helpAutoReply", { ...inq, companyName: inq.contactName || inq.companyName }, {}, null, [inq.categoryLabel || "", inq.message || ""]); if (loc) return { ...loc, replyTo: MAIL_FROM_ADDRESS };
  const name = inq.contactName || inq.companyName || "";
  return {
    to: inq.email,
    replyTo: MAIL_FROM_ADDRESS,
    subject: "お問い合わせを受け付けました（じぶんでサイト作成）",
    text: [
      name ? `${name} 様` : "お問い合わせありがとうございます。",
      "",
      "じぶんでサイト作成のヘルプからのお問い合わせを受け付けました。",
      "内容を確認のうえ、改めてご連絡いたします。",
      "",
      `種別: ${inq.categoryLabel || "その他"}`,
      "",
      "---- 内容 ----",
      inq.message || "",
      "--------------",
      "",
      "※このメールは自動返信です。",
      "",
    ].join("\n"),
    html: layout(
      p(name ? `${esc(name)} 様` : "お問い合わせありがとうございます。") +
        p("じぶんでサイト作成のヘルプからのお問い合わせを受け付けました。<br>内容を確認のうえ、改めてご連絡いたします。") +
        detailTable([["種別", inq.categoryLabel || "その他"]]) +
        p(esc(inq.message || "").replace(/\n/g, "<br>")) +
        p("※このメールは自動返信です。")
    ),
  };
}

// ---- 決済未完了の催促・再案内（Checkoutリンク期限切れ時に1回だけ） ----
function checkoutReminderMail(app, signupUrl) {
  const loc = localizedMail("checkoutReminder", app, { url: signupUrl }, signupUrl); if (loc) return loc;
  return {
    to: app.email,
    subject: "お支払い手続きのご案内（リンクの有効期限が切れました）",
    text: `${app.companyName} 様

${PRODUCT_NAME}へのお申し込みありがとうございます。
お送りしていたお支払いリンクの有効期限（発行から24時間）が切れてしまいました。
お支払いがまだお済みでない場合は、以下の申し込みページから、同じメールアドレスで
もう一度お申し込みください。新しいお支払いリンクをお送りします。
（パスワードは最初に設定したもののまま変わりません）

${signupUrl}

プラン: ${app.planName || app.plan || "-"}

※すでにお支払いがお済みの場合は、このメールを破棄してください。
※お申し込みを取りやめる場合も、手続きは不要です。

ご不明な点がございましたら、お気軽にお問い合わせください。
`,
    html: layout(
      p(`${esc(app.companyName)} 様`) +
        p(`${PRODUCT_NAME}へのお申し込みありがとうございます。<br>お送りしていたお支払いリンクの有効期限（発行から24時間）が切れてしまいました。`) +
        p("お支払いがまだお済みでない場合は、下のボタンから、同じメールアドレスでもう一度お申し込みください。新しいお支払いリンクをお送りします。<br>（パスワードは最初に設定したもののまま変わりません）") +
        button(signupUrl, "申し込みページを開く") +
        detailTable([["プラン", app.planName || app.plan || "-"]]) +
        p("※すでにお支払いがお済みの場合は、このメールを破棄してください。<br>※お申し込みを取りやめる場合も、手続きは不要です。") +
        p(CONTACT_LINE)
    ),
  };
}

// ---- 継続課金の支払い失敗（本人宛て） ----
// hostedInvoiceUrl は Stripe の請求書ページ。そこで支払い方法の更新と再支払いができる。
function paymentFailedMail(app, info) {
  const loc = localizedMail("paymentFailed", app, { url: info.hostedInvoiceUrl || "" }, info.hostedInvoiceUrl || null, [info.amountLabel || "", info.nextAttemptLabel || ""]); if (loc) return loc;
  const rows = [["プラン", app.planName || app.plan || "-"]];
  if (info.amountLabel) rows.push(["請求金額", info.amountLabel]);
  if (info.nextAttemptLabel) rows.push(["次回の再請求予定", info.nextAttemptLabel]);
  return {
    to: app.email,
    subject: "お支払いを確認できませんでした（お支払い方法のご確認をお願いします）",
    text: `${app.companyName} 様

${PRODUCT_NAME}の月額料金のお支払いを確認できませんでした。
カードの有効期限切れや残高不足などが考えられます。

以下のページから、お支払い方法の更新とお支払いをお願いいたします。
${info.hostedInvoiceUrl ? `\n${info.hostedInvoiceUrl}\n` : ""}
${rows.map(([l, v]) => `${l}: ${v}`).join("\n")}

お支払いが確認できるまで、ご契約は停止状態となり、サイトの作成・公開などが
できなくなります。お支払いが完了すると、自動で通常の状態に戻ります。
このままお支払いが確認できない場合は、ご契約が終了することがあります。

ご不明な点がございましたら、お気軽にお問い合わせください。
`,
    html: layout(
      p(`${esc(app.companyName)} 様`) +
        p(`${PRODUCT_NAME}の月額料金のお支払いを確認できませんでした。<br>カードの有効期限切れや残高不足などが考えられます。`) +
        detailTable(rows) +
        (info.hostedInvoiceUrl
          ? p("下のボタンから、お支払い方法の更新とお支払いをお願いいたします。") + button(info.hostedInvoiceUrl, "お支払い方法を更新する")
          : p("お支払い方法の更新方法については、お問い合わせください。")) +
        p("お支払いが確認できるまで、ご契約は停止状態となり、サイトの作成・公開などができなくなります。お支払いが完了すると、自動で通常の状態に戻ります。<br>このままお支払いが確認できない場合は、ご契約が終了することがあります。") +
        p(CONTACT_LINE)
    ),
  };
}

// ---- 領収書（invoice.paid。本体契約分のみ、請求書ごとに1回） ----
function receiptMail(app, info) {
  const loc = localizedMail("receipt", app, {}, info.hostedInvoiceUrl || null, [info.amountLabel || "", info.invoiceNumber || "", info.paidLabel || "", info.invoicePdfUrl || ""]); if (loc) return loc;
  const rows = [["プラン", app.planName || app.plan || "-"]];
  if (info.amountLabel) rows.push(["お支払い金額", info.amountLabel]);
  if (info.invoiceNumber) rows.push(["請求書番号", info.invoiceNumber]);
  if (info.paidLabel) rows.push(["お支払い日", info.paidLabel]);
  return {
    to: app.email,
    subject: `領収書（${PRODUCT_NAME}）`,
    text: `${app.companyName} 様

${PRODUCT_NAME}の月額料金のお支払いありがとうございます。
以下の内容で領収いたしました。

${rows.map(([l, v]) => `${l}: ${v}`).join("\n")}
${info.hostedInvoiceUrl ? `\n請求書の確認はこちら:\n${info.hostedInvoiceUrl}\n` : ""}${info.invoicePdfUrl ? `\n領収書PDF:\n${info.invoicePdfUrl}\n` : ""}
ご不明な点がございましたら、お気軽にお問い合わせください。
`,
    html: layout(
      p(`${esc(app.companyName)} 様`) +
        p(`${PRODUCT_NAME}の月額料金のお支払いありがとうございます。<br>以下の内容で領収いたしました。`) +
        detailTable(rows) +
        (info.hostedInvoiceUrl ? button(info.hostedInvoiceUrl, "請求書を確認する") : "") +
        (info.invoicePdfUrl ? p(`領収書PDF: <a href="${esc(info.invoicePdfUrl)}">${esc(info.invoicePdfUrl)}</a>`) : "") +
        p(CONTACT_LINE)
    ),
  };
}

// ---- 契約終了（解約期間満了など、実際に終了した時） ----
function contractEndedMail(app, info) {
  const loc = localizedMail("contractEnded", app, {}, null, [info.endedLabel || "", info.deleteLabel || ""]); if (loc) return loc;
  return {
    to: app.email,
    subject: "ご契約が終了しました",
    text: `${app.companyName} 様

今まで${PRODUCT_NAME}をご利用頂き誠に有難う御座いました。
ご契約は${info.endedLabel ? `${info.endedLabel}をもって` : ""}終了しました。

サイトのデータは、契約終了後30日間保持し、${info.deleteLabel ? `${info.deleteLabel}頃に` : "その後"}削除します。
保持期間中に再度お申し込みいただければ、データはそのままご利用いただけます。

また機会が御座いましたら、何卒宜しくお願い申し上げます。
今後ともDX-taroをよろしくお願いします。

ご不明な点がございましたら、お気軽にお問い合わせください。
`,
    html: layout(
      p(`${esc(app.companyName)} 様`) +
        p(`今まで${PRODUCT_NAME}をご利用頂き誠に有難う御座いました。<br>ご契約は${info.endedLabel ? `${esc(info.endedLabel)}をもって` : ""}終了しました。`) +
        p(`サイトのデータは、契約終了後30日間保持し、${info.deleteLabel ? `${esc(info.deleteLabel)}頃に` : "その後"}削除します。<br>保持期間中に再度お申し込みいただければ、データはそのままご利用いただけます。`) +
        p("また機会が御座いましたら、何卒宜しくお願い申し上げます。<br>今後ともDX-taroをよろしくお願いします。") +
        p(CONTACT_LINE)
    ),
  };
}

// ---- 解約取り消し完了（本人宛て） ----
function cancelUndoneMail(app, nextBillingLabel) {
  const loc = localizedMail("cancelUndone", app, {}, null, [nextBillingLabel || ""]); if (loc) return loc;
  return {
    to: app.email,
    subject: "解約の取り消しが完了しました",
    text: `${app.companyName} 様

${PRODUCT_NAME}の解約予約を取り消しました。
ご契約はそのまま継続し、${nextBillingLabel ? `次回のお支払いは${nextBillingLabel}です。` : "通常どおり課金が続きます。"}

お心当たりがない場合は、お問い合わせください。

ご不明な点がございましたら、お気軽にお問い合わせください。
`,
    html: layout(
      p(`${esc(app.companyName)} 様`) +
        p(`${PRODUCT_NAME}の解約予約を取り消しました。<br>ご契約はそのまま継続し、${nextBillingLabel ? `次回のお支払いは${esc(nextBillingLabel)}です。` : "通常どおり課金が続きます。"}`) +
        p("お心当たりがない場合は、お問い合わせください。") +
        p(CONTACT_LINE)
    ),
  };
}

// ---- 独自ドメイン申し込みの受付（本人宛て） ----
function domainReceivedMail(req) {
  const name = req.companyName || req.contactName || "";
  const rows = [
    ["ドメイン", req.domain || "-"],
    ["取りたい名前", req.desired || "-"],
  ];
  if (req.siteName) rows.push(["サイト", req.siteName]);
  return {
    to: req.email,
    replyTo: MAIL_FROM_ADDRESS,
    subject: `独自ドメインのお申し込みを受け付けました（${req.domain || ""}）`,
    text: [
      name ? `${name} 様` : "独自ドメインのお申し込みありがとうございます。",
      "",
      "以下の内容で独自ドメインのお申し込みを受け付けました。",
      "取得と設定が完了しましたら、改めてメールでお知らせします。",
      "",
      ...rows.map(([l, v]) => `${l}: ${v}`),
      "",
      "※ご希望のドメインが取得できない場合は、改めてご相談させていただきます。",
      "",
      CONTACT_LINE,
      "",
    ].join("\n"),
    html: layout(
      p(name ? `${esc(name)} 様` : "独自ドメインのお申し込みありがとうございます。") +
        p("以下の内容で独自ドメインのお申し込みを受け付けました。<br>取得と設定が完了しましたら、改めてメールでお知らせします。") +
        detailTable(rows) +
        p("※ご希望のドメインが取得できない場合は、改めてご相談させていただきます。") +
        p(CONTACT_LINE)
    ),
  };
}

// ---- 独自ドメイン設定完了（本人宛て。運営が状態を done にした時に送る） ----
function domainCompletedMail(req) {
  const name = req.companyName || req.contactName || "";
  const rows = [["ドメイン", req.domain || "-"]];
  if (req.siteName) rows.push(["サイト", req.siteName]);
  return {
    to: req.email,
    replyTo: MAIL_FROM_ADDRESS,
    subject: `独自ドメインの設定が完了しました（${req.domain || ""}）`,
    text: [
      name ? `${name} 様` : "独自ドメインの設定が完了しました。",
      "",
      `独自ドメイン「${req.domain || ""}」の取得と設定が完了しました。`,
      req.domain ? `https://${req.domain}/ でサイトが表示されるかご確認ください。` : "",
      "",
      ...rows.map(([l, v]) => `${l}: ${v}`),
      "",
      "※反映まで少し時間がかかる場合があります。",
      "",
      CONTACT_LINE,
      "",
    ].join("\n"),
    html: layout(
      p(name ? `${esc(name)} 様` : "独自ドメインの設定が完了しました。") +
        p(`独自ドメイン「${esc(req.domain || "")}」の取得と設定が完了しました。${req.domain ? `<br>https://${esc(req.domain)}/ でサイトが表示されるかご確認ください。` : ""}`) +
        detailTable(rows) +
        p("※反映まで少し時間がかかる場合があります。") +
        p(CONTACT_LINE)
    ),
  };
}

module.exports = {
  sendMail,
  checkoutReminderMail,
  paymentFailedMail,
  receiptMail,
  contractEndedMail,
  cancelUndoneMail,
  domainReceivedMail,
  domainCompletedMail,
  cancelRequestMail,
  cancelCompletedMail,
  contactInquiryMail,
  contactAutoReplyMail,
  siteContactMail,
  siteContactAutoReplyMail,
  helpInquiryAutoReplyMail,
  receivedMail,
  checkoutMail,
  activatedMail,
  operatorSignupMail,
  helpInquiryMail,
  notifyOperator,
  notifyDomainRequest,
  operatorTestMail,
  sendOperatorTestNotification,
  formatAmount,
  OPERATOR_NOTIFY_TO,
  MAIL_FROM_ADDRESS,
  mailConfigured,
  PRODUCT_NAME,
  LOGIN_URL,
};
