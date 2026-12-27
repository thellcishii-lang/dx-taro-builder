// VAPID鍵の保管。env（VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY）があればそれを使い、
// 無ければ初回に鍵の組を生成して Firestore settings/vapid に保管する
// （firestore.rules で settings はクライアントから読めない。サーバーだけ）。
// 秘密鍵はコード・画面・報告に出さない。生成した鍵は process.env へ入れ、
// 以後は stamp.vapidConfig() がそのまま読める形にする。
const stamp = require("./stamp");

let ensured = null; // プロセス内で1回だけ確認する（Promiseを共有）

async function ensureVapid(db) {
  if (stamp.vapidConfig().configured) return stamp.vapidConfig();
  if (!ensured) {
    ensured = (async () => {
      const ref = db.doc("settings/vapid");
      const snap = await ref.get();
      let data = snap.exists ? snap.data() : null;
      if (!data || !data.publicKey || !data.privateKey) {
        const keys = require("web-push").generateVAPIDKeys();
        data = {
          publicKey: keys.publicKey,
          privateKey: keys.privateKey,
          subject: "mailto:admin@agent-partners.space",
          createdAt: new Date().toISOString(),
        };
        // 同時生成で上書きし合わないよう、無ければ作る形にする
        try {
          await ref.create(data);
        } catch (_) {
          const again = await ref.get();
          if (again.exists && again.data().publicKey && again.data().privateKey) data = again.data();
          else await ref.set(data);
        }
      }
      process.env.VAPID_PUBLIC_KEY = data.publicKey;
      process.env.VAPID_PRIVATE_KEY = data.privateKey;
      if (data.subject && !process.env.VAPID_SUBJECT) process.env.VAPID_SUBJECT = data.subject;
      return stamp.vapidConfig();
    })().catch((e) => { ensured = null; throw e; });
  }
  return ensured;
}

module.exports = { ensureVapid, _resetForTest: () => { ensured = null; } };
