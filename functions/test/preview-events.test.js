// プレビュー操作イベント（AIへ知らせる仕組み）のテスト。
// 道具を選んだ時点と操作の終わりだけを記録し、AIがロングポーリングで
// 受け取る。点列など重い中身はイベントに入れない。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const lib = require("../lib/preview-events");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const functionsIndex = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
const rules = fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8");

test("イベントの種類は道具選択と操作の終わりだけ", () => {
  assert.deepEqual(lib.EVENT_TYPES, [
    "tool-selected", "sketch-finished", "selection-confirmed",
    "range-selected", "shape-finished", "3d-finished",
  ]);
});

test("クエリの読み取り（waitは25秒まで、limitは50まで）", () => {
  assert.deepEqual(lib.parsePreviewEventsQuery({ since: "123", wait: "25", limit: "10" }),
    { since: 123, waitSec: 25, limit: 10 });
  assert.deepEqual(lib.parsePreviewEventsQuery({ wait: "999", limit: "999" }),
    { since: 0, waitSec: 25, limit: 50 });
  assert.deepEqual(lib.parsePreviewEventsQuery({}), { since: 0, waitSec: 0, limit: 20 });
});

test("sinceより後だけを古い順に返し、nextSinceを進める", () => {
  const rows = [
    { id: "b", type: "sketch-finished", createdAtMs: 300 },
    { id: "a", type: "tool-selected", tool: "sketch", createdAtMs: 200 },
    { id: "old", type: "tool-selected", createdAtMs: 100 },
  ];
  const shaped = lib.shapePreviewEvents(rows, 150, 20);
  assert.deepEqual(shaped.events.map((e) => e.id), ["a", "b"]);
  assert.equal(shaped.nextSince, 300);
  assert.equal(lib.shapePreviewEvents([], 150, 20).nextSince, 150);
});

test("クライアントは道具ボタンと操作の終わりでイベントを記録する", () => {
  assert.ok(index.includes("function recordPreviewEvent(type, tool, detail){"));
  assert.ok(index.includes('collection(db, "sites", currentSite.id, "previewEvents")'));
  // 道具を選んだ時点（スケッチ・場所指定・自由範囲・図形変形・3D変形）
  for (const tool of ["sketch", "pick", "range", "shape", "3d"]) {
    assert.ok(index.includes(`recordPreviewEvent("tool-selected", "${tool}", null)`), tool);
  }
  // 操作の終わり
  assert.ok(index.includes('recordPreviewEvent("sketch-finished", "sketch"'));
  assert.ok(index.includes('recordPreviewEvent("selection-confirmed", "pick"'));
  assert.ok(index.includes('recordPreviewEvent("range-selected", "range"'));
  assert.ok(index.includes('recordPreviewEvent("shape-finished", "shape"'));
  assert.ok(index.includes('recordPreviewEvent("3d-finished", "3d"'));
});

test("APIはロングポーリングでイベントを返し、ルールは所有者のみ", () => {
  assert.ok(functionsIndex.includes('r[2] === "preview-events"'));
  assert.ok(functionsIndex.includes("previewEventsLib.parsePreviewEventsQuery(req.query)"));
  assert.ok(functionsIndex.includes('db.collection(`sites/${r[1]}/previewEvents`)'));
  assert.ok(rules.includes("match /previewEvents/{eventId}"));
});

test("ai-manualがイベントの待ち方と読み上げ確認を説明している", () => {
  assert.ok(manual.includes("preview-events?since="));
  assert.ok(manual.includes("tool-selected"));
  assert.ok(manual.includes("sketch-finished"));
  assert.ok(manual.includes("nextSince"));
});
