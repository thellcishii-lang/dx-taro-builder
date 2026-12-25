// 公開データ format 2: サイト合計が1MiBを超えても公開でき、読めること。
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const publishStore = require("../lib/publish-store");

// Firestore の1ドキュメント1MiB上限を真似る簡易フェイク。
function makeFakeDb() {
  const docs = new Map(); // path -> data
  let seq = 0;
  function checkSize(path, data) {
    const size = Buffer.byteLength(JSON.stringify(data), "utf8");
    if (size > 1048576) throw new Error(`document too large: ${path} ${size} bytes`);
  }
  function docRef(path) {
    return {
      id: path.split("/").pop(),
      path,
      collection: (name) => collectionRef(`${path}/${name}`),
      async set(data) { checkSize(path, data); docs.set(path, data); },
      async get() {
        return { exists: docs.has(path), id: this.id, ref: this, data: () => docs.get(path) };
      },
    };
  }
  function collectionRef(path) {
    const filters = [];
    let order = null;
    let lim = null;
    const ref = {
      doc: (id) => docRef(`${path}/${id || "auto" + (++seq)}`),
      where(field, op, value) { filters.push([field, value]); return ref; },
      orderBy(field, dir) { order = [field, dir]; return ref; },
      limit(n) { lim = n; return ref; },
      async get() {
        let entries = [...docs.entries()]
          .filter(([p]) => p.startsWith(path + "/") && !p.slice(path.length + 1).includes("/"))
          .map(([p, data]) => ({ id: p.split("/").pop(), ref: docRef(p), data: () => data }));
        for (const [field, value] of filters) {
          entries = entries.filter((e) => e.data()[field] === value);
        }
        if (order) {
          const [field, dir] = order;
          entries = entries.filter((e) => e.data()[field] !== undefined);
          entries.sort((a, b) => {
            const x = a.data()[field], y = b.data()[field];
            return (x < y ? -1 : x > y ? 1 : 0) * (dir === "desc" ? -1 : 1);
          });
        }
        if (lim) entries = entries.slice(0, lim);
        return { empty: entries.length === 0, docs: entries };
      },
    };
    return ref;
  }
  return {
    docs,
    collection: (path) => collectionRef(path),
    batch() {
      const ops = [];
      return {
        set(ref, data) { ops.push([ref, data]); },
        async commit() { for (const [ref, data] of ops) await ref.set(data); },
      };
    },
  };
}

function page(id, path, kb, sortOrder) {
  return { id, title: id, path, sortOrder, html: `<h1>${id}</h1>` + "あ".repeat(kb * 1024) };
}

test("全ページ合計が1MiBを超えるサイトが公開でき、公開ページが読める", async () => {
  const db = makeFakeDb();
  const pages = Array.from({ length: 40 }, (_, i) =>
    page("p" + i, i === 0 ? "/" : "/page-" + i, 20, i * 10)); // 各約60KB、合計約2.4MB
  const total = pages.reduce((n, p) => n + publishStore.htmlBytes(p.html), 0);
  assert.ok(total > 1048576, `合計 ${total} バイトが1MiBを超えている前提`);
  const r = await publishStore.publishSite(db, "site1", pages, 1000);
  assert.equal(r.pageCount, 40);
  const hit = await publishStore.readPublishedPage(db, "site1", "/page-39");
  assert.equal(hit.title, "p39");
  assert.equal(hit.html, pages[39].html);
  const root = await publishStore.readPublishedPage(db, "site1", "/");
  assert.equal(root.title, "p0");
  assert.equal(await publishStore.readPublishedPage(db, "site1", "/nai"), null);
});

test("再公開で削除したページは公開側に残らない", async () => {
  const db = makeFakeDb();
  await publishStore.publishSite(db, "s", [page("a", "/", 1, 0), page("b", "/b", 1, 10)], 1000);
  assert.ok(await publishStore.readPublishedPage(db, "s", "/b"));
  await publishStore.publishSite(db, "s", [page("a", "/", 1, 0)], 2000);
  assert.equal(await publishStore.readPublishedPage(db, "s", "/b"), null);
  assert.ok(await publishStore.readPublishedPage(db, "s", "/"));
});

test("旧形式（pages配列）の公開済みサイトも読める", async () => {
  const db = makeFakeDb();
  await db.collection("sites/old/versions").doc("v1").set({
    pages: [{ title: "旧トップ", path: "/", html: "<p>old</p>" },
            { title: "旧下層", path: "/about/", html: "<p>about</p>" }],
    publishedAt: 1000,
  });
  assert.equal((await publishStore.readPublishedPage(db, "old", "/")).html, "<p>old</p>");
  assert.equal((await publishStore.readPublishedPage(db, "old", "/about")).html, "<p>about</p>");
});

test("1ページ単体が大きい場合はgzip＋チャンク分割で往復できる", async () => {
  const db = makeFakeDb();
  // 圧縮が効きにくい内容にして、チャンク分割まで行かせる
  const big = crypto.randomBytes(1200000).toString("base64");
  const html = `<p>${big}</p>`;
  assert.ok(publishStore.htmlBytes(html) > publishStore.PLAIN_LIMIT_BYTES);
  const { doc, chunks } = publishStore.encodePage({ title: "big", path: "/big", html, sortOrder: 0 });
  assert.equal(doc.htmlEncoding, "gzip-base64-chunks");
  assert.ok(chunks.length >= 2);
  await publishStore.publishSite(db, "s", [{ id: "big", title: "big", path: "/big", html, sortOrder: 0 }], 1000);
  const hit = await publishStore.readPublishedPage(db, "s", "/big");
  assert.equal(hit.html, html);
});

test("同じpathが重複したら sortOrder の小さい方が出る（従来動作）", async () => {
  const db = makeFakeDb();
  await publishStore.publishSite(db, "s", [
    page("first", "/dup", 1, 0), page("second", "/dup", 1, 10),
  ], 1000);
  assert.equal((await publishStore.readPublishedPage(db, "s", "/dup")).title, "first");
});

test("normalizePath", () => {
  assert.equal(publishStore.normalizePath(""), "/");
  assert.equal(publishStore.normalizePath("about"), "/about");
  assert.equal(publishStore.normalizePath("/about/"), "/about");
  assert.equal(publishStore.normalizePath("/"), "/");
});
