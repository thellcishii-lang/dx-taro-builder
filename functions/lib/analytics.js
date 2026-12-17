// アクセス解析・検索の設定（GA測定ID／Search Console所有権確認コード）の検証。
// 保存先は sites ドキュメントの gaMeasurementId / gscVerificationCode。
// 公開ページへのタグ注入は配信時（public/view.html）だけ行い、保存HTMLは変えない。
// コンソール（public/index.html）にも同じ判定を写してある（静的ページから
// このファイルを読めないため）。形式を変えるときは両方直すこと。

const GA_RE = /^G-[A-Z0-9]{4,20}$/;
const GSC_CODE_RE = /^[A-Za-z0-9_-]{10,128}$/;

// GA測定ID: "G-XXXX" 形式だけ受ける。null・空文字は解除（value: null）。
function normalizeGaMeasurementId(input) {
  if (input == null) return { ok: true, value: null };
  if (typeof input !== "string") {
    return { ok: false, code: "ga_measurement_id_invalid", message: "gaMeasurementId は「G-」で始まる測定IDの文字列か、解除する場合は null で送ってください。" };
  }
  const v = input.trim().toUpperCase();
  if (!v) return { ok: true, value: null };
  if (!GA_RE.test(v)) {
    return { ok: false, code: "ga_measurement_id_invalid", message: "GA測定IDの形式が違います。「G-」で始まる測定ID（例: G-XXXXXXXXXX）だけを入れてください。タグ全体ではなく測定IDだけです。" };
  }
  return { ok: true, value: v };
}

// metaタグの属性値を読む（引用符あり・なし、属性の順番は問わない）。
function metaAttr(tag, name) {
  const m = tag.match(new RegExp("\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i"));
  if (!m) return null;
  return m[1] ?? m[2] ?? m[3] ?? null;
}

// Search Console所有権確認コード: コードだけでも、
// <meta name="google-site-verification" content="..."> 全体を貼っても受ける
// （貼られた場合は content のコードだけ抜き出して保存する）。
// null・空文字は解除（value: null）。
function normalizeGscVerificationCode(input) {
  if (input == null) return { ok: true, value: null };
  if (typeof input !== "string") {
    return { ok: false, code: "gsc_verification_code_invalid", message: "gscVerificationCode は確認コードの文字列（metaタグ全体でも可）か、解除する場合は null で送ってください。" };
  }
  let v = input.trim();
  if (!v) return { ok: true, value: null };
  if (v.includes("<")) {
    const tags = v.match(/<meta\b[^>]*>/gi) || [];
    const tag = tags.find((t) => (metaAttr(t, "name") || "").toLowerCase() === "google-site-verification");
    const code = tag ? metaAttr(tag, "content") : null;
    if (!code) {
      return { ok: false, code: "gsc_verification_code_invalid", message: "Search Consoleの確認コードが読み取れませんでした。metaタグ全体（<meta name=\"google-site-verification\" content=\"...\">）か、content のコードだけを入れてください。" };
    }
    v = code.trim();
  }
  if (!GSC_CODE_RE.test(v)) {
    return { ok: false, code: "gsc_verification_code_invalid", message: "Search Consoleの確認コードの形式が違います。metaタグ全体か、content のコードだけを入れてください。" };
  }
  return { ok: true, value: v };
}

module.exports = { normalizeGaMeasurementId, normalizeGscVerificationCode, GA_RE, GSC_CODE_RE };
