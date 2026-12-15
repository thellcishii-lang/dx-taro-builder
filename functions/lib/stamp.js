// スタンプ＋プッシュ通知（＋クーポンフルセット）の純粋ロジック。
// 料金（2026-12-15決定）: スタンプ＋プッシュ通知 月1,000円（税別）、
// クーポン機能満載フルセット 月3,800円（税別）。ライトプラン等への別料金オプション。
// 今はpush-taroと離して売る。将来push-taroの上にくっつけられるよう、
// お客さん・購読・送信履歴の形はサイト単位で独立に持つ（push-taro側へ移せる形）。
//
// 不正防止の考え方:
// - 店頭QRには店ごとの秘密鍵で署名したコードが入る。写真で使い回されても
//   「1人のお客さんは1日1個まで」で止まる。コードは店側で作り直せる
//   （作り直すと古い印刷QRは使えなくなる）。
// - その場用QRは日付入り署名で、その日だけ有効（店頭に表示して読み取らせる用）。
// - お客さんの識別は匿名ID＋秘密トークン（サーバーはハッシュだけ持つ）。
//   個人情報（名前・メール・電話）は持たない。AI窓口にも出さない。
const crypto = require("node:crypto");

// ---- オプション料金 ----
const STAMP_OPTIONS = {
  stamp: {
    id: "stamp",
    name: "スタンプ＋プッシュ通知",
    priceYenExTax: 1000,
    priceLabel: "月額 1,000円（税別）",
    priceEnv: "STRIPE_PRICE_ID_STAMP",
    coupon: false,
  },
  full: {
    id: "full",
    name: "スタンプ＋プッシュ通知＋クーポンフルセット",
    priceYenExTax: 3800,
    priceLabel: "月額 3,800円（税別）",
    priceEnv: "STRIPE_PRICE_ID_STAMP_FULL",
    coupon: true,
  },
};
function stampOption(tier) { return STAMP_OPTIONS[tier] || null; }
function stampOptionPriceId(tier) {
  const o = stampOption(tier);
  return o ? (process.env[o.priceEnv] || null) : null;
}
function stampTierForPrice(price) {
  for (const o of Object.values(STAMP_OPTIONS)) {
    if (process.env[o.priceEnv] && process.env[o.priceEnv] === price) return o.id;
  }
  return null;
}
// 利用できる段（null / "stamp" / "full"）。
// settings.stampPlanStatus が active の時だけ段が効く。
// 運営者自身など課金ゲート対象外（billingStatus が無い）アカウントは
// ドッグフード用にフルセット相当（他のお店機能と同じ扱い）。
function entitledTier(settings, ownerUser) {
  const s = settings || {};
  if (s.stampPlanStatus === "active" && stampOption(s.stampPlan)) return s.stampPlan;
  if (ownerUser && !("billingStatus" in ownerUser)) return "full";
  return null;
}
function tierAllowsCoupon(tier) { return !!(tier && STAMP_OPTIONS[tier] && STAMP_OPTIONS[tier].coupon); }

