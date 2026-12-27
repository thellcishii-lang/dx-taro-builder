const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (name) => fs.readFileSync(path.join(__dirname, "../../public", name), "utf8");
const pages = {
  "index.html": ["password"],
  "signup.html": ["password"],
  "shop.html": ["password"],
  "admin.html": ["keyInput", "setupTokenInput", "newKeyValue"],
};

test("目のマーク: パスワード欄全部に、押すと見える目のボタンが付いている", () => {
  for (const [name, ids] of Object.entries(pages)) {
    const html = read(name);
    // パスワード欄の数と目のボタンの数が一致する（付け忘れなし）
    const fields = html.match(/<input type="password"/g) || [];
    const eyes = html.match(/class="pw-eye" data-pw-eye=/g) || [];
    assert.equal(eyes.length, fields.length, `${name}: パスワード欄 ${fields.length} 個に目のボタン ${eyes.length} 個`);
    for (const id of ids) {
      assert.ok(
        html.includes(`<button type="button" class="pw-eye" data-pw-eye="${id}" aria-label="パスワードを表示" aria-pressed="false"></button>`),
        `${name}: ${id} の目のボタン（type=button で送信にならない）`
      );
    }
    assert.ok(html.includes(".pw-wrap{ position:relative; }"), `${name}: 欄の右端に重ねる形`);
    assert.ok(html.includes(".pw-wrap input{ padding-right:46px; }"), `${name}: 文字が目のマークに重ならない`);
  }
});

test("目のマーク: 押すと表示／もう一度押すと隠れる切り替え", () => {
  for (const name of Object.keys(pages)) {
    const html = read(name);
    assert.ok(html.includes('document.querySelectorAll("[data-pw-eye]")'), name);
    if (name === "admin.html") {
      // 運営画面は表示しても10秒で伏せ字に戻る形
      assert.ok(html.includes('input.type = "text";'), `${name}: 表示への切り替え`);
      assert.ok(html.includes('input.type = "password";'), `${name}: 隠す切り替え`);
      assert.ok(html.includes("maskTimer = setTimeout(mask, 10000);"), `${name}: 10秒で伏せ字に戻る`);
    } else {
      assert.ok(html.includes('input.type = show ? "text" : "password";'), `${name}: 表示と隠すの切り替え`);
      assert.ok(html.includes('show ? "パスワードを隠す" : "パスワードを表示"'), `${name}: 読み上げ用の名前も切り替わる`);
    }
    assert.ok(html.includes("<svg viewBox=\"0 0 24 24\""), `${name}: 目のマークの絵`);
  }
});
