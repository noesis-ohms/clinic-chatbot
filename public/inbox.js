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
const state = { chats: [], open: null, chat: null, signature: "", sending: false, ejen: [], aliran: null, myr: 4.3, tapis: "semua" };

// Chat labels, the same list as LABEL_CHAT in src/inbox.ts. Each has a dot colour; the name is always shown with it.
const LABELS = ["Pesakit baru", "Temujanji", "Susulan", "Harga", "Aduan", "Penting", "Selesai"];
const labelClass = (label) => `lbl lbl-${LABELS.indexOf(label)}`;
const labelChip = (label) => el("span", { class: labelClass(label), text: label });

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
  // Someone on a WhatsApp username who hides their number: Meta gives only an id.
  if (!/^\d+$/.test(phone)) return "Pengguna username WhatsApp";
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
  const t = state.tapis;
  const chats = state.chats
    .filter((c) => !query || c.nama.toLowerCase().includes(query) || c.phone.includes(query.replace(/\D/g, "") || "\u0000"))
    .filter((c) => t === "semua" || (t === "belum" ? c.belumBaca > 0 : t === "pin" ? c.pin : c.label.includes(t)));
  renderFilters();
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
      if (chat.sedang) preview.replaceChildren(el("span", { class: "menaip", text: `${chat.sedang.nama || "Bot"} sedang menaip…` }));
      const item = el("li", {
        class: chat.belumBaca ? "chat-item unread" : "chat-item",
        tabindex: "0",
        role: "button",
        "aria-current": String(chat.phone === state.open),
        "aria-label": `${displayName(chat)}${chat.belumBaca ? `, ${chat.belumBaca} belum dibaca` : ""}`,
      }, [
        avatar(chat),
        el("span", { class: "name" }, [
          chat.pin ? el("span", { class: "pinned", text: "📌", title: "Dipin", "aria-label": "Dipin" }) : null,
          document.createTextNode(displayName(chat)),
        ]),
        el("span", { class: "time", text: last ? shortWhen(last.ts) : "" }),
        preview,
        el("span", { class: "meta" }, [
          chat.label[0] ? labelChip(chat.label[0]) : null,
          chat.label.length > 1 ? el("span", { class: "lbl-lagi", text: `+${chat.label.length - 1}`, title: chat.label.slice(1).join(", ") }) : null,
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
  document.title = `${unread ? `(${unread}) ` : ""}Peti masuk · chatyclinic`;
}

function renderFilters() {
  const ada = new Set(state.chats.flatMap((c) => c.label));
  const pilihan = [["semua", "Semua"], ["belum", "Belum dibaca"], ["pin", "Dipin"], ...LABELS.filter((l) => ada.has(l)).map((l) => [l, l])];
  if (!pilihan.some(([k]) => k === state.tapis)) state.tapis = "semua";
  const key = pilihan.map(([k]) => k).join("|") + `#${state.tapis}`;
  if ($("filters").dataset.key === key) return;
  $("filters").dataset.key = key;
  $("filters").replaceChildren(...pilihan.map(([k, nama]) => {
    const b = el("button", { type: "button", class: LABELS.includes(k) ? `filter ${labelClass(k)}` : "filter", "aria-pressed": String(state.tapis === k), text: nama });
    b.addEventListener("click", () => { state.tapis = k; renderList(); });
    return b;
  }));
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
  const sambung = chat.stafAktif && chat.stafHingga ? new Date(chat.stafHingga) : null;
  $("chat-mode").textContent = sambung
    ? `Staf sedang balas · bot sambung sendiri pukul ${sambung.toLocaleTimeString("ms-MY", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`
    : "Bot sedang menjawab";
  $("chat-mode").className = chat.stafAktif ? "mode staff" : "mode";
  $("toggle-mode").textContent = chat.stafAktif ? "Serah kepada bot" : "Ambil alih";
  $("pin").setAttribute("aria-pressed", String(chat.pin === true));
  $("pin").title = chat.pin ? "Nyahpin chat" : "Pin chat";
  const label = chat.label ?? [];
  $("chat-labels").hidden = !label.length;
  $("chat-labels").replaceChildren(...label.map(labelChip));
  if ($("label-menu").hidden) renderLabelMenu(label);
  $("composer").hidden = !chat.bolehBalas;
  $("closed").hidden = chat.bolehBalas;
  if (!chat.bolehBalas) tutupTray();

  renderSedang(chat.sedang);

  // Redraw the messages only when something changed, so reading and selecting text are not disturbed.
  const signature = chat.mesej.map((m) => `${m.id}:${m.tanda ?? ""}:${m.reaksi?.pesakit ?? ""}${m.reaksi?.staf ?? ""}`).join("|");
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
    let aliran = null;
    if (m.jejak) {
      aliran = el("button", { type: "button", class: "lihat-aliran", text: `${m.jejak.ejen.nama} · lihat aliran` });
      aliran.addEventListener("click", () => bukaAliran(m));
    }
    const who = m.dari === "bot" ? (m.jejak ? `Bot · ${m.jejak.ejen.nama}` : "Bot") : m.oleh ? `Staf · ${m.oleh}` : "Staf";
    // A sticker stands on its own, as in WhatsApp; a message of only a few emoji is shown big.
    const pelekat = m.pelekat || (m.teks === "[Pelekat]" && !m.gambar);
    const teks = m.gambar ? m.teks.replace(/^\[Gambar\] ?/, "") : pelekat ? "" : m.teks;
    const besar = !m.gambar && !pelekat && emojiSahaja(teks);
    const kelas = `bubble ${out ? "out" : "in"} ${m.dari}${first ? " first" : ""}${pelekat ? " bubble-pelekat" : ""}${besar ? " emoji-besar" : ""}${m.reaksi ? " ada-reaksi" : ""}`;
    const bubble = el("div", { class: kelas }, [
      out && first ? el("span", { class: "who", text: who }) : null,
      m.gambar ? gambarNode(m.gambar, out ? "Gambar yang dihantar" : "Gambar daripada pesakit") : null,
      pelekat ? pelekatNode(m, out) : null,
      teks ? el("span", { class: "isi", text: teks }) : null,
      aliran,
      el("span", { class: "stamp" }, [el("span", { text: timeFormat.format(new Date(m.ts)) }), out ? ticks(m.tanda) : null]),
      m.reaksi ? el("span", { class: "reaksi", title: reaksiTajuk(m.reaksi) }, [...new Set([m.reaksi.pesakit, m.reaksi.staf].filter(Boolean))].map((e) => el("span", { text: e }))) : null,
    ]);
    if (m.waId && m.tanda !== "gagal" && state.chat.bolehBalas) {
      const react = el("button", { type: "button", class: "react-btn", "aria-label": "Beri reaksi", title: "Beri reaksi", text: "☺" });
      react.addEventListener("click", (event) => { event.stopPropagation(); bukaReaksi(m, react); });
      bubble.append(react);
    }
    nodes.push(bubble);
  }
  box.replaceChildren(...nodes);
  if (atBottom) box.scrollTop = box.scrollHeight;
}

const cawQ = () => (window.cawanganKini && window.cawanganKini !== "teratai" ? `?cawangan=${encodeURIComponent(window.cawanganKini)}` : "");

/** A picture in the chat, from the dashboard (kept 7 days). Opens full size in a new tab. */
function gambarNode(id, alt = "Gambar daripada pesakit") {
  const src = `api/inbox/media/${id}${cawQ()}`;
  const img = el("img", { class: "gambar", src, alt, loading: "lazy" });
  const link = el("a", { class: "gambar-link", href: src, target: "_blank", rel: "noopener" }, [img]);
  img.addEventListener("error", () => link.replaceWith(el("span", { class: "gambar-tiada", text: "Gambar sudah dipadam (disimpan 7 hari sahaja)." })));
  return link;
}

/** A sticker in the chat. A patient's can be kept for the clinic's own stickers. */
function pelekatNode(m, out) {
  if (!m.pelekat) return el("span", { class: "gambar-tiada", text: "Pelekat" });
  const img = el("img", { class: "pelekat", src: `api/inbox/media/${m.pelekat}${cawQ()}`, alt: "Pelekat", loading: "lazy" });
  const box = el("span", { class: "pelekat-wrap" }, [img]);
  img.addEventListener("error", () => img.replaceWith(el("span", { class: "gambar-tiada", text: "Pelekat sudah dipadam (disimpan 7 hari sahaja)." })));
  if (!out) {
    const simpan = el("button", { type: "button", class: "simpan-pelekat", text: "+ Simpan pelekat" });
    simpan.addEventListener("click", async () => {
      simpan.disabled = true;
      try {
        await post("api/inbox/pelekat", { media: m.pelekat });
        simpan.textContent = "Disimpan ✓";
        pelekatSenarai = null;
      } catch (error) {
        chatError(error.message);
        simpan.disabled = false;
      }
    });
    box.append(simpan);
  }
  return box;
}

/** True for a short message of emoji only, as WhatsApp shows big. */
function emojiSahaja(teks) {
  const t = teks.trim();
  if (!t || t.length > 24 || /[\p{L}\p{N}]/u.test(t.replace(/[#*0-9]\ufe0f?\u20e3/gu, ""))) return false;
  if (!/^[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0f\u20e3\s]+$/u.test(t)) return false;
  const kira = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(t)].filter((x) => x.segment.trim()).length;
  return kira <= 3;
}

function reaksiTajuk(r) {
  return [r.pesakit ? `Pesakit: ${r.pesakit}` : "", r.staf ? `Staf: ${r.staf}` : ""].filter(Boolean).join(" · ");
}

// ---------- Reactions ----------

const REAKSI = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
let reaksiUntuk = null;
function bukaReaksi(m, butang) {
  const menu = $("reaksi-menu");
  reaksiUntuk = m;
  const pilih = (emoji) => async () => {
    tutupReaksi();
    try {
      await post(`api/inbox/${state.open}/reaksi`, { mesej: m.id, emoji });
      state.signature = "x";
      await loadChat();
    } catch (error) {
      chatError(error.message);
    }
  };
  menu.replaceChildren(...REAKSI.map((e) => {
    const b = el("button", { type: "button", role: "menuitem", class: m.reaksi?.staf === e ? "dipilih" : "", text: e, "aria-label": `Reaksi ${e}` });
    b.addEventListener("click", pilih(m.reaksi?.staf === e ? "" : e));
    return b;
  }), ...(m.reaksi?.staf ? [Object.assign(el("button", { type: "button", role: "menuitem", class: "buang", text: "Buang" }), { onclick: pilih("") })] : []));
  menu.hidden = false;
  const r = butang.getBoundingClientRect();
  const w = menu.offsetWidth;
  menu.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
  menu.style.top = `${r.top - menu.offsetHeight - 6 < 8 ? r.bottom + 6 : r.top - menu.offsetHeight - 6}px`;
  menu.querySelector("button")?.focus();
}
function tutupReaksi() {
  $("reaksi-menu").hidden = true;
  reaksiUntuk = null;
}
$("reaksi-menu").addEventListener("click", (event) => event.stopPropagation());
document.addEventListener("click", tutupReaksi);
document.addEventListener("keydown", (event) => { if (event.key === "Escape") tutupReaksi(); });
$("messages").addEventListener("scroll", () => { if (reaksiUntuk) tutupReaksi(); });

// ---------- Emoji and stickers ----------

const EMOJI = [
  ["Senyum", "😀 😃 😄 😁 😊 🙂 😉 😍 🥰 😘 😅 😂 🤣 🥲 😇 🤗 🤭 🤔 😐 😶 🙄 😏 😌 😴 😷 🤒 🤕 🤧 🥵 🥶 😵 🤯 🥳 😎 🤓 😕 😟 😮 😯 😲 😳 🥺 😢 😭 😱 😖 😣 😞 😓 😩 😫 😤 😡"],
  ["Tangan", "👍 👎 👌 ✌️ 🤞 🤟 👋 🤚 ✋ 🖐️ 👏 🙌 👐 🤲 🙏 🤝 💪 ☝️ 👆 👇 👈 👉 ✍️ 🫶"],
  ["Kesihatan", "🏥 🩺 💊 💉 🩹 🩸 🌡️ 🦷 👶 🤰 🧑‍⚕️ 👩‍⚕️ 👨‍⚕️ 🧪 🔬 🩻 🦴 🧠 🫀 🫁 👁️ 🚑 ♿ 🧴 😷"],
  ["Hati", "❤️ 🧡 💛 💚 💙 💜 🤍 🤎 🖤 💕 💞 💓 💗 💖 💝 💐 🌹 🌸 🌷 🌻"],
  ["Simbol", "✅ ☑️ ✔️ ❌ ⚠️ ❗ ❓ ⭐ 🌟 ✨ 🔥 🎉 🎊 🎁 📅 🗓️ ⏰ ⏳ 📍 🗺️ 📞 📱 💬 📝 📄 📋 💳 💵 🆗 🆕 🔔 👀"],
  ["Lain-lain", "☀️ 🌤️ 🌧️ 🌙 ☕ 🍵 🥤 🍎 🍌 🍉 🍲 🍪 🚗 🛵 🏠 🕌 🤲 🇲🇾"],
];
const KERAP = "emoji-kerap";
const kerap = () => { try { return JSON.parse(localStorage.getItem(KERAP) || "[]").slice(0, 16); } catch { return []; } };
function simpanKerap(e) {
  try { localStorage.setItem(KERAP, JSON.stringify([e, ...kerap().filter((x) => x !== e)].slice(0, 16))); } catch { /* private mode */ }
}

function sisip(teks) {
  const box = $("text");
  const mula = box.selectionStart ?? box.value.length;
  const akhir = box.selectionEnd ?? mula;
  box.setRangeText(teks, mula, akhir, "end");
  grow();
  if (matchMedia("(pointer: fine)").matches) box.focus();
}

function lukisEmoji() {
  const kumpulan = [...(kerap().length ? [["Kerap digunakan", kerap()]] : []), ...EMOJI.map(([n, e]) => [n, e.split(" ")])];
  $("tray-emoji").replaceChildren(...kumpulan.flatMap(([nama, senarai]) => [
    el("p", { class: "tray-tajuk", text: nama }),
    el("div", { class: "emoji-grid" }, senarai.map((e) => {
      const b = el("button", { type: "button", class: "emoji", text: e, "aria-label": e });
      b.addEventListener("click", () => { sisip(e); simpanKerap(e); });
      return b;
    })),
  ]));
}

let pelekatSenarai = null;
let urusPelekat = false;
async function lukisPelekat() {
  const tempat = $("tray-pelekat");
  if (!pelekatSenarai) {
    tempat.replaceChildren(el("p", { class: "tray-nota", text: "Memuatkan…" }));
    try {
      const r = await fetch("api/inbox/pelekat", { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.ralat || `HTTP ${r.status}`);
      pelekatSenarai = d.pelekat ?? [];
    } catch (error) {
      tempat.replaceChildren(el("p", { class: "tray-nota", text: error.message }));
      return;
    }
  }
  const tambah = el("button", { type: "button", class: "pelekat-tambah", title: "Tambah pelekat daripada gambar" }, [el("span", { text: "+" }), el("small", { text: "Tambah" })]);
  tambah.addEventListener("click", () => $("pelekat-fail").click());
  const tiles = pelekatSenarai.map((id) => {
    const b = el("button", { type: "button", class: "pelekat-tile", "aria-label": urusPelekat ? "Buang pelekat" : "Hantar pelekat" }, [
      el("img", { src: `api/inbox/pelekat/${id}`, alt: "", loading: "lazy" }),
      urusPelekat ? el("span", { class: "pelekat-x", text: "✕" }) : null,
    ]);
    b.addEventListener("click", async () => {
      if (urusPelekat) {
        if (!confirm("Buang pelekat ini?")) return;
        try { await post(`api/inbox/pelekat/${id}/buang`, {}); pelekatSenarai = null; await lukisPelekat(); } catch (error) { chatError(error.message); }
        return;
      }
      await hantarSesuatu(`api/inbox/${state.open}/pelekat`, { id });
      tutupTray();
    });
    return b;
  });
  const urus = el("button", { type: "button", class: "btn kecil", text: urusPelekat ? "Siap" : "Urus" });
  urus.addEventListener("click", () => { urusPelekat = !urusPelekat; void lukisPelekat(); });
  tempat.replaceChildren(...[
    el("div", { class: "tray-baris" }, [el("p", { class: "tray-tajuk", text: `Pelekat klinik (${pelekatSenarai.length})` }), pelekatSenarai.length ? urus : null]),
    el("div", { class: "pelekat-grid" }, [tambah, ...tiles]),
    pelekatSenarai.length ? null : el("p", { class: "tray-nota", text: "Belum ada pelekat. Tekan Tambah untuk jadikan gambar sebagai pelekat, atau Simpan pelekat yang pesakit hantar." }),
  ].filter(Boolean));
}
const pelekatFail = el("input", { type: "file", id: "pelekat-fail", accept: "image/jpeg,image/png,image/webp,image/gif", class: "sorok" });
document.body.append(pelekatFail);
pelekatFail.addEventListener("change", async () => {
  const file = pelekatFail.files?.[0];
  pelekatFail.value = "";
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) return chatError("Gambar terlalu besar (had 5 MB).");
  try {
    await post("api/inbox/pelekat", { data: await base64(file) });
    pelekatSenarai = null;
    await lukisPelekat();
  } catch (error) {
    chatError(error.message);
  }
});

function bukaTab(nama) {
  for (const b of document.querySelectorAll(".tray-tabs button")) b.setAttribute("aria-selected", String(b.dataset.tray === nama));
  $("tray-emoji").hidden = nama !== "emoji";
  $("tray-pelekat").hidden = nama !== "pelekat";
  if (nama === "pelekat") void lukisPelekat();
  else lukisEmoji();
}
for (const b of document.querySelectorAll(".tray-tabs button")) b.addEventListener("click", () => bukaTab(b.dataset.tray));
function tutupTray() {
  $("tray").hidden = true;
  $("emoji-btn").setAttribute("aria-expanded", "false");
}
$("emoji-btn").addEventListener("click", () => {
  const buka = $("tray").hidden;
  $("tray").hidden = !buka;
  $("emoji-btn").setAttribute("aria-expanded", String(buka));
  if (buka) bukaTab(document.querySelector(".tray-tabs [aria-selected=true]")?.dataset.tray ?? "emoji");
});

// ---------- Sending a picture ----------

function base64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Fail tak dapat dibaca."));
    reader.readAsDataURL(file);
  });
}

/** Sends a picture, sticker or reaction, then shows the chat with it. */
async function hantarSesuatu(path, body) {
  if (state.sending || !state.open) return false;
  state.sending = true;
  chatError("");
  try {
    await post(path, body);
    state.signature = "x";
    await loadChat();
    $("messages").scrollTop = $("messages").scrollHeight;
    loadList();
    return true;
  } catch (error) {
    chatError(error.message);
    return false;
  } finally {
    state.sending = false;
  }
}

let gambarDipilih = null;
let gambarUrl = "";
function pilihGambar(file) {
  if (!file || !file.type.startsWith("image/")) return;
  if (file.size > 5 * 1024 * 1024) return chatError("Gambar terlalu besar (had 5 MB).");
  gambarDipilih = file;
  if (gambarUrl) URL.revokeObjectURL(gambarUrl);
  gambarUrl = URL.createObjectURL(file);
  $("hg-img").src = gambarUrl;
  $("hg-kapsyen").value = $("text").value.trim();
  $("hg-msg").hidden = true;
  $("hantar-gambar").showModal();
  $("hg-kapsyen").focus();
}
$("lampir").addEventListener("click", () => $("gambar-fail").click());
$("gambar-fail").addEventListener("change", () => { pilihGambar($("gambar-fail").files?.[0]); $("gambar-fail").value = ""; });
$("hg-tutup").addEventListener("click", () => $("hantar-gambar").close());
$("hantar-gambar").addEventListener("close", () => { gambarDipilih = null; });
$("hg-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!gambarDipilih) return;
  const butang = $("hg-hantar");
  butang.disabled = true;
  $("hg-msg").textContent = "Menghantar…";
  $("hg-msg").className = "hg-msg";
  $("hg-msg").hidden = false;
  try {
    const kapsyen = $("hg-kapsyen").value.trim();
    const ok = await hantarSesuatu(`api/inbox/${state.open}/gambar`, { data: await base64(gambarDipilih), kapsyen });
    if (ok) {
      if (kapsyen && kapsyen === $("text").value.trim()) { $("text").value = ""; grow(); }
      $("hantar-gambar").close();
    } else {
      $("hg-msg").textContent = $("chat-error").textContent;
      $("hg-msg").className = "hg-msg ralat";
    }
  } finally {
    butang.disabled = false;
  }
});
// A picture pasted into the message box, or dropped on the chat, opens the same preview.
$("text").addEventListener("paste", (event) => {
  const file = [...(event.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
  if (file && state.chat?.bolehBalas) { event.preventDefault(); pilihGambar(file); }
});
$("chat").addEventListener("dragover", (event) => { if (state.chat?.bolehBalas && event.dataTransfer?.types.includes("Files")) event.preventDefault(); });
$("chat").addEventListener("drop", (event) => {
  const file = [...(event.dataTransfer?.files ?? [])].find((f) => f.type.startsWith("image/"));
  if (file && state.chat?.bolehBalas) { event.preventDefault(); pilihGambar(file); }
});

// ---------- What the bot is doing now ----------

let cepat = null;
function renderSedang(sedang) {
  const strip = $("sedang");
  strip.hidden = !sedang;
  if (!sedang) return;
  $("sedang-ejen").textContent = sedang.tahap === "ejen" ? `${sedang.nama} menulis` : "Agent";
  for (const node of strip.querySelectorAll(".langkah")) {
    const l = node.dataset.l;
    node.classList.toggle("aktif", l === sedang.tahap);
    node.classList.toggle("siap", sedang.tahap === "ejen" && l === "penyambut");
  }
  // While the bot works, look again sooner so each step shows.
  clearTimeout(cepat);
  cepat = setTimeout(loadChat, 900);
}

// ---------- How a reply was made (node view) ----------

const SEBAB_STAF = { temujanji: "temujanji", aduan: "aduan", perubatan: "soalan perubatan", minta_staf: "minta staf", lain: "lain-lain" };

function saat(ms) {
  return `${(ms / 1000).toFixed(1)} s`;
}

function nod(kelas, tajuk, isi = []) {
  return el("div", { class: `nod ${kelas}` }, [el("strong", { class: "nod-tajuk", text: tajuk }), ...isi]);
}

function baris(label, nilai, kelas = "") {
  return el("div", { class: `nod-baris ${kelas}` }, [el("span", { text: label }), el("b", { text: nilai })]);
}

/** The patient's messages that this reply answered: those since the previous reply. */
function soalanUntuk(m) {
  const mesej = state.chat?.mesej ?? [];
  const i = mesej.findIndex((x) => x.id === m.id);
  const out = [];
  for (let j = i - 1; j >= 0 && mesej[j].dari === "pesakit"; j--) out.unshift(mesej[j].teks);
  return out.join("\n");
}

function bukaAliran(m) {
  const j = m.jejak;
  const soalan = soalanUntuk(m);
  const pendek = (t, n) => (t.length > n ? `${t.slice(0, n)}…` : t);
  const s = j.semakan;

  const lajur1 = el("div", { class: "lajur" }, [
    nod("mesej", "Mesej pesakit", [el("p", { class: "nod-teks", text: pendek(soalan || "(mesej)", 220) })]),
  ]);
  const penyambut = nod(`penyambut${j.penyambut.kecemasan ? " bahaya" : ""}`, "Penyambut", [
    baris("Pilih", j.ejen.nama),
    j.penyambut.sebab ? el("p", { class: "nod-teks", text: `“${j.penyambut.sebab}”` }) : null,
    baris("Kecemasan", j.penyambut.kecemasan ? "Ya" : "Tidak", j.penyambut.kecemasan ? "merah" : ""),
    el("span", { class: "nod-masa", text: saat(j.penyambut.ms) }),
  ]);
  const lajur2 = el("div", { class: "lajur" }, [penyambut]);

  const senarai = state.ejen.length ? state.ejen : [{ id: j.ejen.id, nama: j.ejen.nama, peranan: j.ejen.peranan }];
  const ejenNod = new Map();
  const lajur3 = el("div", { class: "lajur ejen" }, senarai.map((a) => {
    const dipilih = a.id === j.ejen.id;
    const n = nod(dipilih ? "agen dipilih" : "agen", a.nama, dipilih
      ? [
        el("small", { class: "nod-peranan", text: a.peranan }),
        el("div", { class: "nod-bahan" }, j.ejen.bahan.map((b) => el("span", { text: b }))),
        el("span", { class: "nod-masa", text: saat(j.ejen.ms) }),
      ]
      : [el("small", { class: "nod-peranan", text: a.peranan })]);
    ejenNod.set(a.id, n);
    return n;
  }));

  const semakan = nod("semakan", "Semakan", [
    baris("Perlu staf", s.perluStaf ? `Ya${s.sebabStaf ? ` · ${SEBAB_STAF[s.sebabStaf] ?? s.sebabStaf}` : ""}` : "Tidak", s.perluStaf ? "kuning" : ""),
    baris("Tiada dalam FAQ", s.maklumatTiada ? "Ya" : "Tidak", s.maklumatTiada ? "kuning" : ""),
    s.tempahan ? baris("Tempahan", s.tempahan) : null,
    s.susulan ? baris("Nama & email", "Diterima") : null,
    s.ditolak ? baris("Jawapan", "Jawapan ganti dihantar", "merah") : null,
  ]);
  const hantar = nod("hantar", "Dihantar", [
    el("p", { class: "nod-teks", text: pendek(m.teks, 220) }),
    baris("Masa", timeFormat.format(new Date(m.ts))),
    baris("Masa jawab", saat(j.penyambut.ms + j.ejen.ms)),
    typeof j.kosUsd === "number" ? baris("Kos", `RM${(j.kosUsd * state.myr).toFixed(3)}`) : null,
  ]);
  const lajur4 = el("div", { class: "lajur" }, [semakan]);
  const lajur5 = el("div", { class: "lajur" }, [hantar]);

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "wayar");
  svg.setAttribute("aria-hidden", "true");
  const papan = el("div", { class: "papan" }, [lajur1, lajur2, lajur3, lajur4, lajur5]);
  $("kanvas").replaceChildren(svg, papan);
  $("aliran-info").textContent = `${dateFormat.format(new Date(m.ts))}, ${timeFormat.format(new Date(m.ts))}`;

  const sambungan = [
    [lajur1.firstChild, penyambut, true],
    ...senarai.map((a) => [penyambut, ejenNod.get(a.id), a.id === j.ejen.id]),
    [ejenNod.get(j.ejen.id), semakan, true],
    [semakan, hantar, true],
  ];
  state.aliran = () => lukisWayar(svg, sambungan);
  const dialog = $("aliran");
  if (!dialog.open) dialog.showModal();
  requestAnimationFrame(state.aliran);
}

function lukisWayar(svg, sambungan) {
  const kanvas = $("kanvas");
  const box = kanvas.getBoundingClientRect();
  svg.setAttribute("width", String(kanvas.scrollWidth));
  svg.setAttribute("height", String(kanvas.scrollHeight));
  const paths = [];
  for (const [a, b, aktif] of sambungan) {
    if (!a || !b) continue;
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    const ox = kanvas.scrollLeft - box.left;
    const oy = kanvas.scrollTop - box.top;
    let d;
    if (rb.left >= ra.right - 4) {
      const x1 = ra.right + ox, y1 = ra.top + ra.height / 2 + oy, x2 = rb.left + ox, y2 = rb.top + rb.height / 2 + oy;
      const c = Math.max(24, (x2 - x1) / 2);
      d = `M${x1},${y1} C${x1 + c},${y1} ${x2 - c},${y2} ${x2},${y2}`;
    } else {
      const x1 = ra.left + ra.width / 2 + ox, y1 = ra.bottom + oy, x2 = rb.left + rb.width / 2 + ox, y2 = rb.top + oy;
      const c = Math.max(12, (y2 - y1) / 2);
      d = `M${x1},${y1} C${x1},${y1 + c} ${x2},${y2 - c} ${x2},${y2}`;
    }
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("class", aktif ? "aktif" : "pasif");
    paths.push(path);
  }
  svg.replaceChildren(...paths);
}

$("aliran-tutup").addEventListener("click", () => $("aliran").close());
$("aliran").addEventListener("click", (event) => {
  if (event.target === $("aliran")) $("aliran").close();
});
window.addEventListener("resize", () => {
  if ($("aliran").open) state.aliran?.();
});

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
    tutupTray();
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

async function tanda(change) {
  if (!state.chat) return;
  try {
    const result = await post(`api/inbox/${state.open}/tanda`, change);
    Object.assign(state.chat, result);
    renderChat();
    await loadList();
  } catch (error) {
    chatError(error.message);
  }
}

function renderLabelMenu(label) {
  $("label-menu").replaceChildren(el("p", { class: "label-title", text: "Label chat" }), ...LABELS.map((l) => {
    const box = el("input", { type: "checkbox" });
    box.checked = label.includes(l);
    box.addEventListener("change", () => {
      const pilih = [...$("label-menu").querySelectorAll("input")].flatMap((b, i) => (b.checked ? [LABELS[i]] : []));
      void tanda({ label: pilih });
    });
    return el("label", { class: "label-option" }, [box, el("span", { class: labelClass(l), text: l })]);
  }));
}

function tutupLabel() {
  $("label-menu").hidden = true;
  $("label-btn").setAttribute("aria-expanded", "false");
}

$("pin").addEventListener("click", () => void tanda({ pin: !state.chat?.pin }));
$("label-btn").addEventListener("click", (event) => {
  event.stopPropagation();
  const buka = $("label-menu").hidden;
  if (buka) renderLabelMenu(state.chat?.label ?? []);
  $("label-menu").hidden = !buka;
  $("label-btn").setAttribute("aria-expanded", String(buka));
});
$("label-menu").addEventListener("click", (event) => event.stopPropagation());
document.addEventListener("click", tutupLabel);
document.addEventListener("keydown", (event) => { if (event.key === "Escape") tutupLabel(); });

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

fetch("api/kadar").then((r) => r.json()).then((k) => { if (k.myr > 1) state.myr = k.myr; }).catch(() => {});
fetch("api/ejen").then((r) => r.json()).then((d) => { state.ejen = d.ejen ?? []; }).catch(() => {});
loadList().then(() => {
  const phone = location.hash.slice(1);
  if (/^(\d{6,20}|[A-Za-z]{2}\.[A-Za-z0-9_-]{1,128})$/.test(phone)) openChat(phone);
});
setInterval(loadList, LIST_MS);
setInterval(loadChat, CHAT_MS);
