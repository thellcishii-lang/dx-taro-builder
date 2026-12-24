// 接続用URL（一度だけ開ける期限付きリンク）の判定と本文。
// APIキーを発行すると接続用URLが出て、そのURLをAIに渡すと開いた先に
// 接続一式（APIキー・ベースURL・認証ヘッダー・最初に叩く先・ガイド）が全部入っている。
// キーそのものはURLに入れず、リンク用トークンのハッシュを connectLinks/{digest}
// に置き、平文キーは開かれるまでだけ保持して、開いたら消す（Functions側で処理）。
const CONNECT_LINK_TTL_MS = 24 * 60 * 60 * 1000; // 発行から24時間

// リンクトークンは32バイトのhex（64文字）。形が合わないものは探しに行かない。
function isConnectLinkToken(token) {
  return typeof token === "string" && /^[0-9a-f]{64}$/.test(token);
}

// 保存済みドキュメントと現在時刻から、開けるかどうかを判定する。
// data: { apiKey, expiresAt（Timestamp or Date or millis）, usedAt } | null
function connectLinkState(data, nowMs) {
  if (!data || typeof data.apiKey !== "string" || !data.apiKey) return "not_found";
  if (data.usedAt) return "used";
  const exp = data.expiresAt && typeof data.expiresAt.toMillis === "function"
    ? data.expiresAt.toMillis()
    : data.expiresAt instanceof Date ? data.expiresAt.getTime()
    : typeof data.expiresAt === "number" ? data.expiresAt : null;
  if (exp !== null && nowMs > exp) return "expired";
  return "ok";
}

// AIがURLを開いた先で読む接続一式。プレーンテキストで、そのまま読める形。
function connectLinkBody(apiKey) {
  return [
    "DX-taro じぶんでサイト作成に接続してください。",
    "",
    "接続ガイド（最初に読んでください）: https://dx-taro.web.app/ai-connect.html",
    "APIベースURL: https://dx-taro.web.app/api/v1",
    "認証ヘッダー: X-AI-Key: " + apiKey,
    "",
    "まず GET https://dx-taro.web.app/api/v1/setup-status を叩いて接続を確認してください。",
    "確認できたら、取扱説明 https://dx-taro.web.app/ai-manual.html を読んで、サイト一覧と進捗メモを確認し、現状を報告してください。",
    "独自ドメインは今なら1つついてきます。ユーザーが取りたい名前を言ったら、空いているドメイン（.comなど）を探して候補を出し、「このドメインで申し込みますか？」と確認してください。申し込みは、ユーザーが管理画面で「申し込み」を押すか、明示的に「申し込んで」と言ったときだけ行ってください。",
    "",
    "※この接続用URLは一度だけ開けるリンクです。上のAPIキーを控えてください。もう一度開いても表示されません。",
  ].join("\n") + "\n";
}

// 開けなかったときの本文（AIにも人にも分かる形）。
function connectLinkGoneBody(state) {
  const reason = state === "used"
    ? "この接続用URLは既に開かれています（一度だけ開けるリンクです）。"
    : state === "expired"
      ? "この接続用URLは期限切れです（発行から24時間）。"
      : "この接続用URLは見つかりませんでした。URLが途中で切れていないか確認してください。";
  return [
    reason,
    "接続するには、管理画面の「AI-DXシステム（AI窓口）」でAPIキーを新しく発行し、新しい接続用URLをAIに渡してください。",
  ].join("\n") + "\n";
}

module.exports = { CONNECT_LINK_TTL_MS, isConnectLinkToken, connectLinkState, connectLinkBody, connectLinkGoneBody };
