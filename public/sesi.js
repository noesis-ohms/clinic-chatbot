// Shared by every signed-in page: sends the browser to the login page when the session has ended,
// builds the side menu (#menu), and hides what this role may not use ([data-perlu="latih"|"akaun"]).
"use strict";

(() => {
  const page = location.pathname.split("/").pop() || "";
  const toLogin = () => {
    location.href = `login.html${page && page !== "login.html" ? `?ke=${encodeURIComponent(page + location.hash)}` : ""}`;
  };
  // The branch staff are looking at (Teratai, Tropika...): every api/ call carries it, so each page shows that branch.
  const UTAMA = "teratai";
  const cawangan = localStorage.getItem("cawangan") || UTAMA;
  window.cawanganKini = cawangan;
  const denganCawangan = (input) => {
    if (typeof input !== "string" || !input.startsWith("api/") || cawangan === UTAMA) return input;
    return `${input}${input.includes("?") ? "&" : "?"}cawangan=${encodeURIComponent(cawangan)}`;
  };
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const response = await realFetch(denganCawangan(input), init);
    if (response.status === 401 && String(input).startsWith("api/")) toLogin();
    return response;
  };

  const PERANAN = { masteradmin: "Master admin", manager: "Pengurus", staff: "Staf" };
  window.namaPeranan = (me) => (me.pemilik && me.logMasuk ? "Pemilik" : PERANAN[me.peranan] ?? me.peranan);
  window.saya = realFetch("api/saya", { cache: "no-store" }).then(async (response) => {
    if (response.status === 401) {
      toLogin();
      return null;
    }
    return response.ok ? response.json() : null;
  }).catch(() => null);

  // ---------- Side menu ----------
  const SVG_NS = "http://www.w3.org/2000/svg";
  const ICONS = {
    ringkasan: ["M4 4h7v9H4z", "M13 4h7v5h-7z", "M13 11h7v9h-7z", "M4 15h7v5H4z"],
    tindakan: ["M9 11.5l2.5 2.5L20 5.5", "M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"],
    soalan: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M9.6 9.2a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .8-1 1.5v.6", "M12 17h.01"],
    jadual: ["M5.5 5.5h13a1.5 1.5 0 0 1 1.5 1.5v11.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5V7a1.5 1.5 0 0 1 1.5-1.5z", "M4 10h16", "M8.5 3.5v4", "M15.5 3.5v4", "M8 14h3"],
    laporan: ["M6 3.5h12v17l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3z", "M9 8h6", "M9 11.5h6", "M9 15h3"],
    peti: ["M20.5 11.6a8.4 8.4 0 0 1-12.3 7.5L3.5 20.5l1.4-4.5A8.4 8.4 0 1 1 20.5 11.6z"],
    latih: ["M12 3.5l1.9 4.8 4.8 1.9-4.8 1.9L12 16.9l-1.9-4.8-4.8-1.9 4.8-1.9z", "M18.5 15.5l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z"],
    pengguna: ["M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z", "M3 20a6 6 0 0 1 12 0", "M15.5 4.6a3.5 3.5 0 0 1 0 6.8", "M21 20a6 6 0 0 0-3.5-5.5"],
    keluar: ["M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4", "M9.5 16.5 5 12l4.5-4.5", "M5 12h10"],
    analisis: ["M4 20h16", "M6.5 16.5v-4", "M11 16.5V8", "M15.5 16.5v-6", "M20 4.5l-4.5 3.5-4-2.5L5 9.5"],
    lagi: ["M4 7h16", "M4 12h16", "M4 17h16"],
    aktiviti: ["M4 19.5h16", "M7 16v-3.5", "M11 16V8.5", "M15 16v-5", "M19 16V5.5", "M17.2 3.6 19 5.5l1.8-1.9"],
    storan: ["M5 6c0-1.4 3.1-2.5 7-2.5s7 1.1 7 2.5-3.1 2.5-7 2.5S5 7.4 5 6z", "M5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6", "M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"],
    jualan: ["M3.5 17.5l5.5-5.5 4 4 7.5-7.5", "M15 8.5h5.5V14"],
    log: ["M4 7.5h12", "M13 4.5l3 3-3 3", "M20 16.5H8", "M11 13.5l-3 3 3 3"],
    cawangan: ["M4 20.5h16", "M6 20.5V8.5l6-4 6 4v12", "M10 20.5v-4.5h4v4.5", "M9.5 11h.01", "M14.5 11h.01"],
  };
  function icon(name, size = 20) {
    const node = document.createElementNS(SVG_NS, "svg");
    const attrs = { viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": 1.75, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" };
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    for (const d of ICONS[name]) {
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", d);
      node.append(path);
    }
    return node;
  }
  window.ikon = icon;
  function make(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "text") node.textContent = v;
      else if (k === "class") node.className = v;
      else node.setAttribute(k, v);
    }
    for (const child of children) if (child) node.append(child);
    return node;
  }

  const onHome = page === "" || page === "index.html";
  const homeView = () => location.hash.slice(1) || "ringkasan";
  const ITEMS = [
    { id: "ringkasan", label: "Ringkasan", href: "./#ringkasan", active: () => onHome && homeView() === "ringkasan" },
    { id: "tindakan", label: "Perlu tindakan", href: "./#tindakan", active: () => onHome && homeView() === "tindakan" },
    { id: "soalan", label: "Soalan tiada FAQ", href: "./#soalan", active: () => onHome && homeView() === "soalan" },
    null,
    { id: "peti", label: "Peti masuk", href: "peti-masuk.html", active: () => page === "peti-masuk.html" },
    { id: "jadual", label: "Jadual doktor", href: "jadual.html", active: () => page === "jadual.html" },
    { id: "jualan", label: "Jualan", href: "jualan.html", active: () => page === "jualan.html", perlu: "bolehLatih" },
    { id: "latih", label: "Latih bot", href: "latih.html", active: () => page === "latih.html", perlu: "bolehLatih" },
    { id: "analisis", label: "Analisis chat", href: "analisis.html", active: () => page === "analisis.html", perlu: "bolehLatih" },
    { id: "log", label: "Log mesej", href: "log-mesej.html", active: () => page === "log-mesej.html", perlu: "bolehLatih" },
    { id: "cawangan", label: "Cawangan", href: "cawangan.html", active: () => page === "cawangan.html", perlu: "bolehAkaun" },
    { id: "pengguna", label: "Pengguna", href: "akaun.html#pengguna", active: () => page === "akaun.html" && location.hash !== "#profil", perlu: "bolehAkaun" },
    { id: "aktiviti", label: "Aktiviti latih bot", href: "aktiviti.html", active: () => page === "aktiviti.html", perlu: "pemilik" },
    { id: "laporan", label: "Laporan kos", href: "laporan.html", active: () => page === "laporan.html", perlu: "pemilik" },
    { id: "storan", label: "Storan & database", href: "storan.html", active: () => page === "storan.html", perlu: "pemilik" },
  ];

  const nav = document.getElementById("menu");
  if (nav) {
    nav.setAttribute("aria-label", "Menu utama");
    const list = make("ul", { class: "menu-list" });
    const pill = make("li", { class: "menu-pill", "aria-hidden": "true" });
    list.append(pill);
    const links = new Map();
    for (const item of ITEMS) {
      if (!item) {
        list.append(make("li", { class: "menu-gap", "aria-hidden": "true" }));
        continue;
      }
      const badge = item.id === "tindakan" ? make("span", { class: "menu-badge", id: "menu-badge", hidden: "" })
        : item.id === "storan" ? make("span", { class: "menu-badge", id: "storan-badge", hidden: "" }) : null;
      const link = make("a", { class: "menu-item", href: item.href, title: item.label }, [icon(item.id), make("span", { class: "menu-label", text: item.label }), badge]);
      links.set(item, link);
      list.append(make("li", item.perlu ? { hidden: "" } : {}, [link]));
    }
    const brand = make("a", { class: "menu-brand", href: "./#ringkasan", title: "chatyclinic" }, [
      make("img", { src: "logo-mark.png", width: "30", height: "30", alt: "" }),
      make("span", {}, [make("strong", { text: "chatyclinic" }), make("small", { text: "Klinik Teratai", id: "menu-klinik" })]),
    ]);
    const foot = make("div", { class: "menu-foot" });
    const pilih = make("select", { class: "menu-cawangan", "aria-label": "Cawangan", title: "Tukar cawangan", hidden: "" });
    nav.replaceChildren(brand, pilih, list, foot);

    // Phones: four pages along the bottom, and "Lagi" for the whole menu as a sheet.
    const PENDEK = { ringkasan: "Ringkasan", tindakan: "Tindakan", peti: "Peti masuk", jadual: "Jadual" };
    const tabs = new Map();
    const tabbar = make("nav", { class: "tabbar", "aria-label": "Menu ringkas" });
    for (const id of Object.keys(PENDEK)) {
      const item = ITEMS.find((i) => i && i.id === id);
      const badge = id === "tindakan" ? make("span", { class: "menu-badge", id: "tab-badge", hidden: "" }) : null;
      const tab = make("a", { class: "tab", href: item.href }, [icon(id, 22), make("span", { text: PENDEK[id] }), badge]);
      tabs.set(item, tab);
      tabbar.append(tab);
    }
    const lagi = make("button", { type: "button", class: "tab", "aria-expanded": "false", "aria-controls": "menu" }, [icon("lagi", 22), make("span", { text: "Lagi" })]);
    const latar = make("div", { class: "menu-latar", "aria-hidden": "true" });
    tabbar.append(lagi);
    document.body.append(latar, tabbar);
    const sheet = (open) => {
      nav.classList.toggle("open", open);
      latar.classList.toggle("on", open);
      lagi.setAttribute("aria-expanded", String(open));
      if (open) nav.querySelector(".menu-item[aria-current='page'], .menu-item")?.focus({ preventScroll: true });
    };
    lagi.addEventListener("click", () => sheet(!nav.classList.contains("open")));
    latar.addEventListener("click", () => sheet(false));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && nav.classList.contains("open")) { sheet(false); lagi.focus(); } });
    nav.addEventListener("click", (e) => { if (e.target.closest("a")) sheet(false); });

    // Branch switcher: shown when there is more than one branch.
    const pendek = (nama) => nama.replace(/klinik|al-fatih|fatih|setia/gi, " ").replace(/\s+/g, " ").trim() || nama;
    realFetch("api/cawangan", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((data) => {
      if (!data) return;
      const senarai = data.senarai ?? [];
      const kini = senarai.find((c) => c.id === cawangan);
      if (!kini) {
        // A branch that was removed: back to the main one.
        localStorage.removeItem("cawangan");
        if (cawangan !== UTAMA) location.reload();
        return;
      }
      window.namaCawangan = kini.nama;
      document.getElementById("menu-klinik").textContent = pendek(kini.nama);
      document.dispatchEvent(new CustomEvent("cawangan", { detail: kini }));
      if (senarai.length < 2) return;
      pilih.replaceChildren(...senarai.map((c) => make("option", { value: c.id, text: pendek(c.nama) })));
      pilih.value = cawangan;
      pilih.hidden = false;
      pilih.addEventListener("change", () => {
        if (pilih.value === UTAMA) localStorage.removeItem("cawangan");
        else localStorage.setItem("cawangan", pilih.value);
        location.reload();
      });
    }).catch(() => {});

    // Marks the current page; the pill slides to it.
    const place = () => {
      let current = null;
      for (const [item, link] of links) {
        const on = item.active();
        if (on) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
        if (on && !link.parentElement.hidden) current = link.parentElement;
      }
      for (const [item, tab] of tabs) {
        if (item.active()) tab.setAttribute("aria-current", "page");
        else tab.removeAttribute("aria-current");
      }
      pill.classList.toggle("on", Boolean(current));
      if (current) {
        pill.style.transform = `translateY(${current.offsetTop}px)`;
        pill.style.height = `${current.offsetHeight}px`;
      }
      const user = foot.querySelector(".menu-user");
      if (user && page === "akaun.html" && location.hash === "#profil") user.setAttribute("aria-current", "page");
      else if (user) user.removeAttribute("aria-current");
    };
    place();
    requestAnimationFrame(() => requestAnimationFrame(() => pill.classList.add("ready")));
    window.addEventListener("hashchange", place);
    window.addEventListener("resize", place);

    window.saya.then((me) => {
      if (!me) return;
      for (const [item, link] of links) if (item.perlu) link.parentElement.hidden = !me[item.perlu];
      // Storage needs attention: a "!" on the menu, and on "Lagi" on phones.
      const storan = document.getElementById("storan-badge");
      if (storan && me.storan && me.storan !== "ok") {
        storan.textContent = "!";
        storan.hidden = false;
        storan.parentElement.setAttribute("aria-label", `Storan & database: ${me.storan === "kritikal" ? "perlu dikosongkan sekarang" : "hampir penuh"}`);
        storan.parentElement.title = me.storan === "kritikal" ? "Storan perlu dikosongkan sekarang" : "Storan hampir penuh";
        if (!document.getElementById("lagi-badge")) lagi.append(make("span", { class: "menu-badge", id: "lagi-badge", text: "!" }));
      }
      if (me.logMasuk) {
        const initials = me.nama.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
        const user = make("a", { class: "menu-user", href: "akaun.html#profil", title: "Profil saya" }, [
          make("span", { class: "avatar-mini", text: initials || "?", "aria-hidden": "true" }),
          make("span", {}, [make("strong", { text: me.nama }), make("small", { text: window.namaPeranan(me) })]),
        ]);
        const out = make("button", { type: "button", class: "menu-out", title: "Keluar", "aria-label": "Keluar" }, [icon("keluar", 18)]);
        out.addEventListener("click", async () => {
          await realFetch("api/keluar", { method: "POST" });
          location.href = "login.html";
        });
        foot.replaceChildren(user, out);
      }
      place();
    });
  }

  /** Open staff cases in the last 30 days, shown on the menu. Pages call it again after ticking a case. */
  window.kemasMenu = async () => {
    const badge = document.getElementById("menu-badge");
    const tabBadge = document.getElementById("tab-badge");
    if (!badge) return;
    try {
      const response = await window.fetch("api/stats?range=30d", { cache: "no-store" });
      if (!response.ok) return;
      const open = (await response.json()).flagged.filter((row) => !row.status?.selesai).length;
      badge.textContent = open > 99 ? "99+" : String(open);
      badge.hidden = open === 0;
      if (tabBadge) {
        tabBadge.textContent = badge.textContent;
        tabBadge.hidden = badge.hidden;
      }
      badge.parentElement.setAttribute("aria-label", `Perlu tindakan, ${open} belum selesai`);
    } catch {
      // Only a hint; the list itself is on the dashboard.
    }
  };
  window.kemasMenu();

  window.saya.then((me) => {
    if (!me) return;
    for (const node of document.querySelectorAll('[data-perlu="latih"]')) node.hidden = !me.bolehLatih;
    for (const node of document.querySelectorAll('[data-perlu="akaun"]')) node.hidden = !me.bolehAkaun;
  });
})();
