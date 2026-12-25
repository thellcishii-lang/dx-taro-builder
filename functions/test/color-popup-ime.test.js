// 2026-12-25 実機報告の2件:
// 1. カラーのやつがヘッダーの下に隠れて移動出来なくなる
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

test("カラーパレットの掴みはステージの外へ出ない（ヘッダーの裏に隠れない）", () => {
  // 上へ大きく動かしても上端はステージ上端で止まる
  assert.equal(clampColorPopupPos(100, -500, 1000, 700, 300, 48).top, 0);
  // 下へ動かしても掴みの帯がステージ内に残る
  assert.equal(clampColorPopupPos(100, 5000, 1000, 700, 300, 48).top, 652);
  // 横は掴みが80px残る範囲まで
  assert.equal(clampColorPopupPos(-5000, 10, 1000, 700, 300, 48).left, -220);
  assert.equal(clampColorPopupPos(5000, 10, 1000, 700, 300, 48).left, 920);
  // 中の位置はそのまま
  assert.deepEqual(clampColorPopupPos(100, 100, 1000, 700, 300, 48), { left: 100, top: 100 });
  // ドラッグ・開いた時・リサイズ・AIのset-preview-tool、全部この収めを通る
  assert.ok(index.includes("placeColorPopup(e.clientX - paletteDrag.dx - sr.left"));
  assert.ok(index.includes('window.addEventListener("resize", clampColorPopupInStage);'));
  assert.equal(index.split("clampColorPopupInStage();").length - 1, 2);
  // 制限なしの旧コメント・直接代入は残っていない
  assert.ok(!index.includes("位置の制限はしない"));
  // 書庫ポップアップ（z-index:35）より上で、参照に色を試す時も掴める
  assert.ok(index.includes(".color-popup{ position:absolute; top:12px; right:12px; z-index:46;"));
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
