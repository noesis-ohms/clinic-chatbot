// Peti masuk: staff read and answer patients' WhatsApp chats. Talks to api/inbox (relative, so it works under /dashboard/).
// Every message is inserted with textContent, never as HTML.
"use strict";

const LIST_MS = 4000;
const CHAT_MS = 3000;
const SVG_NS = "http://www.w3.org/2000/svg";
const TZ = "Asia/Kuala_Lumpur";
const timeFormat = new Intl.DateTimeFormat("ms-MY", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dateFormat = new Intl.DateTimeFormat("ms-MY", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" });
const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });

const $ = (id) => document.getElementById(id);
const state = { chats: [], open: null, chat: null, signature: "", sending: false };

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

function displayName(chat) {
  return chat.nama || formatPhone(chat.phone);
}

function formatPhone(phone) {
  return phone.startsWith("60") ? `+60 ${phone.slice(2, 4)}-${phone.slice(4, 7)} ${phone.slice(7)}` : `+${phone}`;
}

function avatar(chat) {
  const node = el("span", { class: "avatar", "aria-hidden": "true", text: (chat.nama || "#").trim().charAt(0).toUpperCase() || "#" });
  let hash = 0;
  for (const char of chat.phone) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  node.style.background = `hsl(${hash} 32% 58%)`; // set through CSSOM: the page's CSP blocks style attributes
  return node;
}

function shortWhen(iso) {
  const date = new Date(iso);
  const today = dayKey.format(new Date());
  const yesterday = dayKey.format(new Date(Date.now() - 86_400_000));
  const key = dayKey.format(date);
  if (key === today) return timeFormat.format(date);
  if (key === yesterday) return "Semalam";
  return dateFormat.format(date);
}

function dayLabel(iso) {
  const key = dayKey.format(new Date(iso));
  if (key === dayKey.format(new Date())) return "Hari ini";
  if (key === dayKey.format(new Date(Date.now() - 86_400_000))) return "Semalam";
  return dateFormat.format(new Date(iso));
}

/** WhatsApp-style ticks: one for sent, two for delivered, two coloured for read. */
function ticks(tanda) {
  if (tanda === "gagal") return el("span", { class: "failed", text: "! Gagal" });
  const icon = document.createElementNS(SVG_NS, "svg");
  icon.setAttribute("viewBox", "0 0 16 11");
  icon.setAttribute("class", tanda === "dibaca" ? "ticks read" : "ticks");
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", tanda === "dibaca" ? "Dibaca" : tanda === "sampai" ? "Sampai" : "Dihantar");
  const paths = tanda === "dibaca" || tanda === "sampai" ? ["M1 6l3 3 6-7", "M6 9l1 1 6-8"] : ["M3 6l3 3 6-7"];
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    icon.append(path);
  }
  return icon;
}

// ---------- Chat list ----------

function renderList() {
  const query = $("search").value.trim().toLowerCase();
  const chats = state.chats.filter((c) => !query || c.nama.toLowerCase().includes(query) || c.phone.includes(query.replace(/\D/g, "") || "\u0000"));
  const list = $("chat-list");
  if (!chats.length) {
    list.replaceChildren(el("li", { class: "empty-list", text: state.chats.length ? "Tiada chat sepadan." : "Belum ada chat. Mesej WhatsApp pesakit akan muncul di sini." }));
  } else {
    list.replaceChildren(...chats.map((chat) => {
      const last = chat.akhir;
      const preview = el("span", { class: "preview" }, [
        last && last.dari !== "pesakit" ? ticks(last.tanda) : null,
        last && last.dari !== "pesakit" ? el("span", { text: last.dari === "bot" ? "Bot:" : "Staf:" }) : null,
        el("span", { text: last ? last.teks : "" }),
      ]);
      const item = el("li", {
        class: chat.belumBaca ? "chat-item unread" : "chat-item",
        tabindex: "0",
        role: "button",
        "aria-current": String(chat.phone === state.open),
        "aria-label": `${displayName(chat)}${chat.belumBaca ? `, ${chat.belumBaca} belum dibaca` : ""}`,
      }, [
        avatar(chat),
        el("span", { class: "name", text: displayName(chat) }),
        el("span", { class: "time", text: last ? shortWhen(last.ts) : "" }),
        preview,
        el("span", { class: "meta" }, [
          chat.stafAktif ? el("span", { class: "pill", text: "Staf" }) : null,
          chat.belumBaca ? el("span", { class: "badge", text: String(chat.belumBaca) }) : null,
        ]),
      ]);
      item.addEventListener("click", () => openChat(chat.phone));
      item.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openChat(chat.phone);
        }
      });
      return item;
    }));
  }
  const unread = state.chats.reduce((sum, c) => sum + (c.belumBaca ? 1 : 0), 0);
  document.title = `${unread ? `(${unread}) ` : ""}Peti masuk · Chatbot klinik`;
}

