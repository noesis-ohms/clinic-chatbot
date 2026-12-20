// Latih bot: a chat with Claude about improving the WhatsApp bot, editors for the FAQ and the reply style, and the bot's brain (Otak).
// Every text from the server is inserted with textContent, never as HTML.
"use strict";

const STORE = "latih-sembang";
const whenFormat = new Intl.DateTimeFormat("ms-MY", {
  timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const FILE_NAMES = { faq: "FAQ", gaya: "Gaya balasan" };

const $ = (id) => document.getElementById(id);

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

// ---------- Tabs ----------

const editors = {};

function showTab(name) {
  for (const button of document.querySelectorAll(".nav button")) {
    button.setAttribute("aria-selected", String(button.dataset.tab === name));
  }
  for (const tab of ["sembang", "faq", "gaya", "otak"]) $(`tab-${tab}`).hidden = tab !== name;
  history.replaceState(null, "", `#${name}`);
  if (editors[name]) editors[name].load();
  if (name === "otak") loadOtak();
  if (name === "sembang") $("prompt").focus({ preventScroll: true });
}
for (const button of document.querySelectorAll(".nav button")) {
  button.addEventListener("click", () => showTab(button.dataset.tab));
}

// ---------- Sembang ----------

/** Turns: { role: "user"|"assistant", text, cadangan?: [{fail, cari, ganti, sebab, boleh, keadaan?}] }. Kept for this browser tab only. */
let turns = [];
try {
  turns = JSON.parse(sessionStorage.getItem(STORE) || "[]");
} catch {
  turns = [];
}
let waiting = false;

function persist() {
  sessionStorage.setItem(STORE, JSON.stringify(turns));
}

/** What the assistant sees of its own earlier answers: its words plus what happened to each proposal. */
function forApi() {
  return turns.filter((t) => !t.ralat).map((t) => {
    if (t.role !== "assistant" || !t.cadangan?.length) return { role: t.role, text: t.text };
    const notes = t.cadangan.map((c, i) => `${i + 1}) ${FILE_NAMES[c.fail]}: ${c.sebab || "perubahan"} (${c.keadaan === "guna" ? "staf sudah guna" : c.keadaan === "abai" ? "staf abaikan" : "belum diputuskan"})`);
    return { role: "assistant", text: `${t.text}\n\n[Cadangan saya tadi: ${notes.join("; ")}]` };
  });
}

function proposalCard(turn, c) {
  const state = el("span", { class: "state" });
  const actions = el("div", { class: "proposal-actions" });
  const draw = () => {
    actions.replaceChildren();
    if (c.keadaan === "guna") {
      state.className = "state done";
      state.textContent = "Digunakan. Bot guna mulai mesej seterusnya.";
    } else if (c.keadaan === "abai") {
      state.className = "state";
      state.textContent = "Diabaikan.";
    } else if (!c.boleh) {
      state.className = "state bad";
      state.textContent = "Teks asal tak sepadan dengan fail sekarang. Minta pembantu cadang semula.";
    } else {
      state.textContent = "";
      const use = el("button", { type: "button", class: "btn primary", text: "Guna" });
      const skip = el("button", { type: "button", class: "btn", text: "Abai" });
      use.addEventListener("click", async () => {
        use.disabled = true;
        try {
          await post(`api/kandungan/${c.fail}/guna`, { cari: c.cari, ganti: c.ganti });
          c.keadaan = "guna";
          persist();
          editors[c.fail].stale = true;
        } catch (error) {
          state.className = "state bad";
          state.textContent = error.message;
          use.disabled = false;
          return;
        }
        draw();
      });
      skip.addEventListener("click", () => {
        c.keadaan = "abai";
        persist();
        draw();
      });
      actions.append(use, skip);
    }
    actions.append(state);
  };
  draw();
  return el("div", { class: "proposal" }, [
    el("div", { class: "proposal-head" }, [el("span", { class: "file-tag", text: FILE_NAMES[c.fail] }), el("span", { class: "why", text: c.sebab })]),
    c.cari ? el("div", { class: "diff-label", text: "Asal" }) : el("div", { class: "diff-label", text: "Tambah di hujung fail" }),
    c.cari ? el("pre", { class: "diff del", text: c.cari }) : null,
    c.cari ? el("div", { class: "diff-label", text: "Baharu" }) : null,
    el("pre", { class: "diff add", text: c.ganti || "(dibuang)" }),
    actions,
  ]);
}

function renderThread() {
  const thread = $("thread");
  const nodes = [];
  if (!turns.length && !waiting) {
    $("welcome").hidden = false;
    thread.replaceChildren($("welcome"));
    return;
  }
  $("welcome").hidden = true;
  nodes.push($("welcome"));
  for (const turn of turns) {
    if (turn.role === "user") {
      nodes.push(el("div", { class: "turn user" }, [el("div", { class: "text", text: turn.text })]));
    } else {
      nodes.push(el("div", { class: "turn assistant" }, [
        el("div", { class: "assistant-head" }, [el("span", { class: "mark", "aria-hidden": "true", text: "L" }), el("span", { text: "Pembantu" })]),
        el("div", { class: turn.ralat ? "text error-text" : "text", text: turn.text }),
        ...(turn.cadangan ?? []).map((c) => proposalCard(turn, c)),
      ]));
    }
  }
  if (waiting) {
    nodes.push(el("div", { class: "turn assistant thinking" }, [
      el("div", { class: "assistant-head" }, [
        el("span", { class: "mark", "aria-hidden": "true", text: "L" }),
        el("span", { text: "Sedang membaca FAQ dan chat" }),
        el("span", { class: "dots", "aria-hidden": "true" }, [el("span"), el("span"), el("span")]),
      ]),
    ]));
  }
  thread.replaceChildren(...nodes);
  thread.scrollTop = thread.scrollHeight;
}

async function ask(text) {
  if (waiting || !text.trim()) return;
  turns = turns.filter((t) => !t.ralat);
  turns.push({ role: "user", text: text.trim() });
  persist();
  waiting = true;
  $("send").disabled = true;
  renderThread();
  try {
    const reply = await post("api/latih", { mesej: forApi() });
    turns.push({ role: "assistant", text: reply.balasan, cadangan: reply.cadangan });
  } catch (error) {
    turns.push({ role: "assistant", text: error.message, ralat: true });
  } finally {
    waiting = false;
    persist();
    renderThread();
    syncSend();
  }
}

function grow() {
  const box = $("prompt");
  box.style.height = "auto";
  box.style.height = `${Math.min(box.scrollHeight, 200)}px`;
}
function syncSend() {
  $("send").disabled = waiting || !$("prompt").value.trim();
}
$("prompt").addEventListener("input", () => {
  grow();
  syncSend();
});
$("prompt").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $("composer").requestSubmit();
  }
});
$("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("prompt").value;
  if (!text.trim() || waiting) return;
  $("prompt").value = "";
  grow();
  ask(text);
});
for (const chip of document.querySelectorAll(".chip")) chip.addEventListener("click", () => ask(chip.textContent));
$("new-chat").addEventListener("click", () => {
  if (waiting) return;
  turns = [];
  persist();
  renderThread();
  showTab("sembang");
});

