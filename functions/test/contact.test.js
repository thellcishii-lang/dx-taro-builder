const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const contact = require("../lib/contact");
const mail = require("../lib/mail");

const root = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

test("お問い合わせ設定: 未設定はオン・送信先空欄、不正なメールは弾く", () => {
  assert.deepEqual(contact.settingsShape(null),
    { enabled: true, notifyEmail: "", imap: null, autoReply: { enabled: false, subject: "", body: "" } });
  assert.deepEqual(contact.settingsShape({ enabled: false, notifyEmail: " Info@Example.com " }),
    { enabled: false, notifyEmail: "info@example.com", imap: null, autoReply: { enabled: false, subject: "", body: "" } });
  assert.equal(contact.settingsShape({ notifyEmail: "not-an-email" }).notifyEmail, "");
  assert.equal(contact.validateSettings({ enabled: true, notifyEmail: "a@example.com" }).ok, true);
  assert.equal(contact.validateSettings({ notifyEmail: "" }).ok, true); // 空欄で未設定に戻せる
  assert.equal(contact.validateSettings({ notifyEmail: "bad" }).ok, false);
  assert.equal(contact.validateSettings({ enabled: "yes" }).ok, false);
  assert.equal(contact.validateSettings({}).ok, false);
});

test("フォーム送信の検証: 必須・形式・長さ、honeypotはbot扱い", () => {
  const ok = contact.validateSubmission({ name: " 山田 ", email: "Yamada@Example.com", subject: "見積もり", message: "相談です" });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, { name: "山田", email: "yamada@example.com", subject: "見積もり", message: "相談です" });
  assert.equal(contact.validateSubmission({ email: "a@example.com", message: "x" }).ok, false);
  assert.equal(contact.validateSubmission({ name: "a", email: "bad", message: "x" }).ok, false);
  assert.equal(contact.validateSubmission({ name: "a", email: "a@example.com", message: " " }).ok, false);
  assert.equal(contact.validateSubmission({ name: "a", email: "a@example.com", message: "x".repeat(5001) }).ok, false);
  const bot = contact.validateSubmission({ name: "bot", email: "b@example.com", message: "spam", website: "http://spam.example" });
  assert.equal(bot.ok, true);
  assert.equal(bot.honeypot, true);
});

test("連続送信の制限: 同じ送信元は10分3件、サイト全体は1時間30件", () => {
  const now = 1_000_000_000;
  assert.equal(contact.rateLimited({ recentSenderMs: [now - 1000, now - 2000], recentSiteMs: [], nowMs: now }), false);
  assert.equal(contact.rateLimited({ recentSenderMs: [now - 1000, now - 2000, now - 3000], recentSiteMs: [], nowMs: now }), true);
  // 10分より前の分は数えない
  assert.equal(contact.rateLimited({ recentSenderMs: [now - 11 * 60 * 1000, now - 12 * 60 * 1000, now - 13 * 60 * 1000], recentSiteMs: [], nowMs: now }), false);
  const many = Array.from({ length: 30 }, (_, i) => now - i * 1000);
  assert.equal(contact.rateLimited({ recentSenderMs: [], recentSiteMs: many, nowMs: now }), true);
});

test("AI向けの形は名前・件名だけ（メールアドレスと本文を渡さない）", () => {
  const d = { name: "山田", email: "yamada@example.com", subject: "見積もり", message: "本文です", status: "unread", mailSent: true, senderHash: "secret" };
  const ai = contact.aiInquiryShape("inq1", d);
  assert.deepEqual(Object.keys(ai).sort(), ["createdAt", "id", "name", "status", "subject"]);
  assert.equal(ai.name, "山田");
  const owner = contact.inquiryShape("inq1", d);
  assert.equal(owner.email, "yamada@example.com");
  assert.equal(owner.message, "本文です");
  assert.equal(owner.senderHash, undefined);
});

