// POST /operator-api/v1/inquiries/:kind/:id/reply のテスト。
// firebase-admin / firebase-functions / nodemailer をスタブに差し替え、
// 実メール・実Firestoreには一切触らない。
process.env.INFOMAIL_USER = "stub@example.com";
process.env.INFOMAIL_PASS = "stub-password";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const nodemailer = require("nodemailer");

// ---- nodemailer スタブ ----
const sent = [];
let failMode = false;
nodemailer.createTransport = () => ({
  async sendMail(message) {
    if (failMode) throw new Error("stub transport failure");
    sent.push(message);
    return { messageId: "stub" };
  },
});

// ---- firebase-admin スタブ（運営窓口ON + 有効な運営キー + 問い合わせ2件） ----
const TEST_KEY = "opk_testkey1234567890";
const digest = crypto.createHash("sha256").update(TEST_KEY).digest("hex");
const docs = {
  "settings/operatorApi": { enabled: true },
  [`operatorKeys/${digest}`]: { label: "テストキー", revoked: false },
  "siteInquiries/inq-site-1": {
    source: "maruhachi", name: "金子正行", email: "kusunoki-@nifty.com",
    subject: "レンコンについて", message: "土付きレンコンをください", mailSent: true,
  },
  "helpInquiries/inq-help-1": {
    name: "ヘルプ利用者", email: "help@example.com", message: "使い方が分かりません", mailSent: true,
  },
  "siteInquiries/inq-noemail": { name: "アドレスなし", message: "本文", mailSent: true },
};

function applyUpdate(pathKey, patch) {
  const d = docs[pathKey] || (docs[pathKey] = {});
  for (const [k, v] of Object.entries(patch)) {
    if (v && v.__arrayUnion !== undefined) {
      const arr = Array.isArray(d[k]) ? d[k] : [];
      if (!arr.some((x) => JSON.stringify(x) === JSON.stringify(v.__arrayUnion))) arr.push(v.__arrayUnion);
      d[k] = arr;
    } else if (v && v.__increment !== undefined) {
      d[k] = (typeof d[k] === "number" ? d[k] : 0) + v.__increment;
    } else {
      d[k] = v;
    }
  }
}

function docRef(pathKey) {
  return {
    path: pathKey,
    async get() {
      const d = docs[pathKey];
      return { exists: !!d, data: () => d, ref: docRef(pathKey) };
    },
    async update(patch) { applyUpdate(pathKey, patch); },
    async set(patch, opts) {
      if (opts && opts.merge) applyUpdate(pathKey, patch);
      else docs[pathKey] = { ...patch };
    },
  };
}

function collectionRef(name) {
  const q = {
    orderBy() { return q; },
    where() { return q; },
    limit() { return q; },
    async get() {
      const list = Object.keys(docs)
        .filter((k) => k.startsWith(name + "/"))
        .map((k) => ({ id: k.slice(name.length + 1), data: () => docs[k] }));
      return { docs: list, empty: list.length === 0 };
    },
    count() {
      return { async get() { return { data: () => ({ count: 0 }) }; } };
    },
    async add(data) {
      const id = "stub-" + Math.random().toString(36).slice(2);
      docs[`${name}/${id}`] = data;
      return docRef(`${name}/${id}`);
    },
  };
  return q;
}

function firestore() {
  return {
    doc: docRef,
    collection: collectionRef,
    async runTransaction(fn) {
      const tx = {
        async get(ref) { return ref.get(); },
        update(ref, patch) { applyUpdate(ref.path, patch); },
      };
      return fn(tx);
    },
  };
}
firestore.FieldValue = {
  serverTimestamp: () => new Date(),
  arrayUnion: (v) => ({ __arrayUnion: v }),
  increment: (n) => ({ __increment: n }),
};

function stubModule(name, exports) {
  const resolved = require.resolve(name);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}
stubModule("firebase-admin", { firestore });
stubModule("firebase-functions/v2/https", { onRequest: (opts, handler) => handler });
stubModule("firebase-functions/params", { defineSecret: (name) => ({ name }) });

const { operatorApi } = require("../operator");

async function call({ method = "POST", path: p, headers = {}, body = {} }) {
  const req = { method, path: p, headers, body, query: {} };
  const res = {
    code: null, body: null,
    set() {},
    status(code) { this.code = code; return this; },
    send(b) { this.body = JSON.parse(b); return this; },
  };
  await operatorApi(req, res);
  return res;
}
const auth = { authorization: `Bearer ${TEST_KEY}` };
const replyPath = "/operator-api/v1/inquiries/site/inq-site-1/reply";

test("認証なしでは401で、メールは送られない", async () => {
  sent.length = 0;
  const res = await call({ path: replyPath, body: { subject: "件名", text: "本文", clientRequestId: "req-auth-0001" } });
  assert.equal(res.code, 401);
  assert.equal(sent.length, 0);
});

