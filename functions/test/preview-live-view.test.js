// プレビュー共有が「AIと同じ画面を見ている」形であることのテスト。
// 2026-12-27: 部品カタログを閉じているのに参照に残っていて、スクロール位置も
// 今見えている範囲もAIには分からなかった。今の状態（view / windows）を常時出し、
// 閉じた参照は状態から消える形にする。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const functionsIndex = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("iframe側が今見えている範囲（スクロール・見出し・文字）を親へ知らせる", () => {
  assert.ok(index.includes("function viewInfo(){"));
  assert.ok(index.includes('type: "dx-taro-preview-view"'));
  assert.ok(index.includes("scrollPercent:"));
  assert.ok(index.includes("visibleHeadings:"));
  assert.ok(index.includes("visibleTexts:"));
  // スクロール・リサイズ・読み込み直後にも知らせる
  assert.ok(index.includes("sendView();"));
  assert.ok(index.includes('window.addEventListener("resize", sendView);'));
});

test("親は今の画面と窓の開閉を preview-state に常時書く", () => {
  assert.ok(index.includes('if(e.data.type === "dx-taro-preview-view"){'));
  assert.ok(index.includes("previewView = { ...view, capturedAt:"));
  assert.ok(index.includes("libraryView = { ...view, capturedAt:"));
  assert.ok(index.includes("windows: {"));
  assert.ok(index.includes("open: libraryOpen,"));
  assert.ok(index.includes('showing: libraryOpen ? (libraryDetail ? "detail" : "list") : null,'));
  assert.ok(index.includes('open: $("colorPopup").classList.contains("show"),'));
  assert.ok(index.includes("frameWidth: frame ? frame.clientWidth : null,"));
  assert.ok(index.includes("consoleWidth: window.innerWidth,"));
  assert.ok(index.includes("tabVisible: document.visibilityState === \"visible\","));
  // 窓の開閉は監視してすぐ書き、15秒ごとに鮮度を更新する
  assert.ok(index.includes("new MutationObserver(() => schedulePreviewStateWrite())"));
  assert.ok(index.includes("}, 15000);"));
});

test("閉じた参照は状態から消える（部品カタログを閉じたら参照に残らない）", () => {
  assert.ok(index.includes("reference: libraryOpen && libraryDetail && reference ? {"));
  assert.ok(index.includes("selectedPart: libraryOpen ? selectedPart : null,"));
  const close = index.slice(index.indexOf("function closeLibraryPopup(){"));
  assert.ok(close.slice(0, 1200).includes("reference = null;"));
  assert.ok(close.slice(0, 1200).includes("partsView = null;"));
  // 一覧に戻る（openLibrary）でも前の参照は消える
  const open = index.slice(index.indexOf("async function openLibrary(kind){"));
  assert.ok(open.slice(0, 600).includes("reference = null;"));
});

test("部品カタログの棚・項目が届いたら windows に入る", () => {
  assert.ok(index.includes('if(e.data.type === "dx-taro-parts-view" && fromLibrary){'));
  assert.ok(index.includes("shelf: partsView,"));
  // 公開カタログとtesto側カタログの両方の送信を受ける
  assert.ok(index.includes('e.origin !== "https://dx-taro.com" && e.origin !== "https://dx-taro.web.app"'));
  assert.ok(index.includes("shelfLabel: e.data.shelfLabel"));
  assert.ok(index.includes("itemName: e.data.itemName"));
});

test("functions は view / windows / 鮮度を落とさず返す", () => {
  assert.ok(functionsIndex.includes("view: d.view ?? null,"));
  assert.ok(functionsIndex.includes("windows: d.windows ?? null,"));
  assert.ok(functionsIndex.includes("capturedAt: d.capturedAt ?? null,"));
  assert.ok(functionsIndex.includes("ageSec:"));
  assert.ok(functionsIndex.includes("siteName: d.siteName ?? null,"));
});

test("ai-manual が今の画面の読み方と、閉じたら消える事を説明している", () => {
  assert.ok(manual.includes("visibleHeadings"));
  assert.ok(manual.includes("scrollPercent"));
  assert.ok(manual.includes("windows.library.open"));
  assert.ok(manual.includes("ポップアップを閉じると <code>reference</code> は null"));
  assert.ok(!manual.includes("ポップアップを閉じても <code>reference</code> は残ります"));
});

