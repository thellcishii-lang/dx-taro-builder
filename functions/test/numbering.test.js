const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const numbering = require("../lib/numbering");

const item = (id, scope, folderId, createdAt) => ({ id, scope, folderId, createdAt });
const folder = (id, scope, code, createdAt, name) => ({ id, scope, code, createdAt, name: name || code || "" });

test("フォルダ記号: A、B、C…Z、AA", () => {
  assert.equal(numbering.folderCodeForIndex(0), "A");
  assert.equal(numbering.folderCodeForIndex(1), "B");
  assert.equal(numbering.folderCodeForIndex(25), "Z");
  assert.equal(numbering.folderCodeForIndex(26), "AA");
  assert.equal(numbering.folderCodeForIndex(27), "AB");
  assert.equal(numbering.nextFolderCode([]), "A");
  assert.equal(numbering.nextFolderCode(["A", "B"]), "C");
  assert.equal(numbering.nextFolderCode(["A", "C"]), "D"); // 消えた記号は再利用しない
  assert.equal(numbering.nextFolderCode(["Z"]), "AA");
});

test("番号: フォルダ内はA-1から、未分類はただの数字、一覧ごとに別", () => {
  const folders = [
    folder("f1", "site", "A", "2026-01-01"),
    folder("f2", "site", "B", "2026-01-02"),
    folder("f3", "shop", "A", "2026-01-01"),
  ];
  const items = [
    item("i3", "site", "f1", "2026-01-03"),
    item("i1", "site", "f1", "2026-01-01"),
    item("i2", "site", "f1", "2026-01-02"),
    item("i4", "site", null, "2026-01-01"),
    item("i5", "site", null, "2026-01-02"),
    item("i6", "site", "f2", "2026-01-01"),
    item("i7", "shop", "f3", "2026-01-01"),
    item("i8", "shop", null, "2026-01-01"),
  ];
  const { items: labeled } = numbering.assignLabels(items, folders);
  const byId = Object.fromEntries(labeled.map((i) => [i.id, i]));
  assert.equal(byId.i1.label, "A-1");
  assert.equal(byId.i2.label, "A-2");
  assert.equal(byId.i3.label, "A-3");
  assert.equal(byId.i1.number, 1);
  assert.equal(byId.i1.folderCode, "A");
  assert.equal(byId.i4.label, "1"); // フォルダ無しはただの数字
  assert.equal(byId.i5.label, "2");
  assert.equal(byId.i4.folderCode, null);
  assert.equal(byId.i6.label, "B-1");
  assert.equal(byId.i7.label, "A-1"); // 店舗用は別に数える
  assert.equal(byId.i8.label, "1");
  // 並びは番号順（未分類 → A → B）
  assert.deepEqual(
    labeled.filter((i) => i.scope === "site").map((i) => i.label),
    ["1", "2", "A-1", "A-2", "A-3", "B-1"]);
});

test("記号が無い既存フォルダは作られた順にA、Bと付く。名前を変えても記号は不変", () => {
  const folders = [
    folder("f2", "site", null, "2026-01-02", "料理"),
    folder("f1", "site", null, "2026-01-01", "店内"),
    folder("f3", "shop", "B", "2026-01-01", "スタッフ"), // 名前変更済み・記号B
  ];
  const coded = numbering.assignFolderCodes(folders);
  const byId = Object.fromEntries(coded.map((f) => [f.id, f]));
  assert.equal(byId.f1.code, "A");
  assert.equal(byId.f2.code, "B");
  assert.equal(byId.f3.code, "B");
  const { items } = numbering.assignLabels([item("i1", "shop", "f3", "2026-01-01")], folders);
  assert.equal(items[0].label, "B-1");
});

test("消えたフォルダ・別一覧のフォルダを指すものは未分類の数字", () => {
  const folders = [folder("f1", "shop", "A", "2026-01-01")];
  const { items } = numbering.assignLabels([
    item("i1", "site", "gone", "2026-01-01"),
    item("i2", "site", "f1", "2026-01-02"), // 店舗用のフォルダ
  ], folders);
  assert.deepEqual(items.map((i) => i.label), ["1", "2"]);
});

test("画面・説明書・保存側に番号付けがある", () => {
  const root = path.join(__dirname, "..", "..");
  const index = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");
  assert.ok(index.includes("item-label")); // 番号バッジ
  assert.ok(index.includes("img.label"));
  assert.ok(index.includes("pdf.label"));
  assert.ok(index.includes("folderDisplayName")); // A（料理）表示
  assert.ok(index.includes('body: { scope }')); // フォルダ作成は名前を聞かない
  assert.ok(index.includes("A-1の写真でトップページ作って"));
  assert.ok(index.includes("A-1のPDFを読んで"));

  const manual = fs.readFileSync(path.join(root, "public", "ai-manual.html"), "utf8");
  assert.ok(manual.includes("A-1の写真を使って"));
  assert.ok(manual.includes("A-1のPDFを読んで"));
  assert.ok(manual.includes("label"));

  for (const store of ["image-store.js", "pdf-store.js"]) {
    const src = fs.readFileSync(path.join(root, "functions", "lib", store), "utf8");
    assert.ok(src.includes("nextFolderCode"), store);
    assert.ok(src.includes("assignLabels"), store);
    assert.ok(src.includes("name: value.name || code"), store); // 名前なしは記号が名前
  }
});
