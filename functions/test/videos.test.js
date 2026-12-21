const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const videos = require("../lib/videos");
const videoEdit = require("../lib/video-edit");
const numbering = require("../lib/numbering");

// 最小の mp4 / mov / webm 先頭バイト
const ftyp = (brand) => Buffer.concat([
  Buffer.from([0, 0, 0, 24]), Buffer.from("ftyp", "ascii"), Buffer.from(brand, "ascii"), Buffer.alloc(32),
]);
const mp4 = ftyp("isom");
const mov = ftyp("qt  ");
const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(32)]);
const b64 = (buf) => buf.toString("base64");

test("動画検証: サイト用・店舗用、既定はサイト用、長さ・寸法の控え", () => {
  const site = videos.validateUpload({ name: "店内.mp4", contentType: "video/mp4", dataBase64: b64(mp4), durationSec: 12.34, width: 1920, height: 1080 });
  assert.equal(site.ok, true);
  assert.equal(site.value.scope, "site");
  assert.equal(site.value.ext, "mp4");
  assert.equal(site.value.size, mp4.length);
  assert.equal(site.value.durationSec, 12.3);
  assert.equal(site.value.width, 1920);
  assert.equal(site.value.height, 1080);
  const shop = videos.validateUpload({ contentType: "video/webm", dataBase64: b64(webm), scope: "shop", folderId: "f1" });
  assert.equal(shop.ok, true);
  assert.equal(shop.value.scope, "shop");
  assert.equal(shop.value.folderId, "f1");
  assert.equal(shop.value.name, "動画"); // 名前なしは既定
  assert.equal(shop.value.durationSec, null);
  // mov / m4v も受け付ける。data URL 形式でも可
  assert.equal(videos.validateUpload({ contentType: "video/quicktime", dataBase64: b64(mov) }).value.ext, "mov");
  assert.equal(videos.validateUpload({ contentType: "video/x-m4v", dataBase64: `data:video/x-m4v;base64,${b64(ftyp("M4V "))}` }).ok, true);
  // 不正な長さ・寸法は控えなしになる（アップロード自体は通る）
  const odd = videos.validateUpload({ contentType: "video/mp4", dataBase64: b64(mp4), durationSec: -1, width: 0, height: "x" });
  assert.equal(odd.ok, true);
  assert.equal(odd.value.durationSec, null);
  assert.equal(odd.value.width, null);
  assert.equal(odd.value.height, null);
});

test("動画検証: 動画以外・形式違い・大きすぎ・不正は弾く", () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
  assert.equal(videos.validateUpload({ contentType: "video/mp4", dataBase64: b64(jpeg) }).ok, false); // 中身が動画でない
  assert.equal(videos.validateUpload({ contentType: "video/webm", dataBase64: b64(mp4) }).ok, false); // 入れ物が違う
  assert.equal(videos.validateUpload({ contentType: "video/mp4", dataBase64: b64(webm) }).ok, false);
  assert.equal(videos.validateUpload({ contentType: "image/jpeg", dataBase64: b64(mp4) }).ok, false);
  assert.equal(videos.validateUpload({ contentType: "video/mp4", dataBase64: b64(mp4), scope: "other" }).ok, false);
  assert.equal(videos.validateUpload({ contentType: "video/mp4", dataBase64: b64(mp4), folderId: 123 }).ok, false);
  assert.equal(videos.validateUpload({ contentType: "video/mp4" }).ok, false);
  assert.equal(videos.validateUpload({ contentType: "video/mp4", dataBase64: "!!!" }).ok, false);
  const big = Buffer.concat([mp4, Buffer.alloc(videos.MAX_VIDEO_BYTES)]);
  const tooBig = videos.validateUpload({ contentType: "video/mp4", dataBase64: b64(big) });
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.errors.join(" "), /20MBまで/);
  // 上限はコストを考えて控えめに: 1件20MB・1サイト10件
  assert.equal(videos.MAX_VIDEO_BYTES, 20 * 1024 * 1024);
  assert.equal(videos.MAX_VIDEOS_PER_SITE, 10);
});

test("フォルダ検証: 作成・名前変更・不正", () => {
  assert.deepEqual(videos.validateFolder({ name: " 店内 ", scope: "shop" }).value, { name: "店内", scope: "shop" });
  assert.equal(videos.validateFolder({ name: "店内" }).ok, false); // scope 必須
  assert.deepEqual(videos.validateFolder({ scope: "site" }).value, { name: "", scope: "site" }); // 名前なし可（A、B、C…が自動で付く）
  assert.equal(videos.validateFolder({ name: "店内", scope: "other" }).ok, false);
  assert.deepEqual(videos.validateFolder({ name: "料理" }, { partial: true }).value, { name: "料理" });
  const shaped = videos.folderShape("f1", { name: "店内", scope: "shop" }, null, 2);
  assert.deepEqual(shaped, { id: "f1", name: "店内", code: null, scope: "shop", count: 2, createdAt: null, updatedAt: null });
});

test("動画の移動・名前変更の検証", () => {
  assert.deepEqual(videos.validateVideoPatch({ folderId: "f1" }).value, { folderId: "f1" });
  assert.deepEqual(videos.validateVideoPatch({ folderId: null }).value, { folderId: null }); // 未分類へ
  assert.deepEqual(videos.validateVideoPatch({ scope: "shop" }).value, { scope: "shop" });
  assert.deepEqual(videos.validateVideoPatch({ name: " 新店内.mp4 " }).value, { name: "新店内.mp4" });
  assert.equal(videos.validateVideoPatch({ scope: "other" }).ok, false);
  assert.equal(videos.validateVideoPatch({}).ok, false);
  assert.equal(videos.validateVideoPatch({ folderId: 123 }).ok, false);
});

