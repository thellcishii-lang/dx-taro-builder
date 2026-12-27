// お問い合わせメール機能の純粋ロジック（検証・形・スパム制限の判定）。
// サイトに付けたお問い合わせフォームから送られると、内部に保存し、
// 送信先メールアドレスへメールでも届く（送信は lib/mail.js の Zoho SMTP）。
// AI窓口には名前・件名・日時・未読/既読だけを渡す（メールアドレスと本文は渡さない）。

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_NAME = 100;
const MAX_SUBJECT = 200;
const MAX_MESSAGE = 5000;
// スパム対策: 同じ送信元（IPのハッシュ）からは10分に3件まで、
// サイト全体では1時間に30件まで。
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_PER_SENDER = 3;
const SITE_WINDOW_MS = 60 * 60 * 1000;
const RATE_MAX_PER_SITE = 30;

const DEFAULT_SETTINGS = { enabled: true, notifyEmail: "", imap: null,
  autoReply: { enabled: false, subject: "", body: "" } };

// 自動返信: フォーム送信者へその場で返す受付メール。文面の {name} {siteName}
// {subject} {message} は送信内容に置き換わる。空欄なら既定文面を使う。
const AUTO_REPLY_DEFAULT_SUBJECT = "お問い合わせを受け付けました";
const AUTO_REPLY_DEFAULT_BODY = "{name} 様\n\n{siteName} へお問い合わせいただきありがとうございます。\n以下の内容で受け付けました。担当より改めてご連絡いたします。\n\n---- お問い合わせ内容 ----\n{message}\n------------------------\n\n※このメールは自動送信です。";
function autoReplyShape(src) {
  const ar = src && typeof src === "object" ? src : {};
  return {
    enabled: ar.enabled === true,
    subject: clean(ar.subject, 200),
    body: typeof ar.body === "string" ? ar.body.trim().slice(0, 2000) : "",
  };
}
function validateAutoReply(ar) {
  if (ar == null) return { ok: true, value: { enabled: false, subject: "", body: "" } };
  if (typeof ar !== "object") return { ok: false, errors: ["autoReply はオブジェクトで送ってください。"] };
  const errors = [];
  if ("enabled" in ar && typeof ar.enabled !== "boolean") errors.push("autoReply.enabled は true / false で送ってください。");
  if (typeof ar.subject === "string" && ar.subject.trim().length > 200) errors.push("自動返信の件名は200文字までです。");
  if (typeof ar.body === "string" && ar.body.trim().length > 2000) errors.push("自動返信の文面は2000文字までです。");
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: autoReplyShape(ar) };
}

// サイト毎メールアドレスのIMAP（受信）接続情報。受信先アドレス（notifyEmail）とは別に、
// その受信箱へIMAPで繋ぐためのサーバー情報を持つ。パスワードはここには入れない
// （書き込み専用で別ドキュメントに置き、設定の読み出し・AI窓口には絶対に返さない）。
const IMAP_HOST_RE = /^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/;
function imapShape(src, hasPassword) {
  const im = src && typeof src === "object" ? src : null;
  if (!im || typeof im.host !== "string" || !IMAP_HOST_RE.test(im.host.trim())) return null;
  const port = Number(im.port);
  return {
    host: im.host.trim().toLowerCase(),
    port: port === 143 || port === 993 ? port : 993,
    secure: im.secure !== false,
    username: clean(im.username, 254),
    mailbox: clean(im.mailbox, 100) || "INBOX",
    hasPassword: hasPassword === true,
  };
}
function validateImap(im) {
  // null / 空ホストは「IMAP設定なし」に戻す
  if (im == null || (typeof im === "object" && !clean(im.host, 253))) return { ok: true, value: null };
  if (typeof im !== "object") return { ok: false, errors: ["imap はオブジェクトで送ってください。"] };
  const errors = [];
  const host = clean(im.host, 253).toLowerCase();
  if (!IMAP_HOST_RE.test(host) || host === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    errors.push("IMAPサーバーのホスト名が正しくありません（例: imap.example.com）。");
  }
  const port = im.port == null || im.port === "" ? 993 : Number(im.port);
  if (port !== 993 && port !== 143) errors.push("IMAPのポートは 993（SSL）か 143 で送ってください。");
  const username = clean(im.username, 254);
  if (!username) errors.push("IMAPのユーザー名（メールアドレス）を入れてください。");
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: {
    host, port, secure: im.secure !== false && port !== 143 ? true : im.secure === true,
    username, mailbox: clean(im.mailbox, 100) || "INBOX",
  } };
}

// 自社サイト（DX-taroトップ／じぶんでサイト作成／全国版4シリーズ）のお問い合わせ受付。
// 宛先は info@dx-taro.com と dxtaro90@gmail.com 固定（2026-12-27 ユーザー指示）。
// source は下記だけ受ける。
const SITE_CONTACT_TO = ["info@dx-taro.com", "dxtaro90@gmail.com"];
const SITE_CONTACT_SOURCES = {
  "dx-taro": "DX-taro",
  builder: "じぶんでサイト作成",
  maruhachi: "八百屋まる八",
  curry: "お母さんのライスカレー",
  gyoza: "世界の餃子",
  kushiyaki: "世界の串焼き",
};

function siteContactSourceLabel(source) {
  return SITE_CONTACT_SOURCES[String(source || "")] || null;
}

function clean(v, max) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function settingsShape(d) {
  const src = d || {};
  return {
    // 未設定はオン（AIがフォームを置けばそのまま受け付けられる）。
    // 明示的に false の時だけオフ。
    enabled: src.enabled !== false,
    notifyEmail: typeof src.notifyEmail === "string" && EMAIL_RE.test(src.notifyEmail.trim())
      ? src.notifyEmail.trim().toLowerCase() : "",
    imap: imapShape(src.imap, src.imapHasPassword === true),
    autoReply: autoReplyShape(src.autoReply),
  };
}

