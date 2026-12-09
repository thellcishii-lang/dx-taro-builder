// 自社用アカウントの集計除外テスト。
// firebase-admin / firebase-functions をスタブに差し替え、実Firestoreには触らない。
// 運営者本人のアカウント（レガシー／申し込み経由のテスト契約）が
// 契約数・申し込み・サイト・ページの集計に入らないことを確認する。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const KEY = "opk_internalexclusiontest123";
const digest = crypto.createHash("sha256").update(KEY).digest("hex");

// op1: 運営者本人のコンソール登録（billingStatus なし＝レガシー、internal 未設定）
// own1: 運営者自身の申し込み経由テスト契約（active、internal 未設定 → トグルで除外）
// cust1/cust2: お客様
const docs = {
  "settings/operatorApi": { enabled: true },
  [`operatorKeys/${digest}`]: { label: "テストキー", revoked: false },
  "users/op1": { email: "operator@example.com", plan: "standard" },
  "users/own1": { email: "own-signup@example.com", plan: "standard", billingStatus: "active" },
  "users/cust1": { email: "cust1@example.com", plan: "standard", billingStatus: "active", internal: false },
  "users/cust2": { email: "cust2@example.com", plan: "standard", billingStatus: "pending", internal: false },
  "applications/app-own": { uid: "own1", email: "own-signup@example.com", plan: "standard", status: "completed" },
  "applications/app-cust1": { uid: "cust1", email: "cust1@example.com", plan: "standard", status: "completed" },
  "applications/app-cust2": { uid: "cust2", email: "cust2@example.com", plan: "standard", status: "pending" },
  "sites/site-op": { ownerId: "op1", name: "運営サイト", status: "published" },
  "sites/site-own": { ownerId: "own1", name: "自社テストサイト", status: "published" },
  "sites/site-cust1": { ownerId: "cust1", name: "お客様サイト", status: "published" },
  "sites/site-cust2": { ownerId: "cust2", name: "お客様下書き", status: "draft" },
};
const pageCounts = { "site-op": 10, "site-own": 3, "site-cust1": 5, "site-cust2": 2 };

function docRef(p) {
  return {
    async get() {
      const d = docs[p];
      return { exists: !!d, id: p.split("/").pop(), data: () => d, ref: docRef(p) };
    },
    async update(data) { docs[p] = { ...(docs[p] || {}), ...data }; },
    async set(data) { docs[p] = { ...(docs[p] || {}), ...data }; },
  };
}
function firestore() {
  return {
    doc: docRef,
    collection(name) {
      const filters = [];
      const q = {
        where(field, op, value) { filters.push([field, value]); return q; },
        limit() { return q; },
        count() {
          return {
            async get() {
              const m = name.match(/^sites\/([^/]+)\/pages$/);
              return { data: () => ({ count: m ? pageCounts[m[1]] || 0 : 0 }) };
            },
          };
        },
        async get() {
          const found = Object.keys(docs).filter((k) => {
            if (!k.startsWith(name + "/")) return false;
            if (k.slice(name.length + 1).includes("/")) return false;
            return filters.every(([f, v]) => docs[k][f] === v);
          });
          return {
            empty: found.length === 0,
            size: found.length,
            docs: found.map((k) => ({ id: k.slice(name.length + 1), data: () => docs[k], ref: docRef(k) })),
          };
        },
      };
      return q;
    },
  };
}
firestore.FieldValue = { serverTimestamp: () => "stub-ts" };

function stubModule(name, exports) {
  const resolved = require.resolve(name);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}
stubModule("firebase-admin", { firestore });
stubModule("firebase-functions/v2/https", { onRequest: (opts, handler) => handler });
stubModule("firebase-functions/params", { defineSecret: (name) => ({ name }) });

const { operatorApi, _test } = require("../operator");

async function call(method, p, body = {}) {
  const req = { method, path: p, headers: { authorization: `Bearer ${KEY}` }, body, query: {}, ip: "127.0.0.1" };
  const res = {
    code: null, body: null,
    set() {},
    status(code) { this.code = code; return this; },
    send(b) { this.body = JSON.parse(b); return this; },
  };
  await operatorApi(req, res);
  return res;
}

