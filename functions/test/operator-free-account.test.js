// 無課金枠（運営画面の「無課金枠」ボタン）のテスト。
// 登録は通常のメール＋パスワード。登録済みアカウントを無課金枠にすると
// Stripe契約が止まり、ライト相当・集計対象外になることを確認する。
// firebase-admin / firebase-functions / stripe をスタブに差し替え、
// 実Firestore・実Stripeには触らない。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

process.env.STRIPE_SECRET_KEY = "sk_test_stub";

const KEY = "opk_freeaccounttest123";
const digest = crypto.createHash("sha256").update(KEY).digest("hex");

const docs = {
  "settings/operatorApi": { enabled: true },
  [`operatorKeys/${digest}`]: { label: "テストキー", revoked: false },
  // 有料契約中（プロ）。無課金枠にすると Stripe が止まりライト相当になる
  "users/paid1": {
    email: "friend@example.com", companyName: "知り合い商店", plan: "pro",
    billingStatus: "active", internal: false,
    stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1",
  },
  // 支払い待ち（Stripe契約なし）
  "users/pend1": {
    email: "pend@example.com", plan: "standard",
    billingStatus: "pending", internal: false, stripeSubscriptionId: null,
  },
  // Stripe解約に失敗するアカウント（無課金枠にしてはいけない）
  "users/fail1": {
    email: "fail@example.com", plan: "light",
    billingStatus: "active", internal: false, stripeSubscriptionId: "sub_fail",
  },
  // 通常のお客様（集計に残る）
  "users/cust1": {
    email: "cust@example.com", plan: "standard",
    billingStatus: "active", internal: false, stripeSubscriptionId: "sub_cust",
  },
  "applications/app-paid1": { uid: "paid1", email: "friend@example.com", plan: "pro", status: "completed" },
  "applications/app-cust1": { uid: "cust1", email: "cust@example.com", plan: "standard", status: "completed" },
  "sites/site-paid1": { ownerId: "paid1", name: "知り合いのサイト", status: "published" },
  "sites/site-cust1": { ownerId: "cust1", name: "お客様サイト", status: "published" },
};
const pageCounts = { "site-paid1": 12, "site-cust1": 5 };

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

const cancelledSubs = [];
function stripeStub() {
  return {
    subscriptions: {
      async cancel(id) {
        if (id === "sub_fail") throw new Error("stripe is down");
        cancelledSubs.push(id);
        return { id, status: "canceled" };
      },
    },
  };
}

function stubModule(name, exports) {
  const resolved = require.resolve(name);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}
stubModule("firebase-admin", { firestore });
stubModule("firebase-functions/v2/https", { onRequest: (opts, handler) => handler });
stubModule("firebase-functions/params", { defineSecret: (name) => ({ name }) });
stubModule("stripe", stripeStub);

const { operatorApi } = require("../operator");
const freeAccount = require("../lib/free-account");
const { limitsForUser } = require("../lib/plans");
const { classifyExistingUser } = require("../lib/signup-retry");

async function call(method, p, body = {}, headers) {
  const req = {
    method, path: p,
    headers: headers || { authorization: `Bearer ${KEY}` },
    body, query: {}, ip: "127.0.0.1",
  };
  const res = {
    code: null, body: null,
    set() {},
    status(code) { this.code = code; return this; },
    send(b) { this.body = JSON.parse(b); return this; },
  };
  await operatorApi(req, res);
  return res;
}

test("無課金枠ライブラリ: オンでライト相当、オフで停止", () => {
  const on = freeAccount.freeOnFields({ plan: "pro", billingStatus: "active" });
  assert.equal(on.accountType, "free");
  assert.equal(on.freeEnabled, true);
  assert.equal(on.plan, "light");
  assert.equal(on.billingStatus, "active");
  assert.equal(on.internal, true);
  assert.equal(on.freePreviousPlan, "pro");
  assert.deepEqual(limitsForUser(on), { maxSites: 1, maxPages: 30, trialSites: 1 });

  const off = freeAccount.freeOffFields();
  assert.equal(off.freeEnabled, false);
  assert.equal(off.billingStatus, "suspended");
  assert.equal(freeAccount.isFreeEnabled({ accountType: "free", freeEnabled: true }), true);
  assert.equal(freeAccount.isFreeEnabled({ accountType: "free", freeEnabled: false }), false);
  assert.equal(freeAccount.isFreeAccount({ billingStatus: "active" }), false);
});

test("有料アカウントを無課金枠にするとStripe契約が止まり、集計から外れる", async () => {
  let res = await call("GET", "/operator-api/v1/stats");
  assert.equal(res.body.users.byBillingStatus.active, 3); // paid1, fail1, cust1

  res = await call("POST", "/operator-api/v1/users/paid1/free", { enabled: true });
  assert.equal(res.code, 200);
  assert.equal(res.body.freeEnabled, true);
  assert.equal(res.body.plan, "light");
  assert.equal(res.body.stripeStopped, true);
  assert.deepEqual(cancelledSubs, ["sub_1"]); // Stripe契約を止めた

  const u = docs["users/paid1"];
  assert.equal(u.accountType, "free");
  assert.equal(u.freeEnabled, true);
  assert.equal(u.plan, "light");
  assert.equal(u.billingStatus, "active"); // オン中は使える
  assert.equal(u.internal, true);
  assert.equal(u.freePreviousPlan, "pro");

  // 集計: 無課金枠は契約数・サイト・ページ・申し込みに入らない
  res = await call("GET", "/operator-api/v1/stats");
  assert.equal(res.body.users.byBillingStatus.active, 2); // fail1, cust1
  assert.equal(res.body.applications.total, 1); // cust1 のみ
  assert.equal(res.body.sites.total, 1);
  assert.equal(res.body.pages.total, 5);
  assert.equal(res.body.free.users, 1);
  assert.equal(res.body.free.sites, 1);
  assert.equal(res.body.free.pages, 12);

  // 一覧表示でも無課金枠と分かる（メールで特定できる）
  res = await call("GET", "/operator-api/v1/users");
  const paid = res.body.users.find((x) => x.uid === "paid1");
  assert.equal(paid.email, "friend@example.com");
  assert.equal(paid.freeAccount, true);
  assert.equal(paid.freeEnabled, true);
  assert.equal(paid.plan, "light");

  // サイト一覧でも無課金枠と分かる
  res = await call("GET", "/operator-api/v1/sites");
  const site = res.body.sites.find((x) => x.id === "site-paid1");
  assert.equal(site.ownerFree, true);
});