// ガード内の viewInfo を実際に動かす（中盤を見ている状態）。
function loadViewInfo(nodes, scrollY) {
  const start = index.indexOf("    function elPath(el){");
  const end = index.indexOf("    function highlight(el, on){");
  assert.ok(start > 0 && end > start);
  const code = index.slice(start, end);
  const sandbox = {
    innerWidth: 1000,
    innerHeight: 800,
    window: { scrollX: 0, scrollY, parent: { postMessage() {} } },
    document: {
      documentElement: { scrollWidth: 1000, scrollHeight: 8000 },
      body: { scrollWidth: 1000, scrollHeight: 8000 },
      querySelectorAll: () => nodes,
    },
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    setTimeout,
    clearTimeout,
  };
  sandbox.window.scrollX = 0;
  vm.createContext(sandbox);
  vm.runInContext(code + "\nthis.viewInfo = viewInfo;", sandbox);
  return sandbox.viewInfo;
}

function fakeEl(tag, text, rect) {
  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id: "",
    className: "",
    innerText: text,
    textContent: text,
    childElementCount: 0,
    parentElement: null,
    children: [],
    style: {},
    getBoundingClientRect: () => ({
      left: rect.left, top: rect.top, width: rect.width, height: rect.height,
      right: rect.left + rect.width, bottom: rect.top + rect.height,
    }),
  };
}

test("viewInfo は中盤のスクロール％と今見えている見出しを返す", () => {
  const heading = fakeEl("h2", "お店のサイトが、広告になる！",
    { left: 80, top: 120, width: 840, height: 60 });
  const body = fakeEl("p", "今日の入荷も、特売も、その日の朝にサイトへ掲載！",
    { left: 80, top: 200, width: 840, height: 40 });
  const hero = fakeEl("h1", "一日は、市場から始まる。",
    { left: 80, top: -2300, width: 840, height: 80 });
  const viewInfo = loadViewInfo([hero, heading, body], 2400);
  const view = viewInfo();
  assert.equal(view.scrollY, 2400);
  // 2400 / (8000-800) = 33.3%
  assert.equal(view.scrollPercent, 33.3);
  assert.equal(view.pageHeight, 8000);
  assert.equal(view.viewportWidth, 1000);
  assert.equal(view.visibleHeadings.map((e) => e.text).join("|"),
    "お店のサイトが、広告になる！");
  assert.ok(view.visibleTexts.some((e) => e.text.includes("今日の入荷")));
  assert.ok(!view.visibleTexts.some((e) => e.text.includes("一日は")));
});

test("保存前に undefined を null に寄せる（Firestoreが書き込み全体を弾かない）", () => {
  assert.ok(index.includes("function stripUndefined(v){"));
  assert.ok(index.includes("stripUndefined(state)"));
});

test("マウス・タッチ位置をリアルタイム共有する", () => {
  assert.ok(index.includes('type: "dx-taro-preview-pointer"'));
  assert.ok(index.includes('"previewState", "cursor"'));
  assert.ok(index.includes("sharedCursorLarge"));
  assert.ok(index.includes("touchmove"));
  assert.ok(functionsIndex.includes("cursor,"));
});

