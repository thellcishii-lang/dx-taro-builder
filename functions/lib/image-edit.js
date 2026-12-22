// 画像編集の検証と寸法計算。編集そのもの（ピクセルの加工）はブラウザの
// コンソール編集画面か、AI自身の道具で行う。こちらは道具を持つ側で、
// 編集済み画像データを受け取って「新しい画像として保存／上書き保存」する。
// AI生成そのものはAIの仕事（このシステムはAIを呼ばない）。
const images = require("./images");

const MODES = ["new", "overwrite"];
const ROTATIONS = [0, 90, 180, 270];

// 編集内容の控え（任意）。コンソール編集画面・AIが何をしたか残すための形。
// crop は回転後の画像に対する割合（0〜1）の { x, y, width, height }。
function cleanEditMeta(edit) {
  if (!edit || typeof edit !== "object") return null;
  const num = (v, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
  };
  const meta = {};
  if (ROTATIONS.includes(Number(edit.rotate))) meta.rotate = Number(edit.rotate);
  if (typeof edit.flipHorizontal === "boolean") meta.flipHorizontal = edit.flipHorizontal;
  for (const key of ["brightness", "contrast", "saturation"]) {
    const v = num(edit[key], 0, 300);
    if (v !== null) meta[key] = Math.round(v);
  }
  // 色調（色相を回す角度。-180〜180度、0が元の色）
  const hue = num(edit.hue, -180, 180);
  if (hue !== null) meta.hue = Math.round(hue);
  // 透明度（0〜100%、100が不透明）
  const opacity = num(edit.opacity, 0, 100);
  if (opacity !== null) meta.opacity = Math.round(opacity);
  if (edit.crop && typeof edit.crop === "object") {
    const x = num(edit.crop.x, 0, 1);
    const y = num(edit.crop.y, 0, 1);
    const width = num(edit.crop.width, 0, 1);
    const height = num(edit.crop.height, 0, 1);
    if ([x, y, width, height].every((v) => v !== null) && width > 0 && height > 0) {
      meta.crop = { x, y, width: Math.min(width, 1 - x), height: Math.min(height, 1 - y) };
    }
  }
  if (edit.selection && typeof edit.selection === "object") {
    const x = num(edit.selection.x, 0, 1);
    const y = num(edit.selection.y, 0, 1);
    const width = num(edit.selection.width, 0, 1);
    const height = num(edit.selection.height, 0, 1);
    if ([x, y, width, height].every((v) => v !== null) && width > 0 && height > 0) {
      meta.selection = { x, y, width: Math.min(width, 1 - x), height: Math.min(height, 1 - y) };
    }
  }
  const outWidth = num(edit.width, 1, 8000);
  if (outWidth !== null) meta.width = Math.round(outWidth);
  const outHeight = num(edit.height, 1, 8000);
  if (outHeight !== null) meta.height = Math.round(outHeight);
  // レイヤー合成の控え: 載せた画像（下から順）と位置・大きさ・そのレイヤーだけの色味。
  // x/y/width は回転後の土台画像に対する割合（width は土台の横幅に対する割合、高さは元の縦横比）。
  // 全体の色味は上の brightness 等。最大20枚。
  if (Array.isArray(edit.layers)) {
    const layers = [];
    for (const raw of edit.layers.slice(0, 20)) {
      if (!raw || typeof raw !== "object") continue;
      const layer = {};
      if (typeof raw.imageId === "string" && raw.imageId.trim()) layer.imageId = raw.imageId.trim().slice(0, 100);
      if (typeof raw.label === "string" && raw.label.trim()) layer.label = raw.label.trim().slice(0, 30);
      if (typeof raw.name === "string" && raw.name.trim()) layer.name = raw.name.trim().slice(0, 200);
      if (raw.scope === "site" || raw.scope === "shop") layer.scope = raw.scope;
      const lx = num(raw.x, -2, 2); if (lx !== null) layer.x = lx;
      const ly = num(raw.y, -2, 2); if (ly !== null) layer.y = ly;
      const lw = num(raw.width, 0.01, 4); if (lw !== null) layer.width = lw;
      for (const key of ["brightness", "contrast", "saturation"]) {
        const v = num(raw[key], 0, 300);
        if (v !== null) layer[key] = Math.round(v);
      }
      const lh = num(raw.hue, -180, 180); if (lh !== null) layer.hue = Math.round(lh);
      const lo = num(raw.opacity, 0, 100); if (lo !== null) layer.opacity = Math.round(lo);
      const lr = num(raw.rotate, -360, 360); if (lr !== null) layer.rotate = Math.round(lr);
      if (layer.imageId || layer.label || layer.name) layers.push(layer);
    }
    if (layers.length) meta.layers = layers;
  }
  if (typeof edit.note === "string" && edit.note.trim()) meta.note = edit.note.trim().slice(0, 500);
  return Object.keys(meta).length ? meta : null;
}

