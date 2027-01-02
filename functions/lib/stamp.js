// サイト毎オプション（スタンプ／プッシュ通知／クーポン／チャット／メニューページ／セット）の純粋ロジック。
// 料金（税別月額・サイト毎、元の決定形）: スタンプ700円、プッシュ通知1,800円、
// クーポン11 3,000円、セット（スタンプ＋クーポン＋プッシュ＋チャット）5,000円。
// チャットは店とお客さんだけの形で料金未定（表示は1,500円・見直し中）。
// 転送クレジット（登録者・配信無制限、読み取り量で測る）は lib/transfer-credit.js。
// 将来push-taroの上にくっつけられるよう、お客さん・購読・送信履歴・チャットの形は
// サイト単位で独立に持つ（push-taro側へ移せる形）。
//
// 不正防止の考え方:
// - 店頭QRには店ごとの秘密鍵で署名したコードが入る。写真で使い回されても
//   「QRでは1日1回まで」＋1日上限（stampDailyLimit、既定1個）で止まる。コードは店側で作り直せる
//   （作り直すと古い印刷QRは使えなくなる）。
// - その場用QRは日付入り署名で、その日だけ有効（店頭に表示して読み取らせる用）。
// - お客さんの識別は匿名ID＋秘密トークン（サーバーはハッシュだけ持つ）。
//   個人情報（名前・メール・電話）は持たない。AI窓口にも出さない。
const crypto = require("node:crypto");

// ---- オプション料金（サイト毎・税別月額）----
// 機能は4つ（stamp / push / coupon / chat）。バラ契約は機能ごとに単体で効き、
// セット（full）はスタンプ・クーポン・プッシュ・チャットの4機能。push-taro（3,800円）より高いが、お客さん画面を編集できる分この価格。
// 価格IDは env（税込額でStripeに作る: スタンプ770円／通知1,980円／チャット1,650円／
// クーポン11 3,300円／セット5,500円）。
// 価格IDは秘密情報ではないので defaultPriceId にコード既定値を持てる。
// 環境変数があれば上書きが勝つ。プッシュ通知の料金は2026-12-28にStripe本番で
// 作成し defaultPriceId に書いた（.env 依存で静かに準備中に戻らないため）。
// スタンプ・クーポン11・チャット・セットも2026-12-28にStripe本番で価格を作り defaultPriceId に書いた。
// 既定値も env も無いオプションは申し込めない（画面では「準備中」）。
// 開始するものから comingSoon を外す（2026-12-28: プッシュ通知・スタンプ・クーポン11・チャット・セットを開始）。
// 実装・ゲート・送信コードは残し、運営自社（課金対象外）のドッグフードは可。
const OPTION_FEATURES = ["stamp", "push", "coupon", "chat"];
const STAMP_OPTIONS = {
  stamp: {
    id: "stamp", name: "スタンプ", features: ["stamp"], comingSoon: false,
    priceYenExTax: 700, priceYenInTax: 770,
    priceLabel: "月額 700円（税別）", priceEnv: "STRIPE_PRICE_ID_STAMP",
    defaultPriceId: "price_1Ut4ZgFyfbGzxpuyBCDzGXXr",
  },
  push: {
    id: "push", name: "プッシュ通知", features: ["push"], comingSoon: false,
    priceYenExTax: 1800, priceYenInTax: 1980,
    priceLabel: "月額 1,800円（税別）", priceEnv: "STRIPE_PRICE_ID_PUSH",
    defaultPriceId: "price_1Ut4ZkFyfbGzxpuyO0tOkcVO",
  },
  coupon: {
    id: "coupon", name: "クーポン11", features: ["coupon"], comingSoon: false,
    priceYenExTax: 3000, priceYenInTax: 3300,
    priceLabel: "月額 3,000円（税別）", priceEnv: "STRIPE_PRICE_ID_COUPON",
    defaultPriceId: "price_1Ut4ZlFyfbGzxpuyGl1269Yq",
  },
  chat: {
    id: "chat", name: "チャット", features: ["chat"], comingSoon: false,
    priceYenExTax: 1500, priceYenInTax: 1650,
    priceLabel: "月額 1,500円（税別・料金は見直し中）", priceEnv: "STRIPE_PRICE_ID_CHAT", priceUndecided: true,
    defaultPriceId: "price_1UrTGJFyfbGzxpuypfqoB6JH",
  },
  // メニューページ: 価格未決定・準備中。セットには含めない（バラ合計にも入れない）。
  // 価格が決まったら priceYenExTax/InTax と priceLabel を入れて comingSoon を外す。
  menu: {
    id: "menu", name: "メニューページ", features: ["menu"], comingSoon: true,
    priceYenExTax: null, priceYenInTax: null,
    priceLabel: "価格未定", priceEnv: "STRIPE_PRICE_ID_MENU", defaultPriceId: null,
  },
  // 転送量追加: 転送枠（1サイト30GB/月×サイト数、アカウント合算）に足す。
  // セットには含めない（menu と同じ）。旧transfer50は置き換え。
  // 2027-01-01にStripe本番で価格を作成し販売開始（税込1,980円／4,950円）。
  transfer30: {
    id: "transfer30", name: "転送量追加30GB", features: ["transfer"], comingSoon: false,
    priceYenExTax: 1800, priceYenInTax: 1980,
    priceLabel: "月額 1,800円（税別）", priceEnv: "STRIPE_PRICE_ID_TRANSFER30",
    defaultPriceId: "price_1Ut51XFyfbGzxpuyxxMmPQa8",
  },
  transfer100: {
    id: "transfer100", name: "転送量追加100GB", features: ["transfer"], comingSoon: false,
    priceYenExTax: 4500, priceYenInTax: 4950,
    priceLabel: "月額 4,500円（税別）", priceEnv: "STRIPE_PRICE_ID_TRANSFER100",
    defaultPriceId: "price_1Ut51YFyfbGzxpuyvXCxDKHn",
  },
  full: {
    id: "full", name: "セット（スタンプ＋クーポン＋プッシュ通知＋チャット）", comingSoon: false,
    features: ["stamp", "coupon", "push", "chat"],
    priceYenExTax: 5000, priceYenInTax: 5500,
    priceLabel: "月額 5,000円（税別）", priceEnv: "STRIPE_PRICE_ID_FULL",
    defaultPriceId: "price_1Ut4ZnFyfbGzxpuymZvmvjLW",
    // 旧env名（STRIPE_PRICE_ID_STAMP_FULL）は互換で読むだけ。表示・新規設定はFULLに統一。
    legacyPriceEnv: "STRIPE_PRICE_ID_STAMP_FULL",
  },
};
const OPTION_IDS = Object.keys(STAMP_OPTIONS);
// セットに含まれる4機能のバラ合計（700+3,000+1,800+1,500=7,000円）。セットは5,000円。
const OPTIONS_SUM_YEN_EX_TAX = STAMP_OPTIONS.full.features
  .reduce((a, f) => a + STAMP_OPTIONS[f].priceYenExTax, 0);
function stampOption(id) { return STAMP_OPTIONS[id] || null; }
function stampOptionPriceId(id) {
  const o = stampOption(id);
  if (!o) return null;
  return process.env[o.priceEnv]
    || (o.legacyPriceEnv ? process.env[o.legacyPriceEnv] : null)
    || o.defaultPriceId
    || null;
}
function stampTierForPrice(price) {
  if (!price) return null;
  for (const o of Object.values(STAMP_OPTIONS)) {
    if (process.env[o.priceEnv] === price) return o.id;
    if (o.legacyPriceEnv && process.env[o.legacyPriceEnv] === price) return o.id;
    if (o.defaultPriceId && o.defaultPriceId === price) return o.id;
  }
  return null;
}
// 契約中オプション集合の解決。settings.options = { stamp: {status, subscriptionId}, ... }
// （サーバーだけが書く）。旧形式 stampPlan / stampPlanStatus も読める:
// 旧 stamp（スタンプ＋通知1,000円）= stamp＋push、旧 full = full。
// 新形式に同じオプションがあれば新形式を優先する（移行後の二重判定を防ぐ）。
const OPTION_STATUSES = ["active", "cancelled", "past_due"];
function resolveOptions(settings) {
  const s = settings || {};
  const out = {};
  const put = (id, entry) => {
    if (!stampOption(id) || !entry || typeof entry !== "object") return;
    const status = OPTION_STATUSES.includes(entry.status) ? entry.status : null;
    if (!status) return;
    out[id] = {
      status,
      subscriptionId: typeof entry.subscriptionId === "string" ? entry.subscriptionId : null,
    };
  };
  // 旧形式を先に入れ、新形式で上書きする
  if (s.stampPlan === "stamp" || s.stampPlan === "full") {
    const legacyIds = s.stampPlan === "full" ? ["full"] : ["stamp", "push"];
    for (const id of legacyIds) {
      put(id, { status: s.stampPlanStatus, subscriptionId: s.stampSubscriptionId || null });
    }
  }
  if (s.options && typeof s.options === "object" && !Array.isArray(s.options)) {
    for (const id of OPTION_IDS) put(id, s.options[id]);
  }
  return out;
}
// 使える機能 { stamp, push, coupon, chat }（真偽）。active のオプションだけ効く。
// 運営者自身など課金ゲート対象外（billingStatus が無い）アカウントは
// ドッグフード用にセット相当（他のお店機能と同じ扱い）。
function entitledFeatures(settings, ownerUser) {
  const features = { stamp: false, push: false, coupon: false, chat: false, menu: false, transfer: false };
  const options = resolveOptions(settings);
  for (const [id, entry] of Object.entries(options)) {
    if (entry.status !== "active") continue;
    for (const f of STAMP_OPTIONS[id].features) features[f] = true;
  }
  if (ownerUser && !("billingStatus" in ownerUser)) {
    for (const f of [...OPTION_FEATURES, "menu", "transfer"]) features[f] = true;
  }
  return features;
}
function hasFeature(settings, ownerUser, feature) {
  return entitledFeatures(settings, ownerUser)[feature] === true;
}
// features引数の正規化。旧コードの段文字列（"stamp" / "full"）も受け付ける。
function normalizeFeatures(features) {
  const out = { stamp: false, push: false, coupon: false, chat: false, menu: false, transfer: false };
  if (typeof features === "string") {
    const o = stampOption(features);
    if (o) for (const f of o.features) out[f] = true;
    return out;
  }
  if (features && typeof features === "object") {
    for (const f of [...OPTION_FEATURES, "menu", "transfer"]) out[f] = features[f] === true;
  }
  return out;
}

