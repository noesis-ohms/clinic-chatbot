// Shared by every signed-in page: sends the browser to the login page when the session has ended,
// shows who is signed in (in #user-slot), and hides what this role may not use ([data-perlu="latih"|"akaun"]).
"use strict";

(() => {
  const page = location.pathname.split("/").pop() || "";
  const toLogin = () => {
    location.href = `login.html${page && page !== "login.html" ? `?ke=${encodeURIComponent(page + location.hash)}` : ""}`;
  };
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const response = await realFetch(input, init);
    if (response.status === 401 && String(input).startsWith("api/")) toLogin();
    return response;
  };

  const PERANAN = { masteradmin: "Master admin", manager: "Pengurus", staff: "Staf" };
  window.saya = realFetch("api/saya", { cache: "no-store" }).then(async (response) => {
    if (response.status === 401) {
      toLogin();
      return null;
    }
    return response.ok ? response.json() : null;
  }).catch(() => null);

  window.saya.then((me) => {
    if (!me) return;
    for (const node of document.querySelectorAll('[data-perlu="latih"]')) node.hidden = !me.bolehLatih;
    for (const node of document.querySelectorAll('[data-perlu="akaun"]')) node.hidden = !me.bolehAkaun;
    const slot = document.getElementById("user-slot");
    if (!slot || !me.logMasuk) return;
    const link = document.createElement("a");
    link.href = "akaun.html";
    link.className = "user-link";
    link.textContent = `${me.nama} · ${PERANAN[me.peranan] ?? me.peranan}`;
    const out = document.createElement("button");
    out.type = "button";
    out.className = "user-out";
    out.textContent = "Keluar";
    out.addEventListener("click", async () => {
      await realFetch("api/keluar", { method: "POST" });
      location.href = "login.html";
    });
    slot.replaceChildren(link, out);
  });
})();
