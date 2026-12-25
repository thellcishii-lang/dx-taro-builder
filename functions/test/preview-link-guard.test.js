// プレビューのリンク遷移ガードの静的テスト。
// プレビューではリンク先（本番・外部）へ飛ばず、内部リンクでもページを切り替えない。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");

test("全プレビュー枠がガード付きpreviewHtmlを通る（生HTMLを入れない）", () => {
  // 小さい／大きい
  // 再読み込み用の控え（reloadNonce）が後ろに付く場合も、必ずpreviewHtmlを通る
  assert.ok(index.includes("frame.srcdoc = previewHtml(page.html || \"\")"));
  // Base詳細は公開ページをそのまま出し、抽出表示の下層ページだけガードを通す
  assert.ok(index.includes("publicBaseUrl(selectedBase.id, pg.path, scrub)"));
  assert.ok(index.includes("setAuxPreview(frame, pg.html);"));
  // 書庫ポップアップ・保管ページ・パーツ
  assert.ok(index.includes("setAuxPreview($(\"libraryFrame\"), html);"));
  assert.ok(index.includes("setAuxPreview($(\"archivedPagePreviewFrame\"), page.html || \"\");"));
  assert.ok(index.includes("setAuxPreview($(\"partPreviewFrame\"), part.html || \"\");"));
  assert.ok(!index.includes(".srcdoc = selectedBase"));
  assert.ok(!index.includes(".srcdoc = page.html"));
  assert.ok(!index.includes(".srcdoc = part.html"));
});

test("保管ページ・パーツのプレビューでもガードスクリプトが動く", () => {
  assert.ok(index.includes('id="archivedPagePreviewFrame" title="保管中ページプレビュー" sandbox="allow-scripts"'));
  assert.ok(index.includes('id="partPreviewFrame" title="パーツプレビュー" sandbox="allow-scripts"'));
});

test("ガードは通常リンク・SVG・formaction・ハッシュ経路を横取りする", () => {
  assert.ok(index.includes('tag === "a" || tag === "area"'));
  assert.ok(index.includes('n.getAttribute("xlink:href")'));
  assert.ok(index.includes('n.getAttribute("formaction")'));
  // "#/contract/" は内部リンクとして送り、"#sec" はスクロールだけ許してJS切り替えを止める
  assert.ok(index.includes('send(href.charAt(0) === "#" ? href.slice(1) : href);'));
  assert.ok(index.includes('if(href.charAt(0) === "#" && href.charAt(1) !== "/")'));
  assert.ok(index.includes('document.addEventListener("click", onClick, true);'));
  assert.ok(index.includes('document.addEventListener("auxclick", onClick, true);'));
  assert.ok(index.includes("window.open = function(url)"));
  assert.ok(index.includes('document.addEventListener("submit"'));
  // <base>とmeta refreshはリンク解決・自動遷移を変えるので落とす
  assert.ok(index.includes("out = out.replace(/<base\\b[^>]*>/gi, \"\");"));
});

test("親側は内部リンクでも切り替えず、知らせるだけ", () => {
  assert.ok(!index.includes("function navigatePreview("));
  assert.ok(!index.includes("function navigateLibrary("));
  assert.ok(!index.includes("function navigateBasePreview("));
  assert.ok(index.includes("showPreviewLinkNote(e.data.href || \"\");"));
  assert.ok(index.includes('id="libraryLinkNote"'));
  // Base埋め込みのハッシュ遷移通知でもタブ・参照ページを追随させない
  assert.ok(!index.includes("selectedBasePage = idx;"));
  assert.ok(!index.includes("d.pageIndex = idx;"));
});

test("想定外の遷移が起きたら元のプレビューへ戻す", () => {
  for (const id of ["basePreviewFrame", "libraryFrame", "archivedPagePreviewFrame", "partPreviewFrame"]) {
    assert.ok(index.includes(`guardAuxPreviewLoad("${id}"`), id);
  }
});
