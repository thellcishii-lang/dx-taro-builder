// 業種の定義と、プランによる業種の決まり方。
//
// 決定（2026-12-12）:
//   - ライトは業種別プラン。契約（申し込み）の時に業種を選び、
//     1サイトしか持てないので、その業種がそのサイトの業種になる。
//     コンソール・AI窓口では表示のみで変更できない（変更は契約変更扱い）。
//   - スタンダードから上は、サイトごとに業種を選べる（作成時・後から変更可）。
//   - 業種で機能はロックしない（お店機能は飲食店以外でも使える。予約はエステ等でも使う）。
//   - 業種が未設定の既存アカウント・サイトは「未設定」として扱い、壊さない。

const INDUSTRIES = [
  { id: "restaurant", name: "飲食店" },
  { id: "esthetics", name: "エステサロン" },
  { id: "salon", name: "美容室" },
  { id: "clinic", name: "歯科・クリニック" },
  { id: "retail", name: "小売店" },
  { id: "hotel", name: "宿泊" },
  { id: "school", name: "教室・スクール" },
  { id: "office", name: "士業・事務所" },
  { id: "construction", name: "建設・工事" },
  { id: "other", name: "その他" },
];

function getIndustry(industryId) {
  return INDUSTRIES.find((i) => i.id === industryId) || null;
}

function isValidIndustry(industryId) {
  return !!getIndustry(industryId);
}

// 表示名。未設定・不明は null（画面側で「未設定」と出す）
function industryName(industryId) {
  const industry = getIndustry(industryId);
  return industry ? industry.name : null;
}

// 入力を正規化する。空・未指定は null、不正な値は undefined（エラー判定用）
function normalizeIndustry(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return isValidIndustry(trimmed) ? trimmed : undefined;
}

// 申し込み時の業種検証。ライトは必須、他プランは任意（選んだら正しい業種であること）。
// 戻り値: { industry: 保存する業種ID or null, errors: [メッセージ] }
function validateSignupIndustry(planId, value) {
  const industry = normalizeIndustry(value);
  if (industry === undefined) {
    return { industry: null, errors: ["業種の指定が正しくありません。"] };
  }
  if (planId === "light" && !industry) {
    return { industry: null, errors: ["ライトプランは業種別です。業種を選んでください。"] };
  }
  return { industry, errors: [] };
}

// アカウントの実効プラン。billingStatus が無いレガシーアカウントはプロ相当
// （plans.limitsForUser と同じ扱い。業種もサイトごとに選べる）。
function effectivePlanId(userData) {
  const d = userData || {};
  if (!("billingStatus" in d)) return "pro";
  return d.plan || "pro";
}

// サイトごとの業種を選べるプランか（ライト以外）
function canChooseSiteIndustry(planId) {
  return planId !== "light";
}

// サイト作成時の業種を決める。
//   planId: 実効プラン、userIndustry: 契約時の業種（users.industry）、
//   requested: 作成時に指定された業種（任意）
// 戻り値: { ok: true, industry } / { ok: false, code, message }
function resolveSiteIndustry({ planId, userIndustry, requested }) {
  const req = normalizeIndustry(requested);
  if (req === undefined) {
    return { ok: false, code: "industry_invalid", message: "業種の指定が正しくありません。" };
  }
  if (!canChooseSiteIndustry(planId)) {
    // ライトは契約時の業種で固定。違う業種を指定したら止める。
    const contract = normalizeIndustry(userIndustry) || null;
    if (req && contract && req !== contract) {
      return {
        ok: false,
        code: "industry_fixed",
        message: `ライトプランは業種別で、契約時の業種（${industryName(contract)}）で固定です。業種を変える場合は契約変更が必要です。`,
      };
    }
    return { ok: true, industry: contract || req };
  }
  return { ok: true, industry: req };
}

// 既存サイトの業種変更が許されるか判定する。
// ライトは契約業種と違う値への変更不可（同じ値・未設定への戻しも含め変更自体を受け付けない）。
function validateSiteIndustryChange({ planId, userIndustry, requested }) {
  const req = normalizeIndustry(requested);
  if (req === undefined) {
    return { ok: false, code: "industry_invalid", message: "業種の指定が正しくありません。" };
  }
  if (!canChooseSiteIndustry(planId)) {
    return {
      ok: false,
      code: "industry_fixed",
      message: "ライトプランは業種別で、契約時の業種で固定です。業種を変える場合は契約変更が必要です。",
    };
  }
  return { ok: true, industry: req };
}

module.exports = {
  INDUSTRIES,
  getIndustry,
  isValidIndustry,
  industryName,
  normalizeIndustry,
  validateSignupIndustry,
  effectivePlanId,
  canChooseSiteIndustry,
  resolveSiteIndustry,
  validateSiteIndustryChange,
};
