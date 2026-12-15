// Web Push 送信（VAPID）。鍵は env（VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY /
// VAPID_SUBJECT）から読む。未設定の間は送信できない（画面には「準備中」と出る）。
// 鍵の作り方: npx web-push generate-vapid-keys（公開鍵と秘密鍵の組が出る）。
// 公開鍵はお客さん画面へ渡してよい。秘密鍵は functions/.env か
// Secret Manager にだけ置き、コード・画面・報告に出さない。
const stamp = require("./stamp");

let webpush = null;
function client() {
  const cfg = stamp.vapidConfig();
  if (!cfg.configured) return null;
  if (!webpush) {
    webpush = require("web-push");
    webpush.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
  }
  return webpush;
}

// 1件送る。戻り値: { ok } / { ok:false, gone }（gone=購読が消えている。掃除対象）
async function sendPush(subscription, payload) {
  const wp = client();
  if (!wp) return { ok: false, gone: false, error: "vapid_not_configured" };
  try {
    await wp.sendNotification(
      { endpoint: subscription.endpoint, keys: subscription.keys },
      JSON.stringify(payload),
      { TTL: 60 * 60 * 24 }
    );
    return { ok: true };
  } catch (e) {
    const status = e && e.statusCode;
    return { ok: false, gone: status === 404 || status === 410, error: String((e && e.message) || e).slice(0, 200) };
  }
}

module.exports = { sendPush };
