// 試作枠の判定。本番サイト枠とは別に、公開できない試作サイトを持てる。
// 試作枠数: ライト1 / スタンダード1 / プロ3 / プロマックス5（lib/plans.js の trialSites）。
// 試作は公開できない。MY書庫に入れた試作は枠を消費しない（書庫は上限に数えない既存の考え方）。
// ページ数は本番・試作を合算してプランの全ページ上限に数える（容量の上限のため）。

const KINDS = ["production", "trial"];

// kind が無い既存サイトは本番として扱う。
function kindOf(site) {
  return site && site.kind === "trial" ? "trial" : "production";
}

function isTrial(site) {
  return kindOf(site) === "trial";
}

// kind 指定の検証。未指定は本番。
function validateKind(kind) {
  if (kind === undefined || kind === null || kind === "") return { ok: true, kind: "production" };
  if (KINDS.includes(kind)) return { ok: true, kind };
  return { ok: false, code: "kind_invalid", message: "kind は production（本番）か trial（試作）で送ってください。" };
}

// 本番・試作それぞれの使用数。sites は kind を持つオブジェクトの配列。
function usage(sites) {
  let production = 0;
  let trial = 0;
  for (const s of sites || []) {
    if (isTrial(s)) trial += 1;
    else production += 1;
  }
  return { production, trial };
}

// その kind のサイトをもう1件作れるか。limits は { maxSites, trialSites }。
function canCreate(sites, limits, kind) {
  const u = usage(sites);
  if (kind === "trial") return u.trial < (limits.trialSites || 0);
  return u.production < (limits.maxSites || 0);
}

// 作成できない理由の文面。
function limitMessage(limits, kind) {
  if (kind === "trial") {
    return `試作は最大${limits.trialSites || 0}件です（ご契約プランの上限）。今の試作をMY書庫に入れるか削除すると、新しい試作を作れます。書庫に入れた試作は何個でも貯められます。`;
  }
  return `本番サイトは最大${limits.maxSites || 0}件です（ご契約プランの上限）。`;
}

// 本番⇄試作の切り替え可否。切り替え先の枠に空きがあること。
// 同じ kind への変更は可（何もしない）。
function canChangeKind(sites, site, limits, toKind) {
  if (kindOf(site) === toKind) return { ok: true };
  const others = (sites || []).filter((s) => s !== site && (!site.id || s.id !== site.id));
  if (canCreate(others, limits, toKind)) return { ok: true };
  return {
    ok: false,
    code: toKind === "trial" ? "trial_limit" : "site_limit",
    message: toKind === "trial"
      ? `試作枠が上限の${limits.trialSites || 0}件に達しているため、試作に戻せません。今の試作をMY書庫に入れるか削除してください。`
      : `本番サイト枠が上限の${limits.maxSites || 0}件に達しているため、本番にできません。今の本番サイトを試作に戻すか、MY書庫に入れるか削除してください。`,
  };
}

module.exports = { KINDS, kindOf, isTrial, validateKind, usage, canCreate, limitMessage, canChangeKind };
