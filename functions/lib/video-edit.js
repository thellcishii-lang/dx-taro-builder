// 動画編集の検証。編集そのもの（切り取り・圧縮・字幕・変換など）はAI自身の道具で行う。
// こちらは道具を持つ側で、編集済み動画データを受け取って
// 「新しい動画として保存／上書き保存」する（画像編集と同じ作法）。
// AI生成・加工そのものはAIの仕事（このシステムはAIを呼ばない）。
const videos = require("./videos");

const MODES = ["new", "overwrite"];

// 編集内容の控え（任意）。AIが何をしたか残すための形。
// trimStartSec / trimEndSec は元の動画の何秒から何秒までを切り取ったか。
function cleanEditMeta(edit) {
  if (!edit || typeof edit !== "object") return null;
  const num = (v, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
  };
  const meta = {};
  const trimStart = num(edit.trimStartSec, 0, 24 * 60 * 60);
  if (trimStart !== null) meta.trimStartSec = Math.round(trimStart * 10) / 10;
  const trimEnd = num(edit.trimEndSec, 0, 24 * 60 * 60);
  if (trimEnd !== null) meta.trimEndSec = Math.round(trimEnd * 10) / 10;
  const outWidth = num(edit.width, 1, 16384);
  if (outWidth !== null) meta.width = Math.round(outWidth);
  const outHeight = num(edit.height, 1, 16384);
  if (outHeight !== null) meta.height = Math.round(outHeight);
  if (typeof edit.note === "string" && edit.note.trim()) meta.note = edit.note.trim().slice(0, 500);
  return Object.keys(meta).length ? meta : null;
}

// POST .../videos/{videoId}/edit の検証。
// { mode?: "new"|"overwrite"（既定 new）, name?, contentType, dataBase64,
//   durationSec?, width?, height?, edit? }
// dataBase64 は編集済みの動画データそのもの（AIが加工した結果）。
function validateEdit(body) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];
  const mode = b.mode === undefined || b.mode === null || b.mode === "" ? "new" : b.mode;
  if (!MODES.includes(mode)) {
    errors.push("mode は new（新しい動画として保存）か overwrite（上書き保存）で送ってください。");
  }
  // 動画データ自体の検証はアップロードと共通（一覧・フォルダは元動画から引き継ぐので見ない）
  const up = videos.validateUpload({
    name: b.name,
    contentType: b.contentType,
    dataBase64: b.dataBase64,
    scope: "site",
    durationSec: b.durationSec,
    width: b.width,
    height: b.height,
  });
  if (!up.ok) errors.push(...up.errors);
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      mode,
      name: typeof b.name === "string" && b.name.trim() ? videos.cleanName(b.name) : null,
      contentType: up.value.contentType,
      ext: up.value.ext,
      durationSec: up.value.durationSec,
      width: up.value.width,
      height: up.value.height,
      buffer: up.value.buffer,
      size: up.value.size,
      edit: cleanEditMeta(b.edit),
    },
  };
}

// 新しい動画として保存するときの既定名: 「店内.mp4」→「店内（編集）.mp4」
function editedName(name) {
  const base = videos.cleanName(name);
  const dot = base.lastIndexOf(".");
  if (dot > 0) return `${base.slice(0, dot)}（編集）${base.slice(dot)}`.slice(0, 200);
  return `${base}（編集）`.slice(0, 200);
}

module.exports = {
  MODES,
  cleanEditMeta,
  validateEdit,
  editedName,
};