test("転送メール: 送信先・返信先は送信者・件名と本文が入る", () => {
  const msg = mail.contactInquiryMail({
    siteName: "まるみ食堂", to: "info@example.com",
    inquiry: { name: "山田", email: "yamada@example.com", subject: "予約の相談", message: "来週の金曜に10人で" },
  });
  assert.equal(msg.to, "info@example.com");
  assert.equal(msg.replyTo, "yamada@example.com");
  assert.match(msg.subject, /予約の相談/);
  assert.match(msg.text, /来週の金曜に10人で/);
  assert.match(msg.html, /来週の金曜に10人で/);
  assert.match(msg.text, /受信一覧はPOSレジ画面/);
});

test("経路・画面・説明書・ルールの存在", () => {
  const index = read("functions/index.js");
  assert.match(index, /public.*sites.*contact/); // 公開フォーム受付
  assert.match(index, /contact-settings/);
  assert.doesNotMatch(index, /contact-inquiries/); // コンソールに受信一覧は置かない
  assert.match(index, /"contact" && r\.length === 4/); // AI窓口
  const consoleHtml = read("public/index.html");
  for (const id of ["contactCard", "contactEnabled", "contactNotifyEmail", "contactSaveBtn"]) {
    assert.ok(consoleHtml.includes(`id="${id}"`), id);
  }
  assert.match(consoleHtml, /loadContactSettings/);
  // コンソールに受信一覧は置かない（案内文でPOSレジにあることだけ伝える）
  assert.doesNotMatch(consoleHtml, /id="contactList"|id="contactUnreadBadge"|contactReloadBtn/);
  assert.match(consoleHtml, /POSレジ画面のお問い合わせ受信一覧にも入ります/);
  // 受信先（IMAPの受信箱）の設定欄があり、フォームはその場で送信（mailtoにしない）
  assert.match(consoleHtml, /受信先メールアドレス（IMAPの受信箱/);
  assert.match(consoleHtml, /メールアプリは立ち上がりません/);
  const manual = read("public/ai-manual.html");
  assert.match(manual, /お問い合わせフォーム/);
  assert.match(manual, /POSレジ画面のお問い合わせ受信一覧/);
  assert.match(manual, /\/api\/v1\/public\/sites\/\{siteId\}\/contact/);
  assert.match(manual, /contact\/inquiries/);
  assert.match(manual, /mailto（メールアプリが立ち上がる形）には絶対にしない/);
  assert.match(manual, /問い合わせする/);
  const rules = read("firestore.rules");
  assert.match(rules, /match \/contactSettings\/\{docId\}/);
  assert.match(rules, /match \/inquiries\/\{docId\}/);
});

test("受信一覧はPOSレジ画面: 所有者経路・未読バッジ・本文・既読、コンソールには無い", () => {
  const shopJs = read("functions/shop.js");
  // POSレジ画面用の所有者経路（ownerAuth の内側）で一覧と既読切り替え
  assert.match(shopJs, /rest\[0\] === "inquiries" && rest\.length === 1 && req\.method === "GET"/);
  assert.match(shopJs, /rest\[0\] === "inquiries" && rest\.length === 2 && req\.method === "PATCH"/);
  assert.match(shopJs, /contactStore\.listInquiries/);
  assert.match(shopJs, /contactStore\.setInquiryStatus/);
  assert.match(shopJs, /unreadCount/);
  const store = read("functions/lib/contact-store.js");
  assert.match(store, /async function setInquiryStatus/);
  assert.match(store, /orderBy\("createdAt", "desc"\)/); // 新しい順
  const shopHtml = read("public/shop.html");
  for (const id of ["inquiryList", "inquiryUnreadBadge", "inquiryReloadBtn"]) {
    assert.ok(shopHtml.includes(`id="${id}"`), id);
  }
  assert.match(shopHtml, /お問い合わせ受信一覧/);
  assert.match(shopHtml, /ownerApi\("inquiries"\)/);
  assert.match(shopHtml, /data-inquiry-toggle/); // 押すと本文が開く
  assert.match(shopHtml, /inquiry-msg/); // 本文表示
  assert.match(shopHtml, /既読にする/);
  assert.match(shopHtml, /未読 \$\{unreadCount\}件/); // 未読が分かる
  // 一覧はPOSレジ（renderPos）の中だけ。予約管理・お客さん画面には出さない
  const posStart = shopHtml.indexOf("async function renderPos()");
  const posEnd = shopHtml.indexOf("async function renderReserveManage()");
  assert.ok(posStart > 0 && posEnd > posStart);
  assert.ok(shopHtml.slice(posStart, posEnd).includes('id="inquiryList"'));
  assert.ok(!shopHtml.slice(posEnd).includes('id="inquiryList"'));
});