// ---- 設定 ----
const STAMP_GOAL_MIN = 2;
const STAMP_GOAL_MAX = 60;
const STAMP_KIND_MAX = 60;
const DEFAULT_STAMP_SETTINGS = {
  stampEnabled: false,
  stampGoal: 12, // 集める数
  stampRewardText: "好きな餃子1皿無料", // 特典（店が書き換える）
  stampCouponValidDays: 60, // 達成クーポンの有効日数（フルセット）
  stampDesign: {
    color: "#c0392b", // スタンプの色
    text: "済", // スタンプの中の文字（短く）
    imageUrl: "", // スタンプ画像（任意。あれば文字より優先）
    title: "スタンプカード", // お客さん画面の見出し
    kinds: [], // 種類 [{id,label,color?,text?,imageUrl?}]。複数あると日替わりで回る
  },
  stampPlan: null, // 契約中の段（サーバーだけが書く）
  stampPlanStatus: null, // active / cancelled / past_due（サーバーだけが書く）
};

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
function isHttpUrlOrPath(v) {
  return typeof v === "string" && (/^https:\/\//.test(v) || /^\//.test(v)) && v.length <= 500;
}
function validateStampKinds(input) {
  if (!Array.isArray(input) || input.length > STAMP_KIND_MAX) {
    return { ok: false, errors: [`スタンプの種類（stampDesign.kinds）は0〜${STAMP_KIND_MAX}件の配列で送ってください。`] };
  }
  const kinds = []; const ids = new Set(); const errors = [];
  input.forEach((raw, i) => {
    const label = raw && typeof raw.label === "string" ? raw.label.trim() : "";
    if (!label || label.length > 30) { errors.push(`スタンプの種類名（label）は1〜30字で送ってください（${i + 1}件目）。`); return; }
    let id = raw && typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id) id = `k${i + 1}`;
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) { errors.push(`スタンプの種類ID（id）は英数字・-・_ で40字までです（${label}）。`); return; }
    if (ids.has(id)) { errors.push(`スタンプの種類ID「${id}」が重複しています。`); return; }
    ids.add(id);
    const kind = { id, label };
    if (raw.color !== undefined && raw.color !== null && raw.color !== "") {
      if (!COLOR_RE.test(raw.color)) { errors.push(`スタンプの色（color）は #rrggbb 形式で送ってください（${label}）。`); return; }
      kind.color = raw.color.toLowerCase();
    }
    if (raw.text !== undefined && raw.text !== null && raw.text !== "") {
      if (typeof raw.text !== "string" || raw.text.trim().length > 6) { errors.push(`スタンプの中の文字（text）は6字までです（${label}）。`); return; }
      kind.text = raw.text.trim();
    }
    if (raw.imageUrl !== undefined && raw.imageUrl !== null && raw.imageUrl !== "") {
      if (!isHttpUrlOrPath(raw.imageUrl)) { errors.push(`スタンプ画像（imageUrl）は https:// か / で始まるURLで送ってください（${label}）。`); return; }
      kind.imageUrl = raw.imageUrl;
    }
    kinds.push(kind);
  });
  return { ok: !errors.length, value: kinds, errors };
}
function validateStampDesign(input, current) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["スタンプのデザイン（stampDesign）は { color?, text?, imageUrl?, title?, kinds? } の形で送ってください。"] };
  }
  const base = resolveStampDesign(current);
  const out = { ...base }; const errors = [];
  if (input.color !== undefined) {
    if (!COLOR_RE.test(input.color || "")) errors.push("スタンプの色（stampDesign.color）は #rrggbb 形式で送ってください。");
    else out.color = input.color.toLowerCase();
  }
  if (input.text !== undefined) {
    if (typeof input.text !== "string" || !input.text.trim() || input.text.trim().length > 6) {
      errors.push("スタンプの中の文字（stampDesign.text）は1〜6字で送ってください（例: 済、餃、★）。");
    } else out.text = input.text.trim();
  }
  if (input.imageUrl !== undefined) {
    if (input.imageUrl === null || input.imageUrl === "") out.imageUrl = "";
    else if (!isHttpUrlOrPath(input.imageUrl)) errors.push("スタンプ画像（stampDesign.imageUrl）は https:// か / で始まるURLで送ってください（空文字で画像なし）。");
    else out.imageUrl = input.imageUrl;
  }
  if (input.title !== undefined) {
    if (typeof input.title !== "string" || !input.title.trim() || input.title.trim().length > 40) {
      errors.push("お客さん画面の見出し（stampDesign.title）は1〜40字で送ってください。");
    } else out.title = input.title.trim();
  }
  if (input.kinds !== undefined) {
    const v = validateStampKinds(input.kinds);
    if (!v.ok) errors.push(...v.errors); else out.kinds = v.value;
  }
  return { ok: !errors.length, value: out, errors };
}
function resolveStampDesign(design) {
  const d = design && typeof design === "object" ? design : {};
  const def = DEFAULT_STAMP_SETTINGS.stampDesign;
  const kinds = validateStampKinds(Array.isArray(d.kinds) ? d.kinds : []);
  return {
    color: COLOR_RE.test(d.color || "") ? d.color.toLowerCase() : def.color,
    text: typeof d.text === "string" && d.text.trim() ? d.text.trim().slice(0, 6) : def.text,
    imageUrl: isHttpUrlOrPath(d.imageUrl) ? d.imageUrl : "",
    title: typeof d.title === "string" && d.title.trim() ? d.title.trim().slice(0, 40) : def.title,
    kinds: kinds.ok ? kinds.value : [],
  };
}
// 設定のうちスタンプ分だけを解決する（不正な保存値は既定に寄せる）
function resolveStampSettings(settings) {
  const s = settings || {};
  const goal = Number.isInteger(s.stampGoal) ? s.stampGoal : DEFAULT_STAMP_SETTINGS.stampGoal;
  const validDays = Number.isInteger(s.stampCouponValidDays) ? s.stampCouponValidDays : DEFAULT_STAMP_SETTINGS.stampCouponValidDays;
  return {
    stampEnabled: s.stampEnabled === true,
    stampGoal: Math.min(STAMP_GOAL_MAX, Math.max(STAMP_GOAL_MIN, goal)),
    stampRewardText: typeof s.stampRewardText === "string" && s.stampRewardText.trim()
      ? s.stampRewardText.trim().slice(0, 100) : DEFAULT_STAMP_SETTINGS.stampRewardText,
    stampCouponValidDays: Math.min(365, Math.max(1, validDays)),
    stampDesign: resolveStampDesign(s.stampDesign),
    stampPlan: stampOption(s.stampPlan) ? s.stampPlan : null,
    stampPlanStatus: ["active", "cancelled", "past_due"].includes(s.stampPlanStatus) ? s.stampPlanStatus : null,
  };
}
// validateSettings（lib/shop.js）から呼ぶ。送られた分だけ検証して out に入れる。
function validateStampSettingsPatch(body, currentSettings) {
  const b = body || {}; const out = {}; const errors = [];
  if (b.stampEnabled !== undefined) {
    if (typeof b.stampEnabled !== "boolean") errors.push("stampEnabled は true / false で送ってください。");
    else out.stampEnabled = b.stampEnabled;
  }
  if (b.stampGoal !== undefined) {
    if (!Number.isInteger(b.stampGoal) || b.stampGoal < STAMP_GOAL_MIN || b.stampGoal > STAMP_GOAL_MAX) {
      errors.push(`集める数（stampGoal）は${STAMP_GOAL_MIN}〜${STAMP_GOAL_MAX}の整数で送ってください。`);
    } else out.stampGoal = b.stampGoal;
  }
  if (b.stampRewardText !== undefined) {
    if (typeof b.stampRewardText !== "string" || !b.stampRewardText.trim() || b.stampRewardText.trim().length > 100) {
      errors.push("特典（stampRewardText）は1〜100字で送ってください（例: 好きな餃子1皿無料）。");
    } else out.stampRewardText = b.stampRewardText.trim();
  }
  if (b.stampCouponValidDays !== undefined) {
    if (!Number.isInteger(b.stampCouponValidDays) || b.stampCouponValidDays < 1 || b.stampCouponValidDays > 365) {
      errors.push("クーポンの有効日数（stampCouponValidDays）は1〜365の整数で送ってください。");
    } else out.stampCouponValidDays = b.stampCouponValidDays;
  }
  if (b.stampDesign !== undefined) {
    const v = validateStampDesign(b.stampDesign, currentSettings && currentSettings.stampDesign);
    if (!v.ok) errors.push(...v.errors); else out.stampDesign = v.value;
  }
  return { ok: !errors.length, value: out, errors };
}

