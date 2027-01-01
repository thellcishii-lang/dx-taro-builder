// プレビュー操作イベント（スケッチ・場所指定・自由範囲・図形変形・3D変形）。
// 操作の終わりと道具を選んだ時点だけを記録し、AIがロングポーリングで
// 受け取れる形にする。座標の点列など重いものはイベントに入れない
// （中身は preview-state を読む）。
const EVENT_TYPES = [
  "tool-selected",        // 道具ボタン（スケッチ／場所指定／自由範囲／図形変形／3D変形）を押した
  "sketch-finished",      // スケッチを書き終わった（1本ごと）
  "selection-confirmed",  // 場所指定を確定した
  "range-selected",       // 自由範囲を囲み終わった
  "shape-finished",       // 図形変形を引っぱり終わった
  "3d-finished",          // 3D変形を引っぱり終わった
];

function parsePreviewEventsQuery(query) {
  const q = query || {};
  const sinceRaw = Number(q.since);
  const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.floor(sinceRaw) : 0;
  const waitRaw = Number(q.wait);
  const waitSec = Number.isFinite(waitRaw) ? Math.min(25, Math.max(0, Math.floor(waitRaw))) : 0;
  const limitRaw = Number(q.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(50, Math.floor(limitRaw)) : 20;
  return { since, waitSec, limit };
}

// Firestoreから読んだイベントを、sinceより後だけ・古い順・上限件数に整える。
function shapePreviewEvents(rows, since, limit) {
  const events = (Array.isArray(rows) ? rows : [])
    .filter((e) => e && Number(e.createdAtMs) > since)
    .sort((a, b) => Number(a.createdAtMs) - Number(b.createdAtMs))
    .slice(0, limit)
    .map((e) => ({
      id: e.id ?? null,
      type: e.type ?? null,
      tool: e.tool ?? null,
      siteId: e.siteId ?? null,
      pageId: e.pageId ?? null,
      pageTitle: e.pageTitle ?? null,
      pagePath: e.pagePath ?? null,
      detail: e.detail ?? null,
      createdAtMs: Number(e.createdAtMs) || null,
      createdAt: e.createdAtMs ? new Date(Number(e.createdAtMs)).toISOString() : null,
    }));
  const nextSince = events.length
    ? Math.max(since, ...events.map((e) => e.createdAtMs || 0))
    : since;
  return { events, nextSince };
}

module.exports = { EVENT_TYPES, parsePreviewEventsQuery, shapePreviewEvents };
