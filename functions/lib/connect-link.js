// AI連携URL（期限付きリンク）の判定と本文。
// AI連携URLを発行するとURLが出て、そのURLをAIに渡すと開いた先に
// 接続一式（APIキー・ベースURL・認証ヘッダー・最初に叩く先・ガイド）が全部入っている。
// キーそのものはURLに入れず、リンク用トークンのハッシュを connectLinks/{digest}
// に置く。平文キーは、最初に開いてから猶予（30分）を過ぎたら消す（Functions側で処理）。
// Dola等はURLを事前取得／複数回開くことがあり、一度開いたら即失効だと
// 本番の読み取り前に消費されて「リンクが切れてる」になるため、猶予内は再表示できる。
const i18n = require("./i18n");
const CONNECT_LINK_TTL_MS = 24 * 60 * 60 * 1000; // 発行から24時間
const CONNECT_LINK_GRACE_MS = 30 * 60 * 1000; // 最初に開いてから30分は再表示できる

// リンクトークンは32バイトのhex（64文字）。形が合わないものは探しに行かない。
function isConnectLinkToken(token) {
  return typeof token === "string" && /^[0-9a-f]{64}$/.test(token);
}

// 保存済みドキュメントと現在時刻から、開けるかどうかを判定する。
// data: { apiKey, expiresAt（Timestamp or Date or millis）, usedAt } | null
function toMillis(v) {
  if (v && typeof v.toMillis === "function") return v.toMillis();
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return v;
  if (v && typeof v.seconds === "number") return v.seconds * 1000;
  return null;
}

function connectLinkState(data, nowMs) {
  if (!data || typeof data.apiKey !== "string" || !data.apiKey) return "not_found";
  const usedMs = toMillis(data.usedAt);
  if (usedMs !== null && nowMs > usedMs + CONNECT_LINK_GRACE_MS) return "used";
  const exp = toMillis(data.expiresAt);
  if (exp !== null && nowMs > exp) return "expired";
  return "ok";
}

// AIがURLを開いた先で読む接続一式。プレーンテキストで、そのまま読める形。
// Dola等、認証ヘッダーを付けられないAIでも繋がるよう、AI連携URL自体を
// APIベースURLにする（町おこしの「ベースURLにID入り」と同じ形）。
// 例: GET https://dx-taro.web.app/connect/{token}/setup-status（ヘッダー不要）
// setup-status の内容を、連携URL本文の冒頭にそのまま載せる形。
// Dola等は連携URL自体は開けて本文を読めるが、続きパスを叩く段階で
// 止まることがあるため、開いた時点で接続確認・サイト一覧・現状が分かる。
function setupStatusLines(status) {
  if (!status || status.connected !== true) return [];
  const cs = i18n.connectStrings(status.lang);
  if (cs) {
    const sites = Array.isArray(status.sites) ? status.sites : [];
    const lines = [cs.connected, "", cs.sites.replace("{n}", sites.length)];
    if (sites.length === 0) lines.push(cs.noSites);
    else for (const site of sites) {
      lines.push("- 「" + (site.name || cs.unnamed) + "」"
        + (site.kind === "trial" ? cs.draft : "")
        + (site.published ? cs.published : cs.unpublished)
        + " siteId: " + site.siteId);
    }
    const remaining = Array.isArray(status.remaining) ? status.remaining : [];
    if (remaining.length) { lines.push("", cs.remaining); for (const item of remaining) lines.push("- " + item); }
    if (status.next) lines.push("", cs.next + status.next);
    lines.push("", "---", "");
    return lines;
  }
  const sites = Array.isArray(status.sites) ? status.sites : [];
  const lines = [
    "接続できています。DX-taro じぶんでサイト作成 AI窓口につながりました。",
    "",
    "サイト一覧（" + sites.length + "件）:",
  ];
  if (sites.length === 0) {
    lines.push("- まだサイトがありません");
  } else {
    for (const site of sites) {
      lines.push("- 「" + (site.name || "（名前なし）") + "」"
        + (site.kind === "trial" ? "（試作）" : "")
        + (site.published ? " 公開済み" : " 未公開")
        + " siteId: " + site.siteId);
    }
  }
  const remaining = Array.isArray(status.remaining) ? status.remaining : [];
  if (remaining.length) {
    lines.push("", "残っていること:");
    for (const item of remaining) lines.push("- " + item);
  }
  if (status.next) lines.push("", "次の一手: " + status.next);
  lines.push("", "---", "");
  return lines;
}

