// ページ追加／編集の静的テスト。
// - ＋ページ追加でMY書庫（ページ単位・サイト単位）からも選べる
// - Base一覧で開いたページを「このページで作成する」とそのページが作られ表示される
// - 各ページの「編集」でそのページそのものがプレビューに出る
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

test("編集を開くとそのページそのものがプレビューに出る", () => {
  const edit = index.slice(index.indexOf("function editPage(pageId){"), index.indexOf('$("cancelEditBtn")'));
  assert.ok(edit.includes("if(p) setPreview(p.id);"));
  assert.ok(edit.includes("ページ編集：${p.title"));
  // 保存後も保存したページをプレビューに出す
  assert.ok(index.includes("if(savedPageId) setPreview(savedPageId);"));
  // 一覧の再読み込みで表示中ページを先頭へ戻さない
  assert.ok(index.includes("const keep = currentPages.find(p => p.id === currentPreviewPageId);"));
  assert.ok(index.includes("setPreview(keep ? keep.id : currentPages[0].id);"));
});

test("ページ追加ではBase一覧とMY書庫の両方から選べる", () => {
  assert.ok(index.includes('id="addPageChoices"'));
  assert.ok(index.includes('id="addFromBaseBtn">Base一覧から選ぶ</button>'));
  assert.ok(index.includes('id="addFromMyArchiveBtn">MY書庫から選ぶ</button>'));
  assert.ok(index.includes('id="myArchiveForPageBtn">MY書庫から選ぶ</button>'));
  // 選択肢は新規追加のときだけ出す
  assert.ok(index.includes('$("addPageChoices").classList.toggle("hidden", !!p);'));
});

test("MY書庫はページ単位とサイト単位の中のページの両方を選べる", () => {
  assert.ok(index.includes("保管中のページ（ページ単位）"));
  assert.ok(index.includes("保管中のサイトの中のページ（サイト単位）"));
  assert.ok(index.includes("data-myarchive-page="));
  assert.ok(index.includes("data-myarchive-open-site="));
  assert.ok(index.includes("data-myarchive-site-page="));
  assert.ok(index.includes('collection(db, "archivedSites", siteId, "pages")'));
  // 開くたびに最新の書庫を読む（トップを書庫に入れた直後でも出る）
  const open = index.slice(index.indexOf("async function openMyArchiveChooser(){"), index.indexOf("function renderMyArchiveChooser(){"));
  assert.ok(open.includes("await loadStorage();"));
  assert.ok(open.includes("renderMyArchiveChooser();"));
});

test("選んだページはその場で作成され、編集画面とプレビューにそのページが出る", () => {
  const create = index.slice(index.indexOf("async function createPageFromChosen"), index.indexOf("// ---- ページ追加／編集からMY書庫を選ぶ ----"));
  assert.ok(create.includes('addDoc(collection(db, "sites", currentSite.id, "pages")'));
  assert.ok(create.includes('updateDoc(doc(db, "sites", currentSite.id, "pages", targetPageId), data)'));
  assert.ok(create.includes("await loadPages();\n  setPreview(pageId);\n  editPage(pageId);"));
  // パス重複は作成前に聞いて変えられる（トップを取り戻す等）
  assert.ok(create.includes("作成するページのパスを変えてください"));
});

test("Baseの「このページで作成する」は開いているページそのものを作る", () => {
  const adopt = index.slice(index.indexOf("async function adoptSinglePage(){"), index.indexOf("// ---- AI-DXシステム"));
  assert.ok(adopt.includes("const basePage = selectedBase.pages[selectedBasePage];"));
  assert.ok(adopt.includes("await createPageFromChosen("));
  assert.ok(adopt.includes("{ targetPageId: baseContext.pageId || null }"));
  // フォームに入れるだけの旧挙動に戻っていない
  assert.ok(!adopt.includes('$("pgHtml").value = page.html;'));
});