test("問い合わせ通知はPOSレジ右上: 未読件数バッジ・新着トースト・音・受信一覧へ飛ぶ", () => {
  const shopHtml = read("public/shop.html");
  // 右上通知ボタン（ヘッダーに追加）と未読件数
  assert.match(shopHtml, /notifyBtn\.id = "inquiryNotifyBtn"/);
  assert.match(shopHtml, /document\.querySelector\("header"\)\.appendChild\(notifyBtn\)/);
  assert.match(shopHtml, /notify-count/);
  assert.match(shopHtml, /updateInquiryNotify\(unreadCount\)/);
  // 未読がある間だけ出す
  assert.match(shopHtml, /classList\.toggle\("hidden", !\(unreadCount > 0\)\)/);
  // 新しいお問い合わせが来たらその場で分かる表示＋音ONなら小さな音
  assert.match(shopHtml, /knownInquiryIds/);
  assert.match(shopHtml, /showInquiryToast\(fresh\)/);
  assert.match(shopHtml, /お問い合わせが入りました/);
  assert.match(shopHtml, /if \(soundOn\) beep\(\)/);
  // 通知を押すと受信一覧へ飛ぶ
  assert.match(shopHtml, /id="inquiryCard"/);
  assert.match(shopHtml, /scrollIntoView/);
  assert.match(shopHtml, /notifyBtn\.onclick = jumpToInquiries/);
  // 通知はPOSレジ（renderPos）の中だけ
  const posStart = shopHtml.indexOf("async function renderPos()");
  const posEnd = shopHtml.indexOf("async function renderReserveManage()");
  assert.ok(shopHtml.slice(posStart, posEnd).includes("inquiryNotifyBtn"));
  assert.ok(!shopHtml.slice(posEnd).includes("inquiryNotifyBtn"));
  // 説明書にも右上通知の案内
  const manual = read("public/ai-manual.html");
  assert.match(manual, /POSレジ画面の右上に「✉ お問い合わせ」の通知/);
});

test("自社サイトのお問い合わせ: 送信元は自社サイトと全国版4シリーズ、宛先はinfo@dx-taro.comとdxtaro90@gmail.com、返信先は送信者", () => {
  assert.deepEqual(contact.SITE_CONTACT_TO, ["info@dx-taro.com", "dxtaro90@gmail.com"]);
  assert.equal(contact.siteContactSourceLabel("dx-taro"), "DX-taro");
  assert.equal(contact.siteContactSourceLabel("builder"), "じぶんでサイト作成");
  assert.equal(contact.siteContactSourceLabel("maruhachi"), "八百屋まる八");
  assert.equal(contact.siteContactSourceLabel("curry"), "お母さんのライスカレー");
  assert.equal(contact.siteContactSourceLabel("gyoza"), "世界の餃子");
  assert.equal(contact.siteContactSourceLabel("kushiyaki"), "世界の串焼き");
  assert.equal(contact.siteContactSourceLabel("other"), null);
  assert.equal(contact.siteContactSourceLabel(""), null);
  const msg = mail.siteContactMail({
    sourceLabel: "じぶんでサイト作成", to: contact.SITE_CONTACT_TO,
    inquiry: { name: "山田", email: "yamada@example.com", subject: "", message: "相談です" },
  });
  assert.deepEqual(msg.to, ["info@dx-taro.com", "dxtaro90@gmail.com"]);
  assert.equal(msg.replyTo, "yamada@example.com");
  assert.match(msg.subject, /じぶんでサイト作成/);
  assert.match(msg.text, /相談です/);
  // 自動返信は送信者宛て・返信先は受付窓口・内容入り
  const ar = mail.siteContactAutoReplyMail({
    sourceLabel: "DX-taro",
    inquiry: { name: "山田", email: "yamada@example.com", message: "相談です" },
  });
  assert.equal(ar.to, "yamada@example.com");
  assert.equal(ar.replyTo, "info@dx-taro.com");
  assert.match(ar.subject, /受け付けました/);
  assert.match(ar.text, /相談です/);
  const index = read("functions/index.js");
  assert.match(index, /api\/v1\/public\/site-contact/);
  assert.match(index, /handleSiteContactSubmit/);
  assert.match(index, /siteContactAutoReplyMail/);
  const store = read("functions/lib/contact-store.js");
  assert.match(store, /siteInquiries/);
});

