// ページ並び替えの静的テスト。行頭のつまみドラッグで順番を入れ替え、
// sortOrderで保存して一覧・タブ・API・公開の順を揃えること。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const api = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("行頭につまみがあり、Pointer Eventsでドラッグできる（タッチ含む）", () => {
  assert.ok(index.includes('class="page-grip" data-grip="${p.id}"'));
  assert.ok(index.includes("⠿"));
  assert.ok(index.includes(".page-grip{"));
  assert.ok(index.includes("touch-action:none"));
  assert.ok(index.includes('g.addEventListener("pointerdown", startPageDrag)'));
  // 掴みはwindowで受ける（行の付け替えでポインタキャプチャが切れても続く）
  assert.ok(index.includes('window.addEventListener("pointermove", onPageDragMove)'));
  assert.ok(index.includes('window.addEventListener("pointerup", endPageDrag)'));
  // 入る場所は点線の枠で示し、掴んだ行自体は一覧の中で付け替えない
  assert.ok(index.includes("page-drag-placeholder"));
  assert.ok(index.includes("list.insertBefore(pageDrag.placeholder, before)"));
  assert.ok(!index.includes("list.insertBefore(pageDrag.row, other)"));
});

test("行が指について来て、画面端で自動スクロールし、好きな位置まで一気に運べる", () => {
  assert.ok(index.includes("function positionPageDragRow()"));
  assert.ok(index.includes(".page-item.dragging{") && index.includes("position:fixed"));
  assert.ok(index.includes("function pageDragAutoScroll()"));
  // 掴んだ行は一覧の欄の外に出ない（上端・下端を一覧の範囲内に収める）
  assert.ok(index.includes("const listTopLimit = listRect.top;"));
  assert.ok(index.includes("const listBottomLimit = listRect.bottom - pageDrag.rowHeight;"));
  assert.ok(index.includes("const rowTop = Math.max(listTopLimit, Math.min(listBottomLimit, y - pageDrag.grabDy));"));
  assert.ok(index.includes('pageDrag.row.style.top = rowTop + "px"'));
  // 入る場所は指の位置ではなく、枠内に収めた行の中心で決める（点線枠も枠内）
  assert.ok(index.includes("const centerY = rowTop + pageDrag.rowHeight / 2;"));
  // 自動スクロールはポインタが一覧の枠の中にある時だけ。枠外では止まる
  assert.ok(index.includes("const insideList = pageDrag.lastX >= listRect.left && pageDrag.lastX <= listRect.right"));
  assert.ok(index.includes("if(insideList && pageDrag.lastY < edge)"));
  assert.ok(index.includes("else if(insideList && pageDrag.lastY > vh - edge)"));
  // 一覧の上端まで運んだら先頭、下端まで運んだら末尾に入る
  assert.ok(index.includes("if(rowTop <= listTopLimit + 1){"));
  assert.ok(index.includes("}else if(rowTop < listBottomLimit - 1){"));
  // スマホでページ自体がスクロールして掴みが切れないようにする
  assert.ok(index.includes('window.addEventListener("touchmove", preventPageDragScroll, { passive: false })'));
  assert.ok(index.includes("window.scrollBy(0, dy)"));
  assert.ok(index.includes("requestAnimationFrame(pageDragAutoScroll)"));
  assert.ok(index.includes("cancelAnimationFrame(drag.raf)"));
});

test("キーボードでも一気に動かせる（PageUp/PageDown・Home/End）", () => {
  assert.ok(index.includes('g.addEventListener("keydown", onPageGripKeydown)'));
  assert.ok(index.includes('e.key === "PageUp") to = from - 5'));
  assert.ok(index.includes('e.key === "PageDown") to = from + 5'));
  assert.ok(index.includes('e.key === "Home") to = 0'));
  assert.ok(index.includes('e.key === "End") to = ids.length - 1'));
});

test("離した位置で確定し、sortOrderをbatchで保存してタブ順も変える", () => {
  assert.ok(index.includes("const batch = writeBatch(db);"));
  assert.ok(index.includes("{ sortOrder: i * 10 }"));
  const save = index.slice(index.indexOf("async function savePageOrder"), index.indexOf("async function endPageDrag"));
  assert.ok(save.includes("renderPageList();"));
  assert.ok(save.includes("renderPreviewSelectors();"));
  assert.ok(save.includes("await batch.commit();"));
  const end = index.slice(index.indexOf("async function endPageDrag"), index.indexOf("async function loadPages"));
  assert.ok(end.includes("await savePageOrder(ids);"));
});

test("並び順の規則は sortOrder → createdAt → id で、読み込み・自動反映の両方に効く", () => {
  assert.ok(index.includes("function sortPages(pages){"));
  assert.ok(index.includes("currentPages = sortPages(snap.docs.map"));
  assert.ok(index.includes("currentPages = sortPages(newPages);"));
  // 並び替えだけの変更も自動反映の対象になる
  assert.ok(index.includes('typeof p.sortOrder === "number" ? p.sortOrder : null'));
});

test("新規ページは末尾に付く（編集画面・書庫取り出し・Base採用・版復元）", () => {
  assert.ok(index.includes("sortOrder: nextSortOrder(currentPages)"));
  assert.ok(index.includes("sortOrder: nextSortOrder(destPages.docs.map(d => d.data()))"));
  assert.ok(index.includes("sortOrder: i * 10, createdAt: Timestamp.fromMillis(base + i)"));
  assert.ok(index.includes("sortOrder: i * 10, createdAt: serverTimestamp()"));
});

test("APIも同じ順で返し、作成は末尾・PATCHで並び替えできる。公開も同じ順", () => {
  assert.ok(api.includes("function sortPageDocs(docs)"));
  assert.ok(api.includes("sortPageDocs(snap.docs).map(d => ({ id: d.id"));
  assert.ok(api.includes("sortOrder: typeof d.data().sortOrder"));
  assert.ok(api.includes("patch.sortOrder = body.sortOrder;"));
  assert.ok(api.includes("const pages = sortPageDocs(snap.docs).map"));
  assert.ok(manual.includes("sortOrder"));
});
