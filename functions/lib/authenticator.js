// オーセンティケーター連携（TOTP・RFC 6238）。
// お客さん画面の控え（端末認証）だけだと機種変更で消えるため、任意で
// Google Authenticator 等に登録しておくと、新しい端末で会員コード＋
// 6桁コードを入れて控えを引き継げる。連携しなくても今まで通り使える。
const crypto = require("crypto");

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(buf) {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const clean = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, value = 0; const bytes = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(bytes);
}
function newTotpSecret() { return base32Encode(crypto.randomBytes(20)); }
function totpCode(secret, timeMs = Date.now(), stepSec = 30) {
  const counter = Math.floor(timeMs / 1000 / stepSec);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac("sha1", base32Decode(secret)).update(msg).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const code = ((digest[offset] & 0x7f) << 24) | (digest[offset + 1] << 16)
    | (digest[offset + 2] << 8) | digest[offset + 3];
  return String(code % 1000000).padStart(6, "0");
}
// 前後1ステップ（±30秒）まで許容。比較は定数時間。
function verifyTotp(secret, code, timeMs = Date.now()) {
  if (!secret || typeof code !== "string" || !/^\d{6}$/.test(code.trim())) return false;
  const given = Buffer.from(code.trim());
  for (const delta of [-30000, 0, 30000]) {
    const expected = Buffer.from(totpCode(secret, timeMs + delta));
    if (given.length === expected.length && crypto.timingSafeEqual(given, expected)) return true;
  }
  return false;
}
function otpauthUrl(secret, shopName, customerId) {
  const label = encodeURIComponent(`${shopName || "お店"}:${customerId}`);
  const issuer = encodeURIComponent(shopName || "DX-taro");
  return `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&digits=6&period=30`;
}
module.exports = { base32Encode, base32Decode, newTotpSecret, totpCode, verifyTotp, otpauthUrl };
