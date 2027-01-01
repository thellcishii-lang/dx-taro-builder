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

test("立方体の面を押すと入れ物が対象になり、全面画像へ抜けない", () => {
  // preserve-3d の入れ物（面が複数あるもの）を対象にする判定
  assert.ok(index.includes("function shapeIs3dContainer(el){"));
  assert.ok(index.includes('getComputedStyle(el).transformStyle !== "preserve-3d"'));
  assert.ok(index.includes("function shape3dContainerOf(el){"));
  assert.ok(index.includes("function shapeResolvePick(el, clientX, clientY){"));
  // 面が pointer-events:none で押しが下の全面画像へ抜けても、座標が
  // 立体の見えている範囲に入っていれば手前の立体を優先する
  assert.ok(index.includes("面が pointer-events:none の立体では、面を押しても押しが下の全面画像へ"));
  assert.ok(index.includes("if(area >= elArea) continue;"));
  // 押しの入口全部（座標指定・ドラッグ開始・タップ・クリック・移動）で同じ判定
  assert.ok(index.includes("var pel = shapeResolvePick(document.elementFromPoint(pxPx, pyPx), pxPx, pyPx);"));
  assert.ok(index.includes("var del = shapeResolvePick(document.elementFromPoint(dxPx, dyPx), dxPx, dyPx);"));
  assert.ok(index.includes("var tapEl = shapeResolvePick(e.target, e.clientX, e.clientY);"));
  assert.ok(index.includes("var clickEl = shapeResolvePick(e.target, e.clientX, e.clientY);"));
  assert.ok(index.includes("if(shapeResolvePick(e.target, e.clientX, e.clientY) !== shapeEl) return;"));
  // AIが外箱や面を指定しても入れ物を対象にする
  assert.ok(index.includes("if(is3d) el = shape3dContainerOf(el) || el;"));
  // CSS側に書かれた初期角度も matrix3d から読み、向きが跳ねない
  assert.ok(index.includes('ct.indexOf("matrix3d(") !== 0'));
  assert.ok(index.includes("Math.atan2(v[6], v[5])"));
  assert.ok(index.includes("Math.atan2(v[8], v[0])"));
});

test("3D変形の枠は立体の辺に沿い、印も投影後の頂点に付く", () => {
  // 平らな四角ではなく、立方体なら12本の辺を投影して描く
  assert.ok(index.includes("function layoutShapeEdges(c, color){"));
  assert.ok(index.includes("var SHAPE_CUBE_EDGES = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],"));
  assert.ok(index.includes('shapeEdges.setAttribute("data-dx-shape-edges", "1")'));
  // 3Dでは平らな枠を隠し、図形変形では平らな枠のまま
  assert.ok(index.includes('shapeBox.style.display = "none";'));
  assert.ok(index.includes("if(shapeEdges) shapeEdges.style.display = \"none\";"));
  // 投影は rotateZ→rotateY→rotateX と perspective、親の perspective も含める
  assert.ok(index.includes("function shapeProject(x, y, z, c){"));
  assert.ok(index.includes("親の perspective は親の中心を原点に効く"));
  // 奥行きは面の translateZ 等から読む
  assert.ok(index.includes("function shapeDepth(){"));
  assert.ok(index.includes("var depth = faces >= 2 ? maxT * 2 : 0;"));
  // 印は見えている7頂点と見えている辺の真ん中（投影後の位置）
  assert.ok(index.includes("見えている7頂点すべてに印を付け"));
  assert.ok(index.includes("var pp = shapeProject(def[1], def[2], def[5] || 0, c);"));
  // 引っぱりは開始位置からの差分を投影軸へ戻す（跳ねない）
  assert.ok(index.includes("shapeHandleDrag.axisX"));
  assert.ok(index.includes("shapeHandleDrag.diag"));
  // 相手画面は同じ辺の形で青（color は remote で切り替わる）
  assert.ok(index.includes('var color = shapeRemote ? "#2563eb" : "#ff7a1a";'));
  assert.ok(index.includes("layoutShapeEdges(c, color);"));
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
  assert.ok(manual.includes("歪ませられるのは頂点の位置までです"));
  assert.ok(manual.includes("make-3d-editable"));
  assert.ok(manual.includes("3d-finished"));
  assert.ok(!manual.includes("立体物の回転はこの機能には入っていません"));
});

