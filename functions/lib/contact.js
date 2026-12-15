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

const DEFAULT_SETTINGS = { enabled: true, notifyEmail: "" };

// 自社サイト（DX-taroトップ／じぶんでサイト作成／お母さんのライスカレー全国版）のお問い合わせ受付。
// 宛先は info@dx-taro.com 固定。source はこの2つだけ受ける。
const SITE_CONTACT_TO = "info@dx-taro.com";
const SITE_CONTACT_SOURCES = {
  "dx-taro": "DX-taro",
  builder: "じぶんでサイト作成",
  curry: "お母さんのライスカレー",
  gyoza: "世界の餃子",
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
  };
}

// 設定の変更 { enabled?, notifyEmail? }。notifyEmail は空文字で未設定に戻せる
// （その場合はサイト所有者のメールアドレスへ届く）。
function validateSettings(body) {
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
  if (!errors.length && !Object.keys(value).length) {
    errors.push("変更する設定（enabled / notifyEmail）を送ってください。");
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
