// 画像の配信時縮小（2026-12-21決定）。
// 保存は元のまま。公開ページ・モバイルオーダー等で客に読ませる分は、
// 長辺1600px・目安200〜300KBに縮めた配信版（WebP）を出す。
// 方式は「アップロード時に配信版を生成して保存」: 配信のたびに変換する形より
// 転送料も実行コストも小さく、URLが固定されてブラウザキャッシュ（1年）が効く。
// 既存画像は公開ページ表示・一覧読み込み時に後付けで生成する（image-store）。
const DELIVERY_MAX_SIDE = 1600;
const DELIVERY_TARGET_BYTES = 300 * 1024;
// 品質を落としながら300KB以下を探す。最後は辺も縮める。
const ATTEMPTS = [
  { side: 1600, quality: 82 },
  { side: 1600, quality: 72 },
  { side: 1600, quality: 62 },
  { side: 1600, quality: 52 },
  { side: 1280, quality: 62 },
  { side: 1024, quality: 58 },
];

function loadSharp() {
  try { return require("sharp"); } catch { return null; }
}

// 配信版が要るか（純関数・テスト用）。
// 既に長辺1600px以下で300KB以下なら原画のまま配信してよい。
// GIF（アニメーションの可能性）は変換で動きが消えるので対象外。
function needsVariant({ contentType, size, width, height }) {
  if (contentType === "image/gif") return false;
  if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) return false;
  const longSide = Math.max(Number(width) || 0, Number(height) || 0);
  if (longSide > 0 && longSide <= DELIVERY_MAX_SIDE && Number(size) <= DELIVERY_TARGET_BYTES) return false;
  return true;
}

// 配信版を作る。不要・失敗・原画より大きくなる場合は null（原画をそのまま配信）。
async function makeDeliveryVariant(buffer, contentType, sharpImpl) {
  const sharp = sharpImpl || loadSharp();
  if (!sharp || !Buffer.isBuffer(buffer) || !buffer.length) return null;
  try {
    const meta = await sharp(buffer).metadata();
    if (!needsVariant({ contentType, size: buffer.length, width: meta.width, height: meta.height })) return null;
    let best = null;
    for (const a of ATTEMPTS) {
      const out = await sharp(buffer)
        .rotate() // EXIFの向きを反映（スマホ写真が横倒しにならないように）
        .resize({ width: a.side, height: a.side, fit: "inside", withoutEnlargement: true })
        .webp({ quality: a.quality })
        .toBuffer({ resolveWithObject: true });
      if (!best || out.data.length < best.buffer.length) {
        best = { buffer: out.data, width: out.info.width, height: out.info.height };
      }
      if (out.data.length <= DELIVERY_TARGET_BYTES) break;
    }
    if (!best || best.buffer.length >= buffer.length) return null;
    return {
      buffer: best.buffer,
      contentType: "image/webp",
      ext: "webp",
      size: best.buffer.length,
      width: best.width,
      height: best.height,
    };
  } catch {
    return null; // 変換できない画像は原画のまま配信する（止めない）
  }
}

module.exports = {
  DELIVERY_MAX_SIDE, DELIVERY_TARGET_BYTES, ATTEMPTS,
  needsVariant, makeDeliveryVariant,
};
