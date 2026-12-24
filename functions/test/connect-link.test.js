// AI連携URL（期限付きリンク）のテスト。
// 2026-12-24: AI連携URLを発行するとURLが出て、そのURLをAIに渡すと開いた先に
// 接続一式が全部入っている形。キーそのものはURLに入れず、最初に開いてから
// 30分の猶予内は再表示できる（Dola等の事前取得で消費されないため）。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const lib = require("../lib/connect-link");

const functionsIndex = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const consoleHtml = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const firebaseJson = fs.readFileSync(path.join(__dirname, "../../firebase.json"), "utf8");
const rules = fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8");

test("リンクトークンは32バイトhexだけ受ける", () => {
  assert.equal(lib.isConnectLinkToken("a".repeat(64)), true);
  assert.equal(lib.isConnectLinkToken("a".repeat(63)), false);
  assert.equal(lib.isConnectLinkToken("dxk_" + "a".repeat(48)), false);
  assert.equal(lib.isConnectLinkToken(null), false);
});

test("開ける判定: 未使用・期限内、開いてから30分の猶予内は ok", () => {
  const now = 1_000_000;
  const base = { apiKey: "dxk_test", usedAt: null, expiresAt: now + lib.CONNECT_LINK_TTL_MS };
  assert.equal(lib.connectLinkState(base, now), "ok");
  // 事前取得で一度開かれても、猶予内なら本番の読み取りが通る
  assert.equal(lib.connectLinkState({ ...base, usedAt: now }, now), "ok");
  assert.equal(lib.connectLinkState({ ...base, usedAt: now }, now + lib.CONNECT_LINK_GRACE_MS), "ok");
  assert.equal(lib.connectLinkState({ ...base, usedAt: now }, now + lib.CONNECT_LINK_GRACE_MS + 1), "used");
  assert.equal(lib.connectLinkState(base, now + lib.CONNECT_LINK_TTL_MS + 1), "expired");
  assert.equal(lib.connectLinkState(null, now), "not_found");
  assert.equal(lib.connectLinkState({ usedAt: now }, now), "not_found");
  // Firestore Timestamp 形でも判定できる
  assert.equal(lib.connectLinkState({ ...base, expiresAt: { toMillis: () => now - 1 } }, now), "expired");
  assert.equal(lib.connectLinkState({ ...base, usedAt: { toMillis: () => now } }, now + 60_000), "ok");
});

test("開いた先の本文に接続一式が全部入っている", () => {
  const token = "a".repeat(64);
  const body = lib.connectLinkBody("dxk_abc123", token);
  assert.ok(body.includes("https://dx-taro.web.app/ai-connect.html"));
  // AI連携URL自体がAPIベースURL（ヘッダーを付けられないAI向け）
  assert.ok(body.includes("APIベースURL: https://dx-taro.web.app/connect/" + token));
  assert.ok(body.includes("認証ヘッダーは不要です"));
  assert.ok(body.includes("GET https://dx-taro.web.app/connect/" + token + "/setup-status"));
  assert.ok(body.includes("X-AI-Key: dxk_abc123"));
  assert.ok(body.includes("https://dx-taro.web.app/ai-manual.html"));
  assert.ok(body.includes("30分以内なら何度でも開けます"));
  assert.ok(body.includes("ベースURLでの接続はキーが無効化されるまで使えます"));
});

test("開けなかったときは再発行の案内が出る", () => {
  for (const state of ["used", "expired", "not_found"]) {
    assert.ok(lib.connectLinkGoneBody(state).includes("新しく発行"), state);
  }
});

test("Functions: /connect をプレーンテキストで返し、猶予を過ぎたら平文キーを消す", () => {
  assert.ok(functionsIndex.includes('seg0[0] === "connect"'));
  assert.ok(functionsIndex.includes('res.set("Content-Type", "text/plain; charset=utf-8")'));
  assert.ok(functionsIndex.includes('res.set("Cache-Control", "no-store")'));
  assert.ok(functionsIndex.includes("connectLinks/${sha256(connectToken)}"));
  assert.ok(functionsIndex.includes("apiKey: admin.firestore.FieldValue.delete()"));
  assert.ok(functionsIndex.includes("db.runTransaction"));
  assert.ok(firebaseJson.includes('"/connect/**"'));
});

test("コンソール: 発行するとAI連携URLだけが出る（接続一式の表示・コピーは無い）", () => {
  assert.ok(consoleHtml.includes('"https://dx-taro.web.app/connect/" + linkToken'));
  assert.ok(consoleHtml.includes('doc(db, "connectLinks", linkDigest)'));
  assert.ok(consoleHtml.includes("AI連携URLをコピー"));
  assert.ok(!consoleHtml.includes("接続一式"));
  assert.ok(!consoleHtml.includes("copyConnectBtn"));
  assert.ok(!consoleHtml.includes('id="newKey"'));
  // 欄は小さい1行表示（大きいtextareaを残さない）
  assert.ok(consoleHtml.includes('<input id="newConnectUrl" readonly'));
  assert.ok(!consoleHtml.includes('<textarea id="newConnectUrl"'));
  // キーそのものをURLに入れない
  assert.ok(!consoleHtml.includes('"/connect/" + token'));
});

test("ルール: connectLinks は本人が作るだけ、読むのはFunctionsのみ", () => {
  assert.ok(rules.includes("match /connectLinks/{linkId}"));
  assert.ok(rules.includes("allow read, update, delete: if false;"));
});

