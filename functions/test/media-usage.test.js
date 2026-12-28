const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const media = require("../lib/media-usage");
const stamp = require("../lib/stamp");

const MB = media.MB, GB = media.GB;

test("容量枠: 1サイト300MB・転送30GB/月、サイト数分を合算", () => {
  assert.equal(media.MEDIA_CAP_PER_SITE_BYTES, 300 * MB);
  assert.equal(media.TRANSFER_PER_SITE_BYTES, 30 * GB);
  assert.equal(media.mediaCapBytes(1), 300 * MB);
  assert.equal(media.mediaCapBytes(3), 900 * MB);
  assert.equal(media.transferCapBytes(1, 0), 30 * GB);
  assert.equal(media.transferCapBytes(3, 0), 90 * GB);
  assert.equal(media.fits(290 * MB, 10 * MB, 300 * MB), true);
  assert.equal(media.fits(290 * MB, 11 * MB, 300 * MB), false);
});

test("使用量: サイト用＋店舗用＋動画をアカウント全体で合算", () => {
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
    siteAllowance: 3, transferBytes: 0, month: "2026-12",
  });
  assert.equal(usage.images.bytes, 120 * MB);
  assert.equal(usage.images.count, 3);
  assert.equal(usage.videos.bytes, 250 * MB);
  assert.equal(usage.media.bytes, 370 * MB);
  assert.equal(usage.media.capBytes, 900 * MB);
  assert.equal(usage.media.level, "ok");
});

test("転送量: 80%でwarn、超えると停止、追加30/100GBで合算", () => {
  assert.equal(media.levelOf(23 * GB, 30 * GB), "ok");
  assert.equal(media.levelOf(24 * GB, 30 * GB), "warn"); // 80%
  assert.equal(media.levelOf(30 * GB + 1, 30 * GB), "over");
  const stopped = media.usageShape({ images: [], videos: [], transferBytes: 31 * GB });
  assert.equal(stopped.transfer.stopped, true);
  const withPack = media.usageShape({ images: [], videos: [], transferBytes: 31 * GB, extraTransferBytes: 30 * GB });
  assert.equal(withPack.transfer.capBytes, 60 * GB);
  assert.equal(withPack.transfer.stopped, false);
  assert.equal(media.extraTransferBytesOf({}, { options: { transfer30: { status: "active" } } }), 30 * GB);
  assert.equal(media.extraTransferBytesOf({}, { options: { transfer100: { status: "active" } } }), 100 * GB);
  assert.equal(media.extraTransferBytesOf({}, { options: { transfer30: { status: "cancelled" } } }), 0);
  // 旧transfer50 activeは互換で50GB
  assert.equal(media.extraTransferBytesOf({}, { options: { transfer50: { status: "active" } } }), 50 * GB);
});

test("転送量追加オプション: 30GB 1,800円／100GB 4,500円・準備中・フルセットに含めない", () => {
  const a = stamp.STAMP_OPTIONS.transfer30;
  assert.equal(a.priceYenExTax, 1800);
  assert.equal(a.priceYenInTax, 1980);
  assert.equal(a.comingSoon, true);
  const b = stamp.STAMP_OPTIONS.transfer100;
  assert.equal(b.priceYenExTax, 4500);
  assert.equal(b.priceYenInTax, 4950);
  assert.equal(b.comingSoon, true);
  assert.equal(stamp.STAMP_OPTIONS.transfer50, undefined);
  assert.ok(!stamp.STAMP_OPTIONS.full.features.includes("transfer"));
  assert.equal(stamp.OPTIONS_SUM_YEN_EX_TAX, 3800); // バラ合計には入れない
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
  assert.ok(index.includes("転送量追加30GB 月額1,800円／100GB 月額4,500円（税別・準備中）"));
  assert.ok(index.includes("使われている場所"));
  assert.ok(index.includes("✏️ 画像を編集"));
  const view = fs.readFileSync(path.join(root, "public", "view.html"), "utf8");
  assert.ok(view.includes("media-transfer"));
  assert.ok(view.includes("td.stopped"));
  const manual = fs.readFileSync(path.join(root, "public", "ai-manual.html"), "utf8");
  assert.ok(manual.includes("GET    /sites/{siteId}/media-usage"));
  assert.ok(manual.includes("転送30GB/月"));
  const api = fs.readFileSync(path.join(root, "functions", "index.js"), "utf8");
  assert.ok(api.includes('"media-transfer"'));
  assert.ok(api.includes('"media-usage"'));
  assert.ok(api.includes("videoEnabled"));
  const rules = fs.readFileSync(path.join(root, "firestore.rules"), "utf8");
  assert.ok(rules.includes("match /mediaUsage/{docId}"));
  const imageStore = fs.readFileSync(path.join(root, "functions", "lib", "image-store.js"), "utf8");
  assert.ok(imageStore.includes("imageUsage"));
  assert.ok(imageStore.includes("ensureFolder"));
  const videoStore = fs.readFileSync(path.join(root, "functions", "lib", "video-store.js"), "utf8");
  assert.ok(videoStore.includes("mediaAccount.checkCapacity"));
});

test("転送計上: ページで使われている素材だけ読み、全一覧は読まない", async () => {
  const store = require("../lib/media-usage-store");
  const url = (n) => `https://firebasestorage.googleapis.com/v0/b/b/o/sites%2Fsite1%2Fimages%2F${n}.jpg?alt=media&token=t${n}`;
  const docs = new Map();
  for (let i = 0; i < 50; i++) {
    docs.set(`sites/site1/images/img${i}`, {
      url: url(i), deliveryUrl: url(i) + "&d=1", size: 1000, deliverySize: 100,
    });
  }
  docs.set("sites/site1/videos/vid0", { url: url("v0"), size: 5000 });
  const fullReads = [];
  const db = {
    doc: (path) => ({
      get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }),
      set: async (data, opts) => {
        const prev = docs.get(path) || {};
        const bytes = data.bytes && data.bytes._increment != null
          ? (prev.bytes || 0) + data.bytes._increment : data.bytes;
        docs.set(path, opts && opts.merge ? { ...prev, ...data, bytes } : data);
      },
      create: async (data) => {
        if (docs.has(path)) throw new Error("exists");
        docs.set(path, data);
      },
    }),
    collection: (path) => ({
      get: async () => { fullReads.push(path); return { docs: [] }; },
      where: (field, op, values) => ({
        get: async () => {
          const prefix = `${path}/`;
          const found = [...docs.entries()]
            .filter(([k, v]) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/")
              && op === "in" && values.includes(v[field]))
            .map(([k, v]) => ({ id: k.slice(prefix.length), data: () => v }));
          return { docs: found };
        },
      }),
    }),
  };
  const admin = { firestore: { FieldValue: {
    serverTimestamp: () => ({ _serverTimestamp: true }),
    increment: (n) => ({ _increment: n }),
  } } };
  const html = `<img src="${url(3)}"><img src="${url(7)}">`;
  const r = await store.recordPublicView(admin, db, "site1", {}, html, "/", "1.2.3.4",
    new Date("2026-12-28T03:00:00Z"));
  // 使われている2枚の配信版サイズだけ計上（全50枚ではない）
  assert.equal(r.countedBytes, 200);
  assert.equal(r.replacements[url(3)], url(3) + "&d=1");
  assert.deepEqual(fullReads, []); // images/videos の全件読みなし
  assert.equal(r.stopped, false);
});
