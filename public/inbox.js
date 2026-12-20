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
  $("chat-mode").textContent = chat.stafAktif ? "Staf sedang balas · bot berhenti" : "Bot sedang menjawab";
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

  renderSedang(chat.sedang);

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
    let aliran = null;
    if (m.jejak) {
      aliran = el("button", { type: "button", class: "lihat-aliran", text: `${m.jejak.ejen.nama} · lihat aliran` });
      aliran.addEventListener("click", () => bukaAliran(m));
    }
    const who = m.dari === "bot" ? (m.jejak ? `Bot · ${m.jejak.ejen.nama}` : "Bot") : m.oleh ? `Staf · ${m.oleh}` : "Staf";
    nodes.push(el("div", { class: `bubble ${out ? "out" : "in"} ${m.dari}${first ? " first" : ""}` }, [
      out && first ? el("span", { class: "who", text: who }) : null,
      m.gambar ? gambarNode(m.gambar) : null,
      el("span", { text: m.gambar ? m.teks.replace(/^\[Gambar\] ?/, "") : m.teks }),
      aliran,
      el("span", { class: "stamp" }, [el("span", { text: timeFormat.format(new Date(m.ts)) }), out ? ticks(m.tanda) : null]),
    ]));
  }
  box.replaceChildren(...nodes);
  if (atBottom) box.scrollTop = box.scrollHeight;
}

/** A patient's picture, from the dashboard (kept 7 days). Opens full size in a new tab. */
function gambarNode(id) {
  const q = window.cawanganKini && window.cawanganKini !== "teratai" ? `?cawangan=${encodeURIComponent(window.cawanganKini)}` : "";
  const src = `api/inbox/media/${id}${q}`;
  const img = el("img", { class: "gambar", src, alt: "Gambar daripada pesakit", loading: "lazy" });
  const link = el("a", { class: "gambar-link", href: src, target: "_blank", rel: "noopener" }, [img]);
  img.addEventListener("error", () => link.replaceWith(el("span", { class: "gambar-tiada", text: "Gambar sudah dipadam (disimpan 7 hari sahaja)." })));
  return link;
}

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
