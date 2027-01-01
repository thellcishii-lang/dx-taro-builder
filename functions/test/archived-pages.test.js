// MY書庫のページ単位保管の静的テスト。実Firestoreには触らない。
// コンソール・API・ルール・マニュアルの配線が入っていることを確認する。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const api = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const rules = fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("コンソール: ページ一覧とページ編集から書庫に入れられる", () => {
  assert.ok(index.includes('data-archive-page="${p.id}"'));
  assert.ok(index.includes('id="archivePageBtn"'));
  assert.ok(index.includes("このページを書庫に入れる"));
  assert.ok(index.includes("async function archivePage(pageId)"));
  assert.ok(index.includes('collection(db, "archivedPages")'));
  // 保管後に元ページを外す（上限に数えなくなる）
  assert.ok(index.includes('await deleteDoc(doc(db, "sites", currentSite.id, "pages", page.id))'));
});

test("コンソール: MY書庫に保管中のページ一覧・取り出し・プレビュー・削除がある", () => {
  for (const id of ["archivedPageList", "noArchivedPages", "archivedPagePreview", "archivedPagePreviewCloseBtn"]) {
    assert.ok(index.includes(`id="${id}"`), id);
  }
  assert.ok(index.includes("保管中のページ"));
  assert.ok(index.includes("ページとして取り出す"));
  assert.ok(index.includes("取り出した後も、書庫の保管はそのまま残ります"));
  assert.ok(index.includes("async function restoreArchivedPage(archivePageId)"));
  assert.ok(index.includes("activePages >= MAX_PAGES"));
  assert.ok(index.includes("billingRestricted"));
  // 削除は二重確認
  const del = index.slice(index.indexOf("async function deleteArchivedPage"));
  assert.ok((del.slice(0, 600).match(/confirm\(/g) || []).length >= 2);
});

test("コンソール: 書庫に入れる名前が確認・一覧・取り出し先まで反映される", () => {
  // ページ単位: 入力した名前を確認画面と保存の両方に使う
  const archivePage = index.slice(index.indexOf("async function archivePage(pageId){"), index.indexOf("async function restoreArchivedPage"));
  assert.ok(archivePage.includes('const archiveName = name.trim() || page.title || page.path || "無題のページ";'));
  assert.ok(archivePage.includes("書庫での名前『${archiveName}』でMY書庫に入れますか？"));
  assert.ok(!archivePage.includes("ページ「${page.title"));
  assert.ok(archivePage.includes("name: archiveName,"));
  // サイト単位も名前を聞いて、その名前で保存する
  const archiveSite = index.slice(index.indexOf("async function archiveSite(siteId){"), index.indexOf("async function restoreArchivedSite"));
  assert.ok(archiveSite.includes('prompt("書庫に入れる名前", site.name || "無題のサイト")'));
  assert.ok(archiveSite.includes("書庫での名前『${archiveName}』でMY書庫に入れますか？"));
  assert.ok(!archiveSite.includes("サイト「${site.name}」をMY書庫に入れますか？"));
  assert.ok(archiveSite.includes("name: archiveName,"));
  // 取り出したページの名前は書庫で付けた名前を優先する（元のタイトルに戻らない）
  assert.ok(index.includes("title: archived.name || archived.title || \"\","));
  assert.ok(index.includes("{ title: pg.name || pg.title || \"\", path: pg.path || \"/\", html: pg.html || \"\" }"));
  assert.ok(index.includes("pageTitle: archived.name || archived.title || \"\""));
  // MY書庫の窓・選択欄が開いたままでも再読み込みで名前が並び直る
  const loadStorage = index.slice(index.indexOf("async function loadStorage(){"), index.indexOf("// MY書庫のフォルダ"));
  assert.ok(loadStorage.includes("renderLibraryMyList();"));
  assert.ok(loadStorage.includes("renderMyArchiveChooser();"));
});

test("コンソール: 新しい版が出たら知らせ、古い画面のまま書庫に入れない", () => {
  // デプロイ前に開いたタブは古い画面のまま動き、直したはずの確認画面が
  // 変更前の名前で出る（2026-12-27・28報告）。画面自身の版刻印と
  // サーバーの刻印を比べるので、キャッシュ・復元で古い画面が開いても分かる。
  assert.ok(index.includes('id="consoleUpdateBanner"'));
  assert.ok(index.includes("コンソールの新しい版が出ています。再読み込みしてください。"));
  assert.ok(index.includes('<meta name="dx-console-build" content="__DX_CONSOLE_BUILD__">'));
  assert.ok(index.includes('fetch("/index.html", { cache: "no-store"'));
  assert.ok(index.includes("window.__dxEnsureFreshConsole = async function"));
  assert.ok(index.includes("window.__dxConsoleEpoch = 2;"));
  // 書庫に入れる2つの流れとも、名前を聞く前に新しい版を確かめて止まる
  for (const [fn, next] of [["async function archivePage(pageId){", "async function restoreArchivedPage"],
                            ["async function archiveSite(siteId){", "async function restoreArchivedSite"]]) {
    const body = index.slice(index.indexOf(fn), index.indexOf(next));
    const guardAt = body.indexOf('__dxEnsureFreshConsole("書庫に入れて")');
    const promptAt = body.indexOf('prompt("書庫に入れる名前"');
    assert.ok(guardAt >= 0 && promptAt > guardAt, fn);
    assert.ok(body.includes("consoleEpoch: window.__dxConsoleEpoch"), fn);
  }
  // 公開・削除も古い画面では進めない
  assert.ok(index.includes('__dxEnsureFreshConsole("公開")'));
  assert.ok(index.includes('__dxEnsureFreshConsole("削除")'));
  // 版刻印はデプロイ時に自動で付く（付け忘れが起きない）
  const firebaseJson = fs.readFileSync(path.join(__dirname, "..", "..", "firebase.json"), "utf8");
  assert.ok(firebaseJson.includes("node tools/stamp-console.js"));
  // サーバー側: 世代番号の無い古い画面からの保管はルールで止まる
  assert.equal((rules.match(/consoleEpoch >= 2/g) || []).length, 2);
  // 再読み込みはキャッシュを避けて新しい版を確実に取る。普通の reload だと
  // スマホで古い画面が復元され、書庫に入れない状態が続く（2026-12-29報告）。
  assert.ok(index.includes("window.__dxReloadConsole = function(){"));
  assert.ok(index.includes('"dxv=" + Date.now()'));
  assert.ok(index.includes("今すぐ再読み込みしますか？"));
  assert.ok(!index.includes('btn.addEventListener("click", function(){ location.reload(); })'));
});

test("API: archived-pages の GET/POST/GET:id/DELETE がある", () => {
  assert.ok(api.includes('r[0] === "archived-pages"'));
  assert.ok(api.includes('db.collection("archivedPages")'));
  assert.ok(api.includes("archived_page_not_found"));
  assert.ok(api.includes("billingBlockedStatus(uid)"));
  // 一覧はHTMLを含まない、単体は含む
  assert.ok(api.includes("pageShape(d.id, d.data(), false)"));
  assert.ok(api.includes("pageShape(r[1], pageSnap.data(), true)"));
});

test("ルール: archivedPages は所有者だけ", () => {
  assert.ok(rules.includes("match /archivedPages/{archivePageId}"));
  assert.ok(rules.includes("resource.data.ownerId == request.auth.uid"));
});

test("コンソール: サイト単位保管は速く、処理中表示と二重押し防止がある", () => {
  // 2027-01-01 motteco報告: 1件ずつコピー・削除して何十秒もかかり、
  // 終わったか分からず2度押して書庫に2件入った。
  // コピー・削除はまとめて書き込む（件数とサイズで区切る）。
  assert.ok(index.includes("function makeBatchWriter(){"));
  assert.ok(index.includes("count >= 400 || chars + size > 2000000"));
  const copyVersions = index.slice(index.indexOf("async function copyVersions"), index.indexOf("async function deleteVersions"));
  assert.ok(copyVersions.includes("makeBatchWriter()"));
  assert.ok(copyVersions.includes("Promise.all(pages.docs.map"));
  assert.ok(!copyVersions.includes("await setDoc("));
  // 状態表示の置き場所がある
  assert.ok(index.includes('id="archiveSiteStatus"'));
  // 保管・取り出し・削除とも処理中は二重に押せず、進み具合が出る
  for (const [fn, next] of [["async function archiveSite(siteId){", "async function restoreArchivedSite"],
                            ["async function restoreArchivedSite(archiveId){", "async function deleteArchivedSite"],
                            ["async function deleteArchivedSite(archiveId){", "// ページ単位の書庫保管"]]) {
    const body = index.slice(index.indexOf(fn), index.indexOf(next));
    assert.ok(body.includes("archiveMoveInProgress.has("), fn);
    assert.ok(body.includes("archiveMoveInProgress.add("), fn);
    assert.ok(body.includes("archiveMoveInProgress.delete("), fn);
    assert.ok(body.includes("setArchiveMoveStatus(`"), fn);
    assert.ok(body.includes("終わるまでこの画面のままお待ちください"), fn);
  }
  const archiveSite = index.slice(index.indexOf("async function archiveSite(siteId){"), index.indexOf("async function restoreArchivedSite"));
  assert.ok(archiveSite.includes('archiveBtn.textContent = "書庫へ保管中…"'));
  assert.ok(archiveSite.includes("をMY書庫へ保管しました。"));
});

test("コンソール: 一覧の読み込みが重なっても同じサイトが2つ並ばない", () => {
  // 2027-01-01報告: testoが2つに見えた。実データは1件で、読み込みの
  // 重なりで両方が同じ配列へ足していたのが原因。
  for (const name of ["loadSites", "loadStorage"]) {
    assert.ok(index.includes(`let ${name}Running = null, ${name}Queued = false;`), name);
    assert.ok(index.includes(`async function ${name}Once(){`), name);
    assert.ok(index.includes(`do{ ${name}Queued = false; await ${name}Once(); }while(${name}Queued);`), name);
  }
});

test("マニュアル: ページ単位保管と削除・置き換え前の提案がある", () => {
  assert.ok(manual.includes("/archived-pages"));
  assert.ok(manual.includes("ページ単位でも書庫に入れられます"));
  assert.ok(manual.includes("取り出した後も書庫の保管はそのまま残ります"));
  assert.ok(manual.includes("ページを削除したり、Baseで置き換えたりする前"));
});
