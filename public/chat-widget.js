// 問い合わせチャット入口（公開サイト用）。
// チャットオプション（月額1,500円・税別・料金は見直し中）契約＋チャットON＋
// 入口ON（chatSiteWidgetEnabled）のサイトだけ、右下にボタンが出る。
// 未契約・オフのサイトでは何も出ない（サーバーの公開設定で判定する）。
// 公開ページ（/s/{siteId}/）には配信時に自動で入る。独自ドメイン等の
// 外部ページには次の1行を置くと付けられる:
//   <script src="https://dx-taro.web.app/chat-widget.js" data-site-id="サイトID" defer></script>
// お客さんの控え（匿名ID＋トークン）はスタンプ帳と共通で、この端末にだけ置く。
(function () {
  "use strict";
  var script = document.currentScript;
  var siteId = (script && script.getAttribute("data-site-id")) || "";
  if (!siteId) {
    var m = location.pathname.match(/^\/s\/([^/]+)/);
    siteId = m ? m[1] : "";
  }
  if (!siteId || document.getElementById("dx-taro-chat-widget")) return;
  var base = "";
  try { base = new URL(script.src).origin; } catch (_) { base = location.origin; }
  var credKey = "stampCred:" + siteId;
  var cred = null;
  try { cred = JSON.parse(localStorage.getItem(credKey) || "null"); } catch (_) {}
  var shop = null;
  var open = false;
  var pollTimer = null;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function api(path, body) {
    return fetch(base + "/shop-api/public/" + encodeURIComponent(siteId) + "/" + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.message || "読み込めませんでした。時間をおいて試してください。");
        return data;
      });
    });
  }

  var root = document.createElement("div");
  root.id = "dx-taro-chat-widget";
  root.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483000;font-family:-apple-system,BlinkMacSystemFont,'Hiragino Kaku Gothic ProN','Yu Gothic',sans-serif;";
  root.innerHTML =
    '<div id="dx-chat-panel" style="display:none;width:min(340px,calc(100vw - 32px));height:min(460px,calc(100vh - 110px));background:#fff;color:#222;border:1px solid #e3e3de;border-radius:16px;box-shadow:0 12px 40px rgba(0,0,0,.22);overflow:hidden;flex-direction:column;margin-bottom:10px">' +
      '<div style="padding:12px 14px;background:#0a1a2e;color:#fff;font-weight:700;font-size:14px" id="dx-chat-title">チャットで問い合わせ</div>' +
      '<div id="dx-chat-messages" style="flex:1;overflow:auto;padding:12px;display:grid;gap:8px;align-content:start;background:#faf9f6"></div>' +
      '<div style="padding:10px;border-top:1px solid #e8e8e2;display:flex;gap:8px">' +
        '<textarea id="dx-chat-text" rows="2" maxlength="1000" placeholder="メッセージを書いてください" style="flex:1;padding:10px;border:1px solid #ddd;border-radius:10px;font:inherit;font-size:14px;resize:none"></textarea>' +
        '<button type="button" id="dx-chat-send" style="align-self:flex-end;padding:10px 14px;border:0;border-radius:10px;background:#ff7a1a;color:#fff;font-weight:700;cursor:pointer">送る</button>' +
      "</div>" +
      '<div id="dx-chat-msg" style="padding:0 12px 8px;font-size:12px;color:#777"></div>' +
    "</div>" +
    '<button type="button" id="dx-chat-toggle" style="display:none;margin-left:auto;padding:12px 18px;border:0;border-radius:999px;background:#ff7a1a;color:#fff;font-weight:700;font-size:14px;box-shadow:0 8px 24px rgba(0,0,0,.25);cursor:pointer"></button>';
  document.body.appendChild(root);

  var panel = root.querySelector("#dx-chat-panel");
  var toggle = root.querySelector("#dx-chat-toggle");
  var messagesEl = root.querySelector("#dx-chat-messages");
  var textEl = root.querySelector("#dx-chat-text");
  var msgEl = root.querySelector("#dx-chat-msg");

  function renderMessages(messages) {
    if (!messages || !messages.length) {
      messagesEl.innerHTML = '<p style="margin:0;color:#777;font-size:13px;line-height:1.7">気になることがあれば、ここからどうぞ。返信はこの画面に出ます。</p>';
      return;
    }
    messagesEl.innerHTML = messages.map(function (msg) {
      var mine = msg.from === "customer";
      return '<div style="justify-self:' + (mine ? "end" : "start") + ";max-width:85%;padding:8px 12px;border-radius:14px;font-size:14px;line-height:1.6;white-space:pre-wrap;word-break:break-word;background:" +
        (mine ? "#ff7a1a" : "#f1ece4") + ";color:" + (mine ? "#fff" : "#222") + '">' + esc(msg.text) + "</div>";
    }).join("");
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }
  function loadMessages() {
    if (!cred) { renderMessages([]); return Promise.resolve(); }
    return api("stamp/chat", { customerId: cred.customerId, token: cred.token })
      .then(function (data) { renderMessages(data.messages); })
      .catch(function () {});
  }
  function setOpen(next) {
    open = next;
    panel.style.display = open ? "flex" : "none";
    if (open) {
      loadMessages();
      pollTimer = setInterval(loadMessages, 15000);
      textEl.focus();
    } else if (pollTimer) {
      clearInterval(pollTimer); pollTimer = null;
    }
  }
  toggle.addEventListener("click", function () { setOpen(!open); });
  root.querySelector("#dx-chat-send").addEventListener("click", function () {
    var text = textEl.value.trim();
    if (!text) return;
    var btn = this; btn.disabled = true;
    api("stamp/chat/send", {
      text: text,
      customerId: cred && cred.customerId,
      token: cred && cred.token,
    }).then(function (data) {
      if (data.customerId && data.token) {
        cred = { customerId: data.customerId, token: data.token };
        try { localStorage.setItem(credKey, JSON.stringify(cred)); } catch (_) {}
      }
      textEl.value = "";
      renderMessages(data.messages);
      msgEl.textContent = "送りました。返信はこの画面に出ます。";
    }).catch(function (e) {
      msgEl.textContent = e.message;
    }).then(function () { btn.disabled = false; });
  });

  // 入口を出すかどうかはサーバーの公開設定で決まる。
  // チャット未契約・チャットオフ・入口オフならボタン自体を出さない。
  api("stamp").then(function (data) {
    shop = data;
    if (!shop || shop.chatSiteWidget !== true) { root.remove(); return; }
    toggle.textContent = "💬 " + (shop.chatWidgetLabel || "チャットで問い合わせ");
    root.querySelector("#dx-chat-title").textContent =
      (shop.siteName ? shop.siteName + "｜" : "") + (shop.chatWidgetLabel || "チャットで問い合わせ");
    toggle.style.display = "block";
  }).catch(function () { root.remove(); });
})();
