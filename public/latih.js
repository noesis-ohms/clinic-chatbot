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

// ---------- FAQ tools: sections, search, price lists ----------
{
  const text = $("faq-text");
  const TAJUK = { servis: "Harga servis", ubat: "Harga ubat dan barang" };
  const PENANDA = { servis: "harga-servis", ubat: "harga-ubat" };
  const fine = matchMedia("(pointer: fine)").matches;
  const skrol = text.closest(".tab-wide");
  // Scroll only the tab, never the page: scrollIntoView would shift the whole layout on phones.
  const tunjuk = (node, lancar = true) => {
    const atas = node.getBoundingClientRect().top - skrol.getBoundingClientRect().top + skrol.scrollTop - 8;
    skrol.scrollTo({ top: atas, behavior: lancar && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto" });
  };

  // Scroll the editor so character `pos` sits near the top, measured on a copy with the same width and font.
  const ukur = el("div", { class: "code ukur", "aria-hidden": "true" });
  document.body.append(ukur);
  function pergi(pos, hingga = pos) {
    ukur.style.width = `${text.offsetWidth}px`;
    ukur.textContent = text.value.slice(0, pos);
    ukur.append(el("span", { text: "\u200b" }));
    const atas = ukur.lastChild.offsetTop;
    tunjuk(fine ? text.closest(".tab-wide").querySelector(".faq-alat") : text, false);
    text.scrollTop = Math.max(0, atas - 48);
    text.setSelectionRange(pos, hingga);
    if (fine) text.focus({ preventScroll: true });
  }

  // Section chips from the "## " headings.
  function kemasBab() {
    const bab = [];
    const re = /^## (.+)$/gm;
    for (let m; (m = re.exec(text.value));) bab.push({ nama: m[1].trim(), pos: m.index });
    $("faq-bab").replaceChildren(...bab.map((b) => {
      const chip = el("button", { type: "button", class: "chip kecil", text: b.nama });
      chip.addEventListener("click", () => pergi(b.pos));
      return chip;
    }));
  }

  // Search in the FAQ text.
  const cari = $("faq-cari");
  let jumpa = [];
  let ke = -1;
  function kiraCari() {
    const q = cari.value.trim().toLowerCase();
    jumpa = [];
    if (q) {
      const t = text.value.toLowerCase();
      for (let i = t.indexOf(q); i !== -1 && jumpa.length < 999; i = t.indexOf(q, i + q.length)) jumpa.push(i);
    }
    ke = -1;
    $("faq-cari-n").textContent = q ? (jumpa.length ? `${jumpa.length} jumpa` : "Tiada") : "";
  }
  function langkah(arah) {
    if (!jumpa.length) kiraCari();
    if (!jumpa.length) return;
    ke = (ke + arah + jumpa.length) % jumpa.length;
    pergi(jumpa[ke], jumpa[ke] + cari.value.trim().length);
    $("faq-cari-n").textContent = `${ke + 1}/${jumpa.length}`;
    if (fine) cari.focus();
  }
  cari.addEventListener("input", kiraCari);
  cari.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); langkah(e.shiftKey ? -1 : 1); }
  });
  $("faq-cari-turun").addEventListener("click", () => langkah(1));
  $("faq-cari-naik").addEventListener("click", () => langkah(-1));

  // The price lines in a section, with where each sits in the text.
  function bacaSeksyen(jenis) {
    const t = text.value;
    const mula = t.indexOf(`<!-- ${PENANDA[jenis]}:mula -->`);
    const tamat = t.indexOf(`<!-- ${PENANDA[jenis]}:tamat -->`);
    let dari = mula;
    let hingga = tamat;
    if (mula === -1 || tamat < mula) {
      const tajuk = t.search(new RegExp(`^## ${TAJUK[jenis]}\\s*$`, "m"));
      if (tajuk === -1) return { senarai: [], tarikh: "" };
      dari = tajuk;
      const lepas = t.slice(tajuk + 3).search(/^## /m);
      hingga = lepas === -1 ? t.length : tajuk + 3 + lepas;
    }
    const isi = t.slice(dari, hingga);
    const tarikh = isi.match(/dikemas kini ([^.\n]+)/)?.[1] ?? "";
    const senarai = [];
    let kumpulan = "Lain-lain";
    let pos = dari;
    for (const baris of isi.split("\n")) {
      const h = baris.match(/^### (.+)/);
      if (h) kumpulan = h[1].trim();
      const b = baris.match(/^- (.+?): (RM.*|\d.*)$/);
      if (b) senarai.push({ kumpulan, nama: b[1], harga: b[2], pos });
      pos += baris.length + 1;
    }
    return { senarai, tarikh };
  }

  // A price table with search and a category filter; long lists scroll inside the card.
  const HAD = 400;
  function jadualHarga(tempat, senarai, pilih) {
    const kategori = [...new Set(senarai.map((r) => r.kumpulan))];
    const q = el("input", { type: "search", placeholder: `Cari dalam ${senarai.length} harga`, "aria-label": "Cari harga", autocomplete: "off" });
    const pilihan = el("select", { "aria-label": "Kategori" }, [
      el("option", { value: "", text: `Semua kategori (${kategori.length})` }),
      ...kategori.map((k) => el("option", { value: k, text: `${k} (${senarai.filter((r) => r.kumpulan === k).length})` })),
    ]);
    const kira = el("span", { class: "subtle" });
    const badan = el("tbody");
    const tunjuk = () => {
      const kata = q.value.trim().toLowerCase();
      const ada = senarai.filter((r) => (!pilihan.value || r.kumpulan === pilihan.value) && (!kata || `${r.nama} ${r.harga} ${r.kumpulan}`.toLowerCase().includes(kata)));
      const baris = [];
      let kini = null;
      for (const r of ada.slice(0, HAD)) {
        if (r.kumpulan !== kini) {
          kini = r.kumpulan;
          baris.push(el("tr", { class: "kump" }, [el("th", { colspan: "2", scope: "colgroup", text: kini })]));
        }
        const tr = el("tr", {}, [el("td", { text: r.nama }), el("td", { class: "rm", text: r.harga })]);
        if (pilih) {
          tr.tabIndex = 0;
          tr.className = "boleh";
          tr.addEventListener("click", () => pilih(r));
          tr.addEventListener("keydown", (e) => { if (e.key === "Enter") pilih(r); });
        }
        baris.push(tr);
      }
      if (!ada.length) baris.push(el("tr", {}, [el("td", { colspan: "2", class: "subtle", text: "Tiada harga sepadan." })]));
      badan.replaceChildren(...baris);
      kira.textContent = ada.length > HAD ? `${HAD} daripada ${ada.length} ditunjuk · cari untuk baki` : `${ada.length} harga`;
    };
    q.addEventListener("input", tunjuk);
    pilihan.addEventListener("change", tunjuk);
    tunjuk();
    tempat.replaceChildren(
      el("div", { class: "jadual-alat" }, [q, kategori.length > 1 ? pilihan : null, kira].filter(Boolean)),
      el("div", { class: "jadual-skrol" }, [el("table", { class: "harga-jadual" }, [
        el("thead", {}, [el("tr", {}, [el("th", { scope: "col", text: "Nama" }), el("th", { scope: "col", text: "Harga" })])]),
        badan,
      ])]),
    );
  }

  // The price card: one row per list, with its size and date.
  const naik = $("harga-naik");
  const lihat = $("harga-lihat");
  function kemasKad() {
    $("harga-baris").replaceChildren(...["servis", "ubat"].map((jenis) => {
      const { senarai, tarikh } = bacaSeksyen(jenis);
      const kat = new Set(senarai.map((r) => r.kumpulan)).size;
      const butLihat = el("button", { type: "button", class: "btn", text: "Lihat senarai" });
      butLihat.disabled = !senarai.length;
      butLihat.addEventListener("click", () => bukaLihat(jenis));
      const butNaik = el("button", { type: "button", class: "btn", text: senarai.length ? "Muat naik baru" : "Muat naik" });
      butNaik.addEventListener("click", () => bukaNaik(jenis));
      return el("div", { class: "harga-satu" }, [
        el("div", { class: "harga-info" }, [
          el("strong", { text: TAJUK[jenis] }),
          el("span", { class: "subtle", text: senarai.length ? `${senarai.length} harga · ${kat} kategori${tarikh ? ` · dikemas kini ${tarikh}` : ""}` : "Belum ada senarai" }),
        ]),
        el("div", { class: "harga-butang" }, [butLihat, butNaik]),
      ]);
    }));
  }
  function bukaLihat(jenis) {
    naik.hidden = true;
    $("harga-lihat-tajuk").textContent = TAJUK[jenis];
    jadualHarga($("harga-lihat-jadual"), bacaSeksyen(jenis).senarai, (r) => pergi(r.pos, r.pos + r.nama.length + 2));
    lihat.hidden = false;
    tunjuk(lihat);
  }
  $("harga-lihat-tutup").addEventListener("click", () => { lihat.hidden = true; });

  let ubah = 0;
  text.addEventListener("input", () => {
    clearTimeout(ubah);
    ubah = setTimeout(() => { kemasBab(); kemasKad(); kiraCari(); if (!lihat.hidden) lihat.hidden = true; }, 250);
  });
  // load() fills the editor without an input event.
  const asal = editors.faq.load;
  editors.faq.load = async (force) => { await asal(force); kemasBab(); kemasKad(); kiraCari(); };

  // ---------- Upload: read, preview, then Guna saves exactly the preview ----------
  const fail = $("harga-fail");
  const jenis = $("harga-jenis");
  const pratonton = $("harga-pratonton");
  const guna = $("harga-guna");
  const bacaAi = $("harga-baca-ai");
  let draf = null;
  const say = (teks, isError = false) => {
    const box = $("harga-msg");
    box.textContent = teks;
    box.className = isError ? "msg error" : "msg";
    box.hidden = !teks;
  };
  function bukaNaik(j) {
    lihat.hidden = true;
    jenis.value = j;
    naik.hidden = false;
    tunjuk(naik);
    if (!fail.files?.length) fail.click();
  }
  $("harga-naik-tutup").addEventListener("click", () => { naik.hidden = true; });
  const base64 = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Fail tak dapat dibaca."));
    reader.readAsDataURL(file);
  });
  const semak = async (ai = false) => {
    pratonton.hidden = true;
    draf = null;
    const file = fail.files?.[0];
    $("harga-nama-fail").textContent = file ? file.name : "Excel, CSV, PDF atau gambar · had 4 MB";
    if (!file) return say("");
    if (file.size > 4 * 1024 * 1024) return say("Fail terlalu besar (had 4 MB).", true);
    const olehAi = ai || /\.(pdf|png|jpe?g|webp)$/i.test(file.name);
    say(olehAi ? "Bot sedang membaca fail… senarai panjang boleh ambil masa sehingga satu minit." : "Membaca fail…");
    fail.disabled = jenis.disabled = bacaAi.disabled = true;
    try {
      const h = await post("api/harga", { nama: file.name, jenis: jenis.value, data: await base64(file), ai });
      draf = h.id;
      const langkau = Object.entries(h.dilangkau).map(([s, n]) => `${n} ${s}`).join(", ");
      $("harga-ringkas").replaceChildren(...[
        el("span", { class: "pil", text: `${h.baris} harga` }),
        el("span", { class: "pil", text: `${h.kumpulan.length} kategori` }),
        h.format === "sistem" ? el("span", { class: "pil", text: "Export sistem klinik" }) : null,
        langkau ? el("span", { class: "subtle", text: `Tidak dimasukkan: ${langkau}` }) : null,
      ].filter(Boolean));
      $("harga-ai").hidden = h.format !== "ai";
      bacaAi.hidden = h.format === "ai" || !h.bolehAi;
      jadualHarga($("harga-pratonton-jadual"), h.senarai);
      say("");
      pratonton.hidden = false;
    } catch (error) {
      say(error.message, true);
    } finally {
      fail.disabled = jenis.disabled = bacaAi.disabled = false;
    }
  };
  fail.addEventListener("change", () => semak());
  jenis.addEventListener("change", () => semak());
  bacaAi.addEventListener("click", () => semak(true));
  guna.addEventListener("click", async () => {
    if (!draf) return;
    if (!editors.faq.stale && text.value !== editors.faq.saved && !confirm("Ada perubahan FAQ yang belum disimpan. Teruskan? Perubahan itu akan hilang.")) return;
    guna.disabled = true;
    try {
      const h = await post("api/harga/guna", { id: draf });
      draf = null;
      pratonton.hidden = true;
      fail.value = "";
      $("harga-nama-fail").textContent = "Excel, CSV, PDF atau gambar · had 4 MB";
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
