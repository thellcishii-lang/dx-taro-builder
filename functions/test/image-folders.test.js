const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const images = require("../lib/images");
const { buildMenuSheet } = require("../lib/menu-sheet");

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
const b64 = (buf) => buf.toString("base64");

test("一覧はサイト用と店舗用の2つ: purpose と scope", () => {
  assert.equal(images.scopeForPurpose("site"), "site");
  assert.equal(images.scopeForPurpose("shop"), "shop");
  assert.equal(images.scopeForPurpose("shop-item"), "shop"); // 商品写真は店舗用一覧
  const shop = images.validateUpload({ contentType: "image/jpeg", dataBase64: b64(jpeg), purpose: "shop", folderId: "f1" });
  assert.equal(shop.ok, true);
  assert.equal(shop.value.folderId, "f1");
  assert.equal(images.validateUpload({ contentType: "image/jpeg", dataBase64: b64(jpeg), folderId: 123 }).ok, false);
});

test("フォルダ検証: 作成・名前変更・不正", () => {
  assert.deepEqual(images.validateFolder({ name: " 料理 ", scope: "shop" }).value, { name: "料理", scope: "shop" });
  assert.equal(images.validateFolder({ name: "料理" }).ok, false); // scope 必須
  assert.deepEqual(images.validateFolder({ scope: "site" }).value, { name: "", scope: "site" }); // 名前なし可（A、B、C…が自動で付く）
  assert.equal(images.validateFolder({ name: "料理", scope: "other" }).ok, false);
  assert.deepEqual(images.validateFolder({ name: "店内" }, { partial: true }).value, { name: "店内" });
  assert.equal(images.validateFolder({}, { partial: true }).ok, false);
  const shaped = images.folderShape("f1", { name: "料理", scope: "shop" }, null, 3);
  assert.deepEqual(shaped, { id: "f1", name: "料理", code: null, scope: "shop", count: 3, createdAt: null, updatedAt: null });
});

test("画像の移動・名前変更の検証", () => {
  assert.deepEqual(images.validateImagePatch({ folderId: "f1" }).value, { folderId: "f1" });
  assert.deepEqual(images.validateImagePatch({ folderId: null }).value, { folderId: null }); // 未分類へ
  assert.deepEqual(images.validateImagePatch({ purpose: "shop" }).value, { purpose: "shop" });
  assert.equal(images.validateImagePatch({ purpose: "shop-item" }).ok, false); // 商品写真化は不可
  assert.equal(images.validateImagePatch({}).ok, false);
  assert.equal(images.validateImagePatch({ folderId: 123 }).ok, false);
});

test("メニュー表: カテゴリごとにまとめ、売り切れは載せない", () => {
  const sheet = buildMenuSheet("まるみ", [
    { id: "1", name: "ラーメン", price: 800, category: "麺", imageUrl: "https://x/1.jpg", available: true },
    { id: "2", name: "餃子", price: 400, category: "一品", imageUrl: "", available: true },
    { id: "3", name: "味玉ラーメン", price: 950, category: "麺", imageUrl: "", available: true },
    { id: "4", name: "売り切れ品", price: 100, category: "麺", imageUrl: "", available: false },
    { id: "5", name: "日替わり", price: 700, category: "", imageUrl: "", available: true },
  ]);
  assert.equal(sheet.title, "まるみ メニュー");
  assert.equal(sheet.itemCount, 4);
  assert.deepEqual(sheet.categories.map((c) => c.category), ["麺", "一品", "メニュー"]);
  assert.deepEqual(sheet.categories[0].items.map((i) => i.name), ["ラーメン", "味玉ラーメン"]);
  assert.equal(sheet.categories[0].items[0].imageUrl, "https://x/1.jpg");
  assert.equal(buildMenuSheet("", []).itemCount, 0);
});

test("画面・説明書・ルール・窓口に2一覧・フォルダ・メニュー表がある", () => {
  const root = path.join(__dirname, "..", "..");
  const index = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");
  assert.ok(index.includes("サイト用画像一覧"));
  assert.ok(index.includes("店舗用画像一覧"));
  assert.ok(index.includes('id="shopImageFile"'));
  assert.ok(index.includes('id="shopImagesList"'));
  assert.ok(index.includes("フォルダを作る"));
  assert.ok(index.includes("data-image-folder")); // フォルダへ移動
  assert.ok(index.includes("別のフォルダへ移ります")); // フォルダ削除で中身は残る
  assert.ok(index.includes("使われている場所")); // 使用箇所表示
  assert.ok(index.includes("✏️ 画像を編集")); // 画像編集画面への入口
  assert.ok(index.includes("メニュー表作成"));
  assert.ok(index.includes("メニュー表を作る（印刷）"));
  assert.ok(index.includes("shopItemImage(i)")); // 商品一覧・メニュー表は画像付き

  const manual = fs.readFileSync(path.join(root, "public", "ai-manual.html"), "utf8");
  assert.ok(manual.includes("/sites/{siteId}/image-folders"));
  assert.ok(manual.includes("サイト用画像一覧"));
  assert.ok(manual.includes("店舗用画像一覧"));
  assert.ok(manual.includes("フォルダ分けして"));
  assert.ok(manual.includes("/sites/{siteId}/shop/menu-sheet"));
  assert.ok(manual.includes("メニュー表作って"));

  const rules = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");
  assert.ok(rules.includes("match /imageFolders/{docId}"));

  const api = fs.readFileSync(path.join(root, "functions", "index.js"), "utf8");
  assert.ok(api.includes('"image-folders"'));
  assert.ok(api.includes("listImagesAndFolders"));
  assert.ok(api.includes('"menu-sheet"'));

  const store = fs.readFileSync(path.join(root, "functions", "lib", "image-store.js"), "utf8");
  assert.ok(store.includes("deleteFolder"));
  assert.ok(store.includes("ensureFolder")); // 自動でフォルダへ入れる
  assert.ok(store.includes("usedIn")); // 使用箇所
});