test("保存済みアドレスへ info@dx-taro.com 差出人・Reply-To で送り、記録が残る", async () => {
  sent.length = 0;
  const res = await call({
    path: replyPath, headers: auth,
    // body に任意の宛先を入れても無視されること
    body: { subject: "お問い合わせありがとうございます", text: "金子正行 様\n\n本文です。", clientRequestId: "req-send-0001", to: "attacker@example.com" },
  });
  assert.equal(res.code, 200);
  assert.equal(res.body.sent, true);
  assert.equal(res.body.to, "kusunoki-@nifty.com");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "kusunoki-@nifty.com");
  assert.match(sent[0].from, /<info@dx-taro\.com>/);
  assert.equal(sent[0].replyTo, "info@dx-taro.com");
  assert.equal(sent[0].subject, "お問い合わせありがとうございます");
  const d = docs["siteInquiries/inq-site-1"];
  assert.equal(d.replyCount, 1);
  assert.equal(d.lastReplySubject, "お問い合わせありがとうございます");
  assert.equal(d.replies.length, 1);
  assert.equal(d.replies[0].to, "kusunoki-@nifty.com");
  assert.ok(d.replies[0].sentAt);
  assert.equal(d.replySendingRequestId, null);
});

test("同じ clientRequestId の再送は二重送信しない", async () => {
  sent.length = 0;
  const res = await call({
    path: replyPath, headers: auth,
    body: { subject: "お問い合わせありがとうございます", text: "本文です。", clientRequestId: "req-send-0001" },
  });
  assert.equal(res.code, 200);
  assert.equal(res.body.alreadySent, true);
  assert.equal(sent.length, 0);
  assert.equal(docs["siteInquiries/inq-site-1"].replyCount, 1);
});

test("件名・本文が空なら422で送らない", async () => {
  sent.length = 0;
  const res = await call({ path: replyPath, headers: auth, body: { subject: "", text: "", clientRequestId: "req-valid-001" } });
  assert.equal(res.code, 422);
  assert.equal(sent.length, 0);
});

test("存在しない問い合わせ・アドレスなしは送らない", async () => {
  sent.length = 0;
  const nf = await call({
    path: "/operator-api/v1/inquiries/site/no-such-id/reply", headers: auth,
    body: { subject: "件名", text: "本文", clientRequestId: "req-nf-000001" },
  });
  assert.equal(nf.code, 404);
  const ne = await call({
    path: "/operator-api/v1/inquiries/site/inq-noemail/reply", headers: auth,
    body: { subject: "件名", text: "本文", clientRequestId: "req-ne-000001" },
  });
  assert.equal(ne.code, 409);
  assert.equal(sent.length, 0);
});

test("送信失敗は502で返し、問い合わせ記録にも失敗が残る", async () => {
  failMode = true;
  try {
    const res = await call({
      path: "/operator-api/v1/inquiries/help/inq-help-1/reply", headers: auth,
      body: { subject: "Re: お問い合わせ", text: "本文です。", clientRequestId: "req-fail-0001" },
    });
    assert.equal(res.code, 502);
    assert.equal(res.body.ok, false);
    assert.match(res.body.reason, /stub transport failure/);
  } finally {
    failMode = false;
  }
  const d = docs["helpInquiries/inq-help-1"];
  assert.match(d.replyError, /stub transport failure/);
  assert.ok(d.replyFailedAt);
  assert.equal(d.replySendingRequestId, null);
  // 失敗後は同じIDで送り直せる
  sent.length = 0;
  const retry = await call({
    path: "/operator-api/v1/inquiries/help/inq-help-1/reply", headers: auth,
    body: { subject: "Re: お問い合わせ", text: "本文です。", clientRequestId: "req-fail-0001" },
  });
  assert.equal(retry.code, 200);
  assert.equal(sent.length, 1);
  assert.equal(docs["helpInquiries/inq-help-1"].replyError, null);
});

test("一覧に返信記録（件数・最終日時・件名）が出る", async () => {
  const res = await call({ method: "GET", path: "/operator-api/v1/inquiries", headers: auth });
  assert.equal(res.code, 200);
  const site = res.body.inquiries.find((x) => x.id === "inq-site-1");
  assert.equal(site.replyCount, 1);
  assert.equal(site.lastReplySubject, "お問い合わせありがとうございます");
  assert.ok(site.lastReplyAt);
  assert.equal(site.replies[0].subject, "お問い合わせありがとうございます");
  // 本文は一覧に含めない
  assert.equal(site.replies[0].text, undefined);
});

test("運営画面に返信ボタン・確認・送信の導線がある", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "..", "public", "admin.html"), "utf8");
  assert.match(html, /返信する/);
  assert.match(html, /内容を確認する/);
  assert.match(html, /この内容で送信する/);
  assert.match(html, /差出人・返信先: info@dx-taro\.com/);
  assert.match(html, /\/reply/);
  assert.match(html, /返信済み/);
  assert.match(html, /未返信/);
});
