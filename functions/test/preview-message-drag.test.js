// プレビュー下の書き込み欄（囲った場所と一緒にAIへ送る）と、
// つまんで動かす（make-draggable）のテスト。2026-12-24 ユーザー指示「これ２つ入れてみよう」。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const functionsIndex = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("プレビュー下に書き込み欄があり、囲った場所と一緒に送れる", () => {
  // どのプレビューでも出る: 小さいプレビュー・お店画面プレビュー・大きいプレビュー
  for(const src of ["small", "shop", "large"]){
    assert.ok(index.includes(`data-preview-msg-bar="${src}"`), src);
  }
  assert.ok(index.includes("data-preview-msg-input"));
  assert.ok(index.includes("data-preview-msg-send"));
  assert.ok(index.includes("function sendPreviewMessage(bar){"));
  // 囲った場所（elements / range）とページ・端末を添える
  assert.ok(index.includes("elements: elementSelection,"));
  assert.ok(index.includes("range: rangeSelection,"));
  // チャット画面へ直接は書けないので、送った後に声かけを案内する
  assert.ok(index.includes("AIに送りました。チャットで「送った」と声をかけてください"));
  // preview-state に messages / lastMessage として共有される
  assert.ok(index.includes("messages: previewMessages,"));
  assert.ok(index.includes("lastMessage: previewMessages.length ? previewMessages[previewMessages.length - 1] : null,"));
});

test("make-draggable で要素をつまんで動かせ、大きさも変えられる", () => {
  assert.ok(index.includes('if(d.type === "dx-taro-preview-make-draggable") makeDraggable(d.selector || "", d.path || "");'));
  assert.ok(index.includes("function makeDraggable(selector, path){"));
  assert.ok(index.includes('down(e, "move")'));
  assert.ok(index.includes('down(e, "resize")'));
  assert.ok(index.includes('type: "dx-taro-preview-dragged"'));
  assert.ok(index.includes('case "make-draggable":'));
  assert.ok(index.includes('case "stop-draggable":'));
});

test("場所指定で選んだ所はそのまま自由に動かせる（AIへの依頼不要）", () => {
  // 選択のたびに最後に選んだ要素へ移動を付け、選択が無くなったら外す
  assert.ok(index.includes("function syncDragToPicked(){"));
  assert.ok(index.includes("if(picked.length) makeDraggableEl(picked[picked.length - 1], false);"));
  assert.ok(index.includes("else stopDraggable();"));
  // 編集中プレビューだけ移動可。参照側は指すだけ
  assert.ok(index.includes('type: "dx-taro-preview-pick-mode", enabled: pickMode, draggable: true'));
  assert.ok(index.includes("enabled: pickMode && popup && !!libraryDetail, draggable: false"));
  // 選んだ直後は画面を寄せない（AI指定の時だけ寄せる）
  assert.ok(index.includes("if(scrollToEl) el.scrollIntoView"));
  // 引っぱった後のクリックで選択が外れない。動かしていないクリックは通す
  assert.ok(index.includes("suppressClickUntil = Date.now() + 700;"));
  assert.ok(index.includes("if(Date.now() < suppressClickUntil || (dragHandle && e.target === dragHandle))"));
  // 読み込み直した後も選択中の所は動かせる形に戻る
  assert.ok(index.includes('type: "dx-taro-preview-restore-selection", draggable: true'));
  // 案内文と ai-manual がその形を伝えている
  assert.ok(index.includes("選んだ所は引っぱって動かせます"));
  assert.ok(manual.includes("場所指定で選んだ要素は、そのままつまんで自由に動かせます"));
});

test("動かした結果はページHTMLへ保存され、preview-state でも読める", () => {
  assert.ok(index.includes("async function saveDragResultToPage(result){"));
  assert.ok(index.includes('style[data-dx-drag-style]'));
  assert.ok(index.includes('el.setAttribute("data-dx-drag"'));
  assert.ok(index.includes("dragResult,"));
});

test("functions は messages / lastMessage / dragResult を返し、make-draggable を受ける", () => {
  assert.ok(functionsIndex.includes("messages: Array.isArray(d.messages) ? d.messages : [],"));
  assert.ok(functionsIndex.includes("lastMessage: d.lastMessage ?? null,"));
  assert.ok(functionsIndex.includes("dragResult: d.dragResult ?? null,"));
  assert.ok(functionsIndex.includes('"make-draggable": {},'));
  assert.ok(functionsIndex.includes('"stop-draggable": {},'));
  assert.ok(functionsIndex.includes("make-draggable には selector"));
});

test("ai-manual が書き込み欄とつまんで動かす手順を説明している", () => {
  assert.ok(manual.includes("プレビュー下の書き込み欄"));
  assert.ok(manual.includes("lastMessage"));
  assert.ok(manual.includes('"action": "make-draggable"'));
  assert.ok(manual.includes('"action": "stop-draggable"'));
  assert.ok(manual.includes("チャット画面へ直接書き込まれるものではなく"));
});

test("スマホのタップでも場所指定できる（iPhoneでclickが飛ばない要素対策）", () => {
  // タップ自体（pointerdown→ほぼ動かずpointerup）でも選べる
  assert.ok(index.includes("function pickAt(el, multi){"));
  assert.ok(index.includes('document.addEventListener("pointerdown", function(e){'));
  assert.ok(index.includes('if(!pickMode || e.pointerType === "mouse") return;'));
  assert.ok(index.includes('document.addEventListener("pointerup", function(e){'));
  assert.ok(index.includes("pickAt(e.target, false);"));
  // スクロールした指では選ばない（移動量とpointercancel）
  assert.ok(index.includes("Math.abs(e.clientX - st.x) > 12"));
  assert.ok(index.includes('document.addEventListener("pointercancel"'));
  // 後から届くclickで二重に選んだり解除されたりしない
  assert.ok(index.includes("suppressClickUntil = Date.now() + 700;"));
  // iPhoneのclickが飛ばない要素対策に、場所指定中はcursor:pointerにする
  assert.ok(index.includes('document.documentElement.style.cursor = pickMode ? "pointer" : "";'));
});