test("スケッチ（まる・線）を書いて共有し、AIも範囲を読める", () => {
  assert.ok(index.includes('id="sketchModeBtn"'));
  assert.ok(index.includes('id="sketchClearBtn"'));
  assert.ok(index.includes('id="sketchLayerLarge"'));
  assert.ok(index.includes("function setSketchMode(on){"));
  assert.ok(index.includes("function clearSketch(){"));
  // スケッチ中は通常操作とぶつからない（レイヤーが受け止め、場所指定・範囲指定とは排他）
  assert.ok(index.includes(".sketch-layer.active{ pointer-events:auto; cursor:crosshair; touch-action:none; }"));
  // canvasは置換要素で inset:0 だけでは広がらない（300x150のまま左上しか書けず、
  // 描き直しのたびに属性サイズで膨らんで真っ白な面になる）。幅・高さの明示が必須
  assert.ok(index.includes(".sketch-layer{ position:absolute; inset:0; width:100%; height:100%; z-index:7; pointer-events:none; }"));
  assert.ok(index.includes("if(on && sketchMode) setSketchMode(false);"));
  // 座標は表示範囲％とページ全体％の両方、送る回数と点は絞る
  assert.ok(index.includes("pageXPercent") || index.includes("sketchPointFromEvent"));
  assert.ok(index.includes('"sketch-" + previewSessionId'));
  assert.ok(index.includes("Date.now() - sketchWriteTimer >= 150"));
  assert.ok(index.includes("Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 0.25"));
  // 消す操作と10分で消える形
  assert.ok(index.includes('"sketchClear"'));
  assert.ok(index.includes("SKETCH_TTL_MS = 10 * 60 * 1000"));
  // Firestoreは配列の中の配列を保存できない。点を [x,y,pageX,pageY] の配列のまま
  // 送ると書き込み全体が黙って弾かれ、書いてもAIに分からない（実際に起きた）。
  // 保存時は {x,y,pageX,pageY} に直し、受け取る側とAI側はその形を読む。
  assert.ok(index.includes("function sketchStrokeForSave(st){"));
  assert.ok(index.includes("points: st.points.map(pt => ({ x: pt[0], y: pt[1], pageX: pt[2], pageY: pt[3] }))"));
  assert.ok(index.includes(".map(sketchStrokeForSave)"));
  assert.ok(index.includes("function sketchStrokeFromSave(st){"));
  assert.ok(functionsIndex.includes('ptVal(pt, 2, "pageX")'));
  // AI側: preview-state が sketch の範囲を返す
  assert.ok(functionsIndex.includes("boundsPagePercent"));
  assert.ok(functionsIndex.includes("boundsViewPercent"));
  assert.ok(functionsIndex.includes("sketch,"));
  assert.ok(manual.includes("<code>sketch</code>"));
});

test("スケッチの線は手の震えを吸収して滑らかに描く（形は置き換えない）", () => {
  assert.ok(index.includes("function sketchSmoothPoints(pts, eps){"));
  assert.ok(index.includes("sketchSmoothPoints(rawPx"));
  // 関数を取り出して実際に動かす
  const src = index.slice(index.indexOf("function sketchSmoothPoints"),
    index.indexOf("function renderSketch(){"));
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(src + "\nthis.smooth = sketchSmoothPoints;", ctx);
  // 震えながら描いたまる（半径100、震え±3px）
  const raw = [];
  for (let i = 0; i <= 120; i++) {
    const a = i / 120 * Math.PI * 2;
    const r = 100 + Math.sin(i * 7.3) * 3;
    raw.push([200 + Math.cos(a) * r, 200 + Math.sin(a) * r]);
  }
  const sm = ctx.smooth(raw, 1.92);
  assert.ok(sm.length > 20);
  // 滑らかさ: 隣り合う線分の向きの変化が小さい（ギザギザが消えている）
  const maxTurn = pts => {
    let m = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const a1 = Math.atan2(pts[i][1] - pts[i - 1][1], pts[i][0] - pts[i - 1][0]);
      const a2 = Math.atan2(pts[i + 1][1] - pts[i][1], pts[i + 1][0] - pts[i][0]);
      let d = Math.abs(a2 - a1); if (d > Math.PI) d = Math.PI * 2 - d;
      m = Math.max(m, d);
    }
    return m;
  };
  assert.ok(maxTurn(sm) < maxTurn(raw) / 2, "震えの折れが半分以下になる");
  // 範囲は描いたまるのまま（楕円に置き換えたり縮めたりしない）
  const xs = sm.map(p => p[0]), ys = sm.map(p => p[1]);
  assert.ok(Math.abs(Math.min(...xs) - 100) < 6 && Math.abs(Math.max(...xs) - 300) < 6);
  assert.ok(Math.abs(Math.min(...ys) - 100) < 6 && Math.abs(Math.max(...ys) - 300) < 6);
  // いびつな形は いびつなまま（勝手に整形しない）: 右だけ膨らんだ形
  const odd = [];
  for (let i = 0; i <= 120; i++) {
    const a = i / 120 * Math.PI * 2;
    const r = 80 + (Math.cos(a) > 0 ? 50 * Math.cos(a) : 0);
    odd.push([200 + Math.cos(a) * r, 200 + Math.sin(a) * 80]);
  }
  const smOdd = ctx.smooth(odd, 1.92);
  const ox = smOdd.map(p => p[0]);
  assert.ok(Math.max(...ox) - 200 > 110, "右の膨らみが残る");
  assert.ok(200 - Math.min(...ox) < 90, "左は膨らまない");
});

