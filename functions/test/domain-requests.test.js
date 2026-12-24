// 独自ドメイン申し込み（今なら1つついてくる）のテスト。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { normalizeDomain, validateDomainRequest } = require("../lib/domain-requests");

const read = (p) => fs.readFileSync(path.join(__dirname, p), "utf8");
const consoleHtml = read("../../public/index.html");
const manual = read("../../public/ai-manual.html");
const adminHtml = read("../../public/admin.html");
const indexJs = read("../index.js");
const operatorJs = read("../operator.js");
const rules = read("../../firestore.rules");
const connectLink = read("../lib/connect-link.js");

test("ドメイン正規化: .comつきだけ受け付け、小文字化する", () => {
  assert.equal(normalizeDomain("Maruhachi.COM"), "maruhachi.com");
  assert.equal(normalizeDomain("https://example.jp/path"), "example.jp");
  assert.equal(normalizeDomain("maruhachi"), null);
  assert.equal(normalizeDomain("-bad.com"), null);
  assert.equal(normalizeDomain("bad_domain.com"), null);
});

test("申し込み検証: siteId・希望名・ドメイン必須", () => {
  assert.equal(validateDomainRequest({ desired: "x", domain: "x.com" }).ok, false);
  assert.equal(validateDomainRequest({ siteId: "s", domain: "x.com" }).ok, false);
  assert.equal(validateDomainRequest({ siteId: "s", desired: "x", domain: "x" }).ok, false);
  const v = validateDomainRequest({ siteId: "s", desired: "まる八", domain: "Maruhachi.com" });
  assert.deepEqual(v, { ok: true, siteId: "s", desired: "まる八", domain: "maruhachi.com" });
});

test("コンソール: 申し込み欄・確認・申し込みボタンがある", () => {
  assert.ok(consoleHtml.includes('id="domainCard"'));
  assert.ok(consoleHtml.includes("今なら1つついてくる！"));
  assert.ok(consoleHtml.includes('id="domainDesired"'));
  assert.ok(consoleHtml.includes('id="domainCandidate"'));
  assert.ok(consoleHtml.includes("このドメインで申し込みますか？"));
  assert.ok(consoleHtml.includes('id="domainSubmitBtn">申し込み</button>'));
  assert.ok(consoleHtml.includes("/api/v1/domain-requests-console"));
});

test("AI連携URLを開いた先にドメイン手順が入っている", () => {
  assert.ok(connectLink.includes("独自ドメインは今なら1つついてきます"));
  assert.ok(connectLink.includes("空いているドメイン（.comなど）を探して候補を出し"));
  assert.ok(connectLink.includes("明示的に「申し込んで」と言ったときだけ"));
});

test("API・運営・ルール: 受付/通知/一覧/本人読み取りのみ", () => {
  assert.ok(indexJs.includes('r[0] === "domain-requests"'));
  assert.ok(indexJs.includes("notifyDomainRequest"));
  assert.ok(indexJs.includes("domain_already_requested"));
  assert.ok(operatorJs.includes('r[0] === "domain-requests"'));
  assert.ok(adminHtml.includes('id="domainList"'));
  assert.ok(rules.includes("match /domainRequests/{requestId}"));
});

test("マニュアル: AIが探して確認し、明示指示でのみ申し込む", () => {
  assert.ok(manual.includes("今なら1つついてくる"));
  assert.ok(manual.includes("空いているドメインを探してください"));
  assert.ok(manual.includes("このドメインで申し込みますか？"));
  assert.ok(manual.includes("POST /domain-requests"));
  assert.ok(manual.includes("勝手に申し込まないでください"));
});