async function loadList() {
  try {
    const response = await fetch("api/inbox", { cache: "no-store" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.ralat || `HTTP ${response.status}`);
    state.chats = data.chats;
    $("list-error").hidden = true;
    renderList();
  } catch (error) {
    $("list-error").textContent = error.message;
    $("list-error").hidden = false;
  }
}

// ---------- One chat ----------

function renderChat() {
  const chat = state.chat;
  if (!chat) return;
  $("chat-name").textContent = displayName(chat);
  $("chat-phone").textContent = chat.nama ? formatPhone(chat.phone) : "WhatsApp";
  $("chat-avatar").replaceWith(Object.assign(avatar(chat), { id: "chat-avatar" }));
  $("chat-mode").textContent = chat.stafAktif ? "Staf sedang balas · bot berhenti" : "Bot sedang menjawab";
  $("chat-mode").className = chat.stafAktif ? "mode staff" : "mode";
  $("toggle-mode").textContent = chat.stafAktif ? "Serah kepada bot" : "Ambil alih";
  $("composer").hidden = !chat.bolehBalas;
  $("closed").hidden = chat.bolehBalas;

  // Redraw the messages only when something changed, so reading and selecting text are not disturbed.
  const signature = chat.mesej.map((m) => `${m.id}:${m.tanda ?? ""}`).join("|");
  if (signature === state.signature) return;
  const box = $("messages");
  const atBottom = !state.signature || box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  state.signature = signature;

  const nodes = [];
  let lastDay = "";
  let lastFrom = "";
  for (const m of chat.mesej) {
    const day = dayKey.format(new Date(m.ts));
    if (day !== lastDay) {
      nodes.push(el("div", { class: "day", text: dayLabel(m.ts) }));
      lastDay = day;
      lastFrom = "";
    }
    const out = m.dari !== "pesakit";
    const from = `${m.dari}:${m.oleh ?? ""}`;
    const first = from !== lastFrom;
    lastFrom = from;
    nodes.push(el("div", { class: `bubble ${out ? "out" : "in"} ${m.dari}${first ? " first" : ""}` }, [
      out && first ? el("span", { class: "who", text: m.dari === "bot" ? "Bot" : m.oleh ? `Staf · ${m.oleh}` : "Staf" }) : null,
      el("span", { text: m.teks }),
      el("span", { class: "stamp" }, [el("span", { text: timeFormat.format(new Date(m.ts)) }), out ? ticks(m.tanda) : null]),
    ]));
  }
  box.replaceChildren(...nodes);
  if (atBottom) box.scrollTop = box.scrollHeight;
}

async function post(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Dashboard": "1" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.ralat || `HTTP ${response.status}`);
  return data;
}

function chatError(text) {
  $("chat-error").textContent = text;
  $("chat-error").hidden = !text;
}

async function loadChat() {
  const phone = state.open;
  if (!phone) return;
  try {
    const response = await fetch(`api/inbox/${phone}`, { cache: "no-store" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.ralat || `HTTP ${response.status}`);
    if (phone !== state.open) return;
    const hadUnread = state.chats.find((c) => c.phone === phone)?.belumBaca;
    state.chat = data;
    renderChat();
    if (data.belumBaca || hadUnread) {
      await post(`api/inbox/${phone}/baca`, {}).catch(() => {});
      const item = state.chats.find((c) => c.phone === phone);
      if (item) item.belumBaca = 0;
      renderList();
    }
  } catch (error) {
    chatError(error.message);
  }
}

function openChat(phone) {
  if (state.open !== phone) {
    state.open = phone;
    state.chat = null;
    state.signature = "";
    $("messages").replaceChildren();
    $("text").value = "";
    chatError("");
  }
  $("empty-pane").hidden = true;
  $("chat").hidden = false;
  $("app").classList.add("open");
  history.replaceState(null, "", `#${phone}`);
  renderList();
  // On a phone, opening the keyboard at once hides the chat, so focus only on bigger screens.
  loadChat().then(() => { if (matchMedia("(min-width: 761px)").matches) $("text").focus({ preventScroll: true }); });
}

$("close-chat").addEventListener("click", () => {
  $("app").classList.remove("open");
  state.open = null;
  history.replaceState(null, "", location.pathname + location.search);
  renderList();
});

$("toggle-mode").addEventListener("click", async () => {
  if (!state.chat) return;
  try {
    await post(`api/inbox/${state.open}/ambil`, { staf: !state.chat.stafAktif });
    await loadChat();
    await loadList();
  } catch (error) {
    chatError(error.message);
  }
});

function grow() {
  const box = $("text");
  box.style.height = "auto";
  box.style.height = `${Math.min(box.scrollHeight, 140)}px`;
}
$("text").addEventListener("input", grow);
$("text").addEventListener("keydown", (event) => {
  // Enter sends, Shift+Enter starts a new line (as in WhatsApp on a computer).
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $("composer").requestSubmit();
  }
});

$("composer").addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = $("text").value.trim();
  if (!text || state.sending || !state.open) return;
  state.sending = true;
  $("send").disabled = true;
  chatError("");
  try {
    await post(`api/inbox/${state.open}/hantar`, { teks: text });
    $("text").value = "";
    grow();
    state.signature = "x"; // force a redraw and scroll to the new message
    await loadChat();
    $("messages").scrollTop = $("messages").scrollHeight;
    loadList();
  } catch (error) {
    chatError(error.message);
  } finally {
    state.sending = false;
    $("send").disabled = false;
    $("text").focus();
  }
});

$("search").addEventListener("input", renderList);

loadList().then(() => {
  const phone = location.hash.slice(1);
  if (/^\d{6,20}$/.test(phone)) openChat(phone);
});
setInterval(loadList, LIST_MS);
setInterval(loadChat, CHAT_MS);
