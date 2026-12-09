// MY書庫のフォルダ分け・単位別検索の静的テスト。実Firestoreには触らない。
// コンソール（タブ・検索・フォルダ）・API・ルール・マニュアルの配線を確認する。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const api = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const rules = fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("コンソール: サイト単位／ページ単位のタブで分けて探せる", () => {
  for (const id of ["archiveTabSite", "archiveTabPage", "archiveSitePanel", "archivePagePanel",
                    "archiveSiteSearch", "archivePageSearch", "archiveSiteFolders", "archivePageFolders"]) {
    assert.ok(index.includes(`id="${id}"`), id);
  }
  assert.ok(index.includes("サイト単位"));
  assert.ok(index.includes("ページ単位"));
  assert.ok(index.includes("「この部品」と思ったページ"));
  assert.ok(index.includes("編集中だけど取っておきたいサイト"));
  // 検索は名前・メモ・元のサイト
  assert.ok(index.includes("function visibleArchiveItems(unit)"));
  assert.ok(index.includes("item.originSiteName"));
  assert.ok(index.includes("条件に合う保管中のサイトはありません"));
  assert.ok(index.includes("条件に合う保管中のページはありません"));
});

test("コンソール: 単位ごとにフォルダを作る・名前を変える・削除・移動できる", () => {
  assert.ok(index.includes('collection(db, "archiveFolders")'));
  assert.ok(index.includes("async function createArchiveFolder(unit)"));
  assert.ok(index.includes("async function renameArchiveFolder(folderId)"));
  assert.ok(index.includes("async function deleteArchiveFolder(folderId)"));
  // フォルダ削除で中身は未分類へ（消えない）
  assert.ok(index.includes("中身の${inside.length}件は消えずに「未分類」へ移ります"));
  assert.ok(index.includes("folderId: null"));
  // アイテム行のフォルダ選択で移動、件数表示
  assert.ok(index.includes("data-archive-move="));
  assert.ok(index.includes("archiveFolderSelectHtml"));
  assert.ok(index.includes("すべて"));
  assert.ok(index.includes("未分類"));
  // パーツ欄は残る（下に小さく）
  assert.ok(index.includes('id="partList"'));
});

test("API: archive-folders CRUD と folderId 移動・検索がある", () => {
  assert.ok(api.includes('r[0] === "archive-folders"'));
  assert.ok(api.includes('db.collection("archiveFolders")'));
  assert.ok(api.includes("archive_folder_not_found"));
  assert.ok(api.includes("movedToUncategorized"));
  // フォルダは単位別に検証（サイト単位のフォルダにページは入れられない）
  assert.ok(api.includes('resolveFolderId("site", body.folderId)'));
  assert.ok(api.includes('resolveFolderId("page", body.folderId)'));
  assert.ok(api.includes("snap.data().unit !== unit"));
  // 検索フィルタ ?q= ?folderId=none
  assert.ok(api.includes("archiveQueryFilter"));
  assert.ok(api.includes('folderId === "none"'));
  // サイト単位 PATCH・ページ単位 PATCH
  assert.ok(api.includes('r[0] === "archive" && (r.length === 1 || r.length === 2)'));
  assert.ok(api.includes("archived_site_not_found"));
  assert.ok(api.includes('req.method === "PATCH"'));
});

test("ルール: archiveFolders は所有者だけ・unit は site/page", () => {
  assert.ok(rules.includes("match /archiveFolders/{folderId}"));
  assert.ok(rules.includes('request.resource.data.unit in ["site", "page"]'));
  assert.ok(rules.includes("resource.data.ownerId == request.auth.uid"));
});

test("マニュアル: 2単位の使い分けとフォルダ・検索がある", () => {
  assert.ok(manual.includes("/archive-folders"));
  assert.ok(manual.includes("基本はサイト単位とページ単位の2つ"));
  assert.ok(manual.includes("「この部品」と思ったらページ単位"));
  assert.ok(manual.includes("編集中だけど取っておきたいときはサイトごと"));
  assert.ok(manual.includes("中身は消えず未分類へ移ります"));
  assert.ok(manual.includes("?folderId="));
});
