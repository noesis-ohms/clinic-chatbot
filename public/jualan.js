// Jualan: leads, bookings, what people ask for and when, packages, the bot's follow-up, and missed questions.
// Everything from the server goes in with textContent.
"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const TZ = "Asia/Kuala_Lumpur";
  const tarikhPendek = new Intl.DateTimeFormat("ms-MY", { timeZone: "UTC", day: "numeric", month: "short" });
  const masa = new Intl.DateTimeFormat("ms-MY", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const HARI = ["Isn", "Sel", "Rab", "Kha", "Jum", "Sab", "Aha"];
  let data = null;
  let sunting = null;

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
  const nombor = (n) => n.toLocaleString("ms-MY");
  const peratus = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "–");
  const rm = (n) => `RM${n.toLocaleString("en-MY", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
  const tunjuk = (id, teks, jenis) => { $(id).textContent = teks; $(id).className = `msg ${jenis}`; $(id).hidden = false; };
  async function hantar(url, body) {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Dashboard": "1" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.ralat || `HTTP ${r.status}`);
    return d;
  }

  // A tooltip that follows the bar under the pointer or the keyboard.
  const tip = el("div", { class: "tip", role: "tooltip" });
  tip.hidden = true;
  document.body.append(tip);
  function lajur(teks, tinggiProspek, tinggiTempah) {
    const l = el("div", { class: "lajur", tabindex: "0", "aria-label": teks });
    l.append(el("span", { class: "bar" }), ...(tinggiTempah !== null ? [el("span", { class: "bar tempah" })] : []));
    l.children[0].style.height = `${tinggiProspek}%`;
    if (tinggiTempah !== null) l.children[1].style.height = `${tinggiTempah}%`;
    const buka = () => {
      const r = l.getBoundingClientRect();
      tip.textContent = teks;
      tip.style.left = `${Math.min(Math.max(r.left + r.width / 2, 90), innerWidth - 90)}px`;
      tip.style.top = `${r.top}px`;
      tip.hidden = false;
    };
    l.addEventListener("pointerenter", buka);
    l.addEventListener("focus", buka);
    l.addEventListener("pointerleave", () => { tip.hidden = true; });
    l.addEventListener("blur", () => { tip.hidden = true; });
    return l;
  }

  async function muat() {
    $("segar").disabled = true;
    try {
      const r = await fetch(`api/jualan?hari=${$("hari").value}`, { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.ralat || `HTTP ${r.status}`);
      data = d;
      $("msg").hidden = true;
      lukis();
    } catch (error) {
      tunjuk("msg", `Tidak dapat memuat (${error.message}).`, "error");
    } finally {
      $("segar").disabled = false;
    }
  }

  function lukis() {
    const d = data;
    $("t-prospek").textContent = nombor(d.prospek);
    $("t-tempah").textContent = nombor(d.tempah);
    $("t-kadar").textContent = d.kadar === null ? "melalui chat" : `${d.kadar}% daripada prospek`;
    $("t-takjadi").textContent = nombor(d.takJadi);
    $("t-staf").textContent = d.keStaf ? `${nombor(d.keStaf)} diserah kepada staf` : "tiada tempahan melalui chat";
    $("t-susul").textContent = nombor(d.susul.dihantar);
    $("t-susul-info").textContent = d.tetapan.susulanAktif
      ? `${nombor(d.susul.dibalas)} dibalas · ${nombor(d.susul.tempah)} jadi tempah`
      : "tutup: hidupkan di bawah";

    // Per day.
    const maks = Math.max(1, ...d.harian.map((h) => h.prospek));
    $("harian").replaceChildren(...d.harian.map((h) => lajur(
      `${tarikhPendek.format(new Date(`${h.tarikh}T00:00:00Z`))}: ${h.prospek} prospek, ${h.tempah} tempah`,
      (h.prospek / maks) * 100, (h.tempah / maks) * 100,
    )));
    $("harian").setAttribute("aria-label", `Prospek dan tempahan setiap hari, ${d.dari} hingga ${d.hingga}`);
    const awal = d.harian[0], akhir = d.harian.at(-1), tengah = d.harian[Math.floor(d.harian.length / 2)];
    $("harian-paksi").replaceChildren(...[awal, tengah, akhir].map((h) => el("span", { text: tarikhPendek.format(new Date(`${h.tarikh}T00:00:00Z`)) })));

    // What people ask for.
    const atas = Math.max(1, ...d.perkhidmatan.map((p) => p.prospek));
    $("khidmat").replaceChildren(...d.perkhidmatan.map((p) => {
      const meter = el("div", { class: "meter", "aria-hidden": "true" }, [el("span"), el("span", { class: "tempah" })]);
      meter.children[0].style.width = `${(p.prospek / atas) * 100}%`;
      meter.children[1].style.width = `${(p.tempah / atas) * 100}%`;
      return el("tr", {}, [
        el("td", {}, [el("div", { text: p.nama }), meter]),
        el("td", { class: "n", text: nombor(p.prospek) }),
        el("td", { class: "n", text: nombor(p.tempah) }),
        el("td", { class: "n", text: peratus(p.tempah, p.prospek) }),
      ]);
    }));
    $("khidmat-kosong").hidden = d.perkhidmatan.length > 0;

    // When.
    const maksJam = Math.max(1, ...d.ikutJam);
    $("jam").replaceChildren(...d.ikutJam.map((n, j) => lajur(`${String(j).padStart(2, "0")}:00: ${n} prospek`, (n / maksJam) * 100, null)));
    $("jam").setAttribute("aria-label", "Prospek mengikut jam");
    const jamSibuk = d.ikutJam.indexOf(Math.max(...d.ikutJam));
    const maksHari = Math.max(1, ...d.ikutHari);
    $("minggu").replaceChildren(...d.ikutHari.map((n, i) => {
      const b = el("b", { title: `${HARI[i]}: ${n} prospek` });
      b.style.setProperty("--k", `${Math.round((n / maksHari) * 100)}%`);
      return el("div", { "aria-label": `${HARI[i]}: ${n} prospek` }, [b, HARI[i]]);
    }));
    $("bila-info").textContent = d.prospek ? `Paling sibuk sekitar ${String(jamSibuk).padStart(2, "0")}:00` : "";

    lukisPakej();
    lukisTetapan();

    $("terlepas").replaceChildren(...d.terlepas.map((t) => el("li", {}, [
      el("small", { text: `${t.kali > 1 ? `${t.kali} kali · terakhir ` : ""}${masa.format(new Date(t.ts))}${t.perkhidmatan ? ` · ${t.perkhidmatan}` : ""}` }),
      t.soalan,
    ])));
    $("terlepas-kosong").hidden = d.terlepas.length > 0;
  }

  function lukisPakej() {
    const prestasi = new Map((data.prestasiPakej ?? []).map((p) => [p.id, p]));
    const senarai = data.pakej ?? [];
    $("pakej").replaceChildren(...senarai.map((p) => {
      const n = prestasi.get(p.id) ?? { ditawar: 0, tempah: 0 };
      const b = el("button", { type: "button", class: "btn small", text: "Ubah" });
      b.addEventListener("click", () => buka(p));
      return el("li", {}, [
        el("div", {}, [el("div", { class: "nama", text: p.nama }), el("div", { class: "isi", text: [p.termasuk, p.untuk && `Sesuai: ${p.untuk}`].filter(Boolean).join(" · ") })]),
        el("span", { class: "harga", text: rm(p.harga) }),
        b,
        el("div", { class: "statistik" }, [
          el("span", { class: `pil${p.aktif && !(p.hingga && p.hingga < hariIni()) ? " on" : ""}`, text: !p.aktif ? "Tutup" : p.hingga && p.hingga < hariIni() ? "Tamat" : "Aktif" }),
          p.hingga ? el("span", { text: `Hingga ${tarikhPendek.format(new Date(`${p.hingga}T00:00:00Z`))}` }) : null,
          el("span", { text: `Ditawarkan dalam ${nombor(n.ditawar)} chat · ${nombor(n.tempah)} jadi tempah` }),
        ]),
      ]);
    }));
    $("pakej-kosong").hidden = senarai.length > 0;
  }
  const hariIni = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);

  function lukisTetapan() {
    const t = data.tetapan;
    $("susul-aktif").checked = t.susulanAktif;
    $("susul-jam").value = String(t.susulanSelepasJam);
    $("susul-pil").textContent = t.susulanAktif ? "Hidup" : "Tutup";
    $("susul-pil").className = `pil${t.susulanAktif ? " on" : ""}`;
    $("laporan-emel").value = t.laporanEmel;
    $("laporan-emel").disabled = !data.bolehUbahEmel;
    $("emel-nota").textContent = !data.bolehUbahEmel ? "Hanya pemilik boleh tukar emel ini."
      : !data.smtp ? "Emel staf belum disediakan di server: laporan tidak dihantar sehingga ia disediakan."
      : "Kosongkan untuk berhenti. Paling banyak 3 emel, dipisah koma.";
  }

  $("tetapan").addEventListener("submit", async (e) => {
    e.preventDefault();
    const butang = e.submitter ?? $("tetapan").querySelector("button");
    butang.disabled = true;
    try {
      data.tetapan = await hantar("api/jualan/tetapan", {
        susulanAktif: $("susul-aktif").checked, susulanSelepasJam: Number($("susul-jam").value),
        ...(data.bolehUbahEmel ? { laporanEmel: $("laporan-emel").value } : {}),
      });
      lukisTetapan();
      lukis();
      tunjuk("msg", "Tetapan disimpan.", "ok");
    } catch (error) {
      tunjuk("msg", `Tidak disimpan (${error.message}).`, "error");
    } finally {
      butang.disabled = false;
    }
  });

  function buka(p) {
    sunting = p;
    $("dlg-pakej-tajuk").textContent = p ? "Ubah pakej" : "Pakej baru";
    $("p-nama").value = p?.nama ?? "";
    $("p-harga").value = p ? String(p.harga) : "";
    $("p-termasuk").value = p?.termasuk ?? "";
    $("p-untuk").value = p?.untuk ?? "";
    $("p-hingga").value = p?.hingga ?? "";
    $("p-aktif").checked = p ? p.aktif : true;
    $("p-padam").hidden = !p;
    $("dlg-msg").hidden = true;
    $("dlg-pakej").showModal();
    $("p-nama").focus();
  }
  $("pakej-baru").addEventListener("click", () => buka(null));
  $("p-batal").addEventListener("click", () => $("dlg-pakej").close());
  $("borang-pakej").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("p-simpan").disabled = true;
    try {
      const d = await hantar("api/jualan/pakej", { pakej: {
        ...(sunting ? { id: sunting.id } : {}), nama: $("p-nama").value, harga: Number($("p-harga").value),
        termasuk: $("p-termasuk").value, untuk: $("p-untuk").value, hingga: $("p-hingga").value || null, aktif: $("p-aktif").checked,
      } });
      data.pakej = d.pakej;
      lukisPakej();
      $("dlg-pakej").close();
    } catch (error) {
      tunjuk("dlg-msg", `Tidak disimpan (${error.message}).`, "error");
    } finally {
      $("p-simpan").disabled = false;
    }
  });
  $("p-padam").addEventListener("click", async () => {
    if (!sunting || !confirm(`Padam pakej "${sunting.nama}"? Bot tidak akan tawarkannya lagi.`)) return;
    try {
      data.pakej = (await hantar("api/jualan/pakej", { padam: sunting.id })).pakej;
      lukisPakej();
      $("dlg-pakej").close();
    } catch (error) {
      tunjuk("dlg-msg", `Tidak dipadam (${error.message}).`, "error");
    }
  });
  $("hari").addEventListener("change", muat);
  $("segar").addEventListener("click", muat);
  muat();
})();
