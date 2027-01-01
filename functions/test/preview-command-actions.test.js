const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const api = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
const consoleHtml = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

const ACTIONS = [
  "open-large-preview", "close-large-preview", "open-site-list", "open-site",
  "open-create-site", "close-create-site", "open-cancel-confirm", "close-cancel-confirm",
  "switch-tab", "switch-shop-pane", "open-page", "open-page-editor", "close-page-editor",
  "open-my-archive-chooser", "close-my-archive-chooser",
  "open-base-list", "close-base-list", "open-base-detail", "close-base-detail",
  "set-device", "open-library", "open-library-item", "library-back", "close-library",
  "open-image-editor", "close-image-editor",
  "open-shop-screen", "close-shop-screen", "open-shop-card", "close-shop-card",
  "open-items-preview", "close-items-preview",
  "open-analytics-history", "close-analytics-result", "set-analytics-range",
  "open-chat-thread", "close-chat-thread",
  "open-archive", "open-archive-preview", "close-archive-preview",
  "set-media-list", "set-shop-sections", "set-preview-tool", "set-page-tree",
  "set-trial-color", "reset-trial-color", "clear-selection", "focus-field",
  "close-all-overlays", "reload-console", "scroll-to",
];

test("画面操作: APIが全actionを受け付け、値を検証する", () => {
  for (const a of ACTIONS) assert.ok(api.includes(`"${a}"`), a);
  assert.match(api, /tab: \["edit", "settings", "pos"\]/);
  assert.match(api, /library: \["base", "parts", "my"\]/);
  assert.match(api, /device: \["pc", "tablet", "phone"\]/);
  assert.match(api, /"reservation"/);
  assert.match(api, /"card-payment"/);
  assert.match(api, /open-page には pageId が必要です/);
});

test("画面操作: コンソールが全actionを実行し、古い指示は再生しない", () => {
  assert.match(consoleHtml, /executePreviewCommand/);
  for (const a of ACTIONS) assert.ok(consoleHtml.includes(`"${a}"`), a);
  assert.match(consoleHtml, /AI_COMMAND_SECTIONS/);
  assert.match(consoleHtml, /ai-command-highlight/);
  assert.match(consoleHtml, /Date\.now\(\) - ms > 120000/);
  // AIが作った直後で手元の一覧に無いページは、読み直してから切り替える
  assert.match(consoleHtml, /!currentPages\.some\(p => p\.id === d\.pageId\)/);
  // 後から来た新しい指示を、読み込み待ちの古い指示で上書きしない
  assert.match(consoleHtml, /const superseded = \(\) =>/);
});

test("画面操作: 説明書に全部AIができることと安全範囲がある", () => {
  assert.match(manual, /コンソールの表示操作は全部、あなた（AI）ができます/);
  assert.match(manual, /予約の設定どこ/);
  assert.match(manual, /削除・解約・課金などの実行は画面操作では行いません/);
  assert.match(manual, /画面を勝手に動かす断りは最初だけ/);
});

test("画面操作: 画像編集画面をimageId/labelで直接開ける", () => {
  assert.match(api, /"open-image-editor": \{ scope: \["site", "shop"\] \}/);
  assert.match(api, /open-image-editor には imageId か label/);
  assert.match(api, /image_ambiguous/);
  assert.match(api, /image_not_found/);
  assert.match(consoleHtml, /case "open-image-editor"/);
  assert.match(consoleHtml, /await openImageEditor\(img\)/);
  assert.match(consoleHtml, /case "close-image-editor"/);
  assert.match(manual, /open-image-editor/);
  assert.match(manual, /ボタンを押すよう案内せず/);
});

test("画面操作: フルコンシェルジュの検証と安全範囲", () => {
  // ID指定・色の検証
  assert.match(api, /open-library-item には itemId/);
  assert.match(api, /open-chat-thread には customerId/);
  assert.match(api, /open-base-detail には baseId/);
  assert.match(api, /set-trial-color には color/);
  assert.match(api, /screen: \["order", "kitchen", "serve", "staff", "pos", "reserve", "reserve-manage"\]/);
  // scroll-to の新セクションと折りたたみを開く処理
  for (const sec of ["media-usage", "shop-images", "chat", "billing", "archive", "ai-window"])
    assert.ok(api.includes(`"${sec}"`), sec);
  assert.match(consoleHtml, /function aiScrollToEl/);
  assert.match(consoleHtml, /setShopSectionOpen\(section, true\)/);
  assert.match(consoleHtml, /function aiCloseAllOverlays/);
  // 実行系は含めない
  assert.doesNotMatch(api, /"delete-site-now"|"execute-cancel"|"charge"/);
  assert.match(manual, /フルコンシェルジュ/);
  assert.match(manual, /ボタンを押すよう案内したりせず/);
});

