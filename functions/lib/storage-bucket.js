// 画像・PDF・動画の実体の保存先（Firebase Storage バケット）の解決。
// 2026-12-22: 本番でアップロードが「操作に失敗しました」になる原因は、
// プロジェクトに Storage バケット自体がまだ作られていないことだった
// （dx-taro.firebasestorage.app / dx-taro.appspot.com とも存在しない）。
// フォルダ・一覧（Firestore）は動くのに実体保存だけ落ちる形になる。
// 対策として、候補バケットの実在を確認してから使い、どれも無ければ
// 理由と有効化の手順をそのままエラー文言で返す（コンソールに表示される）。
// 有効化すれば再デプロイなしでそのまま使える（成功だけキャッシュする）。

const CANDIDATES = ["dx-taro.firebasestorage.app", "dx-taro.appspot.com"];

let cached = null; // { name } 成功時のみ

class StorageNotReadyError extends Error {
  constructor(candidates) {
    super(
      "画像・PDF・動画の保存先（Firebase Storageのバケット）がまだ作られていません。" +
      "Firebaseコンソールでプロジェクト「dx-taro」を開き、左メニューの「Storage」→「始める」で有効化してください" +
      `（バケット名は ${CANDIDATES[0]} になります）。有効化後は再デプロイ不要で、そのままアップロードできます。` +
      `確認した候補: ${candidates.join(", ")}`
    );
    this.name = "StorageNotReadyError";
    this.code = "storage_bucket_not_found";
    this.expose = true;
  }
}

function candidateNames(admin) {
  const names = [];
  const env = (process.env.STORAGE_BUCKET || "").trim();
  if (env) names.push(env);
  for (const c of CANDIDATES) if (!names.includes(c)) names.push(c);
  // FIREBASE_CONFIG 等で既定バケットが設定されていれば候補に入れる
  try {
    const def = admin.storage().bucket();
    if (def && def.name && !names.includes(def.name)) names.push(def.name);
  } catch { /* 既定バケット未設定 */ }
  return names;
}

// 実在するバケットを返す。無ければ StorageNotReadyError。
async function resolveBucket(admin) {
  if (cached) return admin.storage().bucket(cached.name);
  const names = candidateNames(admin);
  for (const name of names) {
    const bucket = admin.storage().bucket(name);
    let exists = false;
    try {
      [exists] = await bucket.exists();
    } catch {
      exists = false;
    }
    if (exists) {
      cached = { name };
      return bucket;
    }
  }
  throw new StorageNotReadyError(names);
}

// テスト用にキャッシュを消す
function _resetCache() { cached = null; }

module.exports = { CANDIDATES, StorageNotReadyError, candidateNames, resolveBucket, _resetCache };