// ---------- FAQ and reply style editors ----------

function makeEditor(name) {
  const text = $(`${name}-text`);
  const editor = {
    saved: "",
    stale: true,
    async load(force = false) {
      if (!force && !editor.stale) return; // keep what is on screen, including unsaved typing
      try {
        const response = await fetch(`api/kandungan/${name}`, { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.ralat || `HTTP ${response.status}`);
        editor.saved = data.teks;
        text.value = data.teks;
        editor.stale = false;
        $(`${name}-status`).textContent = data.diubah
          ? `Diedit di dashboard · ${whenFormat.format(new Date(data.kemaskini))}`
          : "Versi asal sistem (belum pernah diedit di sini)";
        const list = $(`${name}-versions`);
        list.replaceChildren(...(data.sejarah.length ? data.sejarah.map((v) => {
          const restore = el("button", { type: "button", class: "btn", text: "Pulihkan" });
          restore.addEventListener("click", async () => {
            if (!confirm("Pulihkan versi ini? Versi sekarang akan disimpan dalam senarai ini juga.")) return;
            try {
              await post(`api/kandungan/${name}/pulih`, { id: v.id });
              message(name, "Versi lama dipulihkan.");
              editor.stale = true;
              await editor.load(true);
            } catch (error) {
              message(name, error.message, true);
            }
          });
          return el("li", {}, [el("span", { text: `Sebelum ${whenFormat.format(new Date(v.ts))}` }), restore]);
        }) : [el("li", { text: "Tiada versi lama lagi." })]));
      } catch (error) {
        message(name, `Tidak dapat memuatkan (${error.message}).`, true);
      }
    },
  };
  $(`${name}-save`).addEventListener("click", async () => {
    try {
      await post(`api/kandungan/${name}`, { teks: text.value });
      message(name, "Disimpan. Bot guna mulai mesej seterusnya.");
      editor.stale = true;
      await editor.load(true);
    } catch (error) {
      message(name, error.message, true);
    }
  });
  $(`${name}-reset`).addEventListener("click", () => {
    text.value = editor.saved;
    message(name, "");
  });
  return editor;
}

function message(name, text, isError = false) {
  const box = $(`${name}-msg`);
  box.textContent = text;
  box.className = isError ? "msg error" : "msg";
  box.hidden = !text;
}

editors.faq = makeEditor("faq");

// ---------- Price list upload ----------
{
  const fail = $("harga-fail");
  const jenis = $("harga-jenis");
  const pratonton = $("harga-pratonton");
  const guna = $("harga-guna");
  const say = (text, isError = false) => {
    const box = $("harga-msg");
    box.textContent = text;
    box.className = isError ? "msg error" : "msg";
    box.hidden = !text;
  };
  const SEBAB = { "tiada harga": "tiada harga", "panel, bayaran atau promosi": "panel, bayaran atau promosi", "tidak dijual": "tidak dijual", "ubat kawalan": "ubat kawalan" };
  const base64 = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Fail tak dapat dibaca."));
    reader.readAsDataURL(file);
  });
  const hantar = async (simpan) => {
    const file = fail.files?.[0];
    if (!file) return null;
    if (file.size > 4 * 1024 * 1024) throw new Error("Fail terlalu besar (had 4 MB).");
    return post("api/harga", { nama: file.name, jenis: jenis.value, data: await base64(file), guna: simpan });
  };
  const semak = async () => {
    pratonton.hidden = true;
    if (!fail.files?.length) return say("");
    say("Membaca fail…");
    try {
      const h = await hantar(false);
      const langkau = Object.entries(h.dilangkau).map(([s, n]) => `${n} ${SEBAB[s] ?? s}`).join(", ");
      $("harga-ringkas").textContent =
        `${h.baris} harga dalam ${h.kumpulan.length} kategori${h.format === "sistem" ? " (export sistem klinik)" : ""}.` +
        (langkau ? ` Tidak dimasukkan: ${langkau}.` : "") + (h.baris > h.contoh.length ? ` Contoh ${h.contoh.length} baris pertama:` : "");
      $("harga-contoh").replaceChildren(...h.contoh.map((c) =>
        el("tr", {}, [el("td", { text: c.kumpulan }), el("td", { text: c.nama + (c.unit ? ` (${c.unit})` : "") }), el("td", { text: c.harga })])));
      say("");
      pratonton.hidden = false;
    } catch (error) {
      say(error.message, true);
    }
  };
  fail.addEventListener("change", semak);
  jenis.addEventListener("change", semak);
  guna.addEventListener("click", async () => {
    guna.disabled = true;
    try {
      const h = await hantar(true);
      pratonton.hidden = true;
      fail.value = "";
      say(`Disimpan: ${h.baris} harga. Bot guna mulai mesej seterusnya.`);
      editors.faq.stale = true;
      await editors.faq.load(true);
    } catch (error) {
      say(error.message, true);
    } finally {
      guna.disabled = false;
    }
  });
}
editors.gaya = makeEditor("gaya");
window.addEventListener("beforeunload", (event) => {
  if (Object.entries(editors).some(([name, e]) => !e.stale && $(`${name}-text`).value !== e.saved)) event.preventDefault();
});

