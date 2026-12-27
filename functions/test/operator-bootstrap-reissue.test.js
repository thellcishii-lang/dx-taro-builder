// bootstrap 再発行（reissue:true）と、管理画面のテスト通知ボタンのテスト。
// firebase-admin / firebase-functions / nodemailer をスタブに差し替え、
// 実メール・実Firestoreには一切触らない。
process.env.INFOMAIL_USER = "stub@example.com";
process.env.INFOMAIL_PASS = "stub-password";
process.env.OPERATOR_SETUP_TOKEN = "stub-setup-token";

const { test} = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const nodemailer = require("nodemailer");

// ---- nodemailer スタブ ----
const sent = [];
nodemailer.createTransport = () => ({
async sendMail(message) {
sent.push(message);
return { messageId: "stub"};
},
});

// ---- firebase-admin スタブ（運営窓口ON + 既存の運営キー1つ） ----
const EXISTING_KEY = "opk_existingkey1234567890";
const existingDigest = crypto.createHash("sha256").update(EXISTING_KEY).digest("hex");
const docs = {
"settings/operatorApi": { enabled: true},
[`operatorKeys/${existingDigest}`]: { label: "既存キー", revoked: false},
};
function docRef(p) {
return {
async get() {
const d = docs[p];
return { exists:!!d, data: () => d, ref: docRef(p)};
},
async update() {},
async set(data) {
docs[p] = {...(docs[p] || {}),...data};
},
};
}
function firestore() {
return {
doc: docRef,
collection(name) {
const q = {
where() { return q;},
limit() { return q;},
async get() {
const found = Object.keys(docs).filter(
(k) => k.startsWith(name + "/") && docs[k].revoked === false
);
return { empty: found.length === 0, docs: found.map((k) => ({ id: k.slice(name.length + 1), data: () => docs[k]}))};
},
};
return q;
},
};
}
firestore.FieldValue = { serverTimestamp: () => "stub-ts"};

function stubModule(name, exports) {
const resolved = require.resolve(name);
require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports};
}
stubModule("firebase-admin", { firestore});
stubModule("firebase-functions/v2/https", { onRequest: (opts, handler) => handler});
stubModule("firebase-functions/params", { defineSecret: (name) => ({ name})});

const { operatorApi} = require("../operator");

async function call({ method = "POST", path: p, headers = {}, body = {}}) {
const req = { method, path: p, headers, body, query: {}, ip: "127.0.0.1"};
const res = {
code: null,
body: null,
set() {},
status(code) { this.code = code; return this;},
send(b) { this.body = JSON.parse(b); return this;},
};
await operatorApi(req, res);
return res;
}

test("セットアップトークンが違うと再発行できない（401）", async () => {
const res = await call({
path: "/operator-api/v1/bootstrap",
body: { setupToken: "wrong", reissue: true},
});
assert.equal(res.code, 401);
assert.equal(res.body.apiKey, undefined);
});

test("reissue なしでは既存キーがあると発行されない（従来どおり）", async () => {
const res = await call({
path: "/operator-api/v1/bootstrap",
body: { setupToken: "stub-setup-token"},
});
assert.equal(res.code, 200);
assert.equal(res.body.keyIssued, false);
assert.equal(res.body.apiKey, undefined);
});

test("reissue:true で既存キーがあっても新しいキーが発行され、そのキーでテスト通知が送れる", async () => {
sent.length = 0;
const res = await call({
path: "/operator-api/v1/bootstrap",
body: { setupToken: "stub-setup-token", label: "運営管理画面用", reissue: true},
});
assert.equal(res.code, 201);
assert.equal(res.body.keyIssued, true);
assert.match(res.body.apiKey, /^opk_[A-Za-z0-9]+$/);

// 既存キーは無効化されていない
assert.equal(docs[`operatorKeys/${existingDigest}`].revoked, false);

const mailRes = await call({
path: "/operator-api/v1/test-notification",
headers: { authorization: `Bearer ${res.body.apiKey}`},
});
assert.equal(mailRes.code, 200);
assert.equal(mailRes.body.sent, true);
assert.deepEqual(mailRes.body.to, ["info@dx-taro.com", "everyone.s.ishii@gmail.com", "dxtaro90@gmail.com"]);
assert.equal(sent.length, 1);
assert.ok(sent[0].subject.includes(""));
});

test("管理画面にテスト通知ボタンと再発行ボタンがある", () => {
const html = fs.readFileSync(path.join(__dirname, "..", "..", "public", "admin.html"), "utf8");
assert.ok(html.includes('id="testNotifyBtn"'));
assert.ok(html.includes("テスト通知メールを送信"));
assert.ok(html.includes('"/test-notification"'));
assert.ok(html.includes('id="reissueBtn"'));
assert.ok(html.includes("reissue: true"));
});
