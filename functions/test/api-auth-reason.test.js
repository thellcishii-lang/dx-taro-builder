// API認証401の理由が応答に載ることのテスト。
// 2026-12-20: 新規発行キーでも401になり、理由を console.warn に出したが
// functions:log では本文が空行になって読めなかった。理由は401応答の
// reason/message で返し、ログを見なくてもAI側で原因が分かるようにする。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const functionsIndex = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const aiManual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("認証失敗の理由が5種類とも返る", () => {
  for (const reason of ["bad_format", "key_not_found", "key_revoked", "user_not_found", "api_disabled"]) {
    assert.ok(functionsIndex.includes(`fail("${reason}"`), reason);
  }
});

test("401応答に reason と message が載る", () => {
  assert.ok(functionsIndex.includes(
    'return send(401, { error: "unauthorized", reason: auth.reason, message: auth.message });'));
});

test("理由にもログにもキー値・ハッシュ・uidを出さない", () => {
  const authBlock = functionsIndex.slice(
    functionsIndex.indexOf("async function authenticate(req)"),
    functionsIndex.indexOf("// 課金ゲート"));
  assert.ok(!authBlock.includes("m[1]}"), "キー値を文字列に埋め込まない");
  assert.ok(!/console\.warn\([^)]*uid/.test(authBlock), "uidをログに出さない");
});

test("Authorizationが無い／形が合わない場合はx-api-keyでも認証できる", () => {
  const authBlock = functionsIndex.slice(
    functionsIndex.indexOf("async function authenticate(req)"),
    functionsIndex.indexOf("// 課金ゲート"));
  assert.ok(authBlock.includes('req.headers["x-api-key"]'));
  assert.ok(authBlock.includes("const m = bearer || headerKey || aiKey || b64Key;"));
  assert.ok(aiManual.includes("x-api-key: dxk_..."));
});

test("キー値そのものが送れない環境ではx-dx-key-b64でも認証できる", () => {
  const authBlock = functionsIndex.slice(
    functionsIndex.indexOf("async function authenticate(req)"),
    functionsIndex.indexOf("// 課金ゲート"));
  assert.ok(authBlock.includes('req.headers["x-dx-key-b64"]'));
  assert.ok(authBlock.includes('Buffer.from(req.headers["x-dx-key-b64"].trim(), "base64")'));
  assert.ok(aiManual.includes("x-dx-key-b64"));
});

test("町おこし側と同じX-AI-Key単一ヘッダーでも認証できる（Dola対策）", () => {
  const authBlock = functionsIndex.slice(
    functionsIndex.indexOf("async function authenticate(req)"),
    functionsIndex.indexOf("// 課金ゲート"));
  assert.ok(authBlock.includes('req.headers["x-ai-key"]'));
  assert.ok(aiManual.includes("X-AI-Key: dxk_..."));
  assert.ok(functionsIndex.includes('r[0] === "setup-status"'));
  const connectGuide = fs.readFileSync(path.join(__dirname, "../../public/ai-connect.html"), "utf8");
  assert.ok(connectGuide.includes("X-AI-Key"));
  assert.ok(connectGuide.includes("https://dx-taro.web.app/api/v1/setup-status"));
  const consoleHtml = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
  // 画面はAI連携URLだけ。認証ヘッダーの形はURLを開いた先に書かれている
  const connectLink = fs.readFileSync(path.join(__dirname, "../lib/connect-link.js"), "utf8");
  assert.ok(connectLink.includes('"認証ヘッダー: X-AI-Key: " + apiKey'));
  assert.ok(connectLink.includes("https://dx-taro.web.app/ai-connect.html"));
  assert.ok(!consoleHtml.includes("https://api.dx-taro.com"));
});