// ---------- Otak bot ----------

const otakState = { items: [], cadanganTerakhir: null, bolehCadang: false };

function otakMessage(text, isError = false) {
  const box = $("otak-msg");
  box.textContent = text;
  box.className = isError ? "otak-msg error" : "otak-msg";
  box.hidden = !text;
}

async function otakPost(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Dashboard": "1" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.ralat || `HTTP ${response.status}`);
  return data;
}

async function otakDo(path, body, done) {
  try {
    await otakPost(path, body);
    otakMessage(done);
    await loadOtak();
  } catch (error) {
    otakMessage(error.message, true);
  }
}

function otakTag(item) {
  const what = item.jenis === "gaya" ? "Gaya balasan" : "Jawapan soalan";
  const who = item.sumber === "staf" ? "ditambah staf" : "cadangan AI";
  return el("span", { class: "tag", text: `${what} · ${who} · ${whenFormat.format(new Date(item.dibuat))}` });
}

function otakCard(item) {
  const soalan = el("input", { maxlength: "600", "aria-label": "Soalan pesakit" });
  soalan.value = item.soalan;
  const jawapan = el("textarea", { rows: "2", maxlength: "600", "aria-label": item.jenis === "gaya" ? "Peraturan gaya" : "Jawapan bot", placeholder: "Tulis jawapan (maks 20 perkataan)" });
  jawapan.value = item.jawapan;
  const edits = () => ({ soalan: soalan.value, jawapan: jawapan.value });
  const path = `api/otak/${item.id}`;

  const buttons = [];
  if (item.status !== "lulus") {
    const approve = el("button", { type: "button", class: "btn primary", text: "Lulus" });
    approve.addEventListener("click", () => otakDo(path, { ...edits(), status: "lulus" }, "Diluluskan. Bot guna mulai mesej seterusnya."));
    buttons.push(approve);
  } else {
    const save = el("button", { type: "button", class: "btn", text: "Simpan suntingan" });
    save.addEventListener("click", () => otakDo(path, edits(), "Disimpan."));
    buttons.push(save);
  }
  if (item.status === "cadangan") {
    const reject = el("button", { type: "button", class: "btn", text: "Tolak" });
    reject.addEventListener("click", () => otakDo(path, { status: "tolak" }, "Ditolak."));
    buttons.push(reject);
  }
  if (item.status !== "cadangan") {
    const remove = el("button", { type: "button", class: "btn danger", text: "Padam" });
    remove.addEventListener("click", () => {
      if (confirm("Padam pelajaran ini?")) otakDo(`${path}/padam`, {}, "Dipadam.");
    });
    buttons.push(remove);
  }

  return el("div", { class: "otak-item" }, [
    otakTag(item),
    item.jenis === "jawapan" ? el("label", { text: "Soalan pesakit" }, [soalan]) : null,
    el("label", { text: item.jenis === "gaya" ? "Peraturan gaya" : "Jawapan bot" }, [jawapan]),
    item.sebab ? el("span", { class: "why", text: `Sebab: ${item.sebab}` }) : null,
    el("div", { class: "otak-actions" }, buttons),
  ]);
}