test("isInternalUser: 明示フラグ優先、未設定レガシーは既定で自社用", () => {
  assert.equal(_test.isInternalUser({ internal: true, billingStatus: "active" }), true);
  assert.equal(_test.isInternalUser({ internal: false }), false); // レガシーでも明示 false ならお客様
  assert.equal(_test.isInternalUser({}), true); // レガシー既定
  assert.equal(_test.isInternalUser({ billingStatus: "active" }), false); // 申し込み経由・未設定
  assert.equal(_test.isInternalUser({ billingStatus: "pending", internal: false }), false);
});

test("集計: レガシー運営者アカウントは最初から除外、申し込み経由の自社契約はトグルで除外", async () => {
  let res = await call("GET", "/operator-api/v1/stats");
  assert.equal(res.code, 200);
  // レガシー op1 は除外済み。own1（自社テスト契約）はまだ契約中に数えられている
  assert.equal(res.body.users.total, 3);
  assert.equal(res.body.users.byBillingStatus.active, 2);
  assert.equal(res.body.internal.users, 1);
  assert.equal(res.body.internal.sites, 1);
  assert.equal(res.body.internal.pages, 10);
  assert.equal(res.body.applications.total, 3);
  assert.equal(res.body.sites.total, 3);
  assert.equal(res.body.pages.total, 10); // 3 + 5 + 2（運営サイトの10ページは除外）

  // 自社用にする
  res = await call("POST", "/operator-api/v1/users/own1/internal", { internal: true });
  assert.equal(res.code, 200);
  assert.deepEqual(res.body, { ok: true, uid: "own1", internal: true });
  assert.equal(docs["users/own1"].internal, true);
  assert.equal(docs["users/own1"].billingStatus, "active"); // 契約状態は変えない

  res = await call("GET", "/operator-api/v1/stats");
  assert.equal(res.body.users.total, 2);
  assert.equal(res.body.users.byBillingStatus.active, 1); // お客様 cust1 のみ
  assert.equal(res.body.users.byBillingStatus.pending, 1);
  assert.equal(res.body.applications.total, 2);
  assert.equal(res.body.applications.byStatus.completed, 1);
  assert.equal(res.body.sites.total, 2);
  assert.equal(res.body.sites.published, 1);
  assert.equal(res.body.pages.total, 7);
  assert.deepEqual(res.body.internal, { users: 2, applications: 1, sites: 2, publishedSites: 2, pages: 13 });
});

test("ユーザー一覧に internal が出て、自社用を解除すると集計に戻る", async () => {
  let res = await call("GET", "/operator-api/v1/users");
  const byUid = Object.fromEntries(res.body.users.map((u) => [u.uid, u]));
  assert.equal(byUid.op1.internal, true);
  assert.equal(byUid.op1.internalExplicit, false); // レガシー既定
  assert.equal(byUid.own1.internal, true);
  assert.equal(byUid.own1.internalExplicit, true);
  assert.equal(byUid.cust1.internal, false);

  res = await call("POST", "/operator-api/v1/users/op1/internal", { internal: false });
  assert.equal(res.code, 200);
  res = await call("GET", "/operator-api/v1/stats");
  assert.equal(res.body.users.byBillingStatus.legacy, 1); // 明示解除で集計対象に戻る
  assert.equal(res.body.internal.users, 1); // own1 のみ

  // 後片付け（他テストに影響しないよう既定に戻す）
  await call("POST", "/operator-api/v1/users/op1/internal", { internal: true });
});

test("internal トグルのバリデーションと存在しないユーザー", async () => {
  let res = await call("POST", "/operator-api/v1/users/cust1/internal", { internal: "yes" });
  assert.equal(res.code, 422);
  res = await call("POST", "/operator-api/v1/users/nope/internal", { internal: true });
  assert.equal(res.code, 404);
});

test("管理画面に自社用トグルと集計除外の注記がある", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "..", "public", "admin.html"), "utf8");
  assert.ok(html.includes("自社用にする"));
  assert.ok(html.includes("自社用を解除"));
  assert.ok(html.includes('"/internal"'));
  assert.ok(html.includes('id="statsNote"'));
  assert.ok(html.includes("集計から除外しています"));
});
