// Log mesej: every WhatsApp message in and out, and what became of it. Refreshes itself while open.
// Everything from the server goes in with textContent.
"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const TZ = "Asia/Kuala_Lumpur";
  const jam = new Intl.DateTimeFormat("ms-MY", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const tarikhJam = new Intl.DateTimeFormat("ms-MY", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const hariMy = (ms) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
  const nombor = (n) => n.toLocaleString("ms-MY");
  const STATUS = { diterima: "Diterima", dihantar: "Dihantar", sampai: "Sampai", dibaca: "Dibaca", gagal: "Gagal", disekat: "Disekat" };
  const JENIS = { text: "Teks", image: "Gambar", sticker: "Pelekat", reaction: "Reaksi", template: "Templat", audio: "Suara", video: "Video", document: "Dokumen", location: "Lokasi", contacts: "Kenalan", webhook: "Webhook" };
  const OLEH = { pesakit: "Pesakit", bot: "Bot", staf: "Staf", templat: "Templat" };
  const LANGKAH = 200;
  const SEGAR_MS = 20_000;
  let data = null;
  let tapis = "";
  let had = LANGKAH;

  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "text") node.textContent = v;
      else if (k === "class") node.className = v;
      else node.setAttribute(k, v);
    }
    for (const c of children) if (c != null && c !== false) node.append(c);
    return node;
  }
  const svg = (d) => {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", "2"); s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round"); s.setAttribute("aria-hidden", "true");
    for (const p of d) { const path = document.createElementNS("http://www.w3.org/2000/svg", "path"); path.setAttribute("d", p); s.append(path); }
    return s;
  };
  const masaOf = (iso) => {
    const ms = Date.parse(iso);
    return hariMy(ms) === hariMy(Date.now()) ? jam.format(ms) : tarikhJam.format(ms);
  };
  const lalu = (iso) => {
    if (!iso) return "tiada lagi";
    const minit = Math.round((Date.now() - Date.parse(iso)) / 60_000);
    if (minit < 1) return "baru tadi";
    if (minit < 60) return `${minit} minit lalu`;
    if (minit < 24 * 60) return `${Math.round(minit / 60)} jam lalu`;
    return masaOf(iso);
  };
  const papar = (id) => /^\d+$/.test(id) ? `+${id}` : id;

  async function muat(diam = false) {
    try {
      const r = await fetch(`api/log-mesej?hari=${encodeURIComponent($("hari").value)}`, { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.ralat || `HTTP ${r.status}`);
      data = d;
      if (!diam) had = LANGKAH;
      $("msg").hidden = true;
      lukis();
    } catch (error) {
      if (diam) return;
      $("msg").textContent = `Tidak dapat memuatkan (${error.message}).`;
      $("msg").className = "msg error";
      $("msg").hidden = false;
    }
  }

  function lukis() {
    const d = data;
    const j = d.jumlah;
    // Is WhatsApp flowing? The newest message in and out.
    const masalah = j.gagal + j.disekat;
    $("aliran").replaceChildren(
      el("span", {}, [el("span", { class: `titik${masalah ? " amaran" : ""}`, "aria-hidden": "true" }), "Mesej masuk terakhir: ", el("b", { text: lalu(d.terakhirMasuk) })]),
      el("span", {}, ["Mesej keluar terakhir: ", el("b", { text: lalu(d.terakhirKeluar) })]),
    );
    $("t-masuk").textContent = nombor(j.masuk);
    $("t-keluar").textContent = nombor(j.keluar);
    const sampai = j.sampai + j.dibaca;
    $("t-sampai").textContent = nombor(sampai);
    $("t-sampai-info").textContent = j.keluar ? `${Math.round((sampai / j.keluar) * 100)}% sampai · ${nombor(j.dibaca)} dibaca` : "belum ada mesej keluar";
    $("t-gagal").textContent = nombor(j.gagal);
    $("t-disekat").textContent = nombor(j.disekat);
    document.querySelector(".tile.gagal").classList.toggle("ada", j.gagal > 0);
    document.querySelector(".tile.disekat").classList.toggle("ada", j.disekat > 0);

    $("sebab-kad").hidden = !d.sebab.length;
    $("sebab").replaceChildren(...d.sebab.map((s) => el("li", {}, [
      el("span", { class: `pil ${s.status}`, text: STATUS[s.status] }),
      el("span", {}, [s.sebab, s.kod !== undefined ? el("span", { class: "kod", text: ` (kod ${s.kod})` }) : null]),
      el("span", { class: "bil", text: nombor(s.bil) }),
    ])));
    lukisSenarai();
  }

  function lukisSenarai() {
    const d = data;
    const nama = new Map();
    for (const m of d.senarai) if (m.nama && m.telefon && !nama.has(m.telefon)) nama.set(m.telefon, m.nama);
    const cari = $("cari").value.trim().toLowerCase().replace(/^\+/, "");
    const tapisan = d.senarai.filter((m) => {
      if (tapis === "masuk" || tapis === "keluar") { if (m.arah !== tapis) return false; }
      else if (tapis === "dibaca") { if (m.status !== "sampai" && m.status !== "dibaca") return false; }
      else if (tapis && m.status !== tapis) return false;
      if (!cari) return true;
      return m.telefon.toLowerCase().includes(cari) || (nama.get(m.telefon) ?? "").toLowerCase().includes(cari);
    });
    const tunjuk = tapisan.slice(0, had);
    $("isi").replaceChildren(...tunjuk.map((m) => {
      const n = nama.get(m.telefon);
      const masuk = m.arah === "masuk";
      const jenis = JENIS[m.jenis] ?? m.jenis;
      const oleh = OLEH[m.oleh] ?? "";
      const pesakit = m.telefon
        ? el("a", { href: `peti-masuk.html#${encodeURIComponent(m.telefon)}`, title: "Buka chat di Peti masuk" }, [n ?? papar(m.telefon), n ? el("span", { class: "no", text: papar(m.telefon) }) : null])
        : el("span", { class: "muted", text: "—" });
      return el("tr", {}, [
        el("td", { class: "masa", text: masaOf(m.ts), title: new Date(m.ts).toLocaleString("ms-MY", { timeZone: TZ }) }),
        el("td", { class: "arah-sel" }, [el("span", { class: "arah" }, [
          svg(masuk ? ["M12 5v14", "M6 13l6 6 6-6"] : ["M12 19V5", "M6 11l6-6 6 6"]), masuk ? "Masuk" : "Keluar",
          el("span", { class: "hp-sahaja", text: ` · ${jenis}${oleh && !masuk ? ` · ${oleh}` : ""}` }),
        ])]),
        el("td", { class: "pesakit" }, [pesakit]),
        el("td", { class: "jenis", text: jenis }),
        el("td", { class: "oleh", text: oleh }),
        el("td", { class: "status" }, [el("span", {
          class: `pil ${m.status}`, text: STATUS[m.status] ?? m.status,
          ...(m.dibacaPada ? { title: `Dibaca ${masaOf(m.dibacaPada)}` } : m.sampaiPada ? { title: `Sampai ${masaOf(m.sampaiPada)}` } : {}),
        })]),
        el("td", { class: "sebab-sel", text: m.sebab ? `${m.sebab}${m.kod !== undefined ? ` (kod ${m.kod})` : ""}` : "" }),
      ]);
    }));
    $("kosong").hidden = tapisan.length > 0;
    $("kosong").textContent = d.senarai.length ? "Tiada mesej yang padan." : "Tiada mesej dalam tempoh ini.";
    $("lagi").hidden = tapisan.length <= had;
    $("log-info").textContent = `${nombor(tapisan.length)} mesej${d.terpotong ? " (3,000 terbaru)" : ""}`;
    for (const b of document.querySelectorAll("[data-tapis]")) b.setAttribute("aria-pressed", String((b.dataset.tapis ?? "") === tapis));
  }

  function pilih(t) {
    tapis = tapis === t && t ? "" : t;
    had = LANGKAH;
    if (data) lukisSenarai();
  }
  for (const b of document.querySelectorAll("[data-tapis]")) b.addEventListener("click", () => pilih(b.dataset.tapis ?? ""));
  $("cari").addEventListener("input", () => { had = LANGKAH; if (data) lukisSenarai(); });
  $("lagi").addEventListener("click", () => { had += LANGKAH; lukisSenarai(); });
  $("hari").addEventListener("change", () => muat());
  $("segar").addEventListener("click", () => muat());
  // New messages show up by themselves while the page is open.
  setInterval(() => { if (!document.hidden) muat(true); }, SEGAR_MS);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) muat(true); });
  muat();
})();
