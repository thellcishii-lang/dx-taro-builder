// スタンプ＋プッシュ通知のService Worker。
// 通知を受け取って表示し、押したらスタンプ画面（または通知のリンク）を開く。
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (_) {
    data = { title: "お知らせ", body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "お知らせ";
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || "",
    icon: "/apple-touch-icon.png",
    badge: "/favicon-32.png",
    data: { url: data.url || (data.siteId ? `/stamp.html?site=${data.siteId}` : "/") },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (client.url.includes("/stamp.html") && "focus" in client) {
        client.navigate(url).catch(() => {});
        return client.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});
