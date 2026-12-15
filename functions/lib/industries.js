// 業種タイプの定義と、プランによる業種の決まり方、タイプごとの機能プリセット。
//
// 決定（2026-12-14）: 業種は「何を押さえる商売か」の5タイプに分ける。
//   1. 飲食型（全部入り: 予約・席・モバイルオーダー・店員用・POS）
//   2. 予約会計型・指名なし（整体・鍼灸、動物病院、その他の予約業）
//   3. 予約会計型・指名あり（美容室・理容室、ネイル、マツエク）
//   4. 予約だけ型（歯科・クリニック・士業など。商品・POSは出さない）
//   5. サイトだけ型（お店機能を全部隠す）
//   タイプごとに要らない設定はコンソールに出さない。公開側の注文・予約も
//   タイプに合わない物は受け付けない（未設定の既存サイトは従来どおり全部可）。
//   エステ・教室・スクールはサブスク／コースが入るまで、小売はバーコードが
//   入るまで、宿泊は泊数型が入るまで、業種として前面に出さない。
//   ライトは業種別プラン。契約（申し込み）の時にタイプを選び、
//   1サイトしか持てないので、そのタイプがそのサイトのタイプになる。
//   コンソール・AI窓口では表示のみで変更できない（変更は契約変更扱い）。
//   スタンダードから上は、サイトごとにタイプを選べる（作成時・後から変更可）。
//   旧7業種・旧10業種のidが保存済みデータに残っていても、5タイプへ読み替える。

// 機能カタログ。status: "available" = 実装済みで使える / "coming" = 近日（未実装）。
// 物販・サブスク・コース契約・都度払いは未実装で、前面のタイプには含めない。
// 使えるように見せないため、画面・説明書では必ず「近日」と出す。
const FEATURES = {
  reservation: { id: "reservation", name: "予約", status: "available" },
  staffNomination: { id: "staffNomination", name: "担当指名", status: "available" },
  pos: { id: "pos", name: "POSレジ", status: "available" },
  mobileOrder: { id: "mobileOrder", name: "モバイルオーダー", status: "available" },
  analytics: { id: "analytics", name: "分析", status: "available" },
  // スタンプ・通知・クーポン・チャットはサイト毎の別料金オプション（飲食型・予約会計型で使える）
  stampPush: { id: "stampPush", name: "スタンプ・通知・クーポン・チャット", status: "available" },
  retail: { id: "retail", name: "物販", status: "coming" },
  subscription: { id: "subscription", name: "サブスク", status: "coming" },
  course: { id: "course", name: "コース契約", status: "coming" },
  payPerUse: { id: "payPerUse", name: "都度払い", status: "coming" },
};

// 5タイプと機能プリセット。features は FEATURES の id の並び（表示順）。
// note は含まれる業態・補足（申し込み画面・コンソール・説明書で使う）。
const INDUSTRIES = [
  {
    id: "restaurant",
    name: "飲食型",
    note: "レストラン・カフェ・居酒屋など。予約・席・モバイルオーダー・店員用オーダー・POSレジ全部入り",
    features: ["reservation", "pos", "mobileOrder", "analytics", "stampPush"],
  },
  {
    id: "reservePay",
    name: "予約会計型・指名なし",
    note: "整体・鍼灸、動物病院、その他の予約業。予約・メニュー・POS会計・分析（席・モバイルオーダー・ガチャは出ません）",
    features: ["reservation", "pos", "analytics", "stampPush"],
  },
  {
    id: "reservePayNomination",
    name: "予約会計型・指名あり",
    note: "美容室・理容室、ネイル、マツエクなど。予約・担当指名・メニュー・POS会計・分析（席・モバイルオーダー・ガチャは出ません）",
    features: ["reservation", "staffNomination", "pos", "analytics", "stampPush"],
  },
  {
    id: "reservation",
    name: "予約だけ型",
    note: "歯科・クリニック・士業・事務所など。予約だけ（商品・POSレジは出ません）",
    features: ["reservation"],
  },
  {
    id: "siteonly",
    name: "サイトだけ型",
    note: "建設・工事・その他。お店機能は出さず、サイトのみ",
    features: [],
  },
];

// 旧業種id → 5タイプの読み替え。保存済みデータ（users.industry / sites.industry /
// applications.industry）に旧idが残っていても壊れないようにする。
// 前面に出さない業種（エステ・教室・小売・宿泊）は、今の形で一番近いタイプへ寄せる。
const LEGACY_INDUSTRY_MAP = {
  beauty: "reservePayNomination", // 美容・エステ → 指名あり（美容室・ネイル・マツエク中心）
  salon: "reservePayNomination", // 美容室 → 指名あり
  esthetics: "reservePay", // エステ → サブスクが入るまでは予約会計型
  school: "reservePay", // 教室・スクール → サブスクが入るまでは予約会計型
  retail: "reservePay", // 小売店 → バーコードが入るまでは予約会計型（POS会計）
  hotel: "reservation", // 宿泊 → 泊数型が入るまでは予約だけ型
  clinic: "reservation", // 歯科・クリニック → 予約だけ型
  office: "reservation", // 士業・事務所 → 予約だけ型
  construction: "siteonly", // 建設・工事 → サイトだけ型
  other: "siteonly", // その他 → サイトだけ型
  // restaurant / reservation / siteonly は新旧で同じid
};

// 保存済み・入力された業種idを5タイプのidへ読み替える。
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

// プリセットの表示文。例: "予約・POSレジ・モバイルオーダー・分析" /
// "予約・担当指名・POSレジ・分析" /
// 機能なしは "サイトのみ"。
function industryPresetLabel(industryId) {
  const preset = industryPreset(industryId);
  if (!preset.length) return "サイトのみ";
  return preset
    .map((f) => (f.status === "coming" ? `${f.name}（近日）` : f.name))
    .join("・");
}

// このタイプでその機能を使うか。未設定・不明の既存サイトは従来どおり全部可
// （業種を選ぶまでは壊さない）。タイプが決まっているサイトだけ絞る。
function industryAllows(industryId, featureId) {
  const industry = getIndustry(industryId);
  if (!industry) return true;
  return industry.features.includes(featureId);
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
  industryAllows,
  normalizeIndustry,
  validateSignupIndustry,
  effectivePlanId,
  canChooseSiteIndustry,
  resolveSiteIndustry,
  validateSiteIndustryChange,
};