test("オフで使えなくなり、再度オンで戻る（Stripeは止めたまま）", async () => {
  let res = await call("POST", "/operator-api/v1/users/paid1/free", { enabled: false });
  assert.equal(res.code, 200);
  assert.equal(docs["users/paid1"].freeEnabled, false);
  assert.equal(docs["users/paid1"].billingStatus, "suspended"); // 課金ゲートで止まる
  assert.equal(docs["users/paid1"].accountType, "free"); // データ・区分は残る

  res = await call("POST", "/operator-api/v1/users/paid1/free", { enabled: true });
  assert.equal(res.code, 200);
  assert.equal(docs["users/paid1"].freeEnabled, true);
  assert.equal(docs["users/paid1"].billingStatus, "active");
  // 止め済みのStripe契約を二度止めに行かない
  assert.deepEqual(cancelledSubs, ["sub_1"]);
});

test("支払い待ちアカウントも無課金枠にできる（Stripe契約なし）", async () => {
  const res = await call("POST", "/operator-api/v1/users/pend1/free", { enabled: true });
  assert.equal(res.code, 200);
  assert.equal(res.body.stripeStopped, false);
  assert.equal(docs["users/pend1"].billingStatus, "active");
  assert.equal(docs["users/pend1"].plan, "light");
});

test("Stripe契約を止められない場合は無課金枠にしない", async () => {
  const res = await call("POST", "/operator-api/v1/users/fail1/free", { enabled: true });
  assert.equal(res.code, 502);
  assert.equal(res.body.error, "stripe_stop_failed");
  assert.equal(docs["users/fail1"].accountType, undefined); // 変わっていない
  assert.equal(docs["users/fail1"].billingStatus, "active");
  assert.equal(docs["users/fail1"].plan, "light");
});

test("無課金枠は通常の有効化/停止・自社用トグルでは変えられない", async () => {
  let res = await call("POST", "/operator-api/v1/users/paid1/suspend");
  assert.equal(res.code, 409);
  res = await call("POST", "/operator-api/v1/users/paid1/internal", { internal: false });
  assert.equal(res.code, 409);
  assert.equal(docs["users/paid1"].internal, true);

  // 無課金枠でないアカウントのオフ、バリデーション、運営キーなし
  res = await call("POST", "/operator-api/v1/users/cust1/free", { enabled: false });
  assert.equal(res.code, 409);
  res = await call("POST", "/operator-api/v1/users/cust1/free", { enabled: "yes" });
  assert.equal(res.code, 422);
  res = await call("POST", "/operator-api/v1/users/cust1/free", { enabled: true }, {});
  assert.equal(res.code, 401);
  assert.equal(docs["users/cust1"].accountType, undefined);
});

test("無課金枠オフだけ通常申し込みで有料に戻れる。オン中は再申込不可", () => {
  assert.equal(classifyExistingUser({ accountType: "free", freeEnabled: true, billingStatus: "active" }), "in_use");
  assert.equal(classifyExistingUser({ accountType: "free", freeEnabled: false, billingStatus: "suspended" }), "pending_retry");
  assert.equal(classifyExistingUser({ billingStatus: "active" }), "in_use");
});

test("画面とガード: 運営画面ボタン・コンソール表示・AI窓口・Webhook・ルール", () => {
  const admin = fs.readFileSync(path.join(__dirname, "..", "..", "public", "admin.html"), "utf8");
  assert.ok(admin.includes("無課金枠にする"));
  assert.ok(admin.includes("無課金枠をオフ"));
  assert.ok(admin.includes('"/free"'));
  assert.ok(admin.includes("Stripe契約があればその場で止まって"));

  const consoleHtml = fs.readFileSync(path.join(__dirname, "..", "..", "public", "index.html"), "utf8");
  assert.ok(consoleHtml.includes("ライト・無課金枠"));
  assert.ok(consoleHtml.includes("無課金枠が停止中のため"));

  const indexJs = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
  assert.ok(indexJs.includes("free_disabled")); // AI連携も止まる
  assert.ok(indexJs.includes("無課金枠では独自ドメイン特典は対象外です"));

  const billingJs = fs.readFileSync(path.join(__dirname, "..", "billing.js"), "utf8");
  // Webhookで無課金枠を上書きしない・契約終了メールを送らない
  assert.ok(billingJs.includes("無課金枠はStripe側の状態で契約状態・プランを上書きしない"));
  assert.ok(billingJs.includes("無課金枠への切替で止めた契約の削除イベント"));
  assert.ok(billingJs.includes("無課金枠オンの間に古いCheckoutリンクで決済された場合"));

  const rules = fs.readFileSync(path.join(__dirname, "..", "..", "firestore.rules"), "utf8");
  assert.ok(rules.includes('"accountType", "freeEnabled"')); // 本人が自分を無課金化できない
});
