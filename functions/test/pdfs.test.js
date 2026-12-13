const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const pdfs = require("../lib/pdfs");

const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(64)]);
const b64 = (buf) => buf.toString("base64");

test("PDF検証: サイト用・店舗用、既定はサイト用", () => {
  const site = pdfs.validateUpload({ name: "会社案内.pdf", contentType: "application/pdf", dataBase64: b64(pdf) });
  assert.equal(site.ok, true);
  assert.equal(site.value.scope, "site");
  assert.equal(site.value.contentType, "application/pdf");
  assert.equal(site.value.size, pdf.length);
  const shop = pdfs.validateUpload({ dataBase64: b64(pdf), scope: "shop", folderId: "f1" });
  assert.equal(shop.ok, true);
  assert.equal(shop.value.scope, "shop");
  assert.equal(shop.value.folderId, "f1");
  assert.equal(shop.value.name, "資料.pdf"); // 名前なしは既定
  // data URL 形式でも受け付ける
  assert.equal(pdfs.validateUpload({ dataBase64: "data:application/pdf;base64," + b64(pdf) }).ok, true);
});

test("PDF検証: PDF以外・大きすぎ・不正は弾く", () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
  assert.equal(pdfs.validateUpload({ dataBase64: b64(jpeg) }).ok, false); // 中身がPDFでない
  assert.equal(pdfs.validateUpload({ contentType: "image/jpeg", dataBase64: b64(pdf) }).ok, false);
  assert.equal(pdfs.validateUpload({ dataBase64: b64(pdf), scope: "other" }).ok, false);
  assert.equal(pdfs.validateUpload({ dataBase64: b64(pdf), folderId: 123 }).ok, false);
  assert.equal(pdfs.validateUpload({}).ok, false);
  assert.equal(pdfs.validateUpload({ dataBase64: "!!!" }).ok, false);
  const big = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(pdfs.MAX_PDF_BYTES)]);
  const tooBig = pdfs.validateUpload({ dataBase64: b64(big) });
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.errors.join(" "), /10MBまで/);
});

test("フォルダ検証: 作成・名前変更・不正", () => {
  assert.deepEqual(pdfs.validateFolder({ name: " 料金表 ", scope: "shop" }).value, { name: "料金表", scope: "shop" });
  assert.equal(pdfs.validateFolder({ name: "料金表" }).ok, false); // scope 必須
  assert.deepEqual(pdfs.validateFolder({ scope: "site" }).value, { name: "", scope: "site" }); // 名前なし可（A、B、C…が自動で付く）
  assert.equal(pdfs.validateFolder({ name: "料金表", scope: "other" }).ok, false);
  assert.deepEqual(pdfs.validateFolder({ name: "会社案内" }, { partial: true }).value, { name: "会社案内" });
  const shaped = pdfs.folderShape("f1", { name: "料金表", scope: "shop" }, null, 2);
  assert.deepEqual(shaped, { id: "f1", name: "料金表", code: null, scope: "shop", count: 2, createdAt: null, updatedAt: null });
});

test("PDFの移動・名前変更の検証", () => {
  assert.deepEqual(pdfs.validatePdfPatch({ folderId: "f1" }).value, { folderId: "f1" });
  assert.deepEqual(pdfs.validatePdfPatch({ folderId: null }).value, { folderId: null }); // 未分類へ
  assert.deepEqual(pdfs.validatePdfPatch({ scope: "shop" }).value, { scope: "shop" });
  assert.deepEqual(pdfs.validatePdfPatch({ name: " 新料金表.pdf " }).value, { name: "新料金表.pdf" });
  assert.equal(pdfs.validatePdfPatch({ scope: "other" }).ok, false);
  assert.equal(pdfs.validatePdfPatch({}).ok, false);
  assert.equal(pdfs.validatePdfPatch({ folderId: 123 }).ok, false);
});

test("保存パス・URL・形", () => {
  assert.equal(pdfs.storagePath("site1", "pdf1"), "sites/site1/pdfs/pdf1.pdf");
  assert.equal(
    pdfs.downloadUrl("dx-taro.firebasestorage.app", "sites/site1/pdfs/pdf1.pdf", "tok"),
    "https://firebasestorage.googleapis.com/v0/b/dx-taro.firebasestorage.app/o/sites%2Fsite1%2Fpdfs%2Fpdf1.pdf?alt=media&token=tok"
  );
  const shaped = pdfs.pdfShape("p1", { name: "料金表.pdf", url: "https://x/p.pdf", size: 1234, scope: "shop", folderId: "f1", uploadedBy: "console" }, null);
  assert.deepEqual(shaped, {
    id: "p1", name: "料金表.pdf", url: "https://x/p.pdf", contentType: "application/pdf",
    size: 1234, scope: "shop", folderId: "f1", folderCode: null, number: null, label: null, createdAt: null, uploadedBy: "console",
  });
  assert.equal(pdfs.pdfShape("p2", {}, null).scope, "site"); // 既定はサイト用
});

test("画面・説明書・ルール・窓口にPDF一覧がある", () => {
  const root = path.join(__dirname, "..", "..");
  const indexHtml = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");
  assert.match(indexHtml, /サイト用PDF一覧（資料）/);
  assert.match(indexHtml, /店舗用PDF一覧/);
  assert.match(indexHtml, /id="sitePdfFile" accept="application\/pdf,\.pdf"/);
  assert.match(indexHtml, /id="shopPdfFile" accept="application\/pdf,\.pdf"/);
  assert.match(indexHtml, /renderPdfList\("site", "sitePdfsList"\)/);
  assert.match(indexHtml, /renderPdfList\("shop", "shopPdfsList"\)/);
  assert.match(indexHtml, /ダウンロード/);
  const manual = fs.readFileSync(path.join(root, "public", "ai-manual.html"), "utf8");
  assert.match(manual, /GET +\/sites\/\{siteId\}\/pdfs/);
  assert.match(manual, /pdf-folders/);
  assert.match(manual, /資料として読んでください/);
  const rules = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");
  assert.match(rules, /match \/pdfs\/\{docId\} \{\s+allow read, write: if false;/);
  assert.match(rules, /match \/pdfFolders\/\{docId\} \{\s+allow read, write: if false;/);
  const api = fs.readFileSync(path.join(root, "functions", "index.js"), "utf8");
  assert.match(api, /seg0\[5\] === "pdfs"/); // コンソール経路
  assert.match(api, /r\[2\] === "pdfs"/); // AI窓口経路
  assert.match(api, /handlePdfUpload/);
});