test("保存パス・URL・形・番号（枝番つき）", () => {
  assert.equal(videos.storagePath("site1", "vid1", "mp4"), "sites/site1/videos/vid1.mp4");
  assert.equal(
    videos.downloadUrl("dx-taro.firebasestorage.app", "sites/site1/videos/vid1.mp4", "tok"),
    "https://firebasestorage.googleapis.com/v0/b/dx-taro.firebasestorage.app/o/sites%2Fsite1%2Fvideos%2Fvid1.mp4?alt=media&token=tok"
  );
  const shaped = videos.videoShape("v1", {
    name: "店内.mp4", url: "https://x/v.mp4", contentType: "video/mp4", size: 1234,
    durationSec: 12.3, width: 1920, height: 1080, scope: "shop", folderId: "f1", uploadedBy: "console",
  }, null);
  assert.deepEqual(shaped, {
    id: "v1", name: "店内.mp4", url: "https://x/v.mp4", contentType: "video/mp4",
    size: 1234, durationSec: 12.3, width: 1920, height: 1080,
    scope: "shop", folderId: "f1", folderCode: null, number: null, label: null,
    createdAt: null, uploadedBy: "console", lastEdit: null, editBranch: 0,
  });
  assert.equal(videos.videoShape("v2", {}, null).scope, "site"); // 既定はサイト用
  // フォルダ内は A-1、未分類はただの数字、上書き編集は枝番
  const folders = [{ id: "f1", name: "A", code: "A", scope: "site", createdAt: "2026-01-01T00:00:00.000Z" }];
  const items = [
    videos.videoShape("v1", { scope: "site", folderId: "f1", createdAt: null }, () => "2026-01-02T00:00:00.000Z"),
    videos.videoShape("v2", { scope: "site", folderId: null, editBranch: 1 }, () => "2026-01-03T00:00:00.000Z"),
  ];
  const labeled = numbering.assignLabels(items, folders);
  assert.equal(labeled.items.find((i) => i.id === "v1").label, "A-1");
  assert.equal(labeled.items.find((i) => i.id === "v2").label, "1-1");
});

test("動画編集の保存検証: 新しい動画／上書き、控え、既定名", () => {
  const v = videoEdit.validateEdit({
    contentType: "video/mp4", dataBase64: b64(mp4), durationSec: 8,
    edit: { trimStartSec: 2, trimEndSec: 10, width: 1280, height: 720, note: "冒頭をカット" },
  });
  assert.equal(v.ok, true);
  assert.equal(v.value.mode, "new"); // 既定は新しい動画として保存
  assert.equal(v.value.name, null);
  assert.equal(v.value.durationSec, 8);
  assert.deepEqual(v.value.edit, { trimStartSec: 2, trimEndSec: 10, width: 1280, height: 720, note: "冒頭をカット" });
  assert.equal(videoEdit.validateEdit({ mode: "overwrite", contentType: "video/webm", dataBase64: b64(webm) }).value.mode, "overwrite");
  assert.equal(videoEdit.validateEdit({ mode: "other", contentType: "video/mp4", dataBase64: b64(mp4) }).ok, false);
  assert.equal(videoEdit.validateEdit({ contentType: "video/mp4" }).ok, false); // データなし
  assert.equal(videoEdit.editedName("店内.mp4"), "店内（編集）.mp4");
  assert.equal(videoEdit.editedName("店内"), "店内（編集）");
  assert.equal(videoEdit.cleanEditMeta(null), null);
  assert.equal(videoEdit.cleanEditMeta({ note: "  " }), null);
});

test("画面・説明書・ルール・窓口に動画一覧と編集保存がある", () => {
  const root = path.join(__dirname, "..", "..");
  const indexHtml = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");
  assert.match(indexHtml, /サイト用動画一覧/);
  assert.match(indexHtml, /店舗用動画一覧/);
  assert.match(indexHtml, /id="siteVideoFile" accept="video\/mp4,video\/webm,video\/quicktime,\.mp4,\.webm,\.mov,\.m4v"/);
  assert.match(indexHtml, /id="shopVideoFile" accept="video\/mp4,video\/webm,video\/quicktime,\.mp4,\.webm,\.mov,\.m4v"/);
  assert.match(indexHtml, /renderVideoList\("site", "siteVideosList"\)/);
  assert.match(indexHtml, /renderVideoList\("shop", "shopVideosList"\)/);
  assert.match(indexHtml, /<video src=/); // 一覧でそのまま再生できる
  assert.match(indexHtml, /controls preload="metadata"/);
  assert.match(indexHtml, /ダウンロード/);
  assert.match(indexHtml, /1件20MBまで/);
  const manual = fs.readFileSync(path.join(root, "public", "ai-manual.html"), "utf8");
  assert.match(manual, /GET +\/sites\/\{siteId\}\/videos/);
  assert.match(manual, /video-folders/);
  assert.match(manual, /videos\/\{videoId\}\/data/);
  assert.match(manual, /videos\/\{videoId\}\/edit/);
  assert.match(manual, /動画編集/);
  assert.match(manual, /容量は画像と合わせてアカウント全体300MB/);
  const rules = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");
  assert.match(rules, /match \/videos\/\{docId\} \{\s+allow read, write: if false;/);
  assert.match(rules, /match \/videoFolders\/\{docId\} \{\s+allow read, write: if false;/);
  const api = fs.readFileSync(path.join(root, "functions", "index.js"), "utf8");
  assert.match(api, /seg0\[5\] === "videos"/); // コンソール経路
  assert.match(api, /r\[2\] === "videos"/); // AI窓口経路
  assert.match(api, /handleVideoUpload/);
  assert.match(api, /handleVideoEdit/);
  assert.match(api, /routeVideos/);
});
