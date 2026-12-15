// Base採用の静的テスト。
// - 今までページがあった場合は「現在のページはMY書庫に入れますか？」と3択の確認が出る
// - 「はい」で今のページをMY書庫に入れてから選択したBaseに切り替わる
// - 「保存しない」で保存されずに選択したBaseに切り替わる
// - 「キャンセル」で切り替えを取りやめ、元の編集サイトに戻る
// - 新たに作る場合（ページがまだ無い）は確認を挟まずそのまま立ち上がる
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

const confirmFn = index.slice(
  index.indexOf("function confirmWholeAdoption(){"),
  index.indexOf("// Base採用で置き換わる今のページ一式"));
const performFn = index.slice(
  index.indexOf("async function performWholeAdoption"),
  index.indexOf("async function adoptSinglePage(){"));

test("ページがある場合は3択（はい／保存しない／キャンセル）の確認が出る", () => {
  assert.ok(confirmFn.includes(
    "現在のサイトのページが全て書き換わりますが、現在のページはMY書庫に入れますか？"));
  assert.ok(confirmFn.includes('$("baseConfirmOkBtn").textContent = "はい";'));
  assert.ok(index.includes('id="baseConfirmDiscardBtn">保存しない</button>'));
  assert.ok(confirmFn.includes('$("baseConfirmDiscardBtn").classList.remove("hidden");'));
  assert.ok(index.includes('id="baseConfirmCancelBtn">キャンセル</button>'));
  assert.ok(confirmFn.includes("「保存しない」で、保存されずに選択したBaseに切り替わります。"));
  assert.ok(confirmFn.includes("「キャンセル」で、切り替えを取りやめて元の編集サイトに戻ります。"));
});

test("新たに作る場合は確認を挟まずそのまま立ち上がる", () => {
  assert.ok(confirmFn.includes("if(currentCount <= 0){"));
  assert.ok(confirmFn.includes(
    "void performWholeAdoption(false, { allowDiscardExisting: false });"));
  // ページが無い想定でも実際はあったら、勝手に消さず3択を出す
  assert.ok(performFn.includes(
    "if(pagesSnap.size > 0 && !saveCurrent && !allowDiscardExisting){"));
  assert.ok(performFn.includes("confirmWholeAdoption();"));
});

test("はいを押すと今のページをMY書庫に入れてから切り替わる", () => {
  assert.ok(index.includes(
    '$("baseConfirmOkBtn").onclick = () => performWholeAdoption(true, { allowDiscardExisting: true });'));
  // 消す前に保管する
  const archiveAt = performFn.indexOf("await archiveCurrentPagesBeforeAdoption(site, pagesSnap.size);");
  const deleteAt = performFn.indexOf("for(const d of pagesSnap.docs) await deleteDoc(d.ref);");
  assert.ok(archiveAt >= 0 && deleteAt > archiveAt);
  // 「はい」でページがある時だけ保管する
  assert.ok(performFn.includes("if(pagesSnap.size > 0 && saveCurrent){"));
  // 保管後はMY書庫の一覧も読み直す
  assert.ok(performFn.includes("if(archivedCurrent) await loadStorage();"));
});

test("保存しないを押すと保存されずに切り替わる", () => {
  assert.ok(index.includes(
    '$("baseConfirmDiscardBtn").onclick = () => performWholeAdoption(false, { allowDiscardExisting: true });'));
  // 保管は saveCurrent の時だけ。保存しない形はそのまま置き換わる
  assert.ok(performFn.includes("「保存しない」の形はここでそのまま置き換わる"));
});

test("キャンセルで元の編集サイトに戻る", () => {
  const cancel = index.slice(
    index.indexOf('$("baseConfirmCancelBtn").onclick'),
    index.indexOf("let baseAdoptionInProgress"));
  assert.ok(cancel.includes('$("baseConfirmModal").classList.add("hidden");'));
  assert.ok(cancel.includes("await openSite(baseContext.siteId);"));
});

test("保管はMY書庫のサイト単位で、採用前のページと分かるメモが付く", () => {
  const fn = index.slice(
    index.indexOf("async function archiveCurrentPagesBeforeAdoption"),
    index.indexOf('$("baseConfirmCancelBtn")'));
  assert.ok(fn.includes('addDoc(collection(db, "archivedSites")'));
  assert.ok(fn.includes("note: `Base「${selectedBase.name}」採用前のページ`"));
  assert.ok(fn.includes('["sites", baseContext.siteId, "pages"], ["archivedSites", archiveRef.id, "pages"]'));
  // 保管に失敗したら途中の保管を残さず、採用を取りやめる
  assert.ok(fn.includes('await deleteSiteTree("archivedSites", archiveRef.id)'));
  assert.ok(fn.includes("throw e;"));
});

test("案内文も3択と新規の形に合わせている", () => {
  assert.ok(index.includes("今のページがある場合は、MY書庫に入れるか確認が出ます"));
  assert.ok(index.includes(
    "「はい」でMY書庫へ入れて切り替え、「保存しない」で保存せずに切り替え、「キャンセル」で元の編集サイトに戻ります"));
  assert.ok(index.includes("ページがまだ無い場合は、そのまま立ち上がります"));
  // 旧い「すべて消えて」の言い方は残っていない
  assert.ok(!index.includes("件はすべて消えて"));
});
