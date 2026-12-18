// Stripe webhook の署名検証に失敗したリクエストの見分け（純粋関数）。
//
// 背景（2026-12-18 21:51）: Stripe ダッシュボードのエラー率は0%なのに、
// うちのシステムエラー通知だけが「署名検証に失敗」で飛んだ。公開URLなので、
// Stripe でないもの（スキャン・誤送信・他所のイベント等）を拾うことがある。
// 明らかに Stripe でないリクエストは静かに400で落とし、エラー通知しない。
// Stripe らしいのに検証が落ちた場合（シークレット違い・テスト/本番混在・
// 再送の古いタイムスタンプ等）は今まで通り通知し、送信元などの手がかりを添える。
//
// Stripe の正規リクエストの特徴:
//   - Stripe-Signature ヘッダー: t=<unix秒>,v1=<64桁hex>[,v0=...]
//   - User-Agent: Stripe/1.0 (+https://stripe.com/docs/webhooks)
//   - 本文JSON: { id: "evt_...", object: "event", type: "...", livemode, api_version, data: {...} }
//
// 本文や署名値そのものはログ・通知に出さない（個人情報・秘密の混入防止）。
// 出すのは IP / User-Agent / イベント種別・ID / livemode / 署名タイムスタンプまで。

const SIGNATURE_RE = /(?:^|,)\s*t=(\d+)\s*(?:,|$)/;
const V1_RE = /(?:^|,)\s*v1=([0-9a-fA-F]{64})\s*(?:,|$)/;

function header(req, name) {
  const h = (req && req.headers) || {};
  const v = h[name] != null ? h[name] : h[name.toLowerCase()];
  return Array.isArray(v) ? v.join(", ") : (v == null ? "" : String(v));
}

function clientIp(req) {
  const forwarded = header(req, "x-forwarded-for").split(",")[0].trim();
  if (forwarded) return forwarded;
  if (req && req.ip) return String(req.ip);
  if (req && req.socket && req.socket.remoteAddress) return String(req.socket.remoteAddress);
  return "";
}

// 本文からイベントの素性だけ取り出す（中身のデータは出さない）。
function eventShape(rawBody) {
  let parsed = null;
  try {
    const text = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody || "");
    if (!text) return null;
    parsed = JSON.parse(text);
  } catch (_) {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  return {
    id: typeof parsed.id === "string" ? parsed.id : "",
    object: typeof parsed.object === "string" ? parsed.object : "",
    type: typeof parsed.type === "string" ? parsed.type : "",
    livemode: typeof parsed.livemode === "boolean" ? parsed.livemode : null,
    apiVersion: typeof parsed.api_version === "string" ? parsed.api_version : "",
    account: typeof parsed.account === "string" ? parsed.account : "",
  };
}

// 戻り値: { stripeLike, reasons[], ip, userAgent, event, signatureTimestamp }
// stripeLike=false は「明らかに Stripe でない」= 静かに400、通知なし。
function inspectWebhookRequest(req) {
  const signature = header(req, "stripe-signature").trim();
  const userAgent = header(req, "user-agent").trim();
  const event = eventShape(req && req.rawBody);
  const tMatch = signature.match(SIGNATURE_RE);
  const reasons = [];

  if (!signature) reasons.push("Stripe-Signatureヘッダーなし");
  else if (!tMatch || !V1_RE.test(signature)) reasons.push("Stripe-Signatureの形式が違う");

  if (!userAgent) reasons.push("User-Agentなし");
  else if (!/stripe/i.test(userAgent)) reasons.push("User-AgentがStripeでない");

  if (!event) reasons.push("本文がJSONでない");
  else {
    if (!/^evt_[A-Za-z0-9]+$/.test(event.id)) reasons.push("イベントID（evt_…）でない");
    if (event.object !== "event") reasons.push("objectがeventでない");
    if (!event.type) reasons.push("イベント種別なし");
  }

  return {
    stripeLike: reasons.length === 0,
    reasons,
    ip: clientIp(req),
    userAgent,
    event,
    signatureTimestamp: tMatch ? Number(tMatch[1]) : null,
  };
}

// ログ・通知用の手がかり（1行ずつ）。署名値・本文は含めない。
function describeWebhookRequest(info, nowMs) {
  const lines = [];
  lines.push(`送信元IP: ${info.ip || "-"}`);
  lines.push(`User-Agent: ${info.userAgent ? info.userAgent.slice(0, 200) : "-"}`);
  if (info.event) {
    lines.push(`イベント: ${info.event.type || "-"} / ${info.event.id || "-"}` +
      ` / livemode: ${info.event.livemode == null ? "-" : info.event.livemode}` +
      (info.event.apiVersion ? ` / api_version: ${info.event.apiVersion}` : "") +
      (info.event.account ? ` / account: ${info.event.account}` : ""));
  } else {
    lines.push("イベント: 本文から読み取れず");
  }
  if (info.signatureTimestamp) {
    const ageSec = Math.round(((nowMs || Date.now()) / 1000) - info.signatureTimestamp);
    lines.push(`署名タイムスタンプ: ${info.signatureTimestamp}（${ageSec}秒前）`);
  }
  if (info.reasons && info.reasons.length) {
    lines.push(`Stripeでないと判断した理由: ${info.reasons.join("、")}`);
  }
  return lines.join("\n");
}

module.exports = { inspectWebhookRequest, describeWebhookRequest, eventShape };