// 設定の変更 { enabled?, notifyEmail?, imap?, imapPassword? }。
// notifyEmail は空文字で未設定に戻せる（その場合はサイト所有者のメールアドレスへ届く）。
// imapPassword はコンソール（所有者）からだけ受け付ける書き込み専用。空文字は変更なし、
// null は保存済みパスワードの削除。AI窓口からは受け付けない（allowImapPassword=false）。
function validateSettings(body, { allowImapPassword = false } = {}) {
  const b = body || {};
  const errors = [];
  const value = {};
  if ("enabled" in b) {
    if (typeof b.enabled !== "boolean") errors.push("enabled は true / false で送ってください。");
    else value.enabled = b.enabled;
  }
  if ("notifyEmail" in b) {
    const email = clean(b.notifyEmail, 254).toLowerCase();
    if (email && !EMAIL_RE.test(email)) errors.push("送信先メールアドレスの形式が正しくありません。");
    else value.notifyEmail = email;
  }
  if ("imap" in b) {
    const v = validateImap(b.imap);
    if (!v.ok) errors.push(...v.errors);
    else value.imap = v.value;
  }
  if ("autoReply" in b) {
    const v = validateAutoReply(b.autoReply);
    if (!v.ok) errors.push(...v.errors);
    else value.autoReply = v.value;
  }
  if ("imapPassword" in b) {
    if (!allowImapPassword) errors.push("IMAPパスワードは管理画面からだけ設定できます。");
    else if (b.imapPassword === null) value.imapPassword = null;
    else if (typeof b.imapPassword !== "string" || b.imapPassword.length > 200) {
      errors.push("IMAPパスワードが正しくありません。");
    } else if (b.imapPassword) value.imapPassword = b.imapPassword;
  }
  if (!errors.length && !Object.keys(value).length) {
    errors.push("変更する設定（enabled / notifyEmail / imap / autoReply）を送ってください。");
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

// フォーム送信の検証。honeypot（人間には見えない欄）に値が入っていたら
// bot とみなし、成功したふりをして保存も送信もしない（呼び出し側で判定）。
function validateSubmission(body) {
  const b = body || {};
  if (clean(b.website, 200) || clean(b.fax, 200)) return { ok: true, honeypot: true, value: null };
  const errors = [];
  const name = clean(b.name, MAX_NAME);
  const email = clean(b.email, 254).toLowerCase();
  const subject = clean(b.subject, MAX_SUBJECT);
  const message = clean(b.message, MAX_MESSAGE);
  if (!name) errors.push("お名前を入力してください。");
  if (!email || !EMAIL_RE.test(email)) errors.push("メールアドレスを正しく入力してください。");
  if (!message) errors.push("お問い合わせ内容を入力してください。");
  if (typeof b.message === "string" && b.message.trim().length > MAX_MESSAGE) {
    errors.push(`お問い合わせ内容は${MAX_MESSAGE}文字までです。`);
  }
  return errors.length
    ? { ok: false, errors }
    : { ok: true, honeypot: false, value: { name, email, subject, message } };
}

// 連続送信の判定。recentSenderMs / recentSiteMs は直近の受付時刻（ミリ秒）の一覧。
function rateLimited({ recentSenderMs = [], recentSiteMs = [], nowMs }) {
  const now = typeof nowMs === "number" ? nowMs : Date.now();
  const sender = recentSenderMs.filter((t) => typeof t === "number" && now - t < RATE_WINDOW_MS).length;
  if (sender >= RATE_MAX_PER_SENDER) return true;
  const site = recentSiteMs.filter((t) => typeof t === "number" && now - t < SITE_WINDOW_MS).length;
  return site >= RATE_MAX_PER_SITE;
}

// 所有者（POSレジ画面）向けの形。本文もメールアドレスも含む。
function inquiryShape(id, d, isoTime) {
  const iso = typeof isoTime === "function" ? isoTime : (v) => (v && v.toDate ? v.toDate().toISOString() : null);
  return {
    id,
    name: d.name || "",
    email: d.email || "",
    subject: d.subject || "",
    message: d.message || "",
    status: d.status === "read" ? "read" : "unread",
    mailSent: d.mailSent === true,
    autoReplySent: d.autoReplySent === true,
    createdAt: iso(d.createdAt),
    readAt: iso(d.readAt),
  };
}

// AI窓口向けの形。名前・件名・日時・未読/既読だけ。
// メールアドレスと本文は渡さない（中身は所有者がPOSレジ画面／メールで読む）。
function aiInquiryShape(id, d, isoTime) {
  const s = inquiryShape(id, d, isoTime);
  return { id: s.id, name: s.name, subject: s.subject, status: s.status, createdAt: s.createdAt };
}

module.exports = {
  EMAIL_RE,
  MAX_NAME,
  MAX_SUBJECT,
  MAX_MESSAGE,
  RATE_WINDOW_MS,
  RATE_MAX_PER_SENDER,
  SITE_WINDOW_MS,
  RATE_MAX_PER_SITE,
  DEFAULT_SETTINGS,
  imapShape,
  validateImap,
  AUTO_REPLY_DEFAULT_SUBJECT,
  AUTO_REPLY_DEFAULT_BODY,
  autoReplyShape,
  validateAutoReply,
  SITE_CONTACT_TO,
  SITE_CONTACT_SOURCES,
  siteContactSourceLabel,
  settingsShape,
  validateSettings,
  validateSubmission,
  rateLimited,
  inquiryShape,
  aiInquiryShape,
};
