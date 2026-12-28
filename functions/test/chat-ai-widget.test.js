// 問い合わせチャット入口＋AI連携チャット対応のテスト。
// どちらもチャットオプション（月額1,500円・税別／フルセット）契約時のみ。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const stamp = require("../lib/stamp");
const shop = require("../lib/shop");
const stampStore = require("../lib/stamp-store");

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");
const manual = read("../../public/ai-manual.html");
const view = read("../../public/view.html");
const widget = read("../../public/chat-widget.js");
const consoleHtml = read("../../public/index.html");
const shopHtml = read("../../public/shop.html");
const indexJs = read("../index.js");
const shopJs = read("../shop.js");

test("設定: 入口・文言・AI返信モードの既定と検証", () => {
  const resolved = stamp.resolveStampSettings({});
  assert.equal(resolved.chatSiteWidgetEnabled, false);
  assert.equal(resolved.chatWidgetLabel, "チャットで問い合わせ");
  assert.equal(resolved.chatAiMode, "draft"); // 安全側: 下書きまで
  assert.equal(stamp.resolveStampSettings({ chatAiMode: "auto" }).chatAiMode, "auto");
  assert.equal(stamp.resolveStampSettings({ chatAiMode: "勝手に送信" }).chatAiMode, "draft");

  assert.equal(shop.validateSettings({ chatSiteWidgetEnabled: true }).value.chatSiteWidgetEnabled, true);
  assert.equal(shop.validateSettings({ chatSiteWidgetEnabled: "yes" }).ok, false);
  assert.equal(shop.validateSettings({ chatWidgetLabel: "気軽にどうぞ" }).value.chatWidgetLabel, "気軽にどうぞ");
  assert.equal(shop.validateSettings({ chatWidgetLabel: "" }).ok, false);
  assert.equal(shop.validateSettings({ chatAiMode: "off" }).value.chatAiMode, "off");
  assert.equal(shop.validateSettings({ chatAiMode: "auto" }).value.chatAiMode, "auto");
  assert.equal(shop.validateSettings({ chatAiMode: "send" }).ok, false);
});

test("マスキング: AIへ渡す前に連絡先らしいものを伏せる", () => {
  assert.equal(stamp.maskPersonalText("電話は090-1234-5678です"), "電話は[電話番号]です");
  assert.equal(stamp.maskPersonalText("09012345678に電話して"), "[電話番号]に電話して");
  assert.equal(stamp.maskPersonalText("メールは a.b@example.co.jp へ"), "メールは [メールアドレス] へ");
  assert.equal(stamp.maskPersonalText("〒357-0123 です"), "[郵便番号] です");
  // 普通の文（金額・日時）は伏せない
  assert.equal(stamp.maskPersonalText("3,800円で12月16日17時に予約したい"), "3,800円で12月16日17時に予約したい");
  const masked = stamp.maskChatMessagesForAi([{ from: "customer", text: "090-1111-2222" }]);
  assert.equal(masked[0].text, "[電話番号]");
  const threads = stamp.maskChatThreadsForAi([{
    lastMessageText: "a@example.com", aiDraft: { text: "090-1111-2222へ", by: "ai" },
  }]);
  assert.equal(threads[0].lastMessageText, "[メールアドレス]");
  assert.equal(threads[0].aiDraft.text, "[電話番号]へ");
});

// 最小のFirestoreモック（stamp.test.js と同じ作法）
function fakeDb() {
  const docs = new Map();
  const docRef = (path_) => ({
    id: path_.split("/").pop(),
    async get() {
      const data = docs.get(path_);
      return { exists: data !== undefined, data: () => data };
    },
    async set(data, opts) {
      docs.set(path_, opts && opts.merge ? { ...(docs.get(path_) || {}), ...data } : data);
    },
  });
  return {
    doc: docRef,
    collection: (path_) => {
      const query = (order, lim) => ({
        orderBy: (f, dir) => query([f, dir], lim),
        limit: (n) => query(order, n),
        async get() {
          const prefix = `${path_}/`;
          let found = [...docs.entries()]
            .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
            .map(([k, v]) => ({ id: k.slice(prefix.length), data: () => v }));
          if (order) {
            const val = (d) => { const v = d.data()[order[0]]; return v && v.toDate ? v.toDate().getTime() : v; };
            found = found.filter(d => d.data()[order[0]] !== undefined)
              .sort((a, b) => (val(a) < val(b) ? -1 : 1) * (order[1] === "desc" ? -1 : 1));
          }
          if (lim != null) found = found.slice(0, lim);
          return { docs: found };
        },
      });
      return {
        doc: (id) => docRef(`${path_}/${id || `m${docs.size}`}`),
        orderBy: (f, dir) => query([f, dir], null),
        limit: (n) => query(null, n),
        get: () => query(null, null).get(),
      };
    },
  };
}