test("ai-connect / ai-manual にAI連携URLの案内がある", () => {
  const guide = fs.readFileSync(path.join(__dirname, "../../public/ai-connect.html"), "utf8");
  const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
  assert.ok(guide.includes("https://dx-taro.web.app/connect/"));
  assert.ok(manual.includes("https://dx-taro.web.app/connect/"));
  assert.ok(guide.includes("渡されるのはそのURLだけです"));
  assert.ok(manual.includes("渡されるのはそのURLだけで"));
  assert.ok(guide.includes("認証ヘッダーは不要です"));
  assert.ok(manual.includes("認証ヘッダーは不要です"));
  assert.ok(guide.includes("{AI連携URL}/setup-status"));
  assert.ok(manual.includes("{AI連携URL}/setup-status"));
  assert.ok(!guide.includes("一度だけ開ける"));
  assert.ok(!manual.includes("一度だけ開ける"));
  assert.ok(!consoleHtml.includes("一度だけ開ける"));
});

test("AI連携URLの続きパスは通常のAPIパスへ読み替わる", () => {
  const token = "a".repeat(64);
  // {連携URL}/setup-status → /api/v1/setup-status（ここが404になっていた）
  assert.deepEqual(
    lib.rewriteConnectApiSegments(["connect", token, "setup-status"]),
    { connectToken: token, seg: ["api", "v1", "setup-status"] },
  );
  assert.deepEqual(
    lib.rewriteConnectApiSegments(["connect", token, "sites"]),
    { connectToken: token, seg: ["api", "v1", "sites"] },
  );
  // 深いパスも全部通る
  assert.deepEqual(
    lib.rewriteConnectApiSegments(["connect", token, "sites", "site1", "pages", "page1"]),
    { connectToken: token, seg: ["api", "v1", "sites", "site1", "pages", "page1"] },
  );
  assert.deepEqual(
    lib.rewriteConnectApiSegments(["api", "v1", "connect", token, "setup-status"]),
    { connectToken: token, seg: ["api", "v1", "setup-status"] },
  );
  // 連携URLそのもの（本文表示）と通常のAPIパスは読み替えない
  assert.equal(lib.rewriteConnectApiSegments(["connect", token]), null);
  assert.equal(lib.rewriteConnectApiSegments(["api", "v1", "setup-status"]), null);
  assert.equal(lib.rewriteConnectApiSegments(["api", "v1", "connect", token]), null);
});

test("AI連携URLの続きにパスを付ける形でも認証できる（ヘッダー不要）", () => {
  assert.ok(functionsIndex.includes("rewriteConnectApiSegments(seg0)"));
  assert.ok(functionsIndex.includes("req.connectToken = connectApi.connectToken"));
  assert.ok(functionsIndex.includes("seg0 = connectApi.seg"));
  // Express の req.path は読み取り専用。代入で読み替えたつもりになると404になる
  assert.ok(!functionsIndex.includes("req.path ="));
  assert.ok(functionsIndex.includes("link.keyDigest"));
  assert.ok(consoleHtml.includes("keyDigest: digest"));
});

test("開いた先の本文の冒頭に setup-status の内容がそのまま入っている", () => {
  const token = "a".repeat(64);
  const status = {
    ok: true, connected: true, siteCount: 2,
    sites: [
      { siteId: "site1", name: "麺や来訪軒", kind: "production", published: true },
      { siteId: "site2", name: "試作カフェ", kind: "trial", published: false },
    ],
    remaining: ["「試作カフェ」は未公開です。GET /sites/site2/readiness で公開前の不足を確認してください"],
    next: "GET /sites でサイト一覧を読み、各サイトの GET /sites/{siteId}/memo で進捗メモを確認してから迎えてください。",
  };
  const body = lib.connectLinkBody("dxk_abc123", token, status);
  // 冒頭で接続できていると分かる
  assert.ok(body.startsWith("接続できています。"));
  assert.ok(body.includes("サイト一覧（2件）:"));
  assert.ok(body.includes("「麺や来訪軒」 公開済み siteId: site1"));
  assert.ok(body.includes("「試作カフェ」（試作） 未公開 siteId: site2"));
  assert.ok(body.includes("残っていること:"));
  assert.ok(body.includes("次の一手: GET /sites でサイト一覧を読み"));
  // 続きパスとX-AI-Key形式は従来通り残る
  assert.ok(body.includes("GET https://dx-taro.web.app/connect/" + token + "/setup-status"));
  assert.ok(body.includes("X-AI-Key: dxk_abc123"));
  // サイトが無い場合も冒頭で分かる
  const empty = lib.connectLinkBody("dxk_abc123", token, { connected: true, sites: [], remaining: ["まだサイトがありません"], next: "業種と店名を聞いてください" });
  assert.ok(empty.startsWith("接続できています。"));
  assert.ok(empty.includes("まだサイトがありません"));
  // status が無い場合は従来の本文だけ（接続できているとは言わない）
  const plain = lib.connectLinkBody("dxk_abc123", token, null);
  assert.ok(!plain.includes("接続できています"));
  assert.ok(plain.includes("APIベースURL: https://dx-taro.web.app/connect/" + token));
});

test("Functions: 連携URL本文と setup-status 応答は同じ内容を使う", () => {
  assert.ok(functionsIndex.includes("async function buildSetupStatus(uid)"));
  assert.ok(functionsIndex.includes("status = await buildSetupStatus(uid)"));
  assert.ok(functionsIndex.includes("connectLinkBody(result.apiKey, connectToken, status)"));
  assert.ok(functionsIndex.includes("return send(200, await buildSetupStatus(uid))"));
  const guide = fs.readFileSync(path.join(__dirname, "../../public/ai-connect.html"), "utf8");
  const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
  assert.ok(guide.includes("冒頭に「接続できています」とサイト一覧・現状"));
  assert.ok(manual.includes("冒頭に「接続できています」とサイト一覧・現状"));
});
