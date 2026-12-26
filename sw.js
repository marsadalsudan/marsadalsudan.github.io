/* مرصد السودان السياسي — عامل خدمة PWA
   تخزين دون اتصال + إشعارات Push + فحص خلاصة التحديثات */
const VERSION = "marsad-pwa-v2-20261226";
const CORE = `${VERSION}-core`;
const PAGES = `${VERSION}-pages`;
const ASSETS = `${VERSION}-assets`;
// R12: feed.json خارج التخزين الأساسي (231KB تتغير باستمرار وتُجلب من الشبكة)
const CORE_URLS = [
  "/", "/offline/", "/manifest.webmanifest", "/logo.webp",
  "/icons/icon-192.png", "/icons/icon-512.png", "/icons/maskable-512.png",
  "/icons/apple-touch-icon.png", "/pwa.js",
];

self.addEventListener("install", (e) => {
  // R12: تثبيت غير ذري — فشل ملف واحد لا يُفشل التثبيت كله، ولا يُخزَّن إلا رد ناجح
  e.waitUntil((async () => {
    const cache = await caches.open(CORE);
    await Promise.allSettled(CORE_URLS.map(async (u) => {
      const res = await fetch(u, { cache: "reload" });
      if (res.ok) await cache.put(u, res);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/.netlify/functions/") || url.pathname.includes("/api/")) return;
  // الفيديو: من الشبكة مباشرة حتى لا يمتلئ تخزين الهاتف
  if (/\.(mp4|webm|mov)$/i.test(url.pathname)) return;

  if (request.mode === "navigate") {
    e.respondWith((async () => {
      try {
        const fresh = await fetch(request);
        if (fresh.ok) { // R12: لا تُخزَّن صفحة 404 أو أي رد فاشل
          const cache = await caches.open(PAGES);
          await cache.put(request, fresh.clone());
          await trim(PAGES, 80);
        }
        return fresh;
      } catch {
        return (await caches.match(request, { ignoreSearch: true }))
          || (await caches.match("/offline/"))
          || (await caches.match("/"));
      }
    })());
    return;
  }

  if (url.pathname === "/feed.json" || url.pathname === "/rss.xml" || url.pathname === "/push-config.json") {
    e.respondWith((async () => {
      try {
        const fresh = await fetch(request, { cache: "no-store" });
        // R12: الخلاصات الكبيرة لا تُخزَّن؛ push-config الصغير وحده يُحفظ عند نجاحه
        if (fresh.ok && url.pathname === "/push-config.json") {
          const cache = await caches.open(ASSETS);
          await cache.put(request, fresh.clone());
        }
        return fresh;
      } catch {
        return (await caches.match(request)) || new Response("{}", { headers: { "content-type": "application/json" } });
      }
    })());
    return;
  }

  e.respondWith((async () => {
    const cached = await caches.match(request);
    const network = fetch(request).then(async (fresh) => {
      if (fresh.ok) {
        const cache = await caches.open(ASSETS);
        await cache.put(request, fresh.clone());
        await trim(ASSETS, 160);
      }
      return fresh;
    }).catch(() => cached);
    return cached || network;
  })());
});

/* ---------- إشعارات Push من الخادم ---------- */
self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { body: e.data ? e.data.text() : "" }; }
  const title = data.title || "مرصد السودان السياسي";
  e.waitUntil(self.registration.showNotification(title, {
    body: data.body || "خبر جديد في المرصد",
    icon: data.icon || "/icons/icon-192.png",
    badge: "/icons/icon-72.png",
    image: data.image || undefined,
    dir: "rtl", lang: "ar",
    tag: data.tag || data.url || "marsad-news",
    renotify: true,
    timestamp: Date.now(),
    data: { url: data.url || "/" },
    actions: [
      { action: "open", title: "اقرأ الخبر" },
      { action: "close", title: "إغلاق" },
    ],
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  if (e.action === "close") return;
  const target = new URL((e.notification.data && e.notification.data.url) || "/", self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin && "focus" in w) {
        await w.focus();
        if ("navigate" in w) { try { await w.navigate(target); } catch {} }
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});

self.addEventListener("pushsubscriptionchange", (e) => {
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    wins.forEach((w) => w.postMessage({ type: "marsad-push-resubscribe" }));
  })());
});

/* ---------- فحص دوري للخلاصة حيث يدعمه المتصفح ---------- */
async function checkFeedAndNotify() {
  try {
    const res = await fetch("/feed.json", { cache: "no-store" });
    if (!res.ok) return;
    const feed = await res.json();
    const latest = feed.items && feed.items[0];
    if (!latest) return;
    const cache = await caches.open(ASSETS);
    const prevRes = await cache.match("/__marsad-last-seen");
    const prev = prevRes ? await prevRes.text() : "";
    await cache.put("/__marsad-last-seen", new Response(latest.id));
    if (prev && prev !== latest.id && Notification.permission === "granted") {
      await self.registration.showNotification(`جديد في المرصد — ${latest.cat}`, {
        body: `${latest.title} — ${latest.time || ""} بتوقيت السودان`, icon: "/icons/icon-192.png", badge: "/icons/icon-72.png",
        dir: "rtl", lang: "ar", tag: latest.id, data: { url: latest.url },
      });
    }
  } catch {}
}

self.addEventListener("periodicsync", (e) => {
  if (e.tag === "marsad-feed-check") e.waitUntil(checkFeedAndNotify());
});
self.addEventListener("sync", (e) => {
  if (e.tag === "marsad-feed-check") e.waitUntil(checkFeedAndNotify());
});
self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "marsad-check-feed") e.waitUntil(checkFeedAndNotify());
  if (e.data && e.data.type === "marsad-skip-waiting") self.skipWaiting();
});
