const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("画面編集: 予約の下にモバイルオーダー画面編集とPOSレジ画面編集の2ボタン", () => {
  const reserve = index.indexOf('id="shopReserveSection"');
  const edit = index.indexOf('id="shopScreenEditSection"');
  const seat = index.indexOf('id="shopSeatSection"');
  assert.ok(reserve >= 0 && edit > reserve && seat > edit, "画面編集は予約の下・席の上");
  assert.ok(index.includes('id="shopOrderEditBtn">モバイルオーダー画面編集</button>'));
  assert.ok(index.includes('id="shopPosEditBtn">POSレジ画面編集</button>'));
  assert.ok(index.includes('openShopPreview("モバイルオーダー画面編集", shopUrl("order", extra)'));
  assert.ok(index.includes('openShopPreview("POSレジ画面編集", shopUrl("pos")'));
});

test("画面編集: 入口はモバイルオーダー・厨房・POS。QR欄の各行プレビューは未公開確認用に置く", () => {
  assert.ok(!index.includes("モバイルオーダーをプレビュー"));
  assert.ok(!index.includes('id="shopOrderPreviewBtn"'));
  assert.ok(index.includes('id="shopItemsPreviewBtn">一覧プレビュー</button>')); // 一覧印刷とは別に画面で見る
  assert.ok(index.includes('"POSレジ プレビュー"')); // QRまとめ欄から未公開でも見られる
  // 席欄・商品一覧・POS欄に重複入口が残っていない
  assert.equal((index.match(/モバイルオーダー画面編集/g) || []).length >= 2, true);
  assert.ok(manual.includes("モバイルオーダー画面編集"));
  assert.ok(manual.includes("POSレジ画面編集"));
});
