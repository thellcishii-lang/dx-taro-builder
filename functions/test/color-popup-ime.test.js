// 2026-12-25 実機報告の2件:
// 1. カラーのやつがヘッダーの下に隠れて移動出来なくなる
//    （直し方: ヘッダーの上まで動いて良い。裏に潜るのを直す）
// 2. プレビュー下の打ち込みで、確定後に次の言葉を入れると前の確定が消える
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

// 純粋関数だけ切り出して実際に動かす
function extractFn(name){
  const start = index.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0;
  for(let i = index.indexOf("{", start); i < index.length; i++){
    if(index[i] === "{") depth++;
    else if(index[i] === "}" && --depth === 0) return index.slice(start, i + 1);
  }
  throw new Error(name);
}
const clampColorPopupPos = eval(`(${extractFn("clampColorPopupPos")})`);
const isImeConfirmEnter = eval(`(${extractFn("isImeConfirmEnter")})`);

test("カラーパレットはヘッダーの上まで動かせて、裏に潜らない", () => {
  // ブラウザの外まではみ出せる（上下左右とも80pxだけ画面内に残す）。
  // 行き過ぎたら「カラー」ボタンのダブルクリックで元の場所に戻る
  assert.equal(clampColorPopupPos(100, 0, 1000, 700, 300, 480).top, 0);
  assert.equal(clampColorPopupPos(100, -500, 1000, 700, 300, 480).top, -400);
  assert.equal(clampColorPopupPos(100, 5000, 1000, 700, 300, 480).top, 620);
  assert.equal(clampColorPopupPos(-5000, 10, 1000, 700, 300, 480).left, -220);
  assert.equal(clampColorPopupPos(5000, 10, 1000, 700, 300, 480).left, 920);
  // 中の位置はそのまま
  assert.deepEqual(clampColorPopupPos(100, 100, 1000, 700, 300, 480), { left: 100, top: 100 });
  // ヘッダー（z-index:50）より上のレイヤーで、body直下にfixed。
  // プレビュー（z-index:40）の中にあると、z-indexを上げてもヘッダーの裏に入る
  assert.ok(index.includes(".color-popup{ position:fixed; top:12px; right:12px; z-index:60;"));
  const sectionEnd = index.indexOf("</section>", index.indexOf('id="largePreview"'));
  assert.ok(index.indexOf('id="colorPopup"') > sectionEnd, "colorPopupはlargePreviewの外");
  // ドラッグ・開いた時・リサイズ・AIのset-preview-tool、全部この収めを通る
  assert.ok(index.includes("placeColorPopup(e.clientX - paletteDrag.dx, e.clientY - paletteDrag.dy);"));
  assert.ok(index.includes('window.addEventListener("resize", clampColorPopupInView);'));
  assert.equal(index.split("clampColorPopupInView();").length - 1, 3);
  // ステージ内に止める旧形は残っていない
  assert.ok(!index.includes("clampColorPopupInStage"));
  // 行き過ぎたら「カラー」ボタン／掴みの帯のダブルクリックで元の場所へ
  assert.ok(index.includes('$("colorModeBtn").addEventListener("dblclick"'));
  assert.ok(index.includes('$("colorDragHandle").addEventListener("dblclick"'));
  assert.ok(index.includes("function resetColorPopupPos()"));
});

test("部分の文字色は中の文字にも付く（全体の色が中の要素に直接付いていても変わる）", () => {
  // 全体のテーマ色は全要素へインラインで付く。名前のように1文字ずつspanに
  // 分かれた文字は、親だけ色を変えても中のspanの色が勝って変わらない。
  const applyTrials = index.slice(index.indexOf("function applyTrials("),
    index.indexOf("// ---- つまんで動かす"));
  assert.ok(applyTrials.includes('el.querySelectorAll("*").forEach(function(child){'));
  assert.ok(applyTrials.includes("child.style.color = t.color;"));
  // 中の要素も元の色を控えて、試し色を戻す時に一緒に戻る
  assert.ok(applyTrials.includes("markTrial(child);"));
});

test("IME変換確定のEnterでは送信しない（確定分が消えない）", () => {
  const enter = { key: "Enter" };
  // Chrome等: 変換中にEnter
  assert.equal(isImeConfirmEnter({ ...enter, isComposing: true }, false, 0, 1000), true);
  assert.equal(isImeConfirmEnter(enter, true, 0, 1000), true);
  assert.equal(isImeConfirmEnter({ ...enter, keyCode: 229 }, false, 0, 1000), true);
  // Safari: compositionendの直後にEnter
  assert.equal(isImeConfirmEnter(enter, false, 1000, 1050), true);
  // 確定して少し経ってからのEnterは送信
  assert.equal(isImeConfirmEnter(enter, false, 1000, 1200), false);
  assert.equal(isImeConfirmEnter(enter, false, 0, 1000), false);
  // Enter以外は対象外
  assert.equal(isImeConfirmEnter({ key: "a", isComposing: true }, true, 1000, 1000), false);
  // プレビュー下の3つの書き込み欄とサイト名欄が同じ入口を通る
  assert.ok(index.includes('onEnterKey(bar.querySelector("[data-preview-msg-input]"), () => sendPreviewMessage(bar));'));
  assert.ok(index.includes('onEnterKey($("createSiteName"), () => $("createSiteOkBtn").click());'));
  assert.ok(index.includes('input.addEventListener("compositionstart"'));
  assert.ok(index.includes('input.addEventListener("compositionend"'));
});
