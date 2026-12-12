// 業種の定義と、プランによる業種の決まり方、業種ごとの機能プリセット。
//
// 決定（2026-12-12）:
//   - 業種は7つに絞る。業種を選ぶと、その業種で使う機能が最初から揃って出る。
//   - ライトは業種別プラン。契約（申し込み）の時に業種を選び、
//     1サイトしか持てないので、その業種がそのサイトの業種になる。
//     コンソール・AI窓口では表示のみで変更できない（変更は契約変更扱い）。
//   - スタンダードから上は、サイトごとに業種を選べる（作成時・後から変更可）。
//   - 業種で機能は完全にロックしない（プリセットは表示の初期形で、
//     設定で全機能を出せる逃げ道を残す）。
//   - 業種が未設定の既存アカウント・サイトは「未設定」として扱い、壊さない。
//   - 旧10業種のidが保存済みデータに残っていても、新7業種へ読み替えて扱う。

// 機能カタログ。status: "available" = 実装済みで使える / "coming" = 近日（未実装）。
// 物販・サブスク・コース契約・都度払いは未実装。サブスクはStripe Connect審査後に有効化する前提。
// 使えるように見せないため、画面・説明書では必ず「近日」と出す。
const FEATURES = {
  reservation: { id: "reservation", name: "予約", status: "available" },
  pos: { id: "pos", name: "POSレジ", status: "available" },
  mobileOrder: { id: "mobileOrder", name: "モバイルオーダー", status: "available" },
  retail: { id: "retail", name: "物販", status: "coming" },
  subscription: { id: "subscription", name: "サブスク", status: "coming" },
  course: { id: "course", name: "コース契約", status: "coming" },
  payPerUse: { id: "payPerUse", name: "都度払い", status: "coming" },
};

// 業種7つと機能プリセット。features は FEATURES の id の並び（表示順）。
// note は含まれる業態・補足（申し込み画面・コンソール・説明書で使う）。
const INDUSTRIES = [
  {
    id: "restaurant",
    name: "飲食店",
    note: "レストラン・カフェ・居酒屋など",
    features: ["reservation", "pos", "mobileOrder"],
  },
  {
    id: "beauty",
    name: "美容・エステ",
    note: "エステサロン・美容室・ネイル・まつエクなど",
    features: ["reservation", "payPerUse", "course", "retail", "subscription"],
  },
  {
    id: "school",
    name: "教室・スクール",
    note: "習い事・塾・レッスンなど。サブスクは月謝として使います",
    features: ["reservation", "subscription"],
  },
  {
    id: "retail",
    name: "小売店",
    note: "物販のお店",
    features: ["retail"],
  },
  {
    id: "hotel",
    name: "宿泊",
    note: "旅館・ホテル・民泊など。予約は泊数型（近日）",
    features: ["reservation"],
  },
  {
    id: "reservation",
    name: "予約だけ",
    note: "歯科・クリニック・士業・事務所など",
    features: ["reservation"],
  },
  {
    id: "siteonly",
    name: "サイトだけ",
    note: "建設・工事・その他。機能は付けず、サイトのみ",
    features: [],
  },
];

// 旧10業種 → 新7業種の読み替え。保存済みデータ（users.industry / sites.industry /
// applications.industry）に旧idが残っていても壊れないようにする。
const LEGACY_INDUSTRY_MAP = {
  esthetics: "beauty", // エステサロン → 美容・エステ
  salon: "beauty", // 美容室 → 美容・エステ
  clinic: "reservation", // 歯科・クリニック → 予約だけ
  office: "reservation", // 士業・事務所 → 予約だけ
  construction: "siteonly", // 建設・工事 → サイトだけ
  other: "siteonly", // その他 → サイトだけ
  // restaurant / retail / hotel / school は新旧で同じid
};

// 保存済み・入力された業種idを新7業種のidへ読み替える。
// 未設定・不明は null。
function migrateIndustryId(industryId) {
  if (typeof industryId !== "string") return null;
  const trimmed = industryId.trim();
  if (!trimmed) return null;
  if (INDUSTRIES.some((i) => i.id === trimmed)) return trimmed;
  return LEGACY_INDUSTRY_MAP[trimmed] || null;
}

function getIndustry(industryId) {
  const id = migrateIndustryId(industryId);
  return INDUSTRIES.find((i) => i.id === id) || null;
}

function isValidIndustry(industryId) {
  return !!getIndustry(industryId);
}

// 表示名。未設定・不明は null（画面側で「未設定」と出す）。旧idは新業種名で出す。
function industryName(industryId) {
  const industry = getIndustry(industryId);
  return industry ? industry.name : null;
}

// 業種の機能プリセットを解決する。
// 戻り値: [{ id, name, status }]（status: "available" / "coming"）。未設定・不明は []。
function industryPreset(industryId) {
  const industry = getIndustry(industryId);
  if (!industry) return [];
  return industry.features.map((fid) => ({ ...FEATURES[fid] }));
}

// プリセットの表示文。例: "予約・POSレジ・モバイルオーダー" /
// "予約・都度払い（近日）・コース契約（近日）・物販（近日）・サブスク（近日）" /
// 機能なしは "サイトのみ"。
function industryPresetLabel(industryId) {
  const preset = industryPreset(industryId);
  if (!preset.length) return "サイトのみ";
  return preset
    .map((f) => (f.status === "coming" ? `${f.name}（近日）` : f.name))
    .join("・");
}

// 入力を正規化する。空・未指定は null、不正な値は undefined（エラー判定用）。
// 旧idが来たら新idへ読み替えて保存する。
function normalizeIndustry(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return migrateIndustryId(trimmed) || undefined;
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
    // 契約業種が旧idで保存されていても新idへ読み替えて比べる。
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
  FEATURES,
  INDUSTRIES,
  LEGACY_INDUSTRY_MAP,
  migrateIndustryId,
  getIndustry,
  isValidIndustry,
  industryName,
  industryPreset,
  industryPresetLabel,
  normalizeIndustry,
  validateSignupIndustry,
  effectivePlanId,
  canChooseSiteIndustry,
  resolveSiteIndustry,
  validateSiteIndustryChange,
};