test("頂点を引っぱるとその頂点だけ動き、3面が台形になって面が離れない", () => {
  // 立体全体の拡大縮小ではなく、頂点だけが動く形。他の頂点は動かない
  assert.ok(index.includes("角（頂点）の印を引っぱるとその頂点だけが動く形"));
  assert.ok(index.includes("立体全体が大きくなったり小さくなったりはせず"));
  assert.ok(index.includes("function shapeVertexOffsets(state){"));
  assert.ok(index.includes("function shapeVertexPoint(i, state){"));
  // 見えている7頂点すべてに印。回転すると印も一緒に移動し、
  // その向きで見えている頂点が引っぱれる
  assert.ok(index.includes("見えている7頂点すべてに印を付け"));
  assert.ok(index.includes("function shapeVisibleCube(){"));
  assert.ok(index.includes("回転すると頂点の印も立体と一緒に移動し"));
  assert.ok(index.includes('"頂点: この頂点だけ動く（共有する3面が台形に）"'));
  // 辺の真ん中の印は両端の頂点が一緒に動く（上の辺を下げると左右も下がる形）
  assert.ok(index.includes('"辺: 両端の頂点が一緒に動く（面が台形に）"'));
  assert.ok(index.includes("shapeHandleDrag.vertexIndices = vertexDef[6];"));
  // 面は三角形2枚に分けて変形させるので、台形でも面同士がくっついたまま。
  // 橙の辺は変形後の頂点で描くので面の辺に重なる
  assert.ok(index.includes("function shapeUpdateFaceClones(){"));
  assert.ok(index.includes("面を複製して三角形2枚に分け"));
  assert.ok(index.includes("data-dx-face-clone"));
  assert.ok(index.includes("頂点変形後の位置で辺を描くので、橙の辺は台形になった面の辺に重なる"));
  // AIが読む形: 各頂点の元の位置・移動量・変形後の位置と、見えているか
  for (const key of ["vertices: vertices,", "vertexOffsets:",
    "base: r3(b), offset: r3(o)", "visible: !!visibleVerts[i]"]) {
    assert.ok(index.includes(key), key);
  }
  // 相手画面へも頂点の移動量が渡り、青い辺で同じ形になる
  assert.ok(index.includes("given.vertexOffsets"));
  assert.ok(index.includes("(given.vertices || []).map(function(v){ return v && v.offset; })"));
  // 平らな要素では今までどおり scale3d で大きさ・幅／高さを変える
  assert.ok(index.includes("function shapeUseScale(state){"));
  assert.ok(index.includes('" scale3d(" + shapeScaleRound(sc.x)'));
  assert.ok(index.includes("shapeEl.style.width = Math.round(shapeState.baseWidthPx || shapeState.widthPx)"));
  assert.ok(index.includes("function shapeParseScale(el){"));
  // manual に頂点変形の読み方が書いてある
  assert.ok(manual.includes("見えている7頂点すべてに印が付き、頂点の印を引っぱるとその頂点だけが動いて"));
  assert.ok(manual.includes("回転すると頂点の印も立体と一緒に移動し、その向きでこちらから見えている頂点が引っぱれます"));
  assert.ok(manual.includes("面1枚を三角形2枚に分け"));
  assert.ok(manual.includes("面を四角のまま幅・高さ・translateZ だけ変えると面が離れます"));
});

test("i18nに3D変形がある", () => {
  assert.ok(i18n.includes('["3D変形", "3D transform"'));
});
