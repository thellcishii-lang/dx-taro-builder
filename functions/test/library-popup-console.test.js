// 書庫ポップアップ（Base書庫／部品カタログ／MY書庫）の静的テスト。
// 実Firestore・実動画には触らない。public/index.html・functions/index.js・
// ai-manual.html の必要な配線が入っていることを確認する。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");
const api = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");

test("プレビュー下にBase書庫／部品カタログ／MY書庫ボタンが並ぶ（小・大両方）", () => {
  for (const kind of ["base", "parts", "my"]) {
    const hits = index.split(`data-open-library="${kind}"`).length - 1;
    assert.equal(hits, 2, kind);
  }
  for (const label of ["Base書庫", "部品カタログ", "MY書庫", "編集プレビューに戻る"]) {
    assert.ok(index.includes(label), label);
  }
  // 旧・上部ボタンと右ドロワーは無い
  for (const gone of ["openPartsBtn", "openBaseFromPreviewBtn", "openPartsLargeBtn", "openBaseLargeBtn", "partsOverlay"]) {
    assert.ok(!index.includes(gone), gone);
  }
});

test("ポップアップの中でBase・部品・MY書庫が開く", () => {
  for (const id of ["libraryPopup", "libraryList", "libraryDetail", "libraryFrame", "libraryPartStage", "closeLibraryBtn", "libraryBackBtn"]) {
    assert.ok(index.includes(`id="${id}"`), id);
  }
  assert.ok(index.includes("openLibraryBase"));
  assert.ok(index.includes("動画スクラブ版"));
  assert.ok(index.includes("openLibraryMy"));
  assert.ok(index.includes("archivedSites"));
  assert.ok(index.includes("archivedPages"));
});

test("道具は書庫窓が開いていても編集中と参照の両方で効き、指した側がカラー対象になる", () => {
  // 場所指定・自由範囲は両側で効く（部品カタログを開いたまま88 Nails等を指せる）
  assert.ok(index.includes('enabled: pickMode, draggable: true }, "*")'));
  assert.ok(index.includes("enabled: pickMode && popup && !!libraryDetail"));
  assert.ok(index.includes('classList.toggle("active", rangeMode)'));
  assert.ok(index.includes('classList.toggle("active", rangeMode && popup && !!libraryDetail)'));
  assert.ok(!index.includes("ポップアップ中は編集プレビュー側の道具を止める"));
  // 最後に指した側がカラーの対象
  assert.ok(index.includes('let toolTarget = "main"'));
  assert.ok(index.includes('toolTarget = "main";'));
  assert.ok(index.includes('toolTarget = "library";'));
  assert.ok(index.includes("function toolTargetIsLibrary()"));
  assert.ok(index.includes("if(toolTargetIsLibrary()){"));
  // カラーの「部分」で指定がまだなら場所指定になり、クリックで指せる
  assert.ok(index.includes("if(!hasSel){ setRangeMode(false); setPickMode(true); }"));
  assert.ok(index.includes("closeLibraryPopup"));
});

test("参照は開いている間だけpreview-stateのreferenceに入り、APIとマニュアルで読める", () => {
  assert.ok(index.includes("let reference = null"));
  assert.ok(index.includes('source: "base"'));
  assert.ok(index.includes('source: "part"'));
  assert.ok(index.includes('source: "myarchive"'));
  assert.ok(index.includes("reference: libraryOpen && libraryDetail && reference ? {"));
  assert.ok(api.includes("reference: d.reference ?? null"));
  assert.ok(api.includes("reference: null, imageEdit: null, messages: [], lastMessage: null, dragResult: null, shapeEdit: null, threeDEdit: null, confirmedSelection: null, updatedAt: null"));
  assert.ok(manual.includes("<code>reference</code>"));
  assert.ok(manual.includes("ここのこの感じ"));
});

test("部品カタログはカード一覧でなく公開サイトをそのままフル表示する", () => {
  assert.ok(index.includes('const PARTS_SITE_URL = "https://dx-taro.com/parts/?embed=1";'));
  assert.ok(index.includes("openLibraryPartsSite"));
  assert.ok(index.includes("partsSite: true"));
  assert.ok(index.includes('"dx-taro-part-selected"'));
  assert.ok(!index.includes('class="cp-video"'));
  // 全32部品（字体は別枠）に説明がある（selectedPart照合用カタログ）
  const descs = index.match(/\["P-\d\d","[^"]+","[^"]+"\]/g) || [];
  assert.equal(descs.length, 32);
});

test("Base書庫一覧は開かなくてもサムネイル・キャッチ・説明・タグで中身が分かる", () => {
  assert.ok(index.includes("lc-catch"));
  assert.ok(index.includes("lc-desc"));
  assert.ok(index.includes("lc-tags"));
  assert.ok(index.includes("data-library-base-thumb"));
  assert.ok(index.includes("写真と説明で選んで"));
});

test("Base書庫は抽出表示でなく公開Baseページをそのままフルで出す", () => {
  assert.ok(index.includes('const BASE_SITE_URL = "https://dx-taro.com/base/?embed=1";'));
  assert.ok(index.includes("publicBaseUrl"));
  assert.ok(index.includes("baseSite: true"));
  assert.ok(index.includes('"dx-taro-base-nav"'));
  // コンソール内Base詳細（作成時）も同じく公開ページをそのまま出す
  assert.ok(index.includes("publicBaseUrl(selectedBase.id, pg.path, scrub)"));
  assert.ok(!index.includes("setAuxPreview(frame, selectedBase.scrubHtml)"));
});

test("srcdocからsrc表示へ切り替えるときはiframeを作り直す（真っ白防止）", () => {
  assert.ok(index.includes("function freshPreviewFrame(frame)"));
  assert.ok(index.includes('frame.hasAttribute("srcdoc")'));
  // 書庫を開くときに空のsrcdocを入れない
  const openLibrary = index.slice(index.indexOf("async function openLibrary(kind)"), index.indexOf("function closeLibraryPopup()"));
  assert.ok(!openLibrary.includes('srcdoc = ""'));
  // 開き直し真っ白防止: 開く・閉じる・部品表示のたびiframeを作り直し、
  // 公開ページはキャッシュ回避付きで読み込む
  assert.ok(openLibrary.includes('freshPreviewFrame($("libraryFrame"))'));
  const closeLibrary = index.slice(index.indexOf("function closeLibraryPopup()"), index.indexOf('$("closeLibraryBtn")'));
  assert.ok(closeLibrary.includes('freshPreviewFrame($("libraryFrame"))'));
  assert.ok(index.includes("fresh.src = cacheBustUrl(PARTS_SITE_URL)"));
  assert.ok(index.includes("frame.src = cacheBustUrl(url)"));
  assert.ok(index.includes("delete next.dataset.partsLoaded"));
});
