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

test("場所指定で選ぶと枠と確定・移動ボタンが出る（移動はボタンから、確定でAIへ）", () => {
  // 選択の枠は別レイヤーで描く（文字・SVG・インライン要素でも線で囲まれる）
  assert.ok(index.includes('box.setAttribute("data-dx-sel-box", "1");'));
  assert.ok(index.includes("function layoutSelUi(){"));
  assert.ok(index.includes("function syncSelectionUi(){"));
  // 確定・移動ボタン。移動は移動ボタンを押すまで始まらない
  assert.ok(index.includes('confirmBtn.textContent = "確定";'));
  assert.ok(index.includes('moveBtn.textContent = "移動";'));
  assert.ok(index.includes("moveMode = !moveMode;"));
  assert.ok(index.includes("if(moveMode && pickDrag) makeDraggableEl(picked[picked.length - 1], false);"));
  // 参照側は指すだけなので移動ボタンは出さない（確定だけ）
  assert.ok(index.includes('moveBtn.style.display = pickDrag ? "" : "none";'));
  assert.ok(index.includes('type: "dx-taro-preview-pick-mode", enabled: pickMode, draggable: true'));
  assert.ok(index.includes("enabled: pickMode && popup && !!libraryDetail, draggable: false"));
  // 確定で選んだ所がAIへ伝わる。移動後は大きさ・移動先（before/after）も
  assert.ok(index.includes('type: "dx-taro-preview-confirmed"'));
  assert.ok(index.includes('if(e.data.type === "dx-taro-preview-confirmed" && (fromLarge || fromLibrary)){'));
  assert.ok(index.includes("confirmedSelection = {"));
  assert.ok(index.includes("confirmedSelection,"));
  assert.ok(index.includes("info.before ="));
  assert.ok(index.includes("info.after = info.rectPx;"));
  // 移動だけではAIへ伝えない（確定待ち）。位置の保存はその場で行う
  assert.ok(index.includes("pendingDragResult = { ...e.data.result"));
  assert.ok(index.includes("移動しました。確定を押すとAIに伝わります"));
  // 引っぱった後のクリックで選択が外れない。移動中の素クリックでも外れない
  assert.ok(index.includes("suppressClickUntil = Date.now() + 700;"));
  assert.ok(index.includes("if(moveMode && dragEl && (e.target === dragEl || dragEl.contains(e.target)))"));
  // 読み込み直した後も枠とボタンが付け直される
  assert.ok(index.includes('type: "dx-taro-preview-restore-selection", draggable: true'));
  // 案内文と ai-manual がその形を伝えている
  assert.ok(index.includes("選ぶと確定・移動ボタンが出ます"));
  assert.ok(manual.includes("「確定」「移動」ボタンが出ます"));
  assert.ok(manual.includes("confirmedSelection"));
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
  assert.ok(functionsIndex.includes("confirmedSelection: d.confirmedSelection ?? null,"));
  assert.ok(functionsIndex.includes('"make-draggable": {},'));
  assert.ok(functionsIndex.includes('"stop-draggable": {},'));
  assert.ok(functionsIndex.includes("${action} には selector"));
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
  // 図形変形中もタップで対象を選べるよう、条件は pickMode / shapeMode の両方を見る
  assert.ok(index.includes('if((!pickMode && !shapeMode) || e.pointerType === "mouse") return;'));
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
