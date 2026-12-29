(() => {
  "use strict";
  const config = window.MENU_CONFIG || {};
  const kind = document.body.dataset.menu;
  if (!kind) return;
  const $ = id => document.getElementById(id);
  const nav = $("nav"), menu = $("menu"), search = $("search"), panel = $("search-panel");
  const toggle = $("search-toggle"), result = $("result-status"), status = $("connection-status");
  const source = String(config[kind + "CsvUrl"] || "").trim();
  const pageKey = "daily-menu-view:" + location.pathname;
  // Session storage is UI state only: search, scroll and expanded descriptions.
  // Never read or write menu rows, prices or descriptions in browser storage.
  const initialView = (() => {
    try {
      const view = JSON.parse(sessionStorage.getItem(pageKey));
      sessionStorage.removeItem(pageKey);
      return view;
    } catch { return null; }
  })();
  const isFreshView = initialView && Date.now() - initialView.savedAt < 120000;
  let groups = [], signature = "", activeId = "", busy = false, scrollFrame = 0;
  let initialMessage = source ? "Loading live menu…" : "Live menu is not configured.";
  let restoreView = Boolean(isFreshView);
  const openDescriptions = new Set();
  const interval = Math.max(5000, Number(config.refreshIntervalMs) || 30000);
  const sticky = document.querySelector(".sticky");

  // RFC-style CSV, including BOM, escaped quotes, embedded commas and line breaks.
  function parseCSV(input) {
    const text = input.replace(/^\uFEFF/, "");
    const output = [];
    let row = [], field = "", quoted = false, closed = false;
    const endField = () => { row.push(field); field = ""; closed = false; };
    const endRow = () => { endField(); output.push(row); row = []; };
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') { quoted = false; closed = true; }
        else field += c;
        continue;
      }
      if (c === ",") endField();
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i+1] === "\n") i++;
        endRow();
      } else if (c === '"' && field === "" && !closed) quoted = true;
      else if (closed || c === '"') throw new Error("Invalid CSV quoting");
      else field += c;
    }
    if (quoted) throw new Error("Unclosed CSV quote");
    if (row.length || field || closed) endRow();
    return output;
  }
  function validate(raw) {
    if (!Array.isArray(raw) || raw.length > 20000) throw new Error("Invalid menu response");
    const nonempty = raw.filter(r => Array.isArray(r) && r.some(c => String(c ?? "").trim()));
    if (!nonempty.length) throw new Error("Menu header missing");
    const header = nonempty.shift().map(c => String(c ?? "").trim().toLowerCase());
    if (header[0] !== "itemname" || header[1] !== "price" || header[2] !== "description" || header.slice(3).some(Boolean))
      throw new Error("Expected ItemName, Price, Description columns");
    return nonempty.map((r, index) => {
      if (r.slice(3).some(c => String(c ?? "").trim())) throw new Error("Unexpected columns at row " + (index + 2));
      const name = String(r[0] ?? "").trim();
      const priceText = String(r[1] ?? "").trim().replace(/^₹\s*/, "").replace(/,/g, "");
      const desc = String(r[2] ?? "");
      if (!name || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(priceText) || !Number.isFinite(Number(priceText)))
        throw new Error("Invalid name or price at row " + (index + 2));
      return [name, Number(priceText), desc];
    });
  }
  const fold = s => String(s).normalize("NFKC").toLocaleLowerCase("en-IN").trim();
  function groupRows(list) {
    const groupCounts = new Map();
    const makeGroup = name => {
      const n = (groupCounts.get(name) || 0) + 1;
      groupCounts.set(name, n);
      return { name, id: "category-" + encodeURIComponent(name || "uncategorized") + "-" + n, items: [] };
    };
    const output = [];
    let group;
    for (const [name, price, desc] of list) {
      if (price === 0) { group = makeGroup(name); output.push(group); }
      else {
        if (!group) { group = makeGroup(""); output.push(group); }
        group.items.push({name, price, desc, key: group.id + "|" + name + "|" + group.items.filter(i => i.name === name).length});
      }
    }
    // Sort prices high to low within each category, retaining sheet order for ties.
    for (const category of output) {
      category.items.sort((a, b) => b.price - a.price);
    }
    return output;
  }
  function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function setNotice(text) { status.textContent = text; status.hidden = !text; }
  function setSearchOpen(open, focus = false) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Close search" : "Search menu");
    if (open && focus) search.focus();
    updateStickyHeight();
  }
  function updateStickyHeight() {
    document.documentElement.style.setProperty("--sticky-height", sticky.getBoundingClientRect().height + "px");
  }
  function matches(group, query) {
    const full = fold(group.name).includes(query);
    return full ? group.items : group.items.filter(i => fold(i.name + " " + i.desc).includes(query));
  }
  function setActive(id, keepVisible = true) {
    if (id === activeId && nav.querySelector('[aria-current]')) return;
    activeId = id;
    for (const link of nav.querySelectorAll("a")) {
      if (link.dataset.target === id) {
        link.setAttribute("aria-current", "location");
        if (keepVisible) {
          const l = link.getBoundingClientRect(), n = nav.getBoundingClientRect();
          if (l.left < n.left || l.right > n.right)
            nav.scrollLeft += l.left - n.left - (n.width - l.width) / 2;
        }
      } else link.removeAttribute("aria-current");
    }
  }
  function highlightVisible() {
    scrollFrame = 0;
    const sections = [...menu.querySelectorAll(".category-group[id]")];
    if (!sections.length) { setActive(""); return; }
    const top = sticky.getBoundingClientRect().bottom + 12;
    let current = sections[0];
    for (const sec of sections) { if (sec.getBoundingClientRect().top <= top) current = sec; else break; }
    if (window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 3)
      current = sections[sections.length - 1];
    setActive(current.id);
  }
  function requestHighlight() { if (!scrollFrame) scrollFrame = requestAnimationFrame(highlightVisible); }
  function jump(id) {
    let target = document.getElementById(id);
    if (!target && search.value) { search.value = ""; render(); target = document.getElementById(id); }
    if (target) {
      const y = window.scrollY + target.getBoundingClientRect().top - sticky.getBoundingClientRect().height - 4;
      window.scrollTo({top: Math.max(0, y), behavior: "auto"});
      setActive(id);
    }
  }
  function render() {
    const q = fold(search.value);
    const previousNavScroll = nav.scrollLeft;
    const navFragment = document.createDocumentFragment(), menuFragment = document.createDocumentFragment();
    let matched = 0, visibleGroups = 0;
    for (const g of groups) {
      if (g.name) {
        const link = el("a", "", g.name);
        link.href = "#" + encodeURIComponent(g.id);
        link.dataset.target = g.id;
        link.addEventListener("click", e => { e.preventDefault(); jump(g.id); });
        if (g.id === activeId) link.setAttribute("aria-current", "location");
        navFragment.append(link);
      }
      const items = q ? matches(g, q) : g.items;
      const headingMatch = Boolean(g.name && fold(g.name).includes(q));
      if (q && !items.length && !headingMatch) continue;
      visibleGroups++;
      const section = el("section", "category-group");
      if (g.name) { section.id = g.id; section.append(el("h2", "category", g.name)); }
      for (const item of items) {
        matched++;
        const card = el("div", "card");
        card.dataset.itemKey = item.key;
        const row = el(item.desc ? "button" : "div", "item");
        row.append(el("span", "name", item.name), el("span", "price", "₹" + item.price));
        card.append(row);
        if (item.desc) {
          row.type = "button";
          const desc = el("div", "desc", item.desc);
          desc.id = "description-" + matched;
          desc.hidden = !openDescriptions.has(item.key);
          row.setAttribute("aria-expanded", String(!desc.hidden));
          row.setAttribute("aria-controls", desc.id);
          row.addEventListener("click", () => {
            desc.hidden = !desc.hidden;
            row.setAttribute("aria-expanded", String(!desc.hidden));
            if (desc.hidden) openDescriptions.delete(item.key); else openDescriptions.add(item.key);
            requestHighlight();
          });
          card.append(desc);
        }
        section.append(card);
      }
      menuFragment.append(section);
    }
    if (!signature) menuFragment.append(el("p", "message", initialMessage));
    else if (!visibleGroups) menuFragment.append(el("p", "message", q ? "No matching items found." : "No menu items available."));
    nav.replaceChildren(navFragment);
    nav.hidden = !nav.children.length;
    nav.scrollLeft = previousNavScroll;
    menu.replaceChildren(menuFragment);
    result.textContent = q && visibleGroups ? matched + (matched === 1 ? " matching item" : " matching items") : "";
    result.hidden = !result.textContent;
    updateStickyHeight();
    requestHighlight();
  }
  function applyRows(next) {
    const nextSignature = JSON.stringify(next);
    if (nextSignature === signature) return;
    const top = sticky.getBoundingClientRect().bottom;
    const anchor = [...menu.querySelectorAll(".card")].find(card => card.getBoundingClientRect().bottom > top);
    const anchorKey = anchor && anchor.dataset.itemKey;
    const offset = anchor && anchor.getBoundingClientRect().top;
    signature = nextSignature; groups = groupRows(next);
    render();
    if (anchorKey) {
      const replacement = [...menu.querySelectorAll(".card")].find(card => card.dataset.itemKey === anchorKey);
      if (replacement && window.scrollY > 0) window.scrollBy(0, replacement.getBoundingClientRect().top - offset);
    }
  }

  toggle.addEventListener("click", () => {
    if (panel.hidden) setSearchOpen(true, true);
    else { search.value = ""; setSearchOpen(false); render(); window.scrollTo(0, 0); }
  });
  search.addEventListener("input", () => { render(); window.scrollTo(0, 0); });
  $("clear-search").addEventListener("click", () => { search.value = ""; render(); window.scrollTo(0, 0); search.focus(); });
  search.addEventListener("keydown", e => { if (e.key === "Escape") { toggle.click(); toggle.focus(); } });
  window.addEventListener("scroll", requestHighlight, {passive:true});
  window.addEventListener("resize", () => {updateStickyHeight(); requestHighlight();});
  if ("ResizeObserver" in window) new ResizeObserver(() => {updateStickyHeight(); requestHighlight();}).observe(sticky);

  if (isFreshView) {
    search.value = String(initialView.query || "");
    setSearchOpen(Boolean(initialView.open));
    for (const key of initialView.expanded || []) openDescriptions.add(key);
  }
  // Google Sheets is the ONLY menu source. Start without any prices on screen.
  render();
  window.addEventListener("menu:before-version-reload", () => {
    try {
      sessionStorage.setItem(pageKey, JSON.stringify({
        savedAt:Date.now(), query:search.value, open:!panel.hidden,
        scroll:window.scrollY, navScroll:nav.scrollLeft, expanded:[...openDescriptions]
      }));
    } catch {}
  });

  async function refresh() {
    if (!source || busy || document.hidden) return;
    busy = true;
    if (!signature) {
      initialMessage = "Loading live menu…";
      render();
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.max(3000, Number(config.requestTimeoutMs) || 12000));
    try {
      const url = new URL(source);
      if (url.protocol !== "https:") throw new Error("Menu URL must use HTTPS");
      url.searchParams.set("_menu_fresh", Date.now().toString());
      const response = await fetch(url.href, {cache:"no-store", credentials:"omit", signal:controller.signal, redirect:"follow"});
      if (!response.ok) throw new Error("Menu request failed");
      const data = await response.text();
      if (data.length > 5000000) throw new Error("Menu response too large");
      const next = validate(parseCSV(data));
      applyRows(next);
      setNotice("");
      if (restoreView) {
        restoreView = false;
        requestAnimationFrame(() => {
          window.scrollTo(0, Number(initialView.scroll) || 0);
          nav.scrollLeft = Number(initialView.navScroll) || 0;
          requestHighlight();
        });
      }
    } catch (err) {
      if (signature) {
        // Only retain data fetched successfully in THIS open page.
        // A new page never starts with saved/stored prices.
        setNotice("Showing the last live menu from this visit. Live updates temporarily unavailable.");
      } else {
        initialMessage = "Live menu temporarily unavailable. Retrying automatically.";
        setNotice("");
        render();
      }
      console.warn("Live menu refresh failed:", err.message);
    } finally { clearTimeout(timeout); busy = false; }
  }
  if (source) {
    refresh();
    setInterval(refresh, interval);
    document.addEventListener("visibilitychange", () => {if (!document.hidden) refresh();});
    window.addEventListener("online", refresh);
  }
})();
