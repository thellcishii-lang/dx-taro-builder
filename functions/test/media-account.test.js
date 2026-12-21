// アカウント合算の枠判定（media-account）の回帰テスト。
// アップロードが補助処理の失敗で「操作に失敗しました」にならないこと、
// 試作サイト分も枠に数えることを守る。
const test = require("node:test");
const assert = require("node:assert");
const mediaAccount = require("../lib/media-account");

function mockDb(store, failPaths = []) {
  const docRef = (path) => ({
    id: path.split("/").pop(),
    async get() {
      if (failPaths.includes(path)) throw new Error("read failed");
      const d = store.get(path);
      return { exists: !!d, id: this.id, data: () => d };
    },
  });
  const collRef = (path) => ({
    where(field, op, val) {
      return {
        async get() {
          if (failPaths.includes(path)) throw new Error("read failed");
          const docs = [];
          for (const [p, d] of store) {
            if (p.startsWith(path + "/") && p.split("/").length === path.split("/").length + 1 && d[field] === val) {
              docs.push({ id: p.split("/").pop(), data: () => d });
            }
          }
          return { docs };
        },
      };
    },
    async get() {
      if (failPaths.includes(path)) throw new Error("read failed");
      const docs = [];
      for (const [p, d] of store) {
        if (p.startsWith(path + "/") && p.split("/").length === path.split("/").length + 1) {
          docs.push({ id: p.split("/").pop(), data: () => d });
        }
      }
      return { docs };
    },
  });
  return { doc: docRef, collection: collRef };
}

test("試作サイト分も枠に数える（ライト1サイト＋試作1サイト＝600MB）", async () => {
  const store = new Map([
    ["users/u1", { billingStatus: "active", plan: "light" }],
    ["sites/s1", { ownerId: "u1" }],
    ["sites/s2", { ownerId: "u1" }],
    // 合計400MB。ライト枠300MBだけだと入らないが、試作分込み600MBなら入る
    ["sites/s1/images/a", { size: 200 * 1024 * 1024 }],
    ["sites/s2/images/b", { size: 200 * 1024 * 1024 }],
  ]);
  const db = mockDb(store);
  const ctx = await mediaAccount.accountContext(db, "s1", { ownerId: "u1" });
  assert.strictEqual(ctx.siteAllowance, 2);
  const err = await mediaAccount.checkCapacity(db, "s1", { ownerId: "u1" }, 1024, null);
  assert.strictEqual(err, null);
});

test("枠を超えたら具体的なメッセージで409", async () => {
  const store = new Map([
    ["users/u1", { billingStatus: "active", plan: "light" }],
    ["sites/s1", { ownerId: "u1" }],
    ["sites/s1/images/a", { size: 400 * 1024 * 1024 }],
  ]);
  const err = await mediaAccount.checkCapacity(mockDb(store), "s1", { ownerId: "u1" }, 1024, null);
  assert.strictEqual(err.status, 409);
  assert.match(err.body.message, /いっぱいです/);
});

test("他サイトの読み取り失敗で容量判定が落ちない", async () => {
  const store = new Map([
    ["users/u1", { billingStatus: "active", plan: "light" }],
    ["sites/s1", { ownerId: "u1" }],
    ["sites/s2", { ownerId: "u1" }],
  ]);
  const db = mockDb(store, ["sites/s2/images", "sites/s2/videos"]);
  const err = await mediaAccount.checkCapacity(db, "s1", { ownerId: "u1" }, 1024, null);
  assert.strictEqual(err, null);
});

test("全サイト一覧が読めなくても単独判定で止めない", async () => {
  const store = new Map([["sites/s1", { ownerId: "u1" }]]);
  const db = mockDb(store, ["sites"]);
  const ctx = await mediaAccount.accountContext(db, "s1", { ownerId: "u1" });
  assert.deepStrictEqual(ctx.siteIds, ["s1"]);
});
