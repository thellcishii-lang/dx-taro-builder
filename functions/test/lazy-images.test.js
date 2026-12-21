const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..", "..");
const load = () => import(pathToFileURL(path.join(root, "public", "lazy-images.js")).href);

test("遅延読み込み: 最初に見える1枚は eager、2枚目以降は lazy", async () => {
  const { lazyImageHtml } = await load();
  const out = lazyImageHtml(
    `<img src="https://x/hero.jpg" alt="ヒーロー"><p>本文</p>` +
    `<img src="https://x/a.jpg"><img src='https://x/b.jpg' alt="b">`);
  assert.ok(out.includes('<img loading="eager" src="https://x/hero.jpg"'));
  assert.ok(out.includes('<img decoding="async" loading="lazy" src="https://x/a.jpg">'));
  assert.ok(out.includes(`<img decoding="async" loading="lazy" src='https://x/b.jpg'`));
});

test("遅延読み込み: 作者指定と data: URI は尊重し、1枚目に数えない", async () => {
  const { lazyImageHtml } = await load();
  const out = lazyImageHtml(
    `<img src="data:image/png;base64,AAAA">` +
    `<img src="https://x/hero.jpg" fetchpriority="high">` +
    `<img src="https://x/a.jpg" loading="eager">` +
    `<img src="https://x/b.jpg" decoding="sync">`);
  assert.ok(out.includes('<img src="data:image/png;base64,AAAA">'));
  assert.ok(out.includes('<img src="https://x/hero.jpg" fetchpriority="high">'));
  assert.ok(out.includes('<img src="https://x/a.jpg" loading="eager">'));
  // decoding 指定済みは上書きせず lazy だけ付く
  assert.ok(out.includes('<img loading="lazy" src="https://x/b.jpg" decoding="sync">'));
  assert.equal(lazyImageHtml(""), "");
  assert.equal(lazyImageHtml(null), "");
});

test("公開ページ・プレビュー・モバイルオーダー・説明書に遅延読み込みがある", () => {
  const view = fs.readFileSync(path.join(root, "public", "view.html"), "utf8");
  assert.ok(view.includes('from "/lazy-images.js"'));
  assert.ok(view.includes("pageHtml = lazyImageHtml(pageHtml)"));
  const index = fs.readFileSync(path.join(root, "public", "index.html"), "utf8");
  assert.ok(index.includes('from "./lazy-images.js"'));
  assert.ok(index.includes("out = lazyImageHtml(out)"));
  assert.ok(index.includes("最初に見える1枚以外は遅延読み込みで"));
  const shop = fs.readFileSync(path.join(root, "public", "shop.html"), "utf8");
  assert.ok(shop.includes('loading="${idx === 0 ? "eager" : "lazy"}"'));
  assert.ok(shop.includes('class="menu-img"') && shop.includes('loading="lazy" decoding="async"'));
  const manual = fs.readFileSync(path.join(root, "public", "ai-manual.html"), "utf8");
  assert.ok(manual.includes('loading="lazy" の遅延読み込みで'));
  assert.ok(manual.includes("実際の転送は計上より少なくなります"));
});