test("図形変形の印を引っぱって形を変え、AIも最終形を読める", () => {
  assert.ok(index.includes('id="shapeModeBtn"'));
  assert.ok(index.includes("function setShapeMode(on){"));
  // 印の種類: 角・辺・丸み・回転
  for (const name of ['"nw"', '"ne"', '"sw"', '"se"', '"radius"', '"rotate"']) {
    assert.ok(index.includes(name), name);
  }
  assert.ok(index.includes("data-dx-shape-handle"));
  assert.ok(index.includes("function shapeHandleDown(e, name){"));
  // スケッチ・場所指定・自由範囲指定とは排他
  assert.ok(index.includes("if(on && shapeMode) setShapeMode(false);"));
  assert.ok(index.includes("if(shapeMode) setShapeMode(false);"));
  // 座標はページ全体に対する％、送る回数は絞る
  assert.ok(index.includes("widthPagePercent"));
  assert.ok(index.includes("heightPagePercent"));
  assert.ok(index.includes('"shape-" + previewSessionId'));
  assert.ok(index.includes("Date.now() - shapeWriteTimer >= 150"));
  // AIが印を出せる／止められる
  assert.ok(index.includes("dx-taro-preview-make-shape-editable"));
  assert.ok(functionsIndex.includes('"make-shape-editable": {}'));
  assert.ok(functionsIndex.includes('"stop-shape-editable": {}'));
  // 相手が図形を選んだだけ（phase:"start"）の青い点線枠はこちらの画面に出さない。
  // 位置判定の基準線ではなく選択枠で、全画面画像だと上と左の線だけ見え隠れする。
  assert.ok(index.includes('remote.phase === "start"'));
  assert.ok(index.includes("shapeRemoteTimer"));
  // AI側: preview-state が shapeEdit（丸み・回転角つき）を返す
  assert.ok(functionsIndex.includes("shapeEdit:"));
  assert.ok(manual.includes("<code>shapeEdit</code>"));
  assert.ok(manual.includes("make-shape-editable"));
});

test("スケッチの線そのものを図形変形で変形できる", () => {
  // 図形変形モードではスケッチ層が押しを受け止め、線に当たれば印が出る
  assert.ok(index.includes(".sketch-layer.shape-pick{ pointer-events:auto;"));
  assert.ok(index.includes('classList.toggle("shape-pick", on || threeDMode)'));
  assert.ok(index.includes("function sketchHitTest(canvas, px, py, interiorAllowed = true){"));
  assert.ok(index.includes("function selectSketchShape(st){"));
  assert.ok(index.includes("function drawSketchShapeHandles(ctx, w, h){"));
  assert.ok(index.includes("function applySketchShapeTransform(canvas){"));
  // 角・辺・回転の印
  for (const name of ['["nw"', '["ne"', '["sw"', '["se"', '["n"', '["s"', '["w"', '["e"', '["rotate"']) {
    assert.ok(index.includes(name), name);
  }
  // 線に当たらなければページ要素の図形変形へ渡す
  assert.ok(index.includes("dx-taro-preview-shape-pick-at"));
  assert.ok(index.includes("document.elementFromPoint("));
  // 変形後の点列を自分のスケッチドキュメントへ書くので相手画面にも見える
  assert.ok(index.includes("st.updatedAt = Date.now();"));
  assert.ok(index.includes("writeSketchThrottled();\n    writeShapeThrottled();"));
  // AI側: shapeEdit に targetType:"sketch" と変形後の範囲・点列が入る
  assert.ok(index.includes('targetType: "sketch"'));
  assert.ok(index.includes("boundsPagePercent: bounds.boundsPagePercent"));
  assert.ok(index.includes("points: st.points.map(pt => ({ x: pt[0], y: pt[1], pageX: pt[2], pageY: pt[3] }))"));
  // 引っぱり終わりに shape-finished イベントが届く
  assert.ok(index.includes('recordPreviewEvent("shape-finished", "shape", {\n      targetType: "sketch",'));
  // 別セッションの線を掴んだ時は同じ線IDの最新版だけが残る（AI側・相手画面側）
  assert.ok(functionsIndex.includes("latestStrokeById"));
  assert.ok(index.includes("const byId = new Map();"));
  // 消す操作と10分で消える形はそのまま
  assert.ok(index.includes("sketchShape = null; sketchShapeDrag = null;\n  sketchOwnStrokes = [];"));
  assert.ok(manual.includes('targetType:"sketch"'));
});