// POST .../images/{imageId}/edit の検証。
// { mode?: "new"|"overwrite"（既定 new）, name?, contentType, dataBase64, edit? }
// dataBase64 は編集済みの画像データそのもの（コンソールの編集画面やAIが加工した結果）。
function validateEdit(body) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];
  const mode = b.mode === undefined || b.mode === null || b.mode === "" ? "new" : b.mode;
  if (!MODES.includes(mode)) {
    errors.push("mode は new（新しい画像として保存）か overwrite（上書き保存）で送ってください。");
  }
  // 画像データ自体の検証はアップロードと共通（purpose 等は元画像から引き継ぐので見ない）
  const up = images.validateUpload({
    name: b.name,
    contentType: b.contentType,
    dataBase64: b.dataBase64,
    purpose: "site",
  });
  if (!up.ok) errors.push(...up.errors);
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      mode,
      name: typeof b.name === "string" && b.name.trim() ? images.cleanName(b.name) : null,
      contentType: up.value.contentType,
      ext: up.value.ext,
      buffer: up.value.buffer,
      size: up.value.size,
      edit: cleanEditMeta(b.edit),
    },
  };
}

// 新しい画像として保存するときの既定名: 「店内.jpg」→「店内（編集）.jpg」
function editedName(name) {
  const base = images.cleanName(name);
  const dot = base.lastIndexOf(".");
  if (dot > 0) return `${base.slice(0, dot)}（編集）${base.slice(dot)}`.slice(0, 200);
  return `${base}（編集）`.slice(0, 200);
}

// 回転後の寸法（90/270度で縦横が入れ替わる）。
function rotatedSize(width, height, rotate) {
  const r = ((Number(rotate) || 0) % 360 + 360) % 360;
  return r === 90 || r === 270 ? { width: height, height: width } : { width, height };
}

// 割合の切り抜き（crop）をピクセル矩形にする。画像の外には出ない。
function cropRectPixels(width, height, crop) {
  if (!crop) return { x: 0, y: 0, width, height };
  const x = Math.min(width - 1, Math.max(0, Math.floor(crop.x * width)));
  const y = Math.min(height - 1, Math.max(0, Math.floor(crop.y * height)));
  const w = Math.max(1, Math.min(width - x, Math.round(crop.width * width)));
  const h = Math.max(1, Math.min(height - y, Math.round(crop.height * height)));
  return { x, y, width: w, height: h };
}

// 出力寸法。width 指定があれば縦横比を保って縮小・拡大（height 指定があればその寸法）。
function outputSize(width, height, edit) {
  const e = edit || {};
  if (e.width && e.height) return { width: Math.round(e.width), height: Math.round(e.height) };
  if (e.width) return { width: Math.round(e.width), height: Math.max(1, Math.round(height * e.width / width)) };
  if (e.height) return { width: Math.max(1, Math.round(width * e.height / height)), height: Math.round(e.height) };
  return { width, height };
}

module.exports = {
  MODES,
  ROTATIONS,
  cleanEditMeta,
  validateEdit,
  editedName,
  rotatedSize,
  cropRectPixels,
  outputSize,
};