function otakList(id, items, emptyText) {
  $(id).replaceChildren(items.length
    ? el("div", { class: "otak-list" }, items.map(otakCard))
    : el("p", { class: "empty-list", text: emptyText }));
}

function renderOtak() {
  const { items } = otakState;
  otakList("otak-cadangan", items.filter((i) => i.status === "cadangan"), "Tiada cadangan baharu.");
  otakList("otak-lulus", items.filter((i) => i.status === "lulus"), "Belum ada pelajaran. Luluskan cadangan atau tambah sendiri.");
  otakList("otak-tolak", items.filter((i) => i.status === "tolak"), "Tiada.");
  const last = otakState.cadanganTerakhir ? whenFormat.format(new Date(otakState.cadanganTerakhir)) : "belum pernah";
  $("otak-last").textContent = otakState.bolehCadang ? `Cadangan terakhir: ${last} · auto setiap minggu` : "Cadangan AI tidak aktif (tiada kunci Claude API).";
  $("otak-cadang").disabled = !otakState.bolehCadang || otakState.sedangCadang;
  const pending = items.filter((i) => i.status === "cadangan").length;
  $("otak-count").textContent = String(pending);
  $("otak-count").hidden = !pending;
}

async function loadOtak() {
  try {
    const response = await fetch("api/otak", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    Object.assign(otakState, await response.json());
    renderOtak();
  } catch (error) {
    otakMessage(`Tidak dapat memuatkan otak (${error.message}).`, true);
  }
}

$("otak-cadang").addEventListener("click", async () => {
  const button = $("otak-cadang");
  button.disabled = true;
  otakMessage("AI sedang membaca chat minggu ini… (boleh ambil sehingga 1 minit)");
  try {
    const { tambah } = await otakPost("api/otak/cadang", {});
    otakMessage(tambah ? `${tambah} cadangan baharu. Semak di bawah.` : "Tiada cadangan baharu buat masa ini.");
  } catch (error) {
    otakMessage(error.message, true);
  }
  await loadOtak();
});

function syncOtakForm() {
  const gaya = $("otak-jenis").value === "gaya";
  $("otak-soalan-label").hidden = gaya;
  $("otak-jawapan-text").textContent = gaya ? "Peraturan gaya (contoh: Sentiasa sebut nama doktor bertugas)" : "Jawapan bot";
}
$("otak-jenis").addEventListener("change", syncOtakForm);
$("otak-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  try {
    await otakPost("api/otak", data);
    form.reset();
    syncOtakForm();
    otakMessage("Pelajaran disimpan. Bot guna mulai mesej seterusnya.");
    await loadOtak();
  } catch (error) {
    otakMessage(error.message, true);
  }
});


syncOtakForm();
loadOtak();
renderThread();
syncSend();
const start = location.hash.slice(1);
showTab(["sembang", "faq", "gaya", "otak"].includes(start) ? start : "sembang");
// A prompt sent from Analisis chat: put it in the box for staff to read and send.
const draf = sessionStorage.getItem("latih-draf");
if (draf) {
  sessionStorage.removeItem("latih-draf");
  showTab("sembang");
  $("prompt").value = draf.slice(0, 6000);
  grow();
  syncSend();
  $("prompt").focus();
}
fetch("api/latih", { cache: "no-store" }).then((r) => r.json()).then((d) => {
  if (!d.aktif) {
    turns.length || $("welcome").append(el("p", { class: "error-text", text: "Pembantu tidak aktif: kunci Claude API belum ditetapkan untuk dashboard. FAQ dan Gaya balasan masih boleh diedit." }));
  }
}).catch(() => {});
