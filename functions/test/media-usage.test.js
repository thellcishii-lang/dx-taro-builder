const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const media = require("../lib/media-usage");
const stamp = require("../lib/stamp");

const MB = media.MB, GB = media.GB;

test("容量枠: 画像100MB・動画200MB、動画オフで画像300MB", () => {
  assert.equal(media.IMAGE_CAP_VIDEO_ON_BYTES, 100 * MB);
  assert.equal(media.IMAGE_CAP_VIDEO_OFF_BYTES, 300 * MB);
  assert.equal(media.VIDEO_CAP_BYTES, 200 * MB);
  assert.equal(media.imageCapBytes(true), 100 * MB);
  assert.equal(media.imageCapBytes(false), 300 * MB);
  assert.equal(media.videoEnabledOf({}), true); // 未設定はオン
  assert.equal(media.videoEnabledOf({ videoEnabled: false }), false);
  assert.equal(media.fits(90 * MB, 10 * MB, 100 * MB), true);
  assert.equal(media.fits(90 * MB, 11 * MB, 100 * MB), false);
});

test("使用量: サイト用だけ数え、店舗用は別枠", () => {
  const usage = media.usageShape({
    images: [
      { size: 60 * MB, purpose: "site" },
      { size: 50 * MB, purpose: "shop-item" },
      { size: 10 * MB, purpose: "shop" },
    ],
    videos: [
      { size: 150 * MB, scope: "site" },
      { size: 100 * MB, scope: "shop" },
    ],
    videoEnabled: true, transferBytes: 0, extraPacks: 0, month: "2026-12",
  });
  assert.equal(usage.images.bytes, 60 * MB);
  assert.equal(usage.images.count, 1);
  assert.equal(usage.videos.bytes, 150 * MB);
  assert.equal(usage.videos.level, "ok");
  const off = media.usageShape({ images: [], videos: [], videoEnabled: false, transferBytes: 0 });
  assert.equal(off.images.capBytes, 300 * MB);
});

test("転送量: 基本30GB、80%でwarn、超えると停止、50GB追加で合算80GB", () => {
  assert.equal(media.TRANSFER_BASE_BYTES, 30 * GB);
  assert.equal(media.transferCapBytes(0), 30 * GB);
  assert.equal(media.transferCapBytes(1), 80 * GB);
  assert.equal(media.levelOf(23 * GB, 30 * GB), "ok");
  assert.equal(media.levelOf(24 * GB, 30 * GB), "warn"); // 80%
  assert.equal(media.levelOf(30 * GB, 30 * GB), "warn");
  assert.equal(media.levelOf(30 * GB + 1, 30 * GB), "over");
  const stopped = media.usageShape({ images: [], videos: [], videoEnabled: true, transferBytes: 31 * GB, extraPacks: 0 });
  assert.equal(stopped.transfer.stopped, true);
  const withPack = media.usageShape({ images: [], videos: [], videoEnabled: true, transferBytes: 31 * GB, extraPacks: 1 });
  assert.equal(withPack.transfer.capBytes, 80 * GB);
  assert.equal(withPack.transfer.stopped, false);
  // 追加パックはオプション transfer50 active で1つ
  assert.equal(media.extraPacksOf({}, { options: { transfer50: { status: "active" } } }), 1);
  assert.equal(media.extraPacksOf({}, { options: { transfer50: { status: "cancelled" } } }), 0);
  assert.equal(media.extraPacksOf({ transferExtraPacks: 2 }, {}), 2);
});

test("転送量追加50GBオプション: 2,500円・準備中・フルセットに含めない", () => {
  const o = stamp.STAMP_OPTIONS.transfer50;
  assert.equal(o.priceYenExTax, 2500);
  assert.equal(o.priceYenInTax, 2750);
  assert.equal(o.comingSoon, true);
  assert.deepEqual(o.features, ["transfer"]);
  assert.ok(!stamp.STAMP_OPTIONS.full.features.includes("transfer"));
  assert.equal(stamp.OPTIONS_SUM_YEN_EX_TAX, 5300); // バラ合計には入れない
});

test("月キー（JST）と参照バイト数の近似", () => {
  assert.equal(media.monthKeyJst(new Date("2026-12-20T12:00:00Z")), "2026-12");
  assert.equal(media.monthKeyJst(new Date("2026-12-31T16:00:00Z")), "2027-01"); // JSTでは1月1日
  const html = `<img src="https://x/a.jpg"><img src="https://x/a.jpg"><video src="https://x/b.mp4"></video>`;
  const list = [{ url: "https://x/a.jpg", size: 100 }, { url: "https://x/b.mp4", size: 1000 }, { url: "https://x/c.jpg", size: 5 }];
  assert.equal(media.referencedBytes(html, list), 1100); // 同じ素材は1回だけ
});

test("転送停止時はこのサイトの画像・動画URLだけ外す", () => {
  const mine = "https://firebasestorage.googleapis.com/v0/b/b/o/sites%2Fsite1%2Fimages%2Fa.jpg?alt=media&token=t";
  const other = "https://example.com/x.jpg";
  const html = `<img src="${mine}"><img src="${other}"><video src="${mine.replace("images", "videos")}"></video>`
    + `<div style="background-image:url(${mine})"></div>`;
  const out = media.stripSiteMedia(html, "site1");
  assert.ok(!out.includes("sites%2Fsite1%2F"));
  assert.ok(out.includes(other));
  assert.ok(out.includes("data:image/gif"));
});

test("画面・公開ページ・説明書・窓口に容量と転送量がある", () => {
  const root = path.join(__dirname, "..", "..");
  const index = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");
  assert.ok(index.includes('id="mediaUsageCard"'));
  assert.ok(index.includes("画像・動画の容量と転送量"));
  assert.ok(index.includes("media-usage"));
  assert.ok(index.includes("転送量追加50GB 月額2,500円（税別・準備中）"));
  assert.ok(index.includes("動画をオフにする（画像枠300MB）"));
  const view = fs.readFileSync(path.join(root, "public", "view.html"), "utf8");
  assert.ok(view.includes("media-transfer"));
  assert.ok(view.includes("td.stopped"));
  const manual = fs.readFileSync(path.join(root, "public", "ai-manual.html"), "utf8");
  assert.ok(manual.includes("GET    /sites/{siteId}/media-usage"));
  assert.ok(manual.includes("基本30GB/月"));
  const api = fs.readFileSync(path.join(root, "functions", "index.js"), "utf8");
  assert.ok(api.includes('"media-transfer"'));
  assert.ok(api.includes('"media-usage"'));
  assert.ok(api.includes("videoEnabled"));
  const rules = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");
  assert.ok(rules.includes("match /mediaUsage/{docId}"));
  const imageStore = fs.readFileSync(path.join(root, "functions", "lib", "image-store.js"), "utf8");
  assert.ok(imageStore.includes("画像フォルダがいっぱいです"));
  assert.ok(imageStore.includes("ensureSiteFolder"));
  const videoStore = fs.readFileSync(path.join(root, "functions", "lib", "video-store.js"), "utf8");
  assert.ok(videoStore.includes("動画フォルダがいっぱいです"));
});
