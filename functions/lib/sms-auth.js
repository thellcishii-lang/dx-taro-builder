// 予約のSMS認証（電話番号へ認証コードを送る）。
// 料金は一通8円のデポジット式: 先にデポジット（前払い残高）を入れておき、
// 認証コードを1通送るごとに残高から8円引く。残高が足りなければ送らない。
// 実際のSMS送信事業者は未定のため、送信先は環境変数で差し替える形にしてある:
//   SMS_PROVIDER_URL     送信APIのURL（POST JSON { to, text }）
//   SMS_PROVIDER_API_KEY 送信APIのキー（Authorization: Bearer）
// 両方が設定されるまでは「事業者設定後に有効」で、認証は必須にならない
// （予約フォームは今まで通り受け付ける）。設定の入口・残高・課金の土台は先に用意する。
const crypto = require("crypto");

const SMS_AUTH_PRICE_YEN = 8; // 一通8円
const SMS_DEPOSIT_AMOUNTS = [800, 1600, 4000, 8000]; // 100通 / 200通 / 500通 / 1000通
const SMS_CODE_TTL_MS = 10 * 60 * 1000; // 認証コードの有効期限10分
const SMS_CODE_MAX_ATTEMPTS = 5; // コード入力の試行上限
const SMS_RESEND_COOLDOWN_MS = 60 * 1000; // 同じ電話番号への再送は60秒あける

function normalizePhone(input) {
  const phone = typeof input === "string" ? input.replace(/[\s-]/g, "") : "";
  return /^\+?\d{10,15}$/.test(phone) ? phone : null;
}

// デポジット入金額の検証。決まった金額（100通単位）だけ受け付ける。
function validateSmsDepositAmount(amount) {
  if (!SMS_DEPOSIT_AMOUNTS.includes(amount)) {
    return { ok: false, errors: [`デポジットは ${SMS_DEPOSIT_AMOUNTS.map(a => `${a}円`).join(" / ")} のどれかで入れてください。`] };
  }
  return { ok: true, value: amount, errors: [] };
}

function smsBalance(settings) {
  const v = settings && settings.smsDepositBalance;
  return Number.isInteger(v) && v > 0 ? v : 0;
}

// SMS認証の状態。active（予約時に認証が必須になる）のは、
// お店がオンにしていて、送信事業者が設定済みの時だけ。
function smsAuthState(settings, providerConfigured) {
  const enabled = !!(settings && settings.smsAuthEnabled === true);
  const balance = smsBalance(settings);
  return {
    enabled,
    providerConfigured: !!providerConfigured,
    active: enabled && !!providerConfigured,
    pricePerMessage: SMS_AUTH_PRICE_YEN,
    depositBalance: balance,
    remainingMessages: Math.floor(balance / SMS_AUTH_PRICE_YEN),
  };
}

function generateSmsCode(randomInt = crypto.randomInt) {
  return String(randomInt(0, 1000000)).padStart(6, "0");
}

// コードそのものは保存しない。サイト・電話番号と混ぜたハッシュだけ控える。
function hashSmsCode(siteId, phone, code) {
  return crypto.createHash("sha256").update(`${siteId}:${phone}:${code}`).digest("hex");
}
function smsCodeMatches(siteId, phone, code, expectedHash) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code) || typeof expectedHash !== "string") return false;
  const actual = Buffer.from(hashSmsCode(siteId, phone, code));
  const expected = Buffer.from(expectedHash);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

module.exports = {
  SMS_AUTH_PRICE_YEN, SMS_DEPOSIT_AMOUNTS, SMS_CODE_TTL_MS, SMS_CODE_MAX_ATTEMPTS, SMS_RESEND_COOLDOWN_MS,
  normalizePhone, validateSmsDepositAmount, smsBalance, smsAuthState,
  generateSmsCode, hashSmsCode, smsCodeMatches,
};
