const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
function section(id, nextId) {
  const start = html.indexOf(`id="${id}"`);
  const end = html.indexOf(`id="${nextId}"`, start);
  assert.ok(start >= 0 && end > start, id);
  return html.slice(start, end);
}

test("お客さん画面編集: 左に見本・見本タイル・色見本・画像選びで、プルダウンとURL入力が無い", () => {
  const s = section("shopCustomerDesignSection", "shopPosterSection");
  for (const needle of ["customerPreview", "phone-frame", "customerMainTypeTiles",
    "data-customer-preview-mode", "data-choice-for=\"customerIconShape\"",
    "data-swatches-for=\"customerBg\"", "data-swatches-for=\"customerAccent\"",
    "data-image-picker=\"customerHomeIcon\"", "data-image-picker=\"customerSplashImage\"",
    "data-image-picker=\"pushDesignImage\"", "AIに頼んでデザインさせる",
    "お客さん画面をうちの店らしくデザインして"]) {
    assert.ok(s.includes(needle), needle);
  }
  assert.ok(!s.includes("<select"), "プルダウンが残っていない");
  assert.ok(!s.includes("画像URL"), "URL入力が残っていない");
  assert.ok(!s.includes("https://…"), "URL入力欄が残っていない");
  // 保存形式の置き場所（既存ID）は維持する
  for (const id of ["customerHomeIcon", "customerSplashImage", "customerSplashText",
    "customerSplashBg", "customerMainType", "customerIconShape", "customerBg",
    "customerTextColor", "customerAccent", "pushDesignTitle", "pushDesignMessage",
    "pushDesignButton", "pushDesignImage", "customerDesignSaveBtn"]) {
    assert.ok(s.includes(`id="${id}"`), id);
  }
});

test("ポスター編集: 左にプレビュー・形タイル・色見本・画像選びで、プルダウンとURL入力が無い", () => {
  const s = section("shopPosterSection", "stampBody");
  for (const needle of ["posterPreview", "posterLayoutTiles", "data-poster-layout=\"classic\"",
    "data-choice-for=\"posterTarget\"", "data-choice-for=\"posterSize\"",
    "data-choice-for=\"posterOrientation\"", "data-swatches-for=\"posterBg\"",
    "data-image-picker=\"posterImage\"", "AIに頼んでデザインさせる",
    "ポスターをうちの店らしくデザインして", "posterSaveBtn", "posterPrintBtn"]) {
    assert.ok(s.includes(needle), needle);
  }
  assert.ok(!s.includes("<select"), "プルダウンが残っていない");
  assert.ok(!s.includes("写真URL"), "URL入力が残っていない");
  assert.ok(!s.includes("https://…"), "URL入力欄が残っていない");
  for (const id of ["posterTarget", "posterSize", "posterOrientation", "posterLayout",
    "posterHeadline", "posterSubheadline", "posterMessage", "posterBenefits",
    "posterQrLabel", "posterFooter", "posterBg", "posterTextColor", "posterAccent",
    "posterImage"]) {
    assert.ok(s.includes(`id="${id}"`), id);
  }
});

test("デザイン編集の共通部品: 選ぶと見本がその場で変わる", () => {
  for (const needle of ["renderCustomerPreview", "renderCustomerMainTypeTiles",
    "renderDesignImagePicker", "syncDesignSwatches", "syncDesignChoices",
    "uploadImageFile(file, { purpose: \"shop\" })", "initDesignEditors();",
    "syncCustomerEditor();"]) {
    assert.ok(html.includes(needle), needle);
  }
});
