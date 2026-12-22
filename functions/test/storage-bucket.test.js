// Storageバケット未作成でアップロードが汎用エラーになる問題の回帰テスト。
// 2026-12-22: 本番プロジェクトにバケット自体が無く、フォルダ・一覧は
// 動くのに実体保存だけ500になっていた。候補の実在確認と、無い場合に
// 理由・有効化手順をそのまま返すことを守る。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const storageBucket = require("../lib/storage-bucket");
const images = require("../lib/images");
const imageStore = require("../lib/image-store");

function mockAdmin(existingNames, saved) {
  return {
    firestore: { FieldValue: { serverTimestamp: () => new Date() } },
    storage: () => ({
      bucket: (name) => {
        if (!name) throw new Error("no default bucket");
        return {
          name,
          exists: async () => [existingNames.includes(name)],
          file: (path) => ({
            save: async (buffer) => { saved.push({ bucket: name, path, size: buffer.length }); },
            download: async () => [Buffer.from("x")],
            delete: async () => {},
          }),
        };
      },
    }),
  };
}

function mockDb() {
  const store = new Map([
    ["sites/s1", { ownerId: "u1" }],
    ["users/u1", {}],
    ["sites/s1/imageFolders/f1", { name: "A", code: "A", scope: "site" }],
  ]);
  const docRef = (path) => ({
    id: path.split("/").pop(),
    async get() {
      const d = store.get(path);
      return { exists: !!d, id: this.id, data: () => d };
    },
    async set(data) { store.set(path, data); },
    async update(data) { store.set(path, { ...(store.get(path) || {}), ...data }); },
    async delete() { store.delete(path); },
  });
  const collRef = (path) => ({
    doc: (id) => docRef(`${path}/${id || "new" + Math.random().toString(36).slice(2, 8)}`),
    where(field, op, val) {
      return { async get() {
        const docs = [];
        for (const [p, d] of store) {
          if (p.startsWith(path + "/") && p.split("/").length === path.split("/").length + 1 && d[field] === val) {
            docs.push({ id: p.split("/").pop(), data: () => d });
          }
        }
        return { docs };
      } };
    },
    async get() {
      const docs = [];
      for (const [p, d] of store) {
        if (p.startsWith(path + "/") && p.split("/").length === path.split("/").length + 1) {
          docs.push({ id: p.split("/").pop(), data: () => d });
        }
      }
      return { docs };
    },
    count: () => ({ async get() { return { data: () => ({ count: 0 }) }; } }),
  });
  return { doc: docRef, collection: collRef, batch: () => ({ update() {}, delete() {}, async commit() {} }) };
}

test("バケットが無ければ理由と有効化手順を返す", async () => {
  storageBucket._resetCache();
  await assert.rejects(
    () => storageBucket.resolveBucket(mockAdmin([], [])),
    (e) => e.code === "storage_bucket_not_found" && e.expose === true
      && /Storage/.test(e.message) && /有効化/.test(e.message)
  );
});

test("旧名バケットしか無くてもそちらを使う", async () => {
  storageBucket._resetCache();
  const bucket = await storageBucket.resolveBucket(mockAdmin(["dx-taro.appspot.com"], []));
  assert.strictEqual(bucket.name, "dx-taro.appspot.com");
  storageBucket._resetCache();
});

test("2.3MB PNGアップロード: バケットがあれば保存でき、無ければ具体エラー", async () => {
  // 実ファイルがあればそれ、無ければ同程度のPNGを生成する
  let buffer = null;
  const real = process.env.HOME + "/workspace/user/media_library/image/436D73FE-0152-4389-B663-A523FB6E0E1C.png";
  if (fs.existsSync(real)) buffer = fs.readFileSync(real);
  if (!buffer) {
    const sharp = require("sharp");
    const raw = Buffer.alloc(1149 * 1369 * 3);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 37) % 256;
    buffer = await sharp(raw, { raw: { width: 1149, height: 1369, channels: 3 } }).png().toBuffer();
  }
  const v = images.validateUpload({
    name: "test.png", contentType: "image/png",
    dataBase64: buffer.toString("base64"), purpose: "site", folderId: "f1",
  });
  assert.strictEqual(v.ok, true, JSON.stringify(v.errors));

  // バケット無し（本番の現状）: 汎用でなく具体的な理由で失敗する
  storageBucket._resetCache();
  await assert.rejects(
    () => imageStore.uploadImage(mockAdmin([], []), mockDb(), "s1", v.value, "console", null, { ownerId: "u1" }),
    (e) => e.code === "storage_bucket_not_found"
  );

  // バケット有り: 原画＋配信版が保存され201
  storageBucket._resetCache();
  const saved = [];
  const result = await imageStore.uploadImage(
    mockAdmin(["dx-taro.firebasestorage.app"], saved), mockDb(), "s1", v.value, "console", null, { ownerId: "u1" });
  assert.strictEqual(result.status, 201);
  assert.ok(saved.length >= 1 && saved[0].size === buffer.length);
  assert.match(result.body.url, /dx-taro\.firebasestorage\.app/);
  storageBucket._resetCache();
});
