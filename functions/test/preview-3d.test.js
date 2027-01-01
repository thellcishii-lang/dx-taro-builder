// 3D変形（立体の向き・大きさ・位置を印で変える）のテスト。
// スケッチで伝える→AIが立方体／球を出す→ユーザーが3D変形で直す→
// AIが threeDEdit の角度・比率・位置を読んで実ページへ反映する形。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const functionsIndex = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
const i18n = fs.readFileSync(path.join(__dirname, "../../public/i18n.js"), "utf8");

test("大プレビューに3D変形ボタンがあり、他道具と排他", () => {
  assert.ok(index.includes('id="threeDModeBtn"'));
  assert.ok(index.includes(">3D変形</button>"));
  assert.ok(index.includes('$("threeDModeBtn").onclick = () => setThreeDMode(!threeDMode);'));
  // スケッチ・場所指定・自由範囲・図形変形を押すと3Dは止まり、逆も止まる
  assert.ok(index.includes("if(threeDMode) setThreeDMode(false);"));
  assert.ok(index.includes("function setThreeDMode(on){"));
  assert.ok(index.includes('recordPreviewEvent("tool-selected", "3d", null)'));
});

test("印の引っぱり: 横=rotateY、縦=rotateX、斜めは両方、45度付近で吸い付く", () => {
  assert.ok(index.includes("shapeState.rotateYDeg = snap3d(st0.rotateYDeg"));
  assert.ok(index.includes("shapeState.rotateXDeg = snap3d(st0.rotateXDeg"));
  assert.ok(index.includes("Math.round(v / 45) * 45"));
  // 角は縦横比維持、辺は幅だけ／高さだけ
  assert.ok(index.includes("3Dの角の印: 縦横比を維持して大きさだけ変える"));
  assert.ok(index.includes("3Dの辺の印: 幅だけ／高さだけ（X/Y比率の歪み）"));
  // perspective と preserve-3d で平らな要素でも立体らしく、面の立体も保つ
  assert.ok(index.includes('"perspective(" + Math.round(state.perspectivePx || 900) + "px) "'));
  assert.ok(index.includes('shapeEl.style.transformStyle = "preserve-3d";'));
  // 元の transform の scale 等は壊さず残す
  assert.ok(index.includes("function shapeStripTransform(t){"));
});

test("対象を押すと橙の枠と印が出る（回転角度の読み取りが壊れていない）", () => {
  // 橋渡しスクリプトはテンプレート文字列へ埋め込まれるため、文字列から
  // 正規表現を作るとバックスラッシュが1段消えて壊れた式になり、
  // 対象を押した所で止まって枠も印も出なかった。正規表現リテラルで書く。
  assert.ok(!index.includes('new RegExp("rotate"'));
  assert.ok(index.includes("/rotateX\\\\(\\\\s*(-?[\\\\d.]+)deg/"));
  assert.ok(index.includes("/rotateY\\\\(\\\\s*(-?[\\\\d.]+)deg/"));
  // 埋め込み後の形でも式として成立し、角度が読める
  const parse = (t, axis) => {
    const m = t.match(axis === "X"
      ? /rotateX\(\s*(-?[\d.]+)deg/
      : /rotateY\(\s*(-?[\d.]+)deg/);
    return m ? (parseFloat(m[1]) || 0) : 0;
  };
  assert.equal(parse("rotateX(-18deg) rotateY(-32deg)", "X"), -18);
  assert.equal(parse("rotateX(-18deg) rotateY(-32deg)", "Y"), -32);
  assert.equal(parse("", "X"), 0);
});

test("AIが読む threeDEdit と 3d-finished イベント", () => {
  assert.ok(index.includes('e.data.type === "dx-taro-preview-3d"'));
  assert.ok(index.includes('recordPreviewEvent("3d-finished", "3d"'));
  assert.ok(index.includes("threeDEdit,"));
  assert.ok(index.includes("tools: { pickMode, rangeMode, sketchMode, shapeMode, threeDMode, toolTarget }"));
  // 角度・位置・そのまま使える css が入る
  for (const key of ["rotateXDeg", "rotateYDeg", "rotateZDeg", "perspectivePx", "position: shapePosition()"]) {
    assert.ok(index.includes(key), key);
  }
  assert.ok(index.includes("transform: shapeTransformCss(shapeState)"));
});

test("相手画面へ150ms間引きで共有し、青い印で見える", () => {
  assert.ok(index.includes('"previewState", "3d-" + previewSessionId'));
  assert.ok(index.includes("if(Date.now() - threeDWriteTimer >= 150) writeThreeDNow();"));
  assert.ok(index.includes('type: "dx-taro-preview-3d-apply", threeD: remote'));
  assert.ok(index.includes('d.type === "dx-taro-preview-3d-apply"'));
  // 選んだだけの枠は出さず、引っぱっている間と直後60秒だけ見せる
  assert.ok(index.includes('remote.phase === "start"'));
});

test("AIコマンド: make-3d-editable / stop-3d-editable / set-preview-tool 3d", () => {
  assert.ok(functionsIndex.includes('"make-3d-editable": {}'));
  assert.ok(functionsIndex.includes('"stop-3d-editable": {}'));
  assert.ok(functionsIndex.includes('tool: ["pick", "range", "sketch", "shape", "3d", "color", "none"]'));
  assert.ok(functionsIndex.includes('action === "make-3d-editable"'));
  assert.ok(index.includes('case "make-3d-editable":'));
  assert.ok(index.includes('case "stop-3d-editable":'));
  assert.ok(index.includes('else if(d.tool === "3d"){ setThreeDMode(true); }'));
  // preview-state API が threeDEdit を返す
  assert.ok(functionsIndex.includes("threeDEdit: (() => {"));
  assert.ok(functionsIndex.includes('docSnap.id.startsWith("3d-")'));
});

test("ai-manualに上級の使い方と、できない事が書いてある", () => {
  assert.ok(manual.includes("3D変形（上級）"));
  assert.ok(manual.includes("CSS 3D の面で作った立方体"));
  assert.ok(manual.includes("グラデーションで陰影を付けた球"));
  assert.ok(manual.includes("スクロールで回る形にもできます"));
  assert.ok(manual.includes("接点ずらしのような面の形の変更はできません"));
  assert.ok(manual.includes("縦・横・奥行きの比率"));
  assert.ok(manual.includes("make-3d-editable"));
  assert.ok(manual.includes("3d-finished"));
  assert.ok(!manual.includes("立体物の回転はこの機能には入っていません"));
});

test("i18nに3D変形がある", () => {
  assert.ok(i18n.includes('["3D変形", "3D transform"'));
});
