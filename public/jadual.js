// Jadual doktor: who is on duty, from KlinikOS or an uploaded roster Excel.
(() => {
  const $ = (id) => document.getElementById(id);
  const HARI = ["Ahad", "Isnin", "Selasa", "Rabu", "Khamis", "Jumaat", "Sabtu"];
  const BULAN = ["Januari", "Februari", "Mac", "April", "Mei", "Jun", "Julai", "Ogos", "September", "Oktober", "November", "Disember"];
  let data = null;
  let bulan = null; // "YYYY-MM"

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function masa(hhmm) {
    const [h, m] = String(hhmm).split(":").map(Number);
    if (Number.isNaN(h)) return "";
    const ampm = h < 12 ? "am" : "pm";
    return `${h % 12 === 0 ? 12 : h % 12}${m ? `.${String(m).padStart(2, "0")}` : ""}${ampm}`;
  }

  function bilaMasa(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    return d.toLocaleString("ms-MY", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kuala_Lumpur" });
  }

  function tunjuk(text, ok) {
    const msg = $("msg");
    msg.textContent = text;
    msg.className = `msg ${ok ? "ok" : "error"}`;
    msg.hidden = !text;
  }

  function senaraiDoktor(syif) {
    const ul = el("ul", "doktor");
    for (const s of syif) {
      const li = el("li", s.locum ? "locum" : "");
      li.append(el("b", "", s.doktor));
      const info = [s.mula && s.tamat ? `${masa(s.mula)} – ${masa(s.tamat)}` : "", s.namaPenuh || ""].filter(Boolean).join(" · ");
      if (info) li.append(el("small", "", info));
      ul.append(li);
    }
    return ul;
  }

  function lukisSumber() {
    const k = data.klinikos;
    const titik = $("titik");
    titik.className = "titik";
    let tajuk;
    const info = [];
    if (k.disambung && k.ralat) {
      titik.classList.add("ralat");
      tajuk = "KlinikOS: segerak gagal";
      info.push(k.ralat);
    } else if (k.disambung) {
      titik.classList.add("hidup");
      tajuk = "Disambung ke KlinikOS";
      info.push(k.terakhir ? `Dikemas kini ${bilaMasa(k.terakhir)}. Segerak sendiri setiap 30 minit.` : "Menunggu jadual pertama dari KlinikOS.");
      info.push("Bulan yang belum di-publish di KlinikOS tidak berubah.");
    } else {
      tajuk = "Belum disambung ke KlinikOS";
      info.push("Muat naik fail Excel roster doktor (Download dari KlinikOS).");
    }
    if (data.muatNaik) info.push(`Muat naik terakhir: ${data.muatNaik.fail} oleh ${data.muatNaik.oleh}, ${bilaMasa(data.muatNaik.masa)}.`);
    $("sumber-tajuk").textContent = tajuk;
    $("sumber-info").textContent = info.join(" ");
  }

  function lukisHariIni() {
    const syif = data.syif.filter((s) => s.tarikh === data.hariIni);
    const kotak = $("hari-ini");
    kotak.hidden = syif.length === 0;
    if (!syif.length) return;
    const d = new Date(`${data.hariIni}T00:00:00Z`);
    $("hari-ini-tarikh").textContent = `${HARI[d.getUTCDay()]}, ${d.getUTCDate()} ${BULAN[d.getUTCMonth()]}`;
    $("hari-ini-doktor").replaceWith(Object.assign(senaraiDoktor(syif), { id: "hari-ini-doktor" }));
  }

  function lukisBulan() {
    const [y, m] = bulan.split("-").map(Number);
    $("bulan").textContent = `${BULAN[m - 1]} ${y}`;
    const ikut = new Map();
    for (const s of data.syif) if (s.tarikh.startsWith(bulan)) ikut.set(s.tarikh, [...(ikut.get(s.tarikh) || []), s]);
    const ol = $("senarai");
    ol.replaceChildren();
    if (ikut.size === 0) {
      ol.append(el("li", "senarai-kosong", "Tiada jadual untuk bulan ini."));
      return;
    }
    const hariDalam = new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (let d = 1; d <= hariDalam; d++) {
      const tarikh = `${bulan}-${String(d).padStart(2, "0")}`;
      const hari = new Date(`${tarikh}T00:00:00Z`).getUTCDay();
      const li = el("li", "hari");
      if (tarikh < data.hariIni) li.classList.add("lepas");
      if (tarikh === data.hariIni) li.classList.add("kini");
      if (hari === 1 && d > 1) li.classList.add("minggu");
      li.style.animationDelay = `${Math.min(d, 20) * 12}ms`;
      const t = el("div", "tarikh");
      t.append(el("b", "", String(d)), el("span", "", HARI[hari]));
      const syif = ikut.get(tarikh);
      li.append(t, syif ? senaraiDoktor(syif) : el("span", "kosong", "Belum ada doktor"));
      ol.append(li);
    }
  }

  function bulanLain(langkah) {
    const [y, m] = bulan.split("-").map(Number);
    const d = new Date(Date.UTC(y, m - 1 + langkah, 1));
    bulan = d.toISOString().slice(0, 7);
    lukisBulan();
  }

  async function muat() {
    const res = await fetch("api/jadual");
    if (!res.ok) return tunjuk("Jadual tidak dapat dimuatkan.", false);
    data = await res.json();
    bulan ??= data.hariIni.slice(0, 7);
    $("urus").hidden = !data.bolehUrus;
    $("segerak").hidden = !data.klinikos.disambung;
    lukisSumber();
    lukisHariIni();
    lukisBulan();
  }

  async function hantar(path, body, butang) {
    butang.disabled = true;
    try {
      const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-Dashboard": "1" }, body: JSON.stringify(body) });
      const out = await res.json().catch(() => ({}));
      return { ok: res.ok, out };
    } finally {
      butang.disabled = false;
    }
  }

  $("sebelum").addEventListener("click", () => bulanLain(-1));
  $("selepas").addEventListener("click", () => bulanLain(1));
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
