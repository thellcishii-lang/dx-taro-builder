// 未決済アカウントの判定（2026-12-26 入口洗い出し対応）。
//
// 背景: ログイン画面の「新規登録」で Firebase Auth アカウントを直接作ると、
// users/{uid} に billingStatus が無い「レガシー」扱いになり、決済なしで
// プロ相当が使えた。新規登録ボタンは申込み導線（/signup）への誘導に変えたが、
// クライアントSDKで直接アカウントを作る経路自体は塞げないため、
// サーバー側で「直接作られた未決済アカウント」を判定して課金ゲートにかける。
//
// 移行の考え方（既存アカウントを締め出さない）:
//   - billingStatus があるアカウント … その値どおり（pending/active/…）。
//   - billingStatus が無く、Auth 作成日時が CUTOFF より前 … レガシーとして
//     従来どおり対象外（運営の testo 等、申し込み経由でない既存アカウント）。
//   - billingStatus が無く、Auth 作成日時が CUTOFF 以後 … 直接作成された
//     未決済アカウント。billingStatus:"pending" を刻んで課金ゲートにかける。
//     申込み画面で同じメールから再申込み（pending の再申込み誘導）すれば、
//     決済してそのまま使い始められる（パスワードは直接作成時のもの）。
//   - users ドキュメント自体が無い … 未決済として扱う（申込み経由なら
//     billing.js が必ず作る。レガシーも旧新規登録が作っていた）。
//
// CUTOFF はこの修正の日付。デプロイ前に直接作られた分も、コンソールに
// ログインした時点（ensure-account）と AI窓口の書き込み時点で刻まれる。
// Firestore ルール側は users ドキュメントの有無と billingStatus で判定する
// （ルールからは Auth 作成日時が見えないため、刻む処理とセットで効く）。

const LEGACY_CUTOFF_MS = Date.parse("2026-12-26T00:00:00+09:00");

// userData: users/{uid} のデータ（ドキュメントが無ければ null）
// creationTimeMs: Firebase Auth の作成日時（不明なら null）
// 戻り値: "legacy" | "unpaid" | billingStatus の値
function classifyAccount(userData, creationTimeMs) {
  if (userData && "billingStatus" in userData) return userData.billingStatus;
  if (!userData) return "unpaid";
  if (typeof creationTimeMs === "number" && creationTimeMs >= LEGACY_CUTOFF_MS) {
    return "unpaid";
  }
  // 作成日時が CUTOFF より前、または不明（Auth 参照失敗）なら
  // 既存利用者を締め出さないようレガシーに倒す。
  return "legacy";
}

// 未決済として billingStatus:"pending" を刻む必要があるか
function needsUnpaidMark(userData, creationTimeMs) {
  return classifyAccount(userData, creationTimeMs) === "unpaid";
}

// 刻む内容。AI窓口は未決済では使えないので OFF に戻す。
// internal:false で集計上もお客様扱いにする（レガシー既定の自社用にしない）。
function unpaidMarkFields() {
  return {
    billingStatus: "pending",
    internal: false,
    apiEnabled: false,
    unpaidDirectSignup: true,
  };
}

// Auth ユーザーの作成日時（ms）。取れなければ null。
async function authCreationTimeMs(admin, uid) {
  try {
    const rec = await admin.auth().getUser(uid);
    const t = rec && rec.metadata && rec.metadata.creationTime;
    const ms = t ? Date.parse(t) : NaN;
    return Number.isNaN(ms) ? null : ms;
  } catch (_) {
    return null;
  }
}

// レガシー確認済み uid の控え（AI窓口の書き込み毎に Auth を引かないため）。
// プロセス内キャッシュなので、再起動で消えても判定は同じ結果になる。
const legacyVerified = new Set();

// users ドキュメントを見て、必要なら未決済の刻みを入れる。
// 戻り値: { status, userData }（status は classifyAccount の結果。
// 刻んだ場合は "pending"）。失敗しても throw しない（呼び出し側の
// 本処理を止めない。判定だけは安全側に倒す）。
// knownUserData: 呼び出し側で既に読んだ users データ（無ければ undefined。
// ドキュメントが無いことが分かっている場合は null を渡す）。
async function ensureAccountMark(db, admin, uid, knownUserData) {
  const ref = db.doc(`users/${uid}`);
  let userData = knownUserData;
  if (userData === undefined) {
    let snap = null;
    try {
      snap = await ref.get();
    } catch (_) {
      return { status: "unpaid", userData: null };
    }
    userData = snap.exists ? snap.data() : null;
  }
  if (userData && "billingStatus" in userData) {
    return { status: userData.billingStatus, userData };
  }
  if (userData && legacyVerified.has(uid)) {
    return { status: "legacy", userData };
  }
  const creationMs = await authCreationTimeMs(admin, uid);
  const status = classifyAccount(userData, creationMs);
  if (status === "legacy") {
    legacyVerified.add(uid);
    return { status, userData };
  }
  // 未決済: 刻む。ドキュメントが無ければ作る（メールは Auth から補う）。
  try {
    const fields = { ...unpaidMarkFields(), updatedAt: admin.firestore.FieldValue.serverTimestamp() };
    if (!userData) {
      let email = null;
      try {
        const rec = await admin.auth().getUser(uid);
        email = rec.email || null;
      } catch (_) {}
      fields.email = email;
      fields.createdAt = admin.firestore.FieldValue.serverTimestamp();
    }
    await ref.set(fields, { merge: true });
    return { status: "pending", userData: { ...(userData || {}), ...fields } };
  } catch (e) {
    console.error("[account-gate] failed to mark unpaid account", uid, e && e.message);
    return { status: "pending", userData };
  }
}

module.exports = {
  LEGACY_CUTOFF_MS,
  classifyAccount,
  needsUnpaidMark,
  unpaidMarkFields,
  authCreationTimeMs,
  ensureAccountMark,
};
