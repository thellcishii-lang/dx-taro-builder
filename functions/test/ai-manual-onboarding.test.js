const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("AI説明書: 接続直後の迎え方と誘導の流れがある", () => {
  assert.match(manual, /<h2>接続直後の迎え方と誘導<\/h2>/);
  // 迎えの一言
  assert.match(manual, /じぶんでサイト作成ですね。今は連携出来ました！何からやり始めますか？早速作ってみますか？/);
  // 分からないと言われたら試作で感覚で覚える誘導
  assert.match(manual, /まずは試作で何か作ってみますか？使って感覚で覚えてしまうのが1番早いです/);
  // 機能は全部把握せず、作りながら業種に合う使い方を教える
  assert.match(manual, /全部把握してから使うより、作って必要なものを入れて行くうちに/);
  assert.match(manual, /その業種にあった使い方でサポート/);
  assert.match(manual, /途中で気になったことなども聞いてくださいね/);
  assert.match(manual, /機能一覧を最初に全部説明しない/);
  // いつもの感じと違うと言われたら
  assert.match(manual, /ここの説明書を読み込んでるので、ここのAIの基準になってる/);
  assert.match(manual, /いつものわたしなので安心してください/);
  // 試作から始める提案（本番をいきなり触らない）
  assert.match(manual, /本番サイトをいきなり触らず、試作から始める/);
  assert.match(manual, /業種と雰囲気/);
  assert.match(manual, /Base一覧/);
  assert.match(manual, /部品カタログ/);
  assert.match(manual, /プレビューで見せて/);
  // 何からやるか聞かれたら業種と店名→試作デモ→PCの前か→大きいプレビュー
  assert.match(manual, /何からやったら良いかわからないけど何からやる？/);
  assert.match(manual, /まずは業種とお店の名前を言ってくれたら、デモを試作で作りますが作ってみますか？/);
  assert.match(manual, /では、今PCの前ですか？/);
  assert.match(manual, /最初だけ断りを入れて/);
  assert.match(manual, /画面を見ていてくださいね。試作を作って、大きいプレビューを出します/);
  assert.match(manual, /preview-command/);
  assert.match(manual, /open-large-preview/);
  assert.match(manual, /最初の操作は連携だけ/);
  assert.match(manual, /編集ボタンなどを押すよう案内しない/);
  assert.match(manual, /今デモ作りました。如何ですか？イメージと違いますか？/);
  // 次回からは断りなしで「大きいプレビューにしてみて」で出す
  assert.match(manual, /大きいプレビューにしてみて/);
  assert.match(manual, /断りを繰り返さず/);
  // 誘導は必ずではない。はっきりした用件があればそちらを先に、促すのは戸惑いがあったとき
  assert.match(manual, /必ず通す手順ではありません/);
  assert.match(manual, /やりたいことをはっきり言っているときは、デモ作りを押し付けず、その用件を先に/);
  assert.match(manual, /「使い方わからない」「何からやるかわからない」と言われたり、戸惑っている様子/);
  // 既存サイト・メモがあるときは続きから迎える
  assert.match(manual, /こないだはここまでしましたね/);
});

test("AI説明書: 迎え方は接続方法の直後・窓口一覧より前にある", () => {
  const connect = manual.indexOf("<h2>接続方法</h2>");
  const onboarding = manual.indexOf("<h2>接続直後の迎え方と誘導</h2>");
  const endpoints = manual.indexOf("<h2>窓口（エンドポイント）</h2>");
  assert.ok(connect >= 0 && onboarding > connect && endpoints > onboarding);
});

test("大きいプレビュー表示指示: API・コンソール・ルールが繋がっている", () => {
  const fs2 = require("node:fs");
  const path2 = require("node:path");
  const api = fs2.readFileSync(path2.join(__dirname, "../index.js"), "utf8");
  const consoleHtml = fs2.readFileSync(path2.join(__dirname, "../../public/index.html"), "utf8");
  const rules = fs2.readFileSync(path2.join(__dirname, "../../firestore.rules"), "utf8");
  assert.match(api, /preview-command/);
  assert.match(api, /previewCommand\/current/);
  assert.match(consoleHtml, /startPreviewCommandListener/);
  assert.match(consoleHtml, /open-large-preview/);
  assert.match(rules, /previewCommand/);
});