test("先回りチェック: readiness が不足を返し、説明書に作法がある", () => {
  const { readinessCheck } = require("../lib/readiness");
  const empty = readinessCheck({ site: {}, pages: [] });
  assert.equal(empty.missing[0].id, "no-pages");
  const shop = readinessCheck({
    site: { kind: "production" },
    pages: [{ title: "トップ", path: "/", html: "<p>ようこそ</p>" }],
    contact: { enabled: true, notifyEmail: "" },
    shop: { enabled: true, reservationWindows: [{ from: "17:00", to: "19:00", seats: 10 }], seats: [] },
  });
  const ids = shop.missing.map((m) => m.id);
  for (const id of ["industry", "tokushoho", "privacy", "terms", "cancel-policy", "hours", "address", "contact-notify", "seats"])
    assert.ok(ids.includes(id), id);
  assert.equal(shop.missing.find((m) => m.id === "tokushoho").severity, "must");
  const seoHead = (t) => {
    const desc = (`${t}について、地域のお客さまが知りたい内容を分かりやすくまとめています。` + "来店前に確認したい情報や利用方法、問い合わせ先まで案内します。").slice(0, 120);
    return `<title>${t}</title><meta name="description" content="${desc}">`
      + `<meta property="og:title" content="${t}"><script type="application/ld+json">{"@context":"https://schema.org","@type":"WebPage","name":"${t}"}</script><h1>${t}</h1>`;
  };
  const done = readinessCheck({
    site: { kind: "production", industry: "restaurant", gaMeasurementId: "G-X", gscVerificationCode: "code" },
    pages: [
      { title: "トップ", path: "/", html: seoHead("トップ") + "営業時間 9-18 定休日 月曜 住所 〒123-4567 問い合わせ キャンセル" },
      { title: "特定商取引法に基づく表記", path: "/tokushoho/", html: seoHead("特定商取引法に基づく表記") },
      { title: "プライバシーポリシー", path: "/privacy/", html: seoHead("プライバシーポリシー") },
      { title: "利用規約", path: "/terms/", html: seoHead("利用規約") },
    ],
    contact: { enabled: true, notifyEmail: "info@example.com" },
    shop: { enabled: true, reservationWindows: [{}], seats: [{ id: "c1", name: "カウンター1" }] },
  });
  assert.deepEqual(done.missing, []);
  assert.match(api, /r\[2\] === "readiness"/);
  assert.match(manual, /GET \/sites\/\{siteId\}\/readiness/);
  assert.match(manual, /これも作る必要ありますね/);
  assert.match(manual, /推測で法務ページの中身を埋めない/);
});

test("指定解除: つまんで動かす破線と丸も一緒に消える", () => {
  // コンソール側: clearSelectionState（解除ボタン・clear-selection指示・ページ切替）が
  // dragTarget を消してプレビューへ stop を送る。消さないと再読み込みで付け直される
  assert.match(consoleHtml, /function stopDraggableTarget\(\)\{\s*dragTarget = null;/);
  assert.match(consoleHtml, /dx-taro-preview-stop-draggable/);
  const clearBody = consoleHtml.slice(consoleHtml.indexOf("function clearSelectionState"));
  assert.match(clearBody.slice(0, 900), /stopDraggableTarget\(\)/);
  // プレビュー側: clear-selection を受けたら枠・確定/移動ボタン・右下の丸を消す
  // （clearPicked の中で stopDraggable と removeSelUi を行う）
  assert.match(consoleHtml,
    /dx-taro-preview-clear-selection"\)\{ clearPicked\(\);/);
  assert.match(consoleHtml, /stopDraggable\(\); removeSelUi\(\);/);
  // 指定が外れた事を preview-state で確かめられる
  assert.match(consoleHtml, /dragResult,\s*shapeEdit,\s*shapeTarget,\s*threeDEdit,\s*threeDTarget,\s*confirmedSelection,\s*dragTarget,/);
});