test("下書き: 置く・読む・捨てる。お客さんには出ない", async () => {
  const db = fakeDb();
  await stampStore.sendChatMessage(db, "site1", "c_abcdefghij", "customer", "営業時間を教えて");
  const draft = await stampStore.saveChatDraft(db, "site1", "c_abcdefghij", "17時からです");
  assert.equal(draft.text, "17時からです");
  const thread = await stampStore.getChatThread(db, "site1", "c_abcdefghij");
  assert.equal(thread.aiDraft.text, "17時からです");
  assert.equal(thread.unreadForShop, 1); // 下書き確認が要るので未読のまま
  const messages = await stampStore.listChatMessages(db, "site1", "c_abcdefghij");
  assert.equal(messages.length, 1); // 下書きはメッセージになっていない
  assert.equal(await stampStore.clearChatDraft(db, "site1", "c_abcdefghij"), true);
  assert.equal((await stampStore.getChatThread(db, "site1", "c_abcdefghij")).aiDraft, null);
});

test("AI送信: via=ai が付き、店側の未読が解ける", async () => {
  const db = fakeDb();
  await stampStore.sendChatMessage(db, "site1", "c_abcdefghij", "customer", "予約できますか");
  const result = await stampStore.sendChatMessage(db, "site1", "c_abcdefghij", "shop", "できます", { via: "ai" });
  assert.equal(result.message.via, "ai");
  const thread = await stampStore.getChatThread(db, "site1", "c_abcdefghij");
  assert.equal(thread.unreadForShop, 0);
  assert.equal(thread.unreadForCustomer, 1);
  const messages = await stampStore.listChatMessages(db, "site1", "c_abcdefghij");
  assert.equal(messages[1].via, "ai");
});

test("ゲート: 未契約では入口もAI返信も付けられない・使えない", () => {
  // 公開設定の入口判定は契約＋オン＋入口オンの全部が要る
  assert.match(shopJs, /chatSiteWidget: !!\(s\.chatEnabled && f\.chat && s\.chatSiteWidgetEnabled\)/);
  // 設定PUT（所有者・AI窓口とも）で未契約の入口オンを拒否
  assert.match(shopJs, /chatSiteWidgetEnabled === true\) && !features\.chat/);
  assert.match(indexJs, /chatSiteWidgetEnabled === true\) && !features\.chat/);
  // AI返信APIは未契約を拒否し、モードで行き先が決まる
  assert.match(indexJs, /r\[3\] === "chat" && r\.length === 6 && r\[5\] === "reply"/);
  assert.match(indexJs, /chat_option_required/);
  assert.match(indexJs, /mode === "off"/);
  assert.match(indexJs, /mode === "draft"/);
  assert.match(indexJs, /saveChatDraft/);
  assert.match(indexJs, /\{ via: "ai" \}/);
  // AI読み取りはマスキングを通る
  assert.match(indexJs, /maskChatMessagesForAi/);
  assert.match(indexJs, /maskChatThreadsForAi/);
  // ウィジェットはサーバー判定で出ない時は消える
  assert.match(widget, /chatSiteWidget !== true/);
  assert.match(widget, /root\.remove\(\)/);
});

test("公開ページ注入・コンソール・POS・説明書", () => {
  assert.match(view, /chat-widget\.js/);
  assert.match(view, /data-site-id=/);
  assert.match(consoleHtml, /chatWidgetToggle/);
  assert.match(consoleHtml, /data-chat-ai-mode="auto"/);
  assert.match(consoleHtml, /chatDraftSendBtn/);
  assert.match(consoleHtml, /チャットオプション（月額1,500円・税別）を付けたら使えます。未契約では付けられません/);
  assert.match(shopHtml, /chatDraftSendBtn/);
  assert.match(shopHtml, /AIの下書きあり/);
  // 説明書: 付け方・ゲート・Muse連携・作法
  assert.match(manual, /問い合わせチャット付けて/);
  assert.match(manual, /chatSiteWidgetEnabled/);
  assert.match(manual, /未契約では付けられません/);
  assert.match(manual, /Museなど、接続できるAIなら連携して任せられます/);
  assert.match(manual, /chatAiMode/);
  assert.match(manual, /shop\/chat\/\{customerId\}\/reply/);
});