function connectLinkBody(apiKey, linkToken, status) {
  const base = linkToken ? "https://dx-taro.web.app/connect/" + linkToken : null;
  const cs = i18n.connectStrings(status && status.lang);
  if (cs) {
    const lines = [...setupStatusLines(status), cs.connect, "", cs.guide];
    if (base) {
      lines.push(cs.base + base, cs.baseNote, "",
        cs.first.replace("{base}", base),
        cs.siteList.replace("{base}", base), "",
        cs.alt.replace("{key}", apiKey));
    } else {
      lines.push(cs.base + "https://dx-taro.web.app/api/v1",
        "X-AI-Key: " + apiKey, "",
        cs.first.replace("{base}", "https://dx-taro.web.app/api/v1"));
    }
    lines.push(cs.manual, "", cs.note);
    return lines.join("\n") + "\n";
  }
  const lines = [
    ...setupStatusLines(status),
    "DX-taro じぶんでサイト作成に接続してください。",
    "",
    "接続ガイド（最初に読んでください）: https://dx-taro.web.app/ai-connect.html",
  ];
  if (base) {
    lines.push(
      "APIベースURL: " + base,
      "このベースURLの続きにパスを付けて叩いてください。認証ヘッダーは不要です（URL自体が鍵です）。",
      "",
      "まず GET " + base + "/setup-status を叩いて接続を確認してください。",
      "サイト一覧は GET " + base + "/sites です。以後のAPIも同じく、ベースURLの続きにパスを付けてください。",
      "",
      "ヘッダーを付けられる環境では、代わりに APIベースURL https://dx-taro.web.app/api/v1 に認証ヘッダー X-AI-Key: " + apiKey + " を付けて叩いても同じです。",
    );
  } else {
    lines.push(
      "APIベースURL: https://dx-taro.web.app/api/v1",
      "認証ヘッダー: X-AI-Key: " + apiKey,
      "",
      "まず GET https://dx-taro.web.app/api/v1/setup-status を叩いて接続を確認してください。",
    );
  }
  lines.push(
    "確認できたら、取扱説明 https://dx-taro.web.app/ai-manual.html を読んで、サイト一覧と進捗メモを確認し、現状を報告してください。",
    "独自ドメインは今なら1つついてきます。ユーザーが取りたい名前を言ったら、空いているドメイン（.comなど）を探して候補を出し、「このドメインで申し込みますか？」と確認してください。申し込みは、ユーザーが管理画面で「申し込み」を押すか、明示的に「申し込んで」と言ったときだけ行ってください。",
    "",
    "※このAI連携URLは、最初に開いてから30分以内なら何度でも開けます。上のAPIベースURLを控えてください。30分を過ぎるとこの本文は表示されなくなりますが、ベースURLでの接続はキーが無効化されるまで使えます。",
  );
  return lines.join("\n") + "\n";
}

// 開けなかったときの本文（AIにも人にも分かる形）。
function connectLinkGoneBody(state, lang) {
  const cs = i18n.connectStrings(lang);
  if (cs) {
    const reason = state === "used" ? cs.goneUsed : state === "expired" ? cs.goneExpired : cs.goneNotFound;
    return [reason, cs.reissue].join("\n") + "\n";
  }
  const reason = state === "used"
    ? "このAI連携URLは、最初に開いてから30分を過ぎているため、もう表示できません。"
    : state === "expired"
      ? "このAI連携URLは期限切れです（発行から24時間）。"
      : "このAI連携URLは見つかりませんでした。URLが途中で切れていないか確認してください。";
  return [
    reason,
    "接続するには、管理画面の「AI-DXシステム（AI窓口）」でAI連携URLを新しく発行し、AIに渡してください。",
  ].join("\n") + "\n";
}

// AI連携URLの続きにパスを付けたAPI呼び出しを、通常のAPIパスへ読み替える。
// /connect/{token}/setup-status → ["api","v1","setup-status"]（認証はトークンで行う）
// /api/v1/connect/{token}/sites/{id} → ["api","v1","sites","{id}"] も同じ。
// 続きが無い（連携URLそのもの）場合は本文表示なので null。
// 注意: Express の req.path は読み取り専用（getterのみ）で代入しても変わらない。
// 読み替えは req.path ではなく、ルーティングに使うセグメント配列側で行うこと。
function rewriteConnectApiSegments(seg) {
  if (!Array.isArray(seg)) return null;
  if (seg.length >= 3 && seg[0] === "connect") {
    return { connectToken: seg[1], seg: ["api", "v1", ...seg.slice(2)] };
  }
  if (seg.length >= 5 && seg[0] === "api" && seg[1] === "v1" && seg[2] === "connect") {
    return { connectToken: seg[3], seg: ["api", "v1", ...seg.slice(4)] };
  }
  return null;
}

module.exports = { CONNECT_LINK_TTL_MS, CONNECT_LINK_GRACE_MS, isConnectLinkToken, connectLinkState, setupStatusLines, connectLinkBody, connectLinkGoneBody, rewriteConnectApiSegments };
