// Jadual doktor: a month calendar of who is on duty, from KlinikOS or an uploaded roster Excel.
(() => {
  const $ = (id) => document.getElementById(id);
  const HARI = ["Ahad", "Isnin", "Selasa", "Rabu", "Khamis", "Jumaat", "Sabtu"];
  const HARI_PENDEK = ["Ahd", "Isn", "Sel", "Rab", "Kha", "Jum", "Sab"];
  const BULAN = ["Januari", "Februari", "Mac", "April", "Mei", "Jun", "Julai", "Ogos", "September", "Oktober", "November", "Disember"];
  const SYIF = { AM: "Pagi (AM)", PM: "Petang (PM)", FULL: "Sehari penuh", ON: "On call" };
  const kecil = window.matchMedia("(max-width: 820px)");
  let data = null;
  let bulan = null; // "YYYY-MM"
  let paparan = kecil.matches ? "senarai" : "bulan";

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function masa(hhmm) {
    const [h, m] = String(hhmm).split(":").map(Number);
    if (Number.isNaN(h)) return "";
    return `${h % 12 === 0 ? 12 : h % 12}${m ? `.${String(m).padStart(2, "0")}` : ""}${h < 12 ? "am" : "pm"}`;
  }

  function bilaMasa(iso) {
    return iso ? new Date(iso).toLocaleString("ms-MY", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kuala_Lumpur" }) : "";
  }

  const tarikhUTC = (t) => new Date(`${t}T00:00:00Z`);
  const isoHari = (d) => d.toISOString().slice(0, 10);
  const penuh = (s) => s.syif === "FULL" || (s.mula <= "09:00" && s.tamat >= "21:00");

  function tunjuk(text, ok) {
    const msg = $("msg");
    msg.textContent = text;
    msg.className = `msg ${ok ? "ok" : "error"}`;
    msg.hidden = !text;
  }

  function ikutTarikh() {
    const map = new Map();
    for (const s of data.syif) map.set(s.tarikh, [...(map.get(s.tarikh) || []), s]);
    for (const list of map.values()) list.sort((a, b) => Number(penuh(b)) - Number(penuh(a)) || a.mula.localeCompare(b.mula));
    return map;
  }

  /** One shift as an event chip: whole-day shifts are solid blocks, others a dot with the start time. */
  function acara(s, panjang = false) {
    const btn = el("button", `acara${penuh(s) ? " penuh" : ""}${s.locum ? " locum" : ""}`);
    btn.type = "button";
    btn.append(el("i"));
    if (!penuh(s) && s.mula) btn.append(el("b", "", masa(s.mula)));
    btn.append(el("span", "", s.doktor));
    if (panjang && s.mula && s.tamat) btn.append(el("small", "", `${masa(s.mula)} – ${masa(s.tamat)}`));
    btn.setAttribute("aria-label", `${s.doktor}, ${masa(s.mula)} hingga ${masa(s.tamat)}`);
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      bukaPop(s, btn);
    });
    return btn;
  }

  function lukisSumber() {
    const k = data.klinikos;
    const titik = $("titik");
    titik.className = "titik";
    const info = [];
    if (k.disambung && k.ralat) {
      titik.classList.add("ralat");
      info.push(`KlinikOS: ${k.ralat}`);
    } else if (k.disambung) {
      titik.classList.add("hidup");
      info.push(k.terakhir ? `Disambung ke KlinikOS · dikemas kini ${bilaMasa(k.terakhir)}` : "Disambung ke KlinikOS · menunggu jadual pertama");
    } else {
      info.push("Belum disambung ke KlinikOS");
    }
    if (data.muatNaik) info.push(`Muat naik terakhir: ${data.muatNaik.fail} (${data.muatNaik.oleh}, ${bilaMasa(data.muatNaik.masa)})`);
    $("sumber").textContent = info.join(" · ");
  }

  function lukisBulan() {
    const [y, m] = bulan.split("-").map(Number);
    const pertama = new Date(Date.UTC(y, m - 1, 1));
    const mula = new Date(pertama.getTime() - ((pertama.getUTCDay() + 6) % 7) * 86_400_000); // back to Monday
    const akhirBulan = new Date(Date.UTC(y, m, 0));
    const minggu = Math.ceil(((akhirBulan - mula) / 86_400_000 + 1) / 7);
    const map = ikutTarikh();
    const sel = $("sel");
    sel.replaceChildren();
    for (let i = 0; i < minggu * 7; i++) {
      const d = new Date(mula.getTime() + i * 86_400_000);
      const t = isoHari(d);
      const kotak = el("div", "sel");
      if (!t.startsWith(bulan)) kotak.classList.add("luar");
      if (t === data.hariIni) kotak.classList.add("kini");
      const no = el("span", "no", d.getUTCDate() === 1 ? `${d.getUTCDate()} ${BULAN[d.getUTCMonth()].slice(0, 3)}` : String(d.getUTCDate()));
      kotak.append(no);
      for (const s of map.get(t) || []) kotak.append(acara(s));
      sel.append(kotak);
    }
  }

  function lukisSenarai() {
    const map = ikutTarikh();
    const box = $("agenda");
    box.replaceChildren();
    const [y, m] = bulan.split("-").map(Number);
    const hari = new Date(Date.UTC(y, m, 0)).getUTCDate();
    box.append(el("div", "ag-bulan", `${BULAN[m - 1]} ${y}`));
    let ada = false;
    for (let d = 1; d <= hari; d++) {
      const t = `${bulan}-${String(d).padStart(2, "0")}`;
      const syif = map.get(t);
      if (!syif && t !== data.hariIni) continue;
      ada = true;
      const baris = el("div", `ag-hari${t === data.hariIni ? " kini" : ""}`);
      const tarikh = el("div", "ag-tarikh");
      tarikh.append(el("b", "", String(d)), el("span", "", HARI_PENDEK[tarikhUTC(t).getUTCDay()]));
      const senarai = el("div", "ag-acara");
      if (syif) for (const s of syif) senarai.append(acara(s, true));
      else senarai.append(el("span", "ag-kosong", "Belum ada doktor dalam jadual"));
      baris.append(tarikh, senarai);
      box.append(baris);
    }
    if (!ada) box.append(el("p", "ag-tiada", "Tiada jadual untuk bulan ini."));
  }

  function lukis() {
    const [y, m] = bulan.split("-").map(Number);
    $("bulan").textContent = `${BULAN[m - 1]} ${y}`;
    $("grid").hidden = paparan !== "bulan";
    $("agenda").hidden = paparan !== "senarai";
    $("v-bulan").setAttribute("aria-pressed", String(paparan === "bulan"));
    $("v-senarai").setAttribute("aria-pressed", String(paparan === "senarai"));
    tutupPop();
    if (paparan === "bulan") lukisBulan();
    else lukisSenarai();
  }

  // ---------- Details popover ----------
  function bukaPop(s, dari) {
    const d = tarikhUTC(s.tarikh);
    $("pop-nama").textContent = s.doktor;
    $("pop-masa").textContent = `${HARI[d.getUTCDay()]}, ${d.getUTCDate()} ${BULAN[d.getUTCMonth()]} · ${masa(s.mula)} – ${masa(s.tamat)}`;
    $("pop-warna").className = `pop-warna${s.locum ? " locum" : ""}`;
    const info = $("pop-info");
    info.replaceChildren();
    const tambah = (k, v) => {
      if (!v) return;
      info.append(el("dt", "", k), el("dd", "", v));
    };
    tambah("Nama penuh", s.namaPenuh);
    tambah("Syif", SYIF[s.syif] || s.syif);
    tambah("Jenis", s.locum ? "Doktor locum" : "Doktor klinik");
    tambah("Sumber", s.sumber === "klinikos" ? "KlinikOS" : "Muat naik Excel");
    const pop = $("pop");
    pop.hidden = false;
    const r = dari.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const kiri = r.right + 8 + w < innerWidth ? r.right + 8 : Math.max(12, r.left - 8 - w);
    pop.style.left = `${Math.max(12, Math.min(kiri, innerWidth - w - 12))}px`;
    pop.style.top = `${Math.max(12, Math.min(r.top - 8, innerHeight - h - 12))}px`;
    $("pop-tutup").focus();
  }
  function tutupPop() {
    $("pop").hidden = true;
  }
  $("pop-tutup").addEventListener("click", tutupPop);
  $("pop").addEventListener("click", (event) => event.stopPropagation());
  document.addEventListener("click", tutupPop);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") tutupPop();
  });

  // ---------- Navigation ----------
  function geser(langkah) {
    const [y, m] = bulan.split("-").map(Number);
    bulan = new Date(Date.UTC(y, m - 1 + langkah, 1)).toISOString().slice(0, 7);
    lukis();
  }
  $("sebelum").addEventListener("click", () => geser(-1));
  $("selepas").addEventListener("click", () => geser(1));
  $("hari-ini").addEventListener("click", () => {
    bulan = data.hariIni.slice(0, 7);
    lukis();
  });
  $("v-bulan").addEventListener("click", () => {
    paparan = "bulan";
    lukis();
  });
  $("v-senarai").addEventListener("click", () => {
    paparan = "senarai";
    lukis();
  });
  document.addEventListener("keydown", (event) => {
    if (event.target.closest?.("input, textarea")) return;
    if (event.key === "ArrowLeft") geser(-1);
    if (event.key === "ArrowRight") geser(1);
  });

  // ---------- Data ----------
  async function muat() {
    const res = await fetch("api/jadual");
    if (!res.ok) return tunjuk("Jadual tidak dapat dimuatkan.", false);
    data = await res.json();
    bulan ??= data.hariIni.slice(0, 7);
    $("urus").hidden = !data.bolehUrus;
    $("segerak").hidden = !data.klinikos.disambung;
    lukisSumber();
    lukis();
  }

  async function hantar(path, body, butang) {
    butang.disabled = true;
    try {
      const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-Dashboard": "1" }, body: JSON.stringify(body) });
      return { ok: res.ok, out: await res.json().catch(() => ({})) };
    } finally {
      butang.disabled = false;
    }
  }

  $("pilih").addEventListener("click", () => $("fail").click());
  $("fail").addEventListener("change", async () => {
    const file = $("fail").files[0];
    $("fail").value = "";
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) return tunjuk("Fail terlalu besar (had 2 MB).", false);
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    tunjuk("Membaca fail…", true);
    const { ok, out } = await hantar("api/jadual/muat-naik", { fail: file.name, data: btoa(bin) }, $("pilih"));
    if (!ok) return tunjuk(out.ralat || "Muat naik gagal.", false);
    const nama = out.bulan.map((b) => `${BULAN[Number(b.slice(5)) - 1]} ${b.slice(0, 4)}`).join(", ");
    tunjuk(`Siap: ${out.bilangan} syif untuk ${nama}. Bot terus guna jadual ini.`, true);
    bulan = out.bulan[0];
    await muat();
  });
  $("segerak").addEventListener("click", async () => {
    tunjuk("Mengambil jadual dari KlinikOS…", true);
    const { ok, out } = await hantar("api/jadual/segerak", {}, $("segerak"));
    tunjuk(ok ? "Jadual KlinikOS dikemas kini." : out.ralat || "Segerak gagal.", ok);
    await muat();
  });

  muat();
})();