test("辺の印を横にずらすと接点がずれ、要素の中を掴むと移動する", () => {
  // 接点のずれから角ごとの丸みを作る計算を実際に動かす
  const start = index.indexOf("    function shapeRound1(v){");
  const end = index.indexOf("    function shapeParseCorners(el, w, h){");
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(
    index.slice(start, end) + "\nthis.css = shapeBorderRadiusCss; this.corners = shapeCornerRadii;",
    ctx,
  );
  // 均等な楕円（丸み50、ずれなし）
  assert.equal(ctx.css({ radiusPercent: 50, tangentOffsets: {} }),
    "50% 50% 50% 50% / 50% 50% 50% 50%");
  // 上辺の接点を右へ20ずらすと、左上の横半径70・右上30になる
  const shifted = ctx.corners({ radiusPercent: 50, tangentOffsets: { top: 20 } });
  assert.equal(shifted.topLeft.horizontalPercent, 70);
  assert.equal(shifted.topRight.horizontalPercent, 30);
  assert.equal(shifted.bottomLeft.horizontalPercent, 50);
  // 左辺の接点を下へ10ずらすと、左上の縦半径60・左下40になる
  const leftShifted = ctx.corners({ radiusPercent: 50, tangentOffsets: { left: 10 } });
  assert.equal(leftShifted.topLeft.verticalPercent, 60);
  assert.equal(leftShifted.bottomLeft.verticalPercent, 40);
  // 均等な丸みを下げても接点のずれは残る（共存）
  const coex = ctx.corners({ radiusPercent: 20, tangentOffsets: { top: 10 } });
  assert.equal(coex.topLeft.horizontalPercent, 30);
  assert.equal(coex.topRight.horizontalPercent, 10);
  // 辺の印は接点のずれの分だけ辺に沿って動く。中心近くでは吸い付く
  assert.ok(index.includes('["n", o.top / 100 * w, -h / 2, "move"'));
  assert.ok(index.includes("snapOffset(lx / shapeState.widthPx * 100)"));
  assert.ok(index.includes("snapOffset(ly / shapeState.heightPx * 100)"));
  // AI側: shapeEdit に接点のずれ・角ごとの丸み・移動量・新しい位置が入る
  for (const key of ["tangentOffsets:", "cornerRadii:", "move: {", "position: shapePosition()",
    "moveXPx:", "centerXPagePercent"]) {
    assert.ok(index.includes(key), key);
  }
  assert.ok(manual.includes("tangentOffsets"));
  assert.ok(manual.includes("cornerRadii"));
  // 要素の中を掴んで移動する。スケッチ層越しの座標転送と、直接の押しの両方
  assert.ok(index.includes("function shapeMoveStart(clientX, clientY){"));
  assert.ok(index.includes("dx-taro-preview-shape-drag-start"));
  assert.ok(index.includes("dx-taro-preview-shape-drag-move"));
  assert.ok(index.includes("dx-taro-preview-shape-drag-end"));
  // スケッチ層越しでも印（辺の接点ずらし含む）を引っぱれる
  assert.ok(index.includes("shapeHandleStart(del.dataset.shapeHandle, dxPx, dyPx)"));
  assert.ok(index.includes("if(shapeHandleDrag) shapeHandleMoveTo(mxPx, myPx);"));
  // 相手画面へは shapeEdit 全体（接点のずれ・移動付き）が送られる
  assert.ok(index.includes('shape: shapeEdit,'));
  // スケッチ線も中を掴んで移動でき、移動量が delta に入る
  assert.ok(index.includes('name: "move",\n            startPx: px, startPy: py,'));
  assert.ok(index.includes("moveXPagePercent:"));
});
