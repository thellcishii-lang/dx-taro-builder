// 独自ドメイン申し込み（今なら1つついてくる特典）。
// サイトごとに1件。実際の取得・設定は運営が行う（ここでは申し込み受付のみ）。
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

function normalizeDomain(value) {
  if (typeof value !== "string") return null;
  const d = value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return DOMAIN_RE.test(d) ? d : null;
}

function validateDomainRequest(body) {
  const b = body || {};
  if (typeof b.siteId !== "string" || !b.siteId.trim()) {
    return { ok: false, code: "site_id_required", message: "siteId を送ってください。" };
  }
  if (typeof b.desired !== "string" || !b.desired.trim()) {
    return { ok: false, code: "desired_required", message: "取りたいドメイン名（desired）を送ってください。" };
  }
  if (b.desired.length > 200) {
    return { ok: false, code: "desired_too_long", message: "取りたいドメイン名が長すぎます（200字まで）。" };
  }
  const domain = normalizeDomain(b.domain);
  if (!domain) {
    return { ok: false, code: "domain_invalid", message: "ドメインは example.com のような形（.com 等つき）で送ってください。" };
  }
  return { ok: true, siteId: b.siteId.trim(), desired: b.desired.trim(), domain };
}

function domainRequestShape(id, d, isoTime) {
  return {
    id,
    siteId: d.siteId || null,
    siteName: d.siteName || "",
    desired: d.desired || "",
    domain: d.domain || "",
    status: d.status || "pending",
    source: d.source || null,
    createdAt: isoTime ? isoTime(d.createdAt) : null,
    updatedAt: isoTime ? isoTime(d.updatedAt) : null,
  };
}

module.exports = { normalizeDomain, validateDomainRequest, domainRequestShape };
