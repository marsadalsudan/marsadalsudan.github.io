/* مرصد السودان السياسي — تثبيت التطبيق والتنبيهات */
(function () {
  "use strict";
  const CATS = ["الكل", "سياسة", "دارفور", "كردفان", "الخرطوم", "شرق السودان", "اقتصاد", "إنساني", "مقالات", "فيديو"];
  const PREF_KEY = "marsad-notif-prefs";
  const SEEN_KEY = "marsad-last-seen-id";
  let deferredInstall = null;
  let registration = null;

  const $ = (s) => document.querySelector(s);
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

  function prefs() {
    try { return JSON.parse(localStorage.getItem(PREF_KEY)) || { enabled: false, cats: ["الكل"] }; }
    catch { return { enabled: false, cats: ["الكل"] }; }
  }
  function savePrefs(p) { localStorage.setItem(PREF_KEY, JSON.stringify(p)); }

  function setStatus(msg) {
    const el = $("#marsadNotifStatus");
    if (el) el.textContent = msg;
  }

  async function registerSW() {
    if (!("serviceWorker" in navigator)) return null;
    try {
      registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      return registration;
    } catch { return null; }
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(base64);
    return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
  }

  async function pushConfig() {
    try {
      const r = await fetch("/push-config.json", { cache: "no-store" });
      if (r.ok) return await r.json();
    } catch {}
    return { vapidPublicKey: "", apiBase: "" };
  }

  /* اشتراك Push حقيقي إن فُعّل خادم الإرسال، وإلا تنبيهات خلاصة محلية */
  async function subscribePush(cats) {
    const cfg = await pushConfig();
    if (!cfg.vapidPublicKey || !cfg.apiBase || !registration || !("PushManager" in window)) return false;
    let sub = await registration.pushManager.getSubscription();
    if (!sub) {
      sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(cfg.vapidPublicKey),
      });
    }
    const r = await fetch(`${cfg.apiBase.replace(/\/$/, "")}/subscribe`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subscription: sub.toJSON(), cats }),
    });
    return r.ok;
  }

  async function unsubscribePush() {
    const cfg = await pushConfig();
    if (!registration || !("PushManager" in window)) return;
    const sub = await registration.pushManager.getSubscription();
    if (!sub) return;
    if (cfg.apiBase) {
      try {
        await fetch(`${cfg.apiBase.replace(/\/$/, "")}/unsubscribe`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
      } catch {}
    }
    await sub.unsubscribe();
  }

  async function checkFeed(notify) {
    try {
      const r = await fetch("/feed.json", { cache: "no-store" });
      if (!r.ok) return;
      const feed = await r.json();
      const items = feed.items || [];
      if (!items.length) return;
      const seen = localStorage.getItem(SEEN_KEY);
      const p = prefs();
      if (notify && seen && p.enabled && "Notification" in window && Notification.permission === "granted") {
        const fresh = [];
        for (const it of items) { if (it.id === seen) break; fresh.push(it); }
        for (const it of fresh.slice(0, 3).reverse()) {
          if (p.cats.includes("الكل") || p.cats.includes(it.cat)) {
            const opts = {
              body: `${it.title} — ${it.time || ""} بتوقيت السودان`, icon: "/icons/icon-192.png", badge: "/icons/icon-72.png",
              dir: "rtl", lang: "ar", tag: it.id, data: { url: it.url },
            };
            if (registration) await registration.showNotification(`جديد في المرصد — ${it.cat}`, opts);
            else new Notification(`جديد في المرصد — ${it.cat}`, opts);
          }
        }
      }
      localStorage.setItem(SEEN_KEY, items[0].id);
    } catch {}
  }

  async function enableNotifications() {
    if (!("Notification" in window)) {
      setStatus(isIOS
        ? "على آيفون: ثبّت التطبيق أولاً من زر المشاركة ← «إضافة إلى الشاشة الرئيسية»، ثم افتحه من الأيقونة وفعّل التنبيهات."
        : "هذا المتصفح لا يدعم الإشعارات.");
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm !== "granted") {
      setStatus("لم تُمنح صلاحية الإشعارات. فعّلها من إعدادات المتصفح أو الهاتف ثم حاول مرة أخرى.");
      return;
    }
    const cats = [...document.querySelectorAll(".marsad-cat:checked")].map((c) => c.value);
    const chosen = cats.length ? cats : ["الكل"];
    savePrefs({ enabled: true, cats: chosen });
    await registerSW();
    let pushed = false;
    try { pushed = await subscribePush(chosen); } catch { pushed = false; }
    await checkFeed(false);
    if (registration && "periodicSync" in registration) {
      try { await registration.periodicSync.register("marsad-feed-check", { minInterval: 60 * 60 * 1000 }); } catch {}
    }
    setStatus(pushed
      ? "التنبيهات مفعّلة. ستصلك إشعارات فورية عند نشر خبر أو مقال أو فيديو جديد في الأقسام المختارة."
      : "التنبيهات مفعّلة على هذا الهاتف. يفحص التطبيق آخر التحديثات عند فتحه ودورياً حيث يدعم المتصفح ذلك، وينبّهك بالجديد في الأقسام المختارة.");
    refreshUI();
  }

  async function disableNotifications() {
    savePrefs({ enabled: false, cats: prefs().cats });
    try { await unsubscribePush(); } catch {}
    if (registration && "periodicSync" in registration) {
      try { await registration.periodicSync.unregister("marsad-feed-check"); } catch {}
    }
    setStatus("التنبيهات موقوفة. يمكنك إعادة تفعيلها في أي وقت من زر الجرس.");
    refreshUI();
  }

  function refreshUI() {
    const p = prefs();
    const on = p.enabled && "Notification" in window && Notification.permission === "granted";
    const bell = $("#marsadBellBtn");
    if (bell) bell.setAttribute("aria-label", on ? "التنبيهات مفعّلة — إعدادات التنبيهات" : "تفعيل تنبيهات المرصد");
    const dot = $("#marsadBellDot");
    if (dot) dot.style.display = on ? "block" : "none";
    const enableBtn = $("#marsadNotifEnable");
    const disableBtn = $("#marsadNotifDisable");
    if (enableBtn) enableBtn.textContent = on ? "حفظ الأقسام المختارة" : "تفعيل التنبيهات";
    if (disableBtn) disableBtn.style.display = on ? "" : "none";
    document.querySelectorAll(".marsad-cat").forEach((c) => { c.checked = p.cats.includes(c.value); });
    const installBtn = $("#marsadInstallBtn");
    if (installBtn) installBtn.style.display = isStandalone ? "none" : "";
  }

  async function installApp() {
    if (deferredInstall) {
      deferredInstall.prompt();
      await deferredInstall.userChoice;
      deferredInstall = null;
      refreshUI();
      return;
    }
    setStatus(isIOS
      ? "لتثبيت التطبيق على آيفون: افتح الموقع في سفاري ← زر المشاركة ← «إضافة إلى الشاشة الرئيسية» ← إضافة."
      : "لتثبيت التطبيق: من قائمة المتصفح اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».");
    const panel = $("#marsadNotifPanel");
    if (panel) panel.style.display = "block";
  }

  function buildPanel() {
    if ($("#marsadNotifPanel")) return;
    const wrap = document.createElement("div");
    wrap.id = "marsadNotifPanel";
    wrap.style.cssText = "display:none;position:fixed;inset:auto 12px 12px 12px;z-index:80;max-width:480px;margin-inline:auto;background:#102D52;color:#F7F3E9;border:1px solid rgba(201,162,39,.55);border-radius:20px;padding:18px;box-shadow:0 24px 60px -20px rgba(0,0,0,.7);font-family:inherit";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-label", "تنبيهات مرصد السودان السياسي");
    wrap.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px">
        <img src="/icons/icon-192.png" alt="" width="44" height="44" style="border-radius:999px">
        <div style="flex:1">
          <strong style="display:block">تطبيق المرصد وتنبيهاته</strong>
          <span style="font-size:13px;opacity:.8">أخبار ومقالات وفيديو، بالأقسام التي تختارها</span>
        </div>
        <button id="marsadNotifClose" aria-label="إغلاق" style="background:none;border:none;color:inherit;font-size:22px;cursor:pointer">×</button>
      </div>
      <button id="marsadInstallBtn" style="width:100%;margin-top:14px;background:#C9A227;color:#0B1F3A;border:none;border-radius:999px;padding:11px;font-weight:800;cursor:pointer">تثبيت التطبيق على الهاتف</button>
      <p style="font-size:13px;opacity:.85;line-height:1.9;margin:12px 0 6px">اختر أقسام التنبيهات:</p>
      <div style="display:flex;flex-wrap:wrap;gap:8px">
        ${CATS.map((c) => `<label style="border:1px solid rgba(201,162,39,.5);border-radius:999px;padding:6px 12px;font-size:14px;cursor:pointer"><input class="marsad-cat" type="checkbox" value="${c}" style="accent-color:#C9A227"> ${c}</label>`).join("")}
      </div>
      <div style="display:flex;gap:8px;margin-top:14px">
        <button id="marsadNotifEnable" style="flex:1;background:#C9A227;color:#0B1F3A;border:none;border-radius:999px;padding:11px;font-weight:800;cursor:pointer">تفعيل التنبيهات</button>
        <button id="marsadNotifDisable" style="flex:1;background:transparent;color:#F7F3E9;border:1px solid rgba(247,243,233,.4);border-radius:999px;padding:11px;font-weight:700;cursor:pointer">إيقاف التنبيهات</button>
      </div>
      <p id="marsadNotifStatus" style="font-size:13px;line-height:1.9;opacity:.9;margin:12px 0 0"></p>
      <p style="font-size:12px;line-height:1.8;opacity:.65;margin:8px 0 0">لا نطلب اسمك ولا بريدك ولا رقم هاتفك. التنبيه مرتبط بهذا الجهاز فقط، ويمكن إيقافه في أي وقت.</p>`;
    document.body.appendChild(wrap);
    $("#marsadNotifClose").addEventListener("click", () => { wrap.style.display = "none"; });
    $("#marsadInstallBtn").addEventListener("click", installApp);
    $("#marsadNotifEnable").addEventListener("click", enableNotifications);
    $("#marsadNotifDisable").addEventListener("click", disableNotifications);
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstall = e;
    refreshUI();
  });
  window.addEventListener("appinstalled", () => {
    deferredInstall = null;
    setStatus("تم تثبيت تطبيق المرصد على هاتفك. فعّل التنبيهات من زر الجرس.");
    refreshUI();
  });

  document.addEventListener("DOMContentLoaded", async () => {
    buildPanel();
    const bell = $("#marsadBellBtn");
    if (bell) bell.addEventListener("click", () => {
      const panel = $("#marsadNotifPanel");
      panel.style.display = panel.style.display === "none" ? "block" : "none";
      refreshUI();
    });
    await registerSW();
    refreshUI();
    checkFeed(true);
    setInterval(() => checkFeed(true), 15 * 60 * 1000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) checkFeed(true); });
    if (navigator.serviceWorker) {
      navigator.serviceWorker.addEventListener("message", (e) => {
        if (e.data && e.data.type === "marsad-push-resubscribe" && prefs().enabled) {
          subscribePush(prefs().cats).catch(() => {});
        }
      });
    }
  });
})();
