// 公開ページ案内帯（配信時注入）のテスト。
// view.html が公開スナップショットを描画するときだけ帯を入れ、保存HTMLは変えない。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const view = fs.readFileSync(path.join(__dirname, "../../public/view.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

const TEXT = "このサイトはじぶんでサイト作成で作ったサイトとなります。じぶんでサイト作成では、今までのノーコードツールで作れなかったようなこんなサイトまで自在に作る事が可能です。";

function creditScript() {
  const m = view.match(/const credit = `<script>([\s\S]*?)<\\\/script>`;/);
  assert.ok(m, "credit script found");
  return m[1];
}

function fakeElement(tag) {
  return {
    tag, id: "", children: [], style: {}, attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { this.children.push(c); return c; },
  };
}

function run({ existing = false, bodyText = "", footers = [] } = {}) {
  const inserted = [];
  const body = fakeElement("body");
  body.innerText = bodyText;
  const document = {
    body,
    getElementById: (id) => (existing && id === "dx-taro-made-with" ? fakeElement("div") : null),
    createElement: (tag) => fakeElement(tag),
    querySelectorAll: (sel) => (sel === "footer" ? footers : []),
  };
  vm.runInNewContext(creditScript(), { document });
  return { body, inserted };
}

test("文面そのまま・リンク先・重複防止IDが入っている", () => {
  assert.ok(view.includes(TEXT));
  assert.ok(view.includes("a.href='https://dx-taro.com/builder/';"));
  assert.ok(view.includes("d.id='dx-taro-made-with';"));
  assert.ok(view.includes("getElementById('dx-taro-made-with')"));
  // AI説明書にも自動注入である旨がある（AIが二重に入れない）
  assert.ok(manual.includes(TEXT));
  assert.ok(manual.includes("配信時に自動で入ります"));
});

test("フッターがあればその手前に帯を入れる", () => {
  let before = null;
  const footer = fakeElement("footer");
  footer.parentNode = { insertBefore(node, ref) { before = { node, ref }; } };
  const { body } = run({ footers: [fakeElement("footer"), footer] });
  assert.ok(before);
  assert.equal(before.ref, footer);
  assert.equal(before.node.id, "dx-taro-made-with");
  assert.equal(before.node.children[0].textContent, TEXT);
  assert.equal(before.node.children[0].href, "https://dx-taro.com/builder/");
  assert.equal(body.children.length, 0);
});

test("フッターが無ければページ末尾に入れる", () => {
  const { body } = run();
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].id, "dx-taro-made-with");
});

test("既に帯がある／同じ文が本文にある場合は二重に入れない", () => {
  assert.equal(run({ existing: true }).body.children.length, 0);
  assert.equal(run({ bodyText: "前文 " + TEXT + " 後文" }).body.children.length, 0);
});

test("帯はスマホで崩れない控えめな行（小さい文字・全幅・box-sizing）", () => {
  const css = view.match(/d\.style\.cssText='([^']*)'/)[1];
  assert.ok(css.includes("box-sizing:border-box!important"));
  assert.ok(css.includes("width:100%!important"));
  assert.ok(css.includes("12px/1.7"));
  assert.ok(css.includes("text-align:center!important"));
});

test("注入は最後の</body>の手前、無ければ末尾（保存HTML自体は書き換えない）", () => {
  assert.ok(view.includes('html.toLowerCase().lastIndexOf("</body")'));
  assert.ok(view.includes("html.slice(0, bodyEnd) + inject + html.slice(bodyEnd)"));
  assert.ok(view.includes(": html + inject;"));
});