test("IMAP設定: ホスト・ポート検証、パスワードはコンソールだけ・読み出しに返らない", () => {
  const ok = contact.validateSettings(
    { imap: { host: "imap.example.com", port: 993, username: "info@example.com" }, imapPassword: "secret" },
    { allowImapPassword: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.imap.host, "imap.example.com");
  assert.equal(ok.value.imap.mailbox, "INBOX");
  // AI窓口からはパスワードを受け付けない
  assert.equal(contact.validateSettings({ imapPassword: "secret" }).ok, false);
  // 不正ホスト・ポート・ユーザー名なしは弾く。空ホストは設定なしに戻せる
  assert.equal(contact.validateSettings({ imap: { host: "localhost", username: "a" } }).ok, false);
  assert.equal(contact.validateSettings({ imap: { host: "imap.example.com", port: 25, username: "a" } }).ok, false);
  assert.equal(contact.validateSettings({ imap: { host: "imap.example.com" } }).ok, false);
  assert.deepEqual(contact.validateSettings({ imap: null }).value, { imap: null });
  // 読み出しの形にパスワードは入らない（有無だけ）
  const shape = contact.settingsShape({
    imap: { host: "imap.example.com", port: 993, username: "info@example.com" },
    imapHasPassword: true, imapPassword: "secret",
  });
  assert.equal(shape.imap.hasPassword, true);
  assert.equal(JSON.stringify(shape).includes("secret"), false);
  const store = read("functions/lib/contact-store.js");
  assert.match(store, /imapSecret/);
  const index = read("functions/index.js");
  assert.match(index, /imap-test/);
  assert.match(index, /allowImapPassword: true/);
  const consoleHtml = read("public/index.html");
  for (const id of ["imapHost", "imapPort", "imapUsername", "imapPassword", "imapMailbox", "imapTestBtn"]) {
    assert.ok(consoleHtml.includes(`id="${id}"`), id);
  }
});

test("自動返信: 設定の検証と、送信者へ返す文面（置き換え・既定文面）", () => {
  assert.equal(contact.validateSettings({ autoReply: { enabled: true, subject: "受付", body: "{name}様" } }).ok, true);
  assert.equal(contact.validateSettings({ autoReply: { enabled: "yes" } }).ok, false);
  assert.equal(contact.validateSettings({ autoReply: { body: "x".repeat(2001) } }).ok, false);
  const msg = mail.contactAutoReplyMail({
    siteName: "まるみ食堂", to: "yamada@example.com", replyTo: "info@example.com",
    autoReply: { enabled: true, subject: "", body: "" },
    inquiry: { name: "山田", email: "yamada@example.com", subject: "予約", message: "来週10人" },
  });
  assert.equal(msg.to, "yamada@example.com");
  assert.equal(msg.replyTo, "info@example.com");
  assert.match(msg.subject, /お問い合わせを受け付けました/);
  assert.match(msg.text, /山田 様/);
  assert.match(msg.text, /来週10人/);
  const custom = mail.contactAutoReplyMail({
    siteName: "まるみ食堂", to: "yamada@example.com",
    autoReply: { enabled: true, subject: "受付（{siteName}）", body: "{name}様、{subject}を受け付けました" },
    inquiry: { name: "山田", subject: "予約", message: "x" },
  });
  assert.equal(custom.subject, "受付（まるみ食堂）");
  assert.match(custom.text, /山田様、予約を受け付けました/);
  const index = read("functions/index.js");
  assert.match(index, /contactAutoReplyMail/);
  assert.match(index, /autoReply\.enabled/);
  const consoleHtml = read("public/index.html");
  for (const id of ["autoReplyEnabled", "autoReplySubject", "autoReplyBody"]) {
    assert.ok(consoleHtml.includes(`id="${id}"`), id);
  }
});

test("3タブの構成: サイト設定タイルはお問い合わせメール→予約→分析→アクセス解析→業種選択＋お店の機能→容量・転送量→独自ドメイン→本番・試作→削除、POSは2分類", () => {
  const consoleHtml = read("public/index.html");
  const at = id => consoleHtml.indexOf(`id="${id}"`);
  // タイルの並び（TILE_GROUPSの定義順）
  const groups = consoleHtml.slice(consoleHtml.indexOf("const TILE_GROUPS"), consoleHtml.indexOf("shopPanePos: null"));
  const order = ["contactCard", "shopReserveSection", "shopAnalyticsSection", "analyticsCard",
    "industryShopCard", "mediaTransferCard", "domainCard", "siteKindCard", "deleteSiteCard"];
  for (let i = 1; i < order.length; i++) {
    assert.ok(groups.indexOf(`"${order[i]}"`) > groups.indexOf(`"${order[i - 1]}"`), order[i]);
  }
  // お店機能はチェックでなく目立つボタン
  assert.match(consoleHtml, /id="shopEnabledBtn" class="shop-toggle-btn"/);
  assert.doesNotMatch(consoleHtml, /お店機能をONにする<\/label>/);
  // POSタブ内2分類: POS・モバイルオーダー関連／オプション関連（基本設定は無い）
  assert.equal(consoleHtml.includes('data-shop-pane="basic"'), false);
  for (const pane of ["pos", "options"]) {
    assert.ok(consoleHtml.includes(`data-shop-pane="${pane}"`), pane);
    assert.ok(consoleHtml.includes(`id="shopPane${pane[0].toUpperCase() + pane.slice(1)}"`), pane);
  }
  const settingsPane = consoleHtml.slice(at("siteSettingsView"), at("sitePosView"));
  for (const id of ["shopReserveSection", "shopStaffSection", "shopAnalyticsSection", "deleteSiteCard"]) {
    assert.ok(settingsPane.includes(`id="${id}"`), id);
  }
  assert.equal(settingsPane.includes('id="shopConnectSection"'), false); // カード決済はPOS側
  const posPane = consoleHtml.slice(at("shopPanePos"), at("shopPaneOptions"));
  for (const id of ["shopScreenEditSection", "shopQrSection", "shopSeatSection", "shopItemsSection", "shopConnectSection"]) {
    assert.ok(posPane.includes(`id="${id}"`), id);
  }
  assert.equal(posPane.includes('id="shopStampSection"'), false);
  assert.equal(posPane.includes('id="shopPosSection"'), false); // 一番下のPOSレジ欄はQRまとめと重複するので置かない
  const optionsPane = consoleHtml.slice(at("shopPaneOptions"));
  assert.ok(optionsPane.includes('id="shopStampSection"'));
  assert.match(optionsPane, /クーポン11/);
  // 開閉式と分類切替・ON/OFFの仕組み
  assert.match(consoleHtml, /shop-section-head/);
  assert.match(consoleHtml, /setShopPane/);
  assert.match(consoleHtml, /renderShopToggle/);
  assert.match(consoleHtml, /tile-nav/);
  assert.match(consoleHtml, /selectTilePanel/);
  const manual = read("public/ai-manual.html");
  assert.match(manual, /サイト編集／サイト設定／POS/);
  assert.match(manual, /IMAPパスワードは管理画面からだけ/);
});
