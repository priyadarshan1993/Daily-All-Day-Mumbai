(() => {
  "use strict";
  if (!/^https?:$/.test(location.protocol)) return; // Local ZIP preview needs no server.
  const config = window.MENU_CONFIG || {};
  const current = document.documentElement.dataset.build;
  const interval = Math.max(5000, Number(config.versionCheckIntervalMs) || 30000);
  let checking = false, lastAttemptVersion = "", lastAttemptAt = 0;
  const guardKey = "daily-menu-version:" + location.pathname;
  try {
    const prev = JSON.parse(sessionStorage.getItem(guardKey) || "null");
    if (prev) {lastAttemptVersion = prev.version; lastAttemptAt = prev.at;}
  } catch {}
  async function check() {
    if (checking || document.hidden) return;
    checking = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const url = new URL("version.json", location.href);
      url.searchParams.set("_fresh", Date.now().toString());
      const res = await fetch(url.href, {cache:"no-store", credentials:"same-origin", signal:controller.signal});
      if (!res.ok) return;
      const {version} = await res.json();
      if (typeof version !== "string" || !/^[a-f0-9]{16}$/.test(version) || version === current) return;
      // Avoid reload loops during incomplete CDN propagation.
      if (lastAttemptVersion === version && Date.now() - lastAttemptAt < 60000) return;
      const next = new URL(location.href);
      // A new timestamp bypasses even a previously cached versioned HTML response.
      next.searchParams.set("v", version);
      next.searchParams.set("_reload", Date.now().toString());
      lastAttemptVersion = version; lastAttemptAt = Date.now();
      try { sessionStorage.setItem(guardKey, JSON.stringify({version,at:lastAttemptAt})); } catch {
        const previous = new URL(location.href);
        if (previous.searchParams.get("v") === version && Date.now() - Number(previous.searchParams.get("_reload")) < 60000) return;
      }
      window.dispatchEvent(new Event("menu:before-version-reload"));
      location.replace(next.href);
    } catch { /* A temporary failure must not interrupt the menu. */ }
    finally { clearTimeout(timeout); checking = false; }
  }
  check();
  setInterval(check, interval);
  document.addEventListener("visibilitychange", () => {if (!document.hidden) check();});
  window.addEventListener("online", check);
})();