// ---- クーポン11種類（クーポンオプション契約時のみ発行。セット含む）----
// 組み合わせは couponRules（ルール配列）で持つ。AIに言葉で言えば組める形で、
// コンソールは確認・微調整用。既存のスタンプ達成クーポンは achievement
// （特別達成）に寄せ、ルール未設定でも従来どおり発行される（壊さない）。
// ガチャ／商品クーポン（モバイルオーダーのお楽しみ）とは別物で併用可。
const COUPON_KINDS = {
  welcome: { id: "welcome", name: "ウェルカムクーポン", note: "初回登録・初来店時",
    defaultText: "初回特典クーポン" },
  stepup: { id: "stepup", name: "ステップアップクーポン", note: "スタンプが進むごとに段階的に（every個ごと）",
    defaultText: "ステップアップ特典クーポン" },
  streak: { id: "streak", name: "連続クーポン", note: "連続来店で（days日連続ごと）",
    defaultText: "連続来店特典クーポン" },
  achievement: { id: "achievement", name: "特別達成クーポン", note: "目標達成・制覇などの特別な達成で",
    defaultText: null }, // 既定は stampRewardText
  normal: { id: "normal", name: "通常クーポン", note: "店が自由に発行・配布",
    defaultText: "特典クーポン" },
  dormant: { id: "dormant", name: "休眠復活クーポン", note: "しばらく来ていない人へ（days日以上空いた人。通知と合わせて）",
    defaultText: "お久しぶり特典クーポン" },
  dailyLogin: { id: "dailyLogin", name: "毎日ログイン達成クーポン", note: "毎日開く達成で（連続日数／ログイン回数）",
    defaultText: "毎日ログイン特典クーポン" },
  birthday: { id: "birthday", name: "誕生日クーポン", note: "誕生日（自己申告・何月何日だけ）に年1回",
    defaultText: "誕生日特典クーポン" },
  anniversary: { id: "anniversary", name: "記念日クーポン", note: "記念日（自己申告・何月何日だけ）に年1回",
    defaultText: "記念日特典クーポン" },
  referral: { id: "referral", name: "紹介クーポン", note: "紹介した人・された人の両方へ",
    defaultText: "紹介特典クーポン" },
  reservation: { id: "reservation", name: "予約クーポン", note: "予約完了で仮発行→来店で確定、または来店で発行（timing）",
    defaultText: "予約特典クーポン" },
  rainy: { id: "rainy", name: "雨の日クーポン", note: "店の所在地が雨の日に、スタンプ帳を開いた人へ（1日1回）",
    defaultText: "雨の日特典クーポン" },
  // 予約配信とランダム登場ガチャはクーポン11に含まれる追加の仕組み。
  // 種類ごとのオン/オフ（couponKinds）は11種類＋この2つ全部に効く。
  scheduled: { id: "scheduled", name: "クーポン予約配信", note: "日時を決めて全員へ配る（予約した時刻に自動配信）",
    defaultText: "特典クーポン" },
  gacha: { id: "gacha", name: "ランダム登場ガチャ", note: "ログインの付録。平均何日に1回かでランダム登場し、長く出なければ上限で必ず登場",
    defaultText: "ガチャ当たりクーポン" },
};
// 種類ごとのオン/オフ。未設定はオン（既存の店を止めない）。
// オフの種類は発行されず、お客さん画面にも出ない（誕生日・紹介の入口、ガチャの登場）。
function resolveCouponKinds(settings) {
  const raw = settings && settings.couponKinds && typeof settings.couponKinds === "object"
    && !Array.isArray(settings.couponKinds) ? settings.couponKinds : {};
  const out = {};
  for (const kind of Object.keys(COUPON_KINDS)) out[kind] = raw[kind] !== false;
  return out;
}
function couponKindEnabled(settings, kind) {
  return resolveCouponKinds(settings)[kind] !== false;
}
function validateCouponKinds(input, current) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["クーポンの種類ごとのオン/オフ（couponKinds）は { welcome: true, rainy: false, ... } の形で送ってください。"] };
  }
  const out = resolveCouponKinds({ couponKinds: current }); const errors = [];
  for (const [kind, v] of Object.entries(input)) {
    if (!COUPON_KINDS[kind]) {
      errors.push(`クーポンの種類「${kind}」は使えません（${Object.keys(COUPON_KINDS).join(" / ")}）。`);
    } else if (typeof v !== "boolean") {
      errors.push(`couponKinds.${kind} は true（使う）/ false（使わない）で送ってください。`);
    } else out[kind] = v;
  }
  return { ok: !errors.length, value: out, errors };
}
const COUPON_RULE_MAX = 30;
// ルール1件: { id, kind, enabled, text, validDays, every?(stepup), days?(streak/dormant/dailyLogin),
//   mode?(dailyLogin: streak=連続日数/count=ログイン回数),
//   everyDays/maxGapDays/winChance?(gacha) }
function validateCouponRules(input) {
  if (!Array.isArray(input) || input.length > COUPON_RULE_MAX) {
    return { ok: false, errors: [`クーポンのルール（couponRules）は0〜${COUPON_RULE_MAX}件の配列で送ってください。`] };
  }
  const rules = []; const ids = new Set(); const errors = [];
  input.forEach((raw, i) => {
    const kind = raw && COUPON_KINDS[raw.kind] ? raw.kind : null;
    if (!kind) {
      errors.push(`クーポンの種類（kind）は ${Object.keys(COUPON_KINDS).join(" / ")} のどれかで送ってください（${i + 1}件目）。`);
      return;
    }
    let id = raw && typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id) id = `${kind}${i + 1}`;
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) { errors.push(`クーポンルールのID（id）は英数字・-・_ で40字までです（${i + 1}件目）。`); return; }
    if (ids.has(id)) { errors.push(`クーポンルールのID「${id}」が重複しています。`); return; }
    ids.add(id);
    const rule = { id, kind, enabled: raw.enabled !== false };
    if (raw.text !== undefined && raw.text !== null && raw.text !== "") {
      if (typeof raw.text !== "string" || raw.text.trim().length > 100) {
        errors.push(`クーポンの内容（text）は100字までです（${COUPON_KINDS[kind].name}）。`); return;
      }
      rule.text = raw.text.trim();
    }
    if (raw.validDays !== undefined && raw.validDays !== null) {
      if (!Number.isInteger(raw.validDays) || raw.validDays < 1 || raw.validDays > 365) {
        errors.push(`クーポンの有効日数（validDays）は1〜365の整数で送ってください（${COUPON_KINDS[kind].name}）。`); return;
      }
      rule.validDays = raw.validDays;
    }
    if (kind === "stepup") {
      const every = raw.every === undefined ? 5 : raw.every;
      if (!Number.isInteger(every) || every < 1 || every > 999) {
        errors.push("ステップアップクーポンの間隔（every）は1〜999の整数（スタンプ何個ごと）で送ってください。"); return;
      }
      rule.every = every;
    }
    if (kind === "reservation") {
      const timing = raw.timing === undefined ? "booked" : raw.timing;
      if (!["booked", "arrived"].includes(timing)) {
        errors.push("予約クーポンの発行タイミング（timing）は booked（予約完了で仮発行→来店で確定）/ arrived（来店で発行）で送ってください。"); return;
      }
      rule.timing = timing;
    }
    if (kind === "scheduled") {
      errors.push("クーポン予約配信はルールではなく、POST /sites/{siteId}/shop/stamp/coupon-schedule に { text, sendAt } で予約してください。");
      return;
    }
    if (kind === "gacha") {
      // お店は「平均何日に1回くらい」と言うだけ。確率への変換は仕組み側。
      // 旧 appearChance（%）も読める形にして、平均日数へ寄せる。
      let everyDays = raw.everyDays;
      if (everyDays === undefined && raw.appearChance !== undefined) {
        if (!Number.isInteger(raw.appearChance) || raw.appearChance < 1 || raw.appearChance > 100) {
          errors.push("ガチャの登場確率（appearChance）は1〜100の整数（%）で送ってください。"); return;
        }
        everyDays = Math.max(1, Math.round(100 / raw.appearChance));
      }
      if (everyDays === undefined) everyDays = 5;
      if (!Number.isInteger(everyDays) || everyDays < 1 || everyDays > 90) {
        errors.push("ガチャの平均登場間隔（everyDays）は1〜90の整数（平均何日に1回）で送ってください。"); return;
      }
      const maxGapDays = raw.maxGapDays === undefined
        ? (everyDays === 1 ? 1 : everyDays * 3) : raw.maxGapDays;
      if (!Number.isInteger(maxGapDays) || maxGapDays < 1 || maxGapDays > 365
          || (everyDays > 1 && maxGapDays <= everyDays)) {
        errors.push("ガチャの上限（maxGapDays）は、平均間隔（everyDays）より大きい整数で送ってください。長く出なかった時に、そのログイン日数で必ず登場します。"); return;
      }
      const winChance = raw.winChance === undefined ? 50 : raw.winChance;
      if (!Number.isInteger(winChance) || winChance < 1 || winChance > 100) {
        errors.push("ガチャの当選確率（winChance）は1〜100の整数（%）で送ってください。"); return;
      }
      rule.everyDays = everyDays;
      rule.maxGapDays = maxGapDays;
      rule.winChance = winChance;
    }
    if (kind === "streak" || kind === "dormant" || kind === "dailyLogin") {
      const def = kind === "dormant" ? 30 : 3;
      const days = raw.days === undefined ? def : raw.days;
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        errors.push(`${COUPON_KINDS[kind].name}の日数（days）は1〜365の整数で送ってください。`); return;
      }
      rule.days = days;
      if (kind === "dailyLogin") {
        const mode = raw.mode === undefined ? "streak" : raw.mode;
        if (!["streak", "count"].includes(mode)) {
          errors.push("毎日ログイン達成の数え方（mode）は streak（何日か続ける）/ count（何回かログインする）で送ってください。"); return;
        }
        rule.mode = mode;
      }
    }
    rules.push(rule);
  });
  return { ok: !errors.length, value: rules, errors };
}
function resolveCouponRules(settings) {
  const s = settings || {};
  const v = validateCouponRules(Array.isArray(s.couponRules) ? s.couponRules : []);
  return v.ok ? v.value : [];
}
function couponRulesFor(settings, kind) {
  if (!couponKindEnabled(settings, kind)) return [];
  return resolveCouponRules(settings).filter(r => r.kind === kind && r.enabled);
}
// ガチャ登場確率。平均 everyDays ログイン日に1回、上限 maxGapDays ログイン日で
// 必ず登場する形でも平均がずれないよう、上限で打ち切られる分を確率に織り込む。
// 登場までのログイン日数 X=min(幾何分布(p), maxGapDays) の期待値が everyDays。
function gachaAppearProbability(rule) {
  const everyDays = Number.isInteger(rule && rule.everyDays) ? rule.everyDays : 5;
  const maxGapDays = Number.isInteger(rule && rule.maxGapDays)
    ? rule.maxGapDays : (everyDays === 1 ? 1 : everyDays * 3);
  if (everyDays <= 1 || maxGapDays <= 1) return 1;
  const expected = (p) => {
    let total = 0;
    for (let day = 1; day < maxGapDays; day++) total += day * p * Math.pow(1 - p, day - 1);
    return total + maxGapDays * Math.pow(1 - p, maxGapDays - 1);
  };
  let lo = 0.000001, hi = 0.999999;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (expected(mid) > everyDays) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
// 特別達成（既存の達成クーポン）の実効ルール。ルール未設定なら従来どおり有効で、
// 内容は stampRewardText・有効日数は stampCouponValidDays。明示的に
// { kind: "achievement", enabled: false } を置いた時だけ止まる。
function achievementCouponRule(settings) {
  const s = resolveStampSettings(settings);
  if (!couponKindEnabled(settings, "achievement")) return null;
  const rule = resolveCouponRules(settings).find(r => r.kind === "achievement");
  if (rule && !rule.enabled) return null;
  return {
    id: rule ? rule.id : "achievement",
    kind: "achievement", enabled: true,
    text: (rule && rule.text) || s.stampRewardText,
    validDays: (rule && rule.validDays) || s.stampCouponValidDays,
  };
}
function couponRuleTextValidDays(rule, settings) {
  const s = resolveStampSettings(settings);
  return {
    text: rule.text || COUPON_KINDS[rule.kind].defaultText || s.stampRewardText,
    validDays: rule.validDays || s.stampCouponValidDays,
  };
}
// 連続日数の更新（来店・ログイン共通）。prev: { lastDate, days }。
function nextStreak(prev, today, yesterday) {
  const lastDate = prev && typeof prev.lastDate === "string" ? prev.lastDate : null;
  const days = prev && Number.isInteger(prev.days) ? prev.days : 0;
  if (lastDate === today) return { lastDate: today, days: Math.max(days, 1), advanced: false };
  if (lastDate === yesterday) return { lastDate: today, days: days + 1, advanced: true };
  return { lastDate: today, days: 1, advanced: true };
}
// ステップアップ: 通算が before→after で跨いだ every の倍数（到達点の通算数）。
function stepupMilestones(before, after, every) {
  const out = [];
  if (!Number.isInteger(every) || every < 1) return out;
  for (let m = Math.floor(before / every) + 1; m * every <= after; m++) out.push(m * every);
  return out;
}
// 休眠判定: 最後に見えた日（lastSeenDate）から days 日以上空いているか。
function isDormant(lastSeenDate, today, days) {
  if (!lastSeenDate || typeof lastSeenDate !== "string") return false;
  const diff = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${lastSeenDate}T00:00:00Z`)) / 86400000);
  return diff >= days;
}

// 雨の日判定（Open-Meteo の weather_code。無料・キー不要）。
// 霧雨51/53/55、雨61/63/65、着氷性の雨66/67、にわか雨80/81/82、雷雨95/96/99。
function isRainyWeatherCode(code) {
  return [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99].includes(code);
}
function parseOpenMeteoRainy(json) {
  const code = json && json.current && Number.isInteger(json.current.weather_code)
    ? json.current.weather_code
    : (json && json.daily && Array.isArray(json.daily.weather_code)
      ? json.daily.weather_code[0] : null);
  if (!Number.isInteger(code)) return null;
  return { rainy: isRainyWeatherCode(code), weatherCode: code };
}

// ---- 設定 ----
const STAMP_GOAL_MIN = 2;
const STAMP_GOAL_MAX = 60;
const STAMP_KIND_MAX = 60;
const DEFAULT_STAMP_SETTINGS = {
  stampEnabled: false,
  stampGoal: 12, // 集める数（スタンプの種類はひとつ。個数で達成する形だけ）
  stampGoalMode: "count", // 旧形式の互換用。解決時は常に count になる
  stampKindUnit: "種類", // 旧形式の互換用（種類複数・制覇型は廃止）
  stampRewardText: "好きな餃子1皿無料", // 特典（店が書き換える）
  stampCouponValidDays: 60, // 達成クーポンの有効日数（クーポン／セット契約時）
  chatEnabled: false, // チャットのオン/オフ（チャット／セット契約時のみオンにできる）
  chatSiteWidgetEnabled: false, // 公開サイトに「問い合わせチャット」入口を出すか（チャット契約＋オンの時だけ出る）
  chatWidgetLabel: "チャットで問い合わせ", // 入口ボタンの文言
  // AI連携の返信モード: off=AIは読むだけ / draft=AIは下書きまで（店が確認して送る）/
  // auto=AIがそのまま送信（一次対応を任せる）。既定は安全側の下書きまで。
  chatAiMode: "draft",
  couponRules: [], // クーポン11種類のルール配列（空でも特別達成は従来どおり発行）
  couponKinds: {}, // 種類ごとのオン/オフ { welcome: false, ... }（未設定はオン。予約配信・ガチャ含む）
  weatherLat: null, // 雨の日判定の所在地（緯度。AIに言葉で設定できる）
  weatherLng: null, // 雨の日判定の所在地（経度）
  weatherPlaceLabel: "", // 所在地の表示名（例: 東京都千代田区）
  stampDailyLimit: 1, // 1日に押せる上限（きっかけを組み合わせてもここまで）
  // 押されるきっかけは3つだけ（2027-01-02決定）。
  // visit=来店で押す（お会計時。お客さん画面のQRをお店が読み取る／店頭QR／会計）
  // orderItem=対象商品で押す / amount=金額条件で押す。
  // limits はきっかけごとの1日の限度（1なら1日1回まで）。
  stampTriggers: {
    visit: true,
    orderItem: false,
    amount: false,
    amountMode: "threshold", // threshold=◯円以上で◯個 / per=◯円ごとに1個
    amountYen: 1000,
    amountCount: 1, // threshold の時、条件を満たしたら押す数（例: 3,000円以上で2個）
    amountSource: "checkout", // order=注文時 / checkout=会計時 / both=両方
    limits: { visit: 1, orderItem: 1, amount: 1 },
  },
  stampDesign: {
    style: "classic", // デザイン見本の種類（STAMP_CARD_STYLES）
    color: "#c0392b", // スタンプの色
    text: "済", // スタンプの中の文字（短く）
    imageUrl: "", // スタンプ画像（任意。あれば文字より優先）
    title: "スタンプカード", // お客さん画面の見出し
    kinds: [], // 旧形式の互換用。種類はひとつなので解決時は空になる（保存データは消さない）
  },
  // プッシュ通知の客向け画面（お店の世界観に編集できる。文言・色・画像）
  pushDesign: {
    title: "お知らせ", // 画面の見出し
    message: "今日のおすすめやお得な日を、プッシュ通知でお送りします。",
    buttonLabel: "お知らせを受け取る",
    backgroundColor: "#fffaf3",
    textColor: "#222222",
    accentColor: "#c0392b",
    imageUrl: "", // 画面上部の画像（任意。サイトの写真など）
  },
  // お客さん画面デザイン（ホームアイコン・立ち上げ画面・メイン画面）。
  // メインはモバイルオーダーと同じく色3種×形3種＝9種類から選ぶ。
  customerDesign: {
    homeIconUrl: "", // ホーム画面アイコン画像（空で既定アイコン）
    splashImageUrl: "", // 立ち上げ画面の画像1枚目（旧形式互換。splashImages[0] と同じ）
    splashImages: [], // 立ち上げ画面の全画面スクラブ画像（最大5枚。フェードしながら切り替わり、最後はメイン画面へ）
    splashText: "", // 立ち上げ画面の文言（空で店名）
    splashBackgroundColor: "#fffaf3",
    mainType: "simple-standard", // 色(simple/dark/colorful)×形(standard/photo/big)
    iconShape: "rounded", // rounded=角丸アイコン / circle=まるアイコン
    iconColorMode: "colorful", // colorful=アイコンごとに淡い色 / unified=色を統一 / mono=白黒・モノトーン
    backgroundColor: "#fffaf3",
    textColor: "#222222",
    accentColor: "#c0392b",
    birthdayMessage: "お誕生日もしくは記念日をご登録頂くとささやかな特典を差し上げております",
  },
  // 店舗に貼る広告ポスター。文言・色・写真・用紙・QRの行き先をAI/コンソールで変える。
  posterDesign: {
    target: "customer", // customer=登録・クーポン・通知画面 / stamp=店頭QR（押印） / site=公開サイト
    size: "A4", // A3 / A4 / A5 / B4 / B5
    orientation: "portrait", // portrait / landscape
    layout: "classic", // classic / photo / bold / minimal
    headline: "QRコードから、お店とつながろう",
    subheadline: "スマホで読み取るだけ。アプリのインストールは要りません。",
    message: "お店からのお知らせや特典を、ホーム画面にしまって受け取れます。",
    benefits: [], // 特典の箇条書き（最大5件。実際に使えるものだけ書く）
    qrLabel: "スマホのカメラで読み取ってください",
    footer: "",
    backgroundColor: "#fffaf3",
    textColor: "#222222",
    accentColor: "#c0392b",
    imageUrl: "",
  },
  options: {}, // 契約中オプション集合 { stamp|push|coupon|chat|full: {status, subscriptionId} }（サーバーだけが書く）
  stampPlan: null, // 旧形式の段（読み取り互換のみ。新規は options に書く）
  stampPlanStatus: null, // 旧形式の状態（読み取り互換のみ）
};

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
// スタンプカードのデザイン見本。近いものを選んで、AIと相談して色・文字・写真を
// 変えて決める形。testoの見本ページ（stamp-card-samples）と名前を合わせる。
const STAMP_CARD_STYLES = [
  { id: "classic", name: "定番", note: "白地に赤い丸スタンプ" },
  { id: "cafe", name: "カフェ", note: "生成りベージュと茶色" },
  { id: "night", name: "夜の店", note: "ダークに金色" },
  { id: "fresh", name: "さわやか", note: "淡いグリーン" },
  { id: "minimal", name: "すっきり", note: "白と細い線" },
  { id: "pop", name: "ポップ", note: "淡いピンクで丸大きめ" },
  { id: "indigo", name: "和風", note: "藍色と白" },
  { id: "photo", name: "写真大きめ", note: "上に写真、下にスタンプ" },
];
const STAMP_CARD_STYLE_IDS = STAMP_CARD_STYLES.map(x => x.id);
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
    return { ok: false, errors: ["スタンプのデザイン（stampDesign）は { style?, color?, text?, imageUrl?, title? } の形で送ってください。"] };
  }
  const base = resolveStampDesign(current);
  const out = { ...base }; const errors = [];
  if (input.style !== undefined) {
    if (!STAMP_CARD_STYLE_IDS.includes(input.style)) {
      errors.push(`カードのデザイン（stampDesign.style）は ${STAMP_CARD_STYLES.map(x => `${x.id}（${x.name}）`).join(" / ")} のどれかで送ってください。`);
    } else out.style = input.style;
  }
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
    // 種類はひとつに決まったので、種類の指定は受け付けない（旧データは消さずに無視する）
    const v = validateStampKinds(input.kinds);
    if (!v.ok) errors.push(...v.errors);
    else if (v.value.length) errors.push("スタンプの種類はひとつです（stampDesign.kinds は使えません）。デザインは stampDesign.style の見本から選んで、色・文字・写真で変えてください。");
    else out.kinds = [];
  }
  return { ok: !errors.length, value: out, errors };
}
function resolveStampDesign(design) {
  const d = design && typeof design === "object" ? design : {};
  const def = DEFAULT_STAMP_SETTINGS.stampDesign;
  return {
    style: STAMP_CARD_STYLE_IDS.includes(d.style) ? d.style : def.style,
    color: COLOR_RE.test(d.color || "") ? d.color.toLowerCase() : def.color,
    text: typeof d.text === "string" && d.text.trim() ? d.text.trim().slice(0, 6) : def.text,
    imageUrl: isHttpUrlOrPath(d.imageUrl) ? d.imageUrl : "",
    title: typeof d.title === "string" && d.title.trim() ? d.title.trim().slice(0, 40) : def.title,
    kinds: [], // 種類はひとつ。旧保存データの kinds は読まない（データ自体は残る）
  };
}
// プッシュ通知の客向け画面デザイン。文言・色・画像をお店の世界観に合わせられる。
function validatePushDesign(input, current) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["通知画面のデザイン（pushDesign）は { title?, message?, buttonLabel?, backgroundColor?, textColor?, accentColor?, imageUrl? } の形で送ってください。"] };
  }
  const out = { ...resolvePushDesign(current) }; const errors = [];
  const text = (field, label, max) => {
    if (input[field] === undefined) return;
    if (typeof input[field] !== "string" || !input[field].trim() || input[field].trim().length > max) {
      errors.push(`通知画面の${label}（pushDesign.${field}）は1〜${max}字で送ってください。`);
    } else out[field] = input[field].trim();
  };
  text("title", "見出し", 40);
  text("message", "案内文", 200);
  text("buttonLabel", "ボタンの文言", 30);
  for (const [field, label] of [["backgroundColor", "背景色"], ["textColor", "文字色"], ["accentColor", "差し色"]]) {
    if (input[field] === undefined) continue;
    if (!COLOR_RE.test(input[field] || "")) errors.push(`通知画面の${label}（pushDesign.${field}）は #rrggbb 形式で送ってください。`);
    else out[field] = input[field].toLowerCase();
  }
  if (input.imageUrl !== undefined) {
    if (input.imageUrl === null || input.imageUrl === "") out.imageUrl = "";
    else if (!isHttpUrlOrPath(input.imageUrl)) errors.push("通知画面の画像（pushDesign.imageUrl）は https:// か / で始まるURLで送ってください（空文字で画像なし）。");
    else out.imageUrl = input.imageUrl;
  }
  return { ok: !errors.length, value: out, errors };
}
function resolvePushDesign(design) {
  const d = design && typeof design === "object" ? design : {};
  const def = DEFAULT_STAMP_SETTINGS.pushDesign;
  const pick = (v, max, fallback) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : fallback);
  const color = (v, fallback) => (COLOR_RE.test(v || "") ? v.toLowerCase() : fallback);
  return {
    title: pick(d.title, 40, def.title),
    message: pick(d.message, 200, def.message),
    buttonLabel: pick(d.buttonLabel, 30, def.buttonLabel),
    backgroundColor: color(d.backgroundColor, def.backgroundColor),
    textColor: color(d.textColor, def.textColor),
    accentColor: color(d.accentColor, def.accentColor),
    imageUrl: isHttpUrlOrPath(d.imageUrl) ? d.imageUrl : "",
  };
}
// お客さん画面デザイン。メイン9種類（色3×形3）・アイコン形・立ち上げ画面。
const CUSTOMER_MAIN_TYPES = [
  "simple-standard", "simple-photo", "simple-big",
  "dark-standard", "dark-photo", "dark-big",
  "colorful-standard", "colorful-photo", "colorful-big",
];
function validateCustomerDesign(input, current) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["お客さん画面デザイン（customerDesign）は { homeIconUrl?, splashImageUrl?, splashImages?（全画面スクラブ画像・最大5枚のURL配列）, splashText?, splashBackgroundColor?, mainType?, iconShape?, iconColorMode?, backgroundColor?, textColor?, accentColor?, birthdayMessage? } の形で送ってください。"] };
  }
  const out = { ...resolveCustomerDesign(current) }; const errors = [];
  for (const field of ["homeIconUrl", "splashImageUrl"]) {
    if (input[field] === undefined) continue;
    if (input[field] === null || input[field] === "") out[field] = "";
    else if (!isHttpUrlOrPath(input[field])) errors.push(`お客さん画面の画像（customerDesign.${field}）は https:// か / で始まるURLで送ってください（空文字で画像なし）。`);
    else out[field] = input[field];
  }
  if (input.splashImages !== undefined) {
    if (!Array.isArray(input.splashImages) || input.splashImages.length > 5
        || input.splashImages.some(v => !isHttpUrlOrPath(v))) {
      errors.push("立ち上げ画面のスクラブ画像（customerDesign.splashImages）は https:// か / で始まるURLを最大5枚の配列で送ってください（空配列で画像なし）。");
    } else {
      out.splashImages = [...input.splashImages];
      out.splashImageUrl = out.splashImages[0] || "";
    }
  } else if (input.splashImageUrl !== undefined && !errors.length) {
    // 旧形式（1枚だけ）で送られたら、スクラブ画像もその1枚に合わせる
    out.splashImages = out.splashImageUrl ? [out.splashImageUrl] : [];
  }
  if (input.splashText !== undefined) {
    if (typeof input.splashText !== "string" || input.splashText.trim().length > 60) {
      errors.push("立ち上げ画面の文言（customerDesign.splashText）は60字までで送ってください（空で店名）。");
    } else out.splashText = input.splashText.trim();
  }
  if (input.birthdayMessage !== undefined) {
    if (typeof input.birthdayMessage !== "string" || !input.birthdayMessage.trim() || input.birthdayMessage.trim().length > 120) {
      errors.push("誕生日・記念日の案内文（customerDesign.birthdayMessage）は1〜120字で送ってください。");
    } else out.birthdayMessage = input.birthdayMessage.trim();
  }
  if (input.mainType !== undefined) {
    if (!CUSTOMER_MAIN_TYPES.includes(input.mainType)) {
      errors.push(`メイン画面の種類（customerDesign.mainType）は ${CUSTOMER_MAIN_TYPES.join(" / ")} のどれかで送ってください。`);
    } else out.mainType = input.mainType;
  }
  if (input.iconShape !== undefined) {
    if (!["rounded", "circle"].includes(input.iconShape)) {
      errors.push("アイコンの形（customerDesign.iconShape）は rounded（角丸）/ circle（まる）で送ってください。");
    } else out.iconShape = input.iconShape;
  }
  if (input.iconColorMode !== undefined) {
    if (!["colorful", "unified", "mono"].includes(input.iconColorMode)) {
      errors.push("アイコンの色の付け方（customerDesign.iconColorMode）は colorful（カラフル）/ unified（色を統一）/ mono（白黒・モノトーン）で送ってください。");
    } else out.iconColorMode = input.iconColorMode;
  }
  for (const [field, label] of [["splashBackgroundColor", "立ち上げ画面の背景色"], ["backgroundColor", "背景色"], ["textColor", "文字色"], ["accentColor", "差し色"]]) {
    if (input[field] === undefined) continue;
    if (!COLOR_RE.test(input[field] || "")) errors.push(`お客さん画面の${label}（customerDesign.${field}）は #rrggbb 形式で送ってください。`);
    else out[field] = input[field].toLowerCase();
  }
  return { ok: !errors.length, value: out, errors };
}
function resolveCustomerDesign(design) {
  const d = design && typeof design === "object" ? design : {};
  const def = DEFAULT_STAMP_SETTINGS.customerDesign;
  const color = (v, fallback) => (COLOR_RE.test(v || "") ? v.toLowerCase() : fallback);
  const splashImages = (Array.isArray(d.splashImages)
    ? d.splashImages.filter(isHttpUrlOrPath).slice(0, 5)
    : (isHttpUrlOrPath(d.splashImageUrl) ? [d.splashImageUrl] : []));
  return {
    homeIconUrl: isHttpUrlOrPath(d.homeIconUrl) ? d.homeIconUrl : "",
    splashImageUrl: splashImages[0] || "",
    splashImages,
    splashText: typeof d.splashText === "string" ? d.splashText.trim().slice(0, 60) : def.splashText,
    splashBackgroundColor: color(d.splashBackgroundColor, def.splashBackgroundColor),
    mainType: CUSTOMER_MAIN_TYPES.includes(d.mainType) ? d.mainType : def.mainType,
    iconShape: d.iconShape === "circle" ? "circle" : "rounded",
    iconColorMode: ["unified", "mono"].includes(d.iconColorMode) ? d.iconColorMode : "colorful",
    backgroundColor: color(d.backgroundColor, def.backgroundColor),
    textColor: color(d.textColor, def.textColor),
    accentColor: color(d.accentColor, def.accentColor),
    birthdayMessage: typeof d.birthdayMessage === "string" && d.birthdayMessage.trim()
      ? d.birthdayMessage.trim().slice(0, 120) : def.birthdayMessage,
  };
}
const POSTER_TARGETS = ["customer", "stamp", "site"];
const POSTER_SIZES = ["A3", "A4", "A5", "B4", "B5"];
const POSTER_LAYOUTS = ["classic", "photo", "bold", "minimal"];
function validatePosterDesign(input, current) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["店舗ポスターのデザイン（posterDesign）は { target?, size?, orientation?, layout?, headline?, subheadline?, message?, benefits?, qrLabel?, footer?, backgroundColor?, textColor?, accentColor?, imageUrl? } の形で送ってください。"] };
  }
  const out = { ...resolvePosterDesign(current) }; const errors = [];
  if (input.target !== undefined) {
    if (!POSTER_TARGETS.includes(input.target)) errors.push("ポスターQRの行き先（posterDesign.target）は customer（登録・クーポン・通知画面）/ stamp（店頭QR・押印）/ site（公開サイト）で送ってください。");
    else out.target = input.target;
  }
  if (input.size !== undefined) {
    if (!POSTER_SIZES.includes(input.size)) errors.push(`ポスターの用紙（posterDesign.size）は ${POSTER_SIZES.join(" / ")} で送ってください。`);
    else out.size = input.size;
  }
  if (input.orientation !== undefined) {
    if (!["portrait", "landscape"].includes(input.orientation)) errors.push("ポスターの向き（posterDesign.orientation）は portrait（縦）/ landscape（横）で送ってください。");
    else out.orientation = input.orientation;
  }
  if (input.layout !== undefined) {
    if (!POSTER_LAYOUTS.includes(input.layout)) errors.push(`ポスターの形（posterDesign.layout）は ${POSTER_LAYOUTS.join(" / ")} で送ってください。`);
    else out.layout = input.layout;
  }
  const text = (field, label, max, allowEmpty = false) => {
    if (input[field] === undefined) return;
    if (typeof input[field] !== "string" || (!allowEmpty && !input[field].trim())
        || input[field].trim().length > max) {
      errors.push(`ポスターの${label}（posterDesign.${field}）は${allowEmpty ? "0" : "1"}〜${max}字で送ってください。`);
    } else out[field] = input[field].trim();
  };
  text("headline", "見出し", 60);
  text("subheadline", "小見出し", 100, true);
  text("message", "案内文", 240, true);
  text("qrLabel", "QRの案内", 40);
  text("footer", "下部の文言", 80, true);
  if (input.benefits !== undefined) {
    if (!Array.isArray(input.benefits) || input.benefits.length > 5
        || input.benefits.some(v => typeof v !== "string" || !v.trim() || v.trim().length > 40)) {
      errors.push("ポスターの特典（posterDesign.benefits）は1〜40字の文字列を最大5件の配列で送ってください（実際に使える特典だけ）。");
    } else out.benefits = input.benefits.map(v => v.trim());
  }
  for (const [field, label] of [["backgroundColor", "背景色"], ["textColor", "文字色"], ["accentColor", "差し色"]]) {
    if (input[field] === undefined) continue;
    if (!COLOR_RE.test(input[field] || "")) errors.push(`ポスターの${label}（posterDesign.${field}）は #rrggbb 形式で送ってください。`);
    else out[field] = input[field].toLowerCase();
  }
  if (input.imageUrl !== undefined) {
    if (input.imageUrl === null || input.imageUrl === "") out.imageUrl = "";
    else if (!isHttpUrlOrPath(input.imageUrl)) errors.push("ポスターの画像（posterDesign.imageUrl）は https:// か / で始まるURLで送ってください（空文字で画像なし）。");
    else out.imageUrl = input.imageUrl;
  }
  return { ok: !errors.length, value: out, errors };
}
function resolvePosterDesign(design) {
  const d = design && typeof design === "object" ? design : {};
  const def = DEFAULT_STAMP_SETTINGS.posterDesign;
  const pick = (v, max, fallback) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : fallback);
  const pickEmpty = (v, max, fallback) => (typeof v === "string" ? v.trim().slice(0, max) : fallback);
  const color = (v, fallback) => (COLOR_RE.test(v || "") ? v.toLowerCase() : fallback);
  return {
    target: POSTER_TARGETS.includes(d.target) ? d.target : def.target,
    size: POSTER_SIZES.includes(d.size) ? d.size : def.size,
    orientation: ["portrait", "landscape"].includes(d.orientation) ? d.orientation : def.orientation,
    layout: POSTER_LAYOUTS.includes(d.layout) ? d.layout : def.layout,
    headline: pick(d.headline, 60, def.headline),
    subheadline: pickEmpty(d.subheadline, 100, def.subheadline),
    message: pickEmpty(d.message, 240, def.message),
    benefits: Array.isArray(d.benefits)
      ? d.benefits.filter(v => typeof v === "string" && v.trim()).slice(0, 5).map(v => v.trim().slice(0, 40)) : [],
    qrLabel: pick(d.qrLabel, 40, def.qrLabel),
    footer: pickEmpty(d.footer, 80, def.footer),
    backgroundColor: color(d.backgroundColor, def.backgroundColor),
    textColor: color(d.textColor, def.textColor),
    accentColor: color(d.accentColor, def.accentColor),
    imageUrl: isHttpUrlOrPath(d.imageUrl) ? d.imageUrl : "",
  };
}
// 押されるきっかけは3つだけ: visit（来店・お会計時）/ orderItem（対象商品）/ amount（金額条件）。
// 旧形式（qr / order / reservation / checkout）は visit に寄せて読む（既存の店を止めない）。
const STAMP_TRIGGER_KEYS = ["visit", "orderItem", "amount"];
const STAMP_TRIGGER_LEGACY_VISIT_KEYS = ["qr", "order", "reservation", "checkout"];
// 押印記録の trigger 名を3つのきっかけに寄せる（1日の限度判定用）。
function stampTriggerGroup(trigger) {
  if (trigger === "orderItem") return "orderItem";
  if (trigger === "amount") return "amount";
  return "visit"; // visit / qr / order / reservation / checkout / pos など
}
const STAMP_DAILY_LIMIT_MAX = 999;
const STAMP_GOAL_MODES = ["count"]; // 種類はひとつ。個数で達成する形だけ
function resolveStampLimits(input, fallbackLimit) {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const fb = Number.isInteger(fallbackLimit) && fallbackLimit >= 1
    ? Math.min(STAMP_DAILY_LIMIT_MAX, fallbackLimit) : 1;
  const out = {};
  for (const k of STAMP_TRIGGER_KEYS) {
    out[k] = Number.isInteger(raw[k]) && raw[k] >= 1 && raw[k] <= STAMP_DAILY_LIMIT_MAX ? raw[k] : fb;
  }
  return out;
}
function resolveStampTriggers(input, fallbackDailyLimit) {
  const t = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const def = DEFAULT_STAMP_SETTINGS.stampTriggers;
  const hasNew = STAMP_TRIGGER_KEYS.some(k => typeof t[k] === "boolean");
  const hasLegacy = STAMP_TRIGGER_LEGACY_VISIT_KEYS.some(k => typeof t[k] === "boolean");
  const legacyVisit = STAMP_TRIGGER_LEGACY_VISIT_KEYS.some(k => t[k] === true);
  const visit = typeof t.visit === "boolean" ? t.visit
    : hasNew || hasLegacy ? legacyVisit : true; // 未設定の旧店は来店（店頭QR）が既定
  return {
    visit,
    orderItem: t.orderItem === true,
    amount: t.amount === true,
    amountMode: t.amountMode === "per" ? "per" : "threshold",
    amountYen: Number.isInteger(t.amountYen) && t.amountYen >= 1 && t.amountYen <= 1000000 ? t.amountYen : def.amountYen,
    amountCount: Number.isInteger(t.amountCount) && t.amountCount >= 1 && t.amountCount <= STAMP_DAILY_LIMIT_MAX ? t.amountCount : 1,
    amountSource: ["order", "checkout", "both"].includes(t.amountSource) ? t.amountSource : def.amountSource,
    limits: resolveStampLimits(t.limits, fallbackDailyLimit),
  };
}
function validateStampTriggers(input, current) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["押されるきっかけ（stampTriggers）は { visit?, orderItem?, amount?, amountMode?, amountYen?, amountCount?, amountSource?, limits? } の形で送ってください。きっかけは来店（お会計時）・対象商品・金額条件の3つです。"] };
  }
  const out = resolveStampTriggers(current); const errors = [];
  for (const k of STAMP_TRIGGER_KEYS) {
    if (input[k] !== undefined) {
      if (typeof input[k] !== "boolean") errors.push(`stampTriggers.${k} は true / false で送ってください。`);
      else out[k] = input[k];
    }
  }
  // 旧形式のキーは来店に寄せる（AIや旧画面が送っても壊れない）
  for (const k of STAMP_TRIGGER_LEGACY_VISIT_KEYS) {
    if (input[k] !== undefined) {
      if (typeof input[k] !== "boolean") errors.push(`stampTriggers.${k} は true / false で送ってください（今は来店 visit に寄せます）。`);
      else if (input.visit === undefined) out.visit = out.visit || input[k];
    }
  }
  if (input.amountMode !== undefined) {
    if (!["threshold", "per"].includes(input.amountMode)) errors.push("stampTriggers.amountMode は threshold（◯円以上で◯個）/ per（◯円ごとに1個）で送ってください。");
    else out.amountMode = input.amountMode;
  }
  if (input.amountYen !== undefined) {
    if (!Number.isInteger(input.amountYen) || input.amountYen < 1 || input.amountYen > 1000000) errors.push("stampTriggers.amountYen は1〜1,000,000の整数（円）で送ってください。");
    else out.amountYen = input.amountYen;
  }
  if (input.amountCount !== undefined) {
    if (!Number.isInteger(input.amountCount) || input.amountCount < 1 || input.amountCount > STAMP_DAILY_LIMIT_MAX) errors.push(`stampTriggers.amountCount は1〜${STAMP_DAILY_LIMIT_MAX}の整数で送ってください（金額条件を満たした時に押す数）。`);
    else out.amountCount = input.amountCount;
  }
  if (input.amountSource !== undefined) {
    if (!["order", "checkout", "both"].includes(input.amountSource)) errors.push("stampTriggers.amountSource は order（注文時）/ checkout（会計時）/ both（両方）で送ってください。");
    else out.amountSource = input.amountSource;
  }
  if (input.limits !== undefined) {
    if (!input.limits || typeof input.limits !== "object" || Array.isArray(input.limits)) {
      errors.push("きっかけごとの1日の限度（stampTriggers.limits）は { visit: 1, orderItem: 2, amount: 3 } の形で送ってください（1なら1日1回まで）。");
    } else {
      for (const [k, v] of Object.entries(input.limits)) {
        if (!STAMP_TRIGGER_KEYS.includes(k)) { errors.push(`stampTriggers.limits のキー「${k}」は使えません（visit / orderItem / amount）。`); continue; }
        if (!Number.isInteger(v) || v < 1 || v > STAMP_DAILY_LIMIT_MAX) {
          errors.push(`stampTriggers.limits.${k} は1〜${STAMP_DAILY_LIMIT_MAX}の整数で送ってください（1なら1日1回まで）。`); continue;
        }
        out.limits[k] = v;
      }
    }
  }
  return { ok: !errors.length, value: out, errors };
}
// 金額条件で押す数。threshold: ◯円以上で◯個。per: ◯円ごとに1個。
function amountStampCount(triggers, totalYen) {
  const t = resolveStampTriggers(triggers);
  const total = Number.isFinite(totalYen) ? Math.floor(totalYen) : 0;
  if (!t.amount || total <= 0) return 0;
  return t.amountMode === "per" ? Math.floor(total / t.amountYen) : (total >= t.amountYen ? t.amountCount : 0);
}
// 種類はひとつなので、押す種類は無い（旧呼び出し互換で null を返す）。
function kindForTrigger() { return null; }
// お客さん向け「どうすると押されるか」案内。targetItemNames はスタンプ対象商品名。
function stampTriggerGuide(settings, targetItemNames = []) {
  const s = resolveStampSettings(settings);
  const t = s.stampTriggers; const guide = [];
  const limitNote = (key) => t.limits[key] === 1 ? "（1日1回まで）" : `（1日${t.limits[key]}個まで）`;
  if (t.visit) guide.push(`お会計の時に、この画面のQRコードをお店に見せる${limitNote("visit")}`);
  if (t.orderItem) {
    const names = targetItemNames.filter(Boolean).slice(0, 5);
    guide.push((names.length ? `「${names.join("」「")}」を頼む（頼んだ数だけ押されます）`
      : "スタンプ対象の商品を頼む（頼んだ数だけ押されます）") + limitNote("orderItem"));
  }
  if (t.amount) {
    const when = t.amountSource === "order" ? "注文" : t.amountSource === "checkout" ? "お会計" : "注文・お会計";
    guide.push((t.amountMode === "per"
      ? `${when}が${t.amountYen.toLocaleString("ja-JP")}円ごとに1個`
      : `${when}が${t.amountYen.toLocaleString("ja-JP")}円以上で${t.amountCount}個`) + limitNote("amount"));
  }
  if (t.orderItem || (t.amount && t.amountSource !== "checkout")) {
    guide.push("注文で押された分は仮押印です。お会計が済むと確定します");
  }
  if (guide.length) guide.push(`1日に押せるのは全部で${s.stampDailyLimit}個までです`);
  return guide;
}
// 種類コンプリート（制覇）の進み具合。kindCounts は { kindId: 通算個数 }。
// 制覇回数 = 全種類のうち一番少ない個数（重複は数えない）。
// 今の周回で集めた種類 = 制覇回数より多く持っている種類。
function kindProgress(design, kindCounts) {
  const kinds = (design && design.kinds) || [];
  const counts = kindCounts && typeof kindCounts === "object" ? kindCounts : {};
  if (!kinds.length) {
    return { total: 0, completeCount: 0, collected: [], missing: [], remaining: 0 };
  }
  const completeCount = Math.min(...kinds.map(k => Math.max(0, Math.floor(counts[k.id]) || 0)));
  const collected = kinds.filter(k => (Math.floor(counts[k.id]) || 0) > completeCount);
  const missing = kinds.filter(k => (Math.floor(counts[k.id]) || 0) <= completeCount);
  return {
    total: kinds.length,
    completeCount,
    collected: collected.map(k => ({ id: k.id, label: k.label })),
    missing: missing.map(k => ({ id: k.id, label: k.label })),
    remaining: missing.length,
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
    stampGoalMode: "count", // 種類はひとつ。旧保存値（kinds / both）も個数で数える
    stampKindUnit: typeof s.stampKindUnit === "string" && s.stampKindUnit.trim()
      ? s.stampKindUnit.trim().slice(0, 10) : DEFAULT_STAMP_SETTINGS.stampKindUnit,
    stampRewardText: typeof s.stampRewardText === "string" && s.stampRewardText.trim()
      ? s.stampRewardText.trim().slice(0, 100) : DEFAULT_STAMP_SETTINGS.stampRewardText,
    stampCouponValidDays: Math.min(365, Math.max(1, validDays)),
    stampDesign: resolveStampDesign(s.stampDesign),
    pushDesign: resolvePushDesign(s.pushDesign),
    customerDesign: resolveCustomerDesign(s.customerDesign),
    posterDesign: resolvePosterDesign(s.posterDesign),
    stampDailyLimit: Number.isInteger(s.stampDailyLimit)
      ? Math.min(STAMP_DAILY_LIMIT_MAX, Math.max(1, s.stampDailyLimit)) : DEFAULT_STAMP_SETTINGS.stampDailyLimit,
    stampTriggers: resolveStampTriggers(s.stampTriggers,
      Number.isInteger(s.stampDailyLimit) ? s.stampDailyLimit : DEFAULT_STAMP_SETTINGS.stampDailyLimit),
    chatEnabled: s.chatEnabled === true,
    chatSiteWidgetEnabled: s.chatSiteWidgetEnabled === true,
    chatWidgetLabel: typeof s.chatWidgetLabel === "string" && s.chatWidgetLabel.trim()
      ? s.chatWidgetLabel.trim().slice(0, 30) : DEFAULT_STAMP_SETTINGS.chatWidgetLabel,
    chatAiMode: CHAT_AI_MODES.includes(s.chatAiMode) ? s.chatAiMode : DEFAULT_STAMP_SETTINGS.chatAiMode,
    couponRules: resolveCouponRules(s),
    couponKinds: resolveCouponKinds(s),
    weatherLat: typeof s.weatherLat === "number" && s.weatherLat >= -90 && s.weatherLat <= 90 ? s.weatherLat : null,
    weatherLng: typeof s.weatherLng === "number" && s.weatherLng >= -180 && s.weatherLng <= 180 ? s.weatherLng : null,
    weatherPlaceLabel: typeof s.weatherPlaceLabel === "string" ? s.weatherPlaceLabel.trim().slice(0, 50) : "",
    options: resolveOptions(s),
    stampPlan: s.stampPlan === "stamp" || s.stampPlan === "full" ? s.stampPlan : null,
    stampPlanStatus: OPTION_STATUSES.includes(s.stampPlanStatus) ? s.stampPlanStatus : null,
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
  if (b.stampGoalMode !== undefined) {
    // 種類はひとつ。旧形式（kinds / both）が来ても個数に寄せて受け付ける
    if (!["count", "kinds", "both"].includes(b.stampGoalMode)) {
      errors.push("目標の数え方（stampGoalMode）は count（個数）で送ってください。スタンプの種類はひとつです。");
    } else out.stampGoalMode = "count";
  }
  if (b.stampKindUnit !== undefined) {
    if (typeof b.stampKindUnit !== "string" || b.stampKindUnit.trim().length > 10) {
      errors.push("stampKindUnit は10字までで送ってください（今は使いません）。");
    } else out.stampKindUnit = b.stampKindUnit.trim() || "種類";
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
  if (b.stampDailyLimit !== undefined) {
    if (!Number.isInteger(b.stampDailyLimit) || b.stampDailyLimit < 1 || b.stampDailyLimit > STAMP_DAILY_LIMIT_MAX) {
      errors.push(`1日の上限（stampDailyLimit）は1〜${STAMP_DAILY_LIMIT_MAX}の整数で送ってください。`);
    } else out.stampDailyLimit = b.stampDailyLimit;
  }
  if (b.stampTriggers !== undefined) {
    const v = validateStampTriggers(b.stampTriggers, currentSettings && currentSettings.stampTriggers);
    if (!v.ok) errors.push(...v.errors); else out.stampTriggers = v.value;
  }
  if (b.stampDesign !== undefined) {
    const v = validateStampDesign(b.stampDesign, currentSettings && currentSettings.stampDesign);
    if (!v.ok) errors.push(...v.errors); else out.stampDesign = v.value;
  }
  if (b.pushDesign !== undefined) {
    const v = validatePushDesign(b.pushDesign, currentSettings && currentSettings.pushDesign);
    if (!v.ok) errors.push(...v.errors); else out.pushDesign = v.value;
  }
  if (b.customerDesign !== undefined) {
    const v = validateCustomerDesign(b.customerDesign, currentSettings && currentSettings.customerDesign);
    if (!v.ok) errors.push(...v.errors); else out.customerDesign = v.value;
  }
  if (b.posterDesign !== undefined) {
    const v = validatePosterDesign(b.posterDesign, currentSettings && currentSettings.posterDesign);
    if (!v.ok) errors.push(...v.errors); else out.posterDesign = v.value;
  }
  if (b.chatEnabled !== undefined) {
    if (typeof b.chatEnabled !== "boolean") errors.push("chatEnabled は true / false で送ってください。");
    else out.chatEnabled = b.chatEnabled;
  }
  if (b.chatSiteWidgetEnabled !== undefined) {
    if (typeof b.chatSiteWidgetEnabled !== "boolean") errors.push("chatSiteWidgetEnabled は true / false で送ってください。");
    else out.chatSiteWidgetEnabled = b.chatSiteWidgetEnabled;
  }
  if (b.chatWidgetLabel !== undefined) {
    if (typeof b.chatWidgetLabel !== "string" || !b.chatWidgetLabel.trim() || b.chatWidgetLabel.trim().length > 30) {
      errors.push("問い合わせチャット入口の文言（chatWidgetLabel）は1〜30字で送ってください（例: チャットで問い合わせ）。");
    } else out.chatWidgetLabel = b.chatWidgetLabel.trim();
  }
  if (b.chatAiMode !== undefined) {
    if (!CHAT_AI_MODES.includes(b.chatAiMode)) {
      errors.push("AI返信モード（chatAiMode）は off（AIは読むだけ）/ draft（下書きまで。店が確認して送る）/ auto（AIがそのまま送信）で送ってください。");
    } else out.chatAiMode = b.chatAiMode;
  }
  if (b.couponRules !== undefined) {
    const v = validateCouponRules(b.couponRules);
    if (!v.ok) errors.push(...v.errors); else out.couponRules = v.value;
  }
  if (b.couponKinds !== undefined) {
    const v = validateCouponKinds(b.couponKinds, currentSettings && currentSettings.couponKinds);
    if (!v.ok) errors.push(...v.errors); else out.couponKinds = v.value;
  }
  for (const [field, min, max, label] of [["weatherLat", -90, 90, "緯度"], ["weatherLng", -180, 180, "経度"]]) {
    if (b[field] === undefined) continue;
    if (b[field] === null) { out[field] = null; continue; }
    if (typeof b[field] !== "number" || !Number.isFinite(b[field]) || b[field] < min || b[field] > max) {
      errors.push(`雨の日判定の所在地（${field}・${label}）は${min}〜${max}の数値で送ってください（nullで未設定に戻ります）。`);
    } else out[field] = b[field];
  }
  if (b.weatherPlaceLabel !== undefined) {
    if (typeof b.weatherPlaceLabel !== "string" || b.weatherPlaceLabel.trim().length > 50) {
      errors.push("雨の日判定の所在地名（weatherPlaceLabel）は50字までで送ってください（例: 東京都千代田区）。");
    } else out.weatherPlaceLabel = b.weatherPlaceLabel.trim();
  }
  return { ok: !errors.length, value: out, errors };
}

// 種類はひとつなので、今日の種類は無い（旧呼び出し互換で null）。
function kindForDate() { return null; }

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

// ---- クーポン予約配信 ----
// sendAt は日本時間の日時（"2026-12-31T10:00" または ISO文字列）。過去は受け付けない。
function validateCouponSchedule(body, nowMs = Date.now()) {
  const b = body || {}; const errors = [];
  const text = typeof b.text === "string" ? b.text.trim() : "";
  if (!text || text.length > 100) errors.push("予約配信クーポンの内容（text）は1〜100字で送ってください（例: 年末感謝クーポン ドリンク1杯無料）。");
  let sendAtMs = null;
  if (typeof b.sendAt === "string" && b.sendAt.trim()) {
    const raw = b.sendAt.trim();
    // タイムゾーン無しは日本時間として読む
    const local = raw.replace(" ", "T");
    const iso = /Z$|[+-]\d{2}:?\d{2}$/.test(local) ? local
      : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) ? `${local}:00+09:00`
      : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(local) ? `${local}+09:00` : local;
    sendAtMs = Date.parse(iso);
    if (!Number.isFinite(sendAtMs)) { errors.push("配信日時（sendAt）は日本時間で \"2026-12-31T10:00\" の形で送ってください。"); sendAtMs = null; }
  } else {
    errors.push("配信日時（sendAt）を日本時間で \"2026-12-31T10:00\" の形で送ってください。");
  }
  if (sendAtMs !== null && sendAtMs <= nowMs) errors.push("配信日時（sendAt）は未来の日時で送ってください。");
  if (sendAtMs !== null && sendAtMs > nowMs + 366 * 86400000) errors.push("配信日時（sendAt）は1年以内で送ってください。");
  let validDays = 60;
  if (b.validDays !== undefined && b.validDays !== null) {
    if (!Number.isInteger(b.validDays) || b.validDays < 1 || b.validDays > 365) {
      errors.push("クーポンの有効日数（validDays）は1〜365の整数で送ってください。");
    } else validDays = b.validDays;
  }
  return { ok: !errors.length, errors,
    value: { text, sendAtMs, sendAt: sendAtMs ? new Date(sendAtMs).toISOString() : null,
      validDays, notify: b.notify !== false } };
}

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
  if (coupon.status === "expired") return "expired";
  // 予約クーポンの仮発行（来店で確定。予約日を過ぎたら確定しない）
  if (coupon.status === "provisional") {
    return coupon.expiresDate && todayStr > coupon.expiresDate ? "expired" : "provisional";
  }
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
// ---- チャット（お客さんと店の1:1。匿名ID＋トークンはスタンプ帳と共通）----
const CHAT_TEXT_MAX = 1000;
// AI連携の返信モード（店の設定で選ぶ。既定 draft=下書きまで）
const CHAT_AI_MODES = ["off", "draft", "auto"];
// AI窓口へ渡す前に、お客さんが本文に書いた連絡先らしいものを伏せる。
// 予約の電話番号・お問い合わせ本文をAIに渡さない既存の作法と同じで、
// 店の画面（POS／コンソール）とお客さん画面では原文のまま見える。
function maskPersonalText(text) {
  return String(text || "")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[メールアドレス]")
    .replace(/0\d{1,4}[-ー−]\d{1,4}[-ー−]\d{3,4}/g, "[電話番号]")
    .replace(/\b0\d{9,10}\b/g, "[電話番号]")
    .replace(/\b\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{4}\b/g, "[カード番号らしい数字]")
    .replace(/〒?\d{3}-\d{4}/g, "[郵便番号]");
}
function maskChatMessagesForAi(messages) {
  return (messages || []).map(m => ({ ...m, text: maskPersonalText(m.text) }));
}
function maskChatThreadsForAi(threads) {
  return (threads || []).map(t => ({
    ...t,
    lastMessageText: maskPersonalText(t.lastMessageText),
    ...(t.aiDraft ? { aiDraft: { ...t.aiDraft, text: maskPersonalText(t.aiDraft.text) } } : {}),
  }));
}
function validateChatMessage(body) {
  const b = body || {};
  const text = typeof b.text === "string" ? b.text.trim() : "";
  if (!text || text.length > CHAT_TEXT_MAX) {
    return { ok: false, errors: [`メッセージ（text）は1〜${CHAT_TEXT_MAX}字で送ってください。`] };
  }
  return { ok: true, value: { text }, errors: [] };
}
// VAPID設定。env（VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY）があればそれを使う。
// 無ければ lib/vapid-store.js が初回に鍵の組を生成して Firestore
// （settings/vapid、クライアントからは読めない）に保管し、process.env へ入れる。
// 秘密鍵はコード・画面・報告に出さない。
const DEFAULT_VAPID_PUBLIC_KEY = "";
function vapidConfig(env) {
  const e = env || process.env;
  const publicKey = e.VAPID_PUBLIC_KEY || DEFAULT_VAPID_PUBLIC_KEY || null;
  const privateKey = e.VAPID_PRIVATE_KEY || null;
  const subject = e.VAPID_SUBJECT || "mailto:admin@agent-partners.space";
  return { publicKey, privateKey, subject, configured: !!(publicKey && privateKey) };
}

module.exports = {
  STAMP_OPTIONS, OPTION_IDS, OPTION_FEATURES, OPTIONS_SUM_YEN_EX_TAX,
  stampOption, stampOptionPriceId, stampTierForPrice,
  resolveOptions, entitledFeatures, hasFeature, normalizeFeatures,
  DEFAULT_STAMP_SETTINGS, STAMP_GOAL_MIN, STAMP_GOAL_MAX,
  validateStampKinds, validateStampDesign, resolveStampDesign,
  STAMP_CARD_STYLES, STAMP_CARD_STYLE_IDS, stampTriggerGroup,
  validatePushDesign, resolvePushDesign,
  validateCustomerDesign, resolveCustomerDesign, CUSTOMER_MAIN_TYPES,
  validatePosterDesign, resolvePosterDesign, POSTER_TARGETS, POSTER_SIZES, POSTER_LAYOUTS,
  resolveStampSettings, validateStampSettingsPatch, kindForDate,
  STAMP_TRIGGER_KEYS, STAMP_DAILY_LIMIT_MAX, resolveStampTriggers, validateStampTriggers,
  amountStampCount, kindForTrigger, stampTriggerGuide, kindProgress, STAMP_GOAL_MODES,
  signCode, verifyCode, newSecret,
  newCustomer, hashToken, tokenMatches, isCustomerId,
  newCouponCode, normalizeCouponCode, couponState,
  validatePushMessage, validatePushSubscription, subscriptionId, vapidConfig,
  CHAT_TEXT_MAX, CHAT_AI_MODES, validateChatMessage,
  maskPersonalText, maskChatMessagesForAi, maskChatThreadsForAi,
  COUPON_KINDS, COUPON_RULE_MAX, validateCouponRules, resolveCouponRules,
  couponRulesFor, achievementCouponRule, couponRuleTextValidDays,
  resolveCouponKinds, couponKindEnabled, validateCouponKinds, validateCouponSchedule,
  gachaAppearProbability,
  nextStreak, stepupMilestones, isDormant, isRainyWeatherCode, parseOpenMeteoRainy,
};
