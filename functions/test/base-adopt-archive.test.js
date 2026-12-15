// Base採用の静的テスト。
// - 今までページがあった場合は「現在のページはMY書庫に入れますか？」と確認が出る
// - 「はい」で今のページをMY書庫に入れてから選択したBaseに切り替わる
// - 「キャンセル」で切り替え自体が取りやめになる（ページは消えない）
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

test("ページがある場合はMY書庫に入れるか確認が出る", () => {
  const confirmFn = index.slice(
    index.indexOf("function confirmWholeAdoption(){"),
    index.indexOf("// Base採用で置き換わる今のページ一式"));
  assert.ok(confirmFn.includes("if(currentCount > 0){"));
  assert.ok(confirmFn.includes(
    "現在のサイトのページが全て書き換わりますが、現在のページはMY書庫に入れますか？"));
  // はい／キャンセルの形
  assert.ok(confirmFn.includes('$("baseConfirmOkBtn").textContent = "はい";'));
  assert.ok(index.includes('id="baseConfirmCancelBtn">キャンセル</button>'));
  assert.ok(confirmFn.includes("キャンセルすると、切り替えません。"));
  // ページが無い場合は従来の確認（作り始める）
  assert.ok(confirmFn.includes('$("baseConfirmOkBtn").textContent = "作り始める";'));
});

test("はいを押すと今のページをMY書庫に入れてから切り替わる", () => {
  const ok = index.slice(
    index.indexOf('$("baseConfirmOkBtn").onclick'),
    index.indexOf("async function adoptSinglePage(){"));
  // 消す前に保管する
  const archiveAt = ok.indexOf("await archiveCurrentPagesBeforeAdoption(site, pagesSnap.size);");
  const deleteAt = ok.indexOf("for(const d of pagesSnap.docs) await deleteDoc(d.ref);");
  assert.ok(archiveAt >= 0 && deleteAt > archiveAt);
  // ページがある時だけ保管する
  assert.ok(ok.includes("if(pagesSnap.size > 0){"));
  // 保管後はMY書庫の一覧も読み直す
  assert.ok(ok.includes("if(archivedCurrent) await loadStorage();"));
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

test("案内文もMY書庫の確認に合わせている", () => {
  assert.ok(index.includes("今のページがある場合は、MY書庫に入れるか確認が出ます"));
  assert.ok(index.includes("今のページがある場合は、先にMY書庫へ入れてから切り替わります"));
  // 旧い「すべて消えて」の言い方は残っていない
  assert.ok(!index.includes("件はすべて消えて"));
});