// 今日のスタンプの種類。種類が複数あれば日付で回す（例: 12か国を日替わり）。
// 種類が無ければ null（デザインの色・文字・画像そのまま）。
function kindForDate(design, dateStr) {
  const kinds = (design && design.kinds) || [];
  if (!kinds.length) return null;
  const days = Math.floor(Date.parse(`${dateStr}T00:00:00Z`) / 86400000);
  return kinds[((days % kinds.length) + kinds.length) % kinds.length];
}

// ---- コード（QRの中身）の署名 ----
// secret は店ごとにサーバーだけが持つ（stampPrivate/current）。
// print: 印刷して貼る店頭QR用（作り直すまで有効）
// daily: その日だけ有効な、その場表示用QR
function signCode(secret, siteId, kind, dateStr) {
  const msg = kind === "daily" ? `${siteId}:daily:${dateStr}` : `${siteId}:print`;
  return crypto.createHmac("sha256", secret).update(msg).digest("base64url").slice(0, 24);
}
function verifyCode(secret, siteId, code, todayStr, yesterdayStr) {
  if (!secret || typeof code !== "string" || !code) return null;
  const candidates = [
    ["print", signCode(secret, siteId, "print")],
    ["daily", signCode(secret, siteId, "daily", todayStr)],
    // 日付が変わった直後の読み取りでも通るよう、前日分も受け付ける
    ["daily", signCode(secret, siteId, "daily", yesterdayStr)],
  ];
  for (const [kind, expected] of candidates) {
    const a = Buffer.from(code); const b = Buffer.from(expected);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return kind;
  }
  return null;
}
function newSecret() { return crypto.randomBytes(32).toString("base64url"); }

