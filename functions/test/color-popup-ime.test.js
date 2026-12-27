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
  // 下の部分を出すためにヘッダーの上（画面上端）まで上げられる。
  // 止まるのは画面上端だけ（掴みの帯が画面内に残る）
  assert.equal(clampColorPopupPos(100, 0, 1000, 700, 300, 480).top, 0);
  assert.equal(clampColorPopupPos(100, -500, 1000, 700, 300, 480).top, 0);
  // 下へ動かしてもパレット全体（高さ480想定）が画面内に収まる
  assert.equal(clampColorPopupPos(100, 5000, 1000, 700, 300, 480).top, 220);
  // 横もブラウザの外へ出ない（全体が画面内）
  assert.equal(clampColorPopupPos(-5000, 10, 1000, 700, 300, 480).left, 0);
  assert.equal(clampColorPopupPos(5000, 10, 1000, 700, 300, 480).left, 700);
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
