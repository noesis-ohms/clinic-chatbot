// Laporan kos: the owner's monthly claim for the bot's API cost plus a service charge.
(() => {
  const $ = (id) => document.getElementById(id);
  const BULAN = ["Januari", "Februari", "Mac", "April", "Mei", "Jun", "Julai", "Ogos", "September", "Oktober", "November", "Disember"];
  const rm = (n) => n.toLocaleString("ms-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const nombor = (n) => n.toLocaleString("ms-MY");
  const namaBulan = (b) => `${BULAN[Number(b.slice(5)) - 1]} ${b.slice(0, 4)}`;
  const tarikhPenuh = (d) => d.toLocaleDateString("ms-MY", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kuala_Lumpur" });

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function lukis(l) {
    const select = $("bulan");
    if (!select.options.length) {
      for (const b of l.bulanAda) select.append(new Option(namaBulan(b), b));
    }
    select.value = l.bulan;
    $("caj").value = String(l.cajPeratus);
    $("server").value = String(l.serverRm);

    // A month that has not ended yet is a partial report: say up to when.
    const hariIni = new Date(new Date(l.dibuat).getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
    $("k-bulan").textContent = hariIni.startsWith(l.bulan)
      ? `${namaBulan(l.bulan)} (setakat ${Number(hariIni.slice(8))} ${BULAN[Number(l.bulan.slice(5)) - 1].slice(0, 3)})`
      : namaBulan(l.bulan);
    $("k-oleh").textContent = l.olehNama;
    if (l.cawangan) $("k-kepada").textContent = l.cawangan;
    $("k-tarikh").textContent = tarikhPenuh(new Date(l.dibuat));
    const kod = (window.cawanganKini || "teratai").slice(0, 3).toUpperCase();
    $("k-rujukan").textContent = `LK-${kod}-${l.bulan.replace("-", "")}`;
    const t = l.token;
    const jumlahToken = t.input + t.output + t.cacheRead + t.cacheWrite;
    $("k-api-info").textContent =
      `${nombor(l.mesej)} balasan WhatsApp · ${nombor(jumlahToken)} token · USD ${l.kosUsd.toFixed(4)} × RM${l.kadar.toFixed(4)}`;
    $("k-api").textContent = rm(l.kosRm);
    $("k-caj-label").textContent = `Caj perkhidmatan (${l.cajPeratus}%)`;
    $("k-caj").textContent = rm(l.cajRm);
    $("k-server").textContent = rm(l.serverRm);
    $("k-server-baris").hidden = l.serverRm === 0;
    $("k-token").textContent = nombor(jumlahToken);
    $("k-jumlah").textContent = `RM ${rm(l.jumlahRm)}`;
    $("k-mesej").textContent = nombor(l.mesej);
    $("k-perbualan").textContent = nombor(l.perbualan);
    $("k-purata").textContent = l.mesej ? `RM${(l.kosRm / l.mesej).toFixed(4)}` : "–";

    const body = $("k-hari");
    body.replaceChildren();
    if (!l.hari.length) {
      const tr = el("tr", null, "kosong");
      const td = el("td", "Tiada balasan bot pada bulan ini.");
      td.colSpan = 4;
      tr.append(td);
      body.append(tr);
    }
    for (const h of l.hari) {
      const d = new Date(`${h.tarikh}T00:00:00Z`);
      const tr = el("tr");
      tr.append(
        el("td", d.toLocaleDateString("ms-MY", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })),
        el("td", nombor(h.mesej), "nombor"),
        el("td", nombor(h.token), "nombor"),
        el("td", (h.kosUsd * l.kadar).toFixed(4), "nombor"),
      );
      body.append(tr);
    }

    const k = l.kadarInfo;
    const sumber = k.anggaran ? "anggaran (kadar semasa belum diambil)" : `${k.sumber}, ${k.tarikh || tarikhPenuh(new Date(k.masa))}`;
    $("k-nota").replaceChildren(
      el("p", "Kos API dikira ikut harga senarai Claude bagi token yang digunakan oleh setiap balasan bot dalam bulan ini (waktu Malaysia)."),
      el("p", `Kadar tukaran: 1 USD = RM${l.kadar.toFixed(4)} (${sumber}).`),
      el("p", `Token: ${nombor(t.input)} input, ${nombor(t.output)} output, ${nombor(t.cacheRead)} baca cache, ${nombor(t.cacheWrite)} tulis cache.`),
      el("p", "Kos penyelenggaraan server ialah caj tetap bulanan. Tidak termasuk caj WhatsApp daripada Meta, atau penggunaan Latih bot dan Otak bot di dashboard."),
    );
    document.title = `Laporan kos ${namaBulan(l.bulan)} · chatyclinic`;
  }

  async function muat() {
    const q = new URLSearchParams();
    if ($("bulan").value) q.set("bulan", $("bulan").value);
    q.set("caj", $("caj").value || "20");
    q.set("server", $("server").value || "0");
    const res = await fetch(`api/laporan?${q}`);
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      $("msg").textContent = out.ralat || "Laporan tidak dapat dimuatkan.";
      $("msg").className = "msg error";
      $("msg").hidden = false;
      return;
    }
    $("msg").hidden = true;
    lukis(out);
  }

  $("bulan").addEventListener("change", muat);
  $("caj").addEventListener("change", muat);
  $("server").addEventListener("change", muat);
  $("cetak").addEventListener("click", () => window.print());
  muat();
})();