// ---- お客さん（匿名） ----
function newCustomer() {
  return {
    customerId: `c_${crypto.randomBytes(12).toString("base64url")}`,
    token: crypto.randomBytes(24).toString("base64url"),
  };
}
function hashToken(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}
function tokenMatches(token, hash) {
  if (!token || !hash) return false;
  const a = Buffer.from(hashToken(token)); const b = Buffer.from(String(hash));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function isCustomerId(v) { return typeof v === "string" && /^c_[A-Za-z0-9_-]{10,40}$/.test(v); }

// ---- クーポン（達成分。商品に付く既存クーポンとは別物） ----
const COUPON_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 紛らわしい文字を除く
function newCouponCode() {
  const bytes = crypto.randomBytes(8);
  let code = "";
  for (const byte of bytes) code += COUPON_CODE_ALPHABET[byte % COUPON_CODE_ALPHABET.length];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}
function normalizeCouponCode(v) {
  if (typeof v !== "string") return null;
  const raw = v.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (raw.length !== 8) return null;
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}
function couponState(coupon, todayStr) {
  if (!coupon) return null;
  if (coupon.status === "used") return "used";
  if (coupon.validUntil && todayStr > coupon.validUntil) return "expired";
  return "issued";
}

// ---- プッシュ通知 ----
function validatePushMessage(body) {
  const b = body || {}; const errors = [];
  const title = typeof b.title === "string" ? b.title.trim() : "";
  const text = typeof b.body === "string" ? b.body.trim() : "";
  let url = typeof b.url === "string" ? b.url.trim() : "";
  if (!title || title.length > 60) errors.push("通知のタイトル（title）は1〜60字で送ってください。");
  if (!text || text.length > 200) errors.push("通知の本文（body）は1〜200字で送ってください。");
  if (url && !(/^https:\/\//.test(url) || /^\//.test(url)) || url.length > 500) {
    errors.push("通知のリンク（url）は https:// か / で始まるURLで送ってください（任意）。");
    url = "";
  }
  return { ok: !errors.length, value: { title, body: text, url: url || null }, errors };
}
function validatePushSubscription(body) {
  const b = body || {};
  const sub = b.subscription && typeof b.subscription === "object" ? b.subscription : b;
  const endpoint = typeof sub.endpoint === "string" ? sub.endpoint : "";
  const keys = sub.keys && typeof sub.keys === "object" ? sub.keys : {};
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000
      || typeof keys.p256dh !== "string" || !keys.p256dh || keys.p256dh.length > 300
      || typeof keys.auth !== "string" || !keys.auth || keys.auth.length > 100) {
    return { ok: false, errors: ["プッシュ購読（subscription: { endpoint, keys: { p256dh, auth } }）を送ってください。"] };
  }
  return { ok: true, value: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }, errors: [] };
}
function subscriptionId(endpoint) {
  return crypto.createHash("sha256").update(String(endpoint)).digest("hex").slice(0, 40);
}
// VAPID設定（env）。秘密鍵は functions/.env か Secret Manager に置く。コードに書かない。
function vapidConfig() {
  const publicKey = process.env.VAPID_PUBLIC_KEY || null;
  const privateKey = process.env.VAPID_PRIVATE_KEY || null;
  const subject = process.env.VAPID_SUBJECT || "mailto:admin@agent-partners.space";
  return { publicKey, privateKey, subject, configured: !!(publicKey && privateKey) };
}

module.exports = {
  STAMP_OPTIONS, stampOption, stampOptionPriceId, stampTierForPrice,
  entitledTier, tierAllowsCoupon,
  DEFAULT_STAMP_SETTINGS, STAMP_GOAL_MIN, STAMP_GOAL_MAX,
  validateStampKinds, validateStampDesign, resolveStampDesign,
  resolveStampSettings, validateStampSettingsPatch, kindForDate,
  signCode, verifyCode, newSecret,
  newCustomer, hashToken, tokenMatches, isCustomerId,
  newCouponCode, normalizeCouponCode, couponState,
  validatePushMessage, validatePushSubscription, subscriptionId, vapidConfig,
};
