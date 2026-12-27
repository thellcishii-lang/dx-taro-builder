// POST /operator-api/v1/test-notification のテスト。
// firebase-admin / firebase-functions / nodemailer をスタブに差し替え、
// 実メール・実Firestoreには一切触らない。
process.env.INFOMAIL_USER = "stub@example.com";
process.env.INFOMAIL_PASS = "stub-password";

const { test} = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const nodemailer = require("nodemailer");

// ---- nodemailer スタブ（lib/mail.js が読み込む前に差し替える） ----
const sent = [];
let failMode = false;
nodemailer.createTransport = () => ({
async sendMail(message) {
if (failMode) throw new Error("stub transport failure");
sent.push(message);
return { messageId: "stub"};
},
});

// ---- firebase-admin スタブ（運営窓口ON + 有効な運営キー1つ） ----
const TEST_KEY = "opk_testkey1234567890";
const digest = crypto.createHash("sha256").update(TEST_KEY).digest("hex");
const docs = {
"settings/operatorApi": { enabled: true},
[`operatorKeys/${digest}`]: { label: "テストキー", revoked: false},
};
function docRef(path) {
return {
async get() {
const d = docs[path];
return { exists:!!d, data: () => d, ref: docRef(path)};
},
async update() {},
async set() {},
};
}
function firestore() {
return { doc: docRef};
}
firestore.FieldValue = { serverTimestamp: () => "stub-ts"};

// ---- firebase-functions スタブ（onRequest のオプションを捕捉する） ----
let capturedOpts = null;

function stubModule(name, exports) {
const resolved = require.resolve(name);
require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports};
}
stubModule("firebase-admin", { firestore});
stubModule("firebase-functions/v2/https", {
onRequest: (opts, handler) => {
capturedOpts = opts;
return handler;
},
});
stubModule("firebase-functions/params", { defineSecret: (name) => ({ name})});

const { operatorApi} = require("../operator");

async function call({ method = "POST", path = "/operator-api/v1/test-notification", headers = {}} = {}) {
const req = { method, path, headers, body: {}, query: {}};
const res = {
code: null,
body: null,
set() {},
status(code) {
this.code = code;
return this;
},
send(body) {
this.body = JSON.parse(body);
return this;
},
};
await operatorApi(req, res);
return res;
}

test("operatorApi 関数に INFOMAIL シークレットが付いている（本番で送れる）", () => {
const names = capturedOpts.secrets.map((s) => s.name);
assert.ok(names.includes("OPERATOR_SETUP_TOKEN"));
assert.ok(names.includes("INFOMAIL_USER"));
assert.ok(names.includes("INFOMAIL_PASS"));
});

test("認証なしでは 401 で、メールは送られない", async () => {
sent.length = 0;
const res = await call();
assert.equal(res.code, 401);
assert.equal(sent.length, 0);
});

test("無効な運営キーでは 401 で、メールは送られない", async () => {
sent.length = 0;
const res = await call({ headers: { authorization: "Bearer opk_wrongkey000000"}});
assert.equal(res.code, 401);
assert.equal(sent.length, 0);
});

test("有効な運営キーで両宛先にメールが送られる", async () => {
sent.length = 0;
const res = await call({ headers: { authorization: `Bearer ${TEST_KEY}`}});
assert.equal(res.code, 200);
assert.equal(res.body.ok, true);
assert.equal(res.body.sent, true);
assert.deepEqual(res.body.to, ["info@dx-taro.com", "everyone.s.ishii@gmail.com", "dxtaro90@gmail.com"]);

assert.equal(sent.length, 1);
const msg = sent[0];
assert.deepEqual(msg.to, ["info@dx-taro.com", "everyone.s.ishii@gmail.com", "dxtaro90@gmail.com"]);
assert.ok(msg.subject.includes("【テスト】"), "subject should include 【テスト】");
assert.match(msg.subject, /じぶんでサイト作成/);
assert.ok(msg.text.includes("テスト送信"), "text should say it is a test");
assert.ok(msg.text.includes("じぶんでサイト作成"), "text should include product name");
assert.match(msg.text, /\d{4}\/\d{1,2}\/\d{1,2}.+（日本時間）/, "text should include JST timestamp");
assert.ok(msg.html.includes("テスト送信"), "html should say it is a test");
});

test("GET では送られない（404）", async () => {
sent.length = 0;
const res = await call({ method: "GET", headers: { authorization: `Bearer ${TEST_KEY}`}});
assert.equal(res.code, 404);
assert.equal(sent.length, 0);
});

test("送信失敗は握りつぶさず 502 でエラーを返す", async () => {
failMode = true;
try {
const res = await call({ headers: { authorization: `Bearer ${TEST_KEY}`}});
assert.equal(res.code, 502);
assert.equal(res.body.ok, false);
assert.equal(res.body.error, "mail_send_failed");
assert.match(res.body.reason, /stub transport failure/);
} finally {
failMode = false;
}
});
