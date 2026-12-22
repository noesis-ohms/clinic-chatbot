// Aktiviti latih bot: the owner's summary of who trained the bot, when, and what they put in.
// Everything from the server goes in with textContent.
"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const TZ = "Asia/Kuala_Lumpur";
  const masa = new Intl.DateTimeFormat("ms-MY", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const tarikhPanjang = new Intl.DateTimeFormat("ms-MY", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const tarikhPendek = new Intl.DateTimeFormat("ms-MY", { timeZone: "UTC", day: "numeric", month: "short" });
  const tarikhMasa = new Intl.DateTimeFormat("ms-MY", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const hariMy = (iso) => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 10);
  const nombor = (n) => n.toLocaleString("ms-MY");
  const JENIS = {
    tanya: "Tanya bot", guna: "Guna cadangan", faq: "Edit FAQ", gaya: "Edit gaya", pulih: "Pulihkan versi",
    harga: "Senarai harga", otak_tambah: "Tambah pelajaran", otak_lulus: "Lulus pelajaran", otak_tolak: "Tolak pelajaran",
    otak_ubah: "Ubah pelajaran", otak_padam: "Padam pelajaran", otak_cadang: "Minta cadangan",
  };
  const KUMPULAN = { tanya: "tanya", guna: "kandungan", faq: "kandungan", gaya: "kandungan", pulih: "kandungan", harga: "harga", pakej: "kandungan", jualan: "kandungan" };
  const kumpulan = (j) => KUMPULAN[j] ?? "otak";
  const LANGKAH = 150;
  let data = null;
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
  const hari = (t) => tarikhPanjang.format(new Date(`${t}T00:00:00Z`));
  const pendek = (t) => tarikhPendek.format(new Date(`${t}T00:00:00Z`));
  const namaOf = (oleh) => data.orang.find((o) => o.oleh === oleh)?.nama ?? oleh;

  async function muat() {
    const q = new URLSearchParams({ hari: $("hari").value, tapis: $("tapis").value || "semua" });
    try {
      const r = await fetch(`api/aktiviti?${q}`, { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.ralat || `HTTP ${r.status}`);
      data = d;
      had = LANGKAH;
      $("msg").hidden = true;
      lukis();
    } catch (error) {
      $("msg").textContent = `Tidak dapat memuatkan (${error.message}).`;
      $("msg").className = "msg error";
      $("msg").hidden = false;
    }
  }

  function lukis() {
    const d = data;
    // Branch filter: shown only when there is more than one branch.
    const tapis = $("tapis");
    if (!tapis.options.length) {
      tapis.append(new Option("Semua cawangan", "semua"), ...d.cawanganSenarai.map((c) => new Option(c.nama, c.id)));
    }
    tapis.value = d.tapis;
    $("tapis-label").hidden = d.cawanganSenarai.length < 2;
    $("akt-julat").textContent = `${hari(d.dari)} hingga ${hari(d.hingga)}` +
      (d.rekodSejak ? ` · rekod bermula ${tarikhMasa.format(new Date(d.rekodSejak))}` : " · belum ada rekod");

    // Tiles.
    const aktifHari = d.hari.filter((h) => h.jumlah).length;
    $("t-jumlah").textContent = nombor(d.jumlah);
    $("t-sehari").textContent = d.jumlah ? `purata ${(d.jumlah / d.bilHari).toLocaleString("ms-MY", { maximumFractionDigits: 1 })} sehari` : "tiada aktiviti";
    $("t-staf").textContent = nombor(d.orang.length);
    $("t-staf-info").textContent = `${aktifHari} daripada ${d.bilHari} hari ada latihan`;
    const juara = d.orang[0];
    $("t-juara").textContent = juara ? juara.nama : "–";
    $("t-juara-info").textContent = juara ? `${nombor(juara.jumlah)} aktiviti · ${Math.round((juara.jumlah / d.jumlah) * 100)}% daripada semua` : "";
    const sibuk = [...d.hari].sort((a, b) => b.jumlah - a.jumlah)[0];
    $("t-sibuk").textContent = sibuk?.jumlah ? pendek(sibuk.tarikh) : "–";
    $("t-sibuk-info").textContent = sibuk?.jumlah ? `${nombor(sibuk.jumlah)} aktiviti` : "";

    lukisCarta();
    lukisStaf();
    lukisPenapis();
    lukisLog();
  }

  // One bar a day; hover or focus shows who did how many.
  function lukisCarta() {
    const d = data;
    const maks = Math.max(1, ...d.hari.map((h) => h.jumlah));
    const carta = $("carta");
    carta.style.setProperty("--n", String(d.hari.length));
    carta.setAttribute("aria-label", `Aktiviti setiap hari, paling tinggi ${maks} sehari`);
    $("carta-info").textContent = `Paling tinggi ${nombor(maks)} sehari`;
    carta.replaceChildren(
      el("span", { class: "carta-maks", text: nombor(maks) }),
      ...d.hari.map((h) => {
        const lajur = el("div", { class: `lajur${h.jumlah ? "" : " kosong"}`, tabindex: h.jumlah ? "0" : "-1", "aria-label": `${hari(h.tarikh)}: ${h.jumlah} aktiviti` }, [
          el("span", { class: "bar" }),
        ]);
        lajur.firstChild.style.height = `${h.jumlah ? Math.max(3, (h.jumlah / maks) * 100) : 0}%`;
        const tunjuk = () => tip(lajur, h);
        lajur.addEventListener("mouseenter", tunjuk);
        lajur.addEventListener("focus", tunjuk);
        lajur.addEventListener("mouseleave", () => { $("tip").hidden = true; });
        lajur.addEventListener("blur", () => { $("tip").hidden = true; });
        lajur.addEventListener("click", () => {
          // A day: show what happened that day in the list below.
          $("cari").value = "";
          hariDipilih = hariDipilih === h.tarikh ? null : h.tarikh;
          had = LANGKAH;
          lukisLog();
          $("log").scrollIntoView({ behavior: "smooth", block: "start" });
        });
        return lajur;
      }),
    );
    const n = d.hari.length;
    const tengah = d.hari[Math.floor((n - 1) / 2)];
    $("carta-paksi").replaceChildren(el("span", { text: pendek(d.hari[0].tarikh) }), el("span", { text: pendek(tengah.tarikh) }), el("span", { text: pendek(d.hari[n - 1].tarikh) }));
  }

  function tip(lajur, h) {
    const box = $("tip");
    const orang = Object.entries(h.ikutOrang).sort((a, b) => b[1] - a[1]);
    box.replaceChildren(
      el("strong", { text: hari(h.tarikh) }),
      el("span", { class: "tip-jumlah", text: `${nombor(h.jumlah)} aktiviti` }),
      ...orang.slice(0, 6).map(([oleh, n]) => el("span", { class: "tip-baris" }, [el("span", { text: namaOf(oleh) }), el("b", { text: nombor(n) })])),
      orang.length > 6 ? el("span", { class: "muted small", text: `+${orang.length - 6} lagi` }) : null,
      h.jumlah ? el("span", { class: "muted small", text: "Tekan untuk lihat butiran" }) : null,
    );
    box.hidden = false;
    const kad = $("carta").closest(".kad").getBoundingClientRect();
    const r = lajur.getBoundingClientRect();
    const w = box.offsetWidth;
    box.style.left = `${Math.max(8, Math.min(kad.width - w - 8, r.left - kad.left + r.width / 2 - w / 2))}px`;
    box.style.top = `${r.top - kad.top - box.offsetHeight - 8 < 0 ? r.bottom - kad.top + 8 : r.top - kad.top - box.offsetHeight - 8}px`;
  }

  function lukisStaf() {
    const d = data;
    const maks = Math.max(1, ...d.orang.map((o) => o.jumlah));
    if (!d.orang.length) {
      $("staf-isi").replaceChildren(el("tr", {}, [el("td", { colspan: "9", class: "kosong-teks", text: "Belum ada staf yang latih bot dalam tempoh ini." })]));
      return;
    }
    $("staf-isi").replaceChildren(...d.orang.map((o, i) => {
      const butang = el("button", { type: "button", class: "nama-btn", "aria-pressed": String($("orang").value === o.oleh) }, [
        el("span", { class: "kedudukan", text: String(i + 1) }),
        el("span", { class: "nama-teks", text: o.nama }),
      ]);
      butang.addEventListener("click", () => {
        $("orang").value = $("orang").value === o.oleh ? "" : o.oleh;
        had = LANGKAH;
        lukisStaf();
        lukisLog();
      });
      const bar = el("span", { class: "meter" }, [el("span")]);
      bar.firstChild.style.width = `${(o.jumlah / maks) * 100}%`;
      return el("tr", {}, [
        el("th", { scope: "row" }, [butang]),
        el("td", { class: "nombor jumlah" }, [el("b", { text: nombor(o.jumlah) }), bar]),
        el("td", { class: "nombor", text: nombor(o.ikut.tanya) }),
        el("td", { class: "nombor", text: nombor(o.ikut.kandungan) }),
        el("td", { class: "nombor", text: nombor(o.ikut.harga) }),
        el("td", { class: "nombor", text: nombor(o.ikut.otak) }),
        el("td", { class: "nombor", text: nombor(o.barisTambah) }),
        el("td", { class: "nombor", text: nombor(o.hariAktif) }),
        el("td", { class: "terakhir", text: tarikhMasa.format(new Date(o.terakhir)) }),
      ]);
    }));
  }

  function lukisPenapis() {
    const orang = $("orang");
    const pilihOrang = orang.value;
    orang.replaceChildren(new Option("Semua staf", ""), ...data.orang.map((o) => new Option(`${o.nama} (${o.jumlah})`, o.oleh)));
    orang.value = data.orang.some((o) => o.oleh === pilihOrang) ? pilihOrang : "";
    const jenis = $("jenis");
    const pilihJenis = jenis.value;
    const ada = Object.entries(data.ikutJenis).sort((a, b) => b[1] - a[1]);
    jenis.replaceChildren(new Option("Semua jenis", ""), ...ada.map(([j, n]) => new Option(`${JENIS[j] ?? j} (${n})`, j)));
    jenis.value = data.ikutJenis[pilihJenis] ? pilihJenis : "";
  }

  let hariDipilih = null;
  function lukisLog() {
    const kata = $("cari").value.trim().toLowerCase();
    const orang = $("orang").value;
    const jenis = $("jenis").value;
    const cawanganBanyak = data.cawanganSenarai.length > 1 && data.tapis === "semua";
    const namaCaw = Object.fromEntries(data.cawanganSenarai.map((c) => [c.id, c.nama]));
    const ada = data.senarai.filter((a) =>
      (!orang || a.oleh === orang) && (!jenis || a.jenis === jenis) && (!hariDipilih || hariMy(a.ts) === hariDipilih) &&
      (!kata || `${a.nama} ${a.ringkas} ${JENIS[a.jenis] ?? ""}`.toLowerCase().includes(kata)));
    const tapisan = [orang ? namaOf(orang) : "", jenis ? JENIS[jenis] : "", hariDipilih ? pendek(hariDipilih) : ""].filter(Boolean);
    $("log-info").textContent = `${nombor(ada.length)} aktiviti${tapisan.length ? ` · ${tapisan.join(" · ")}` : ""}`;
    const nodes = [];
    let kini = "";
    for (const a of ada.slice(0, had)) {
      const h = hariMy(a.ts);
      if (h !== kini) {
        kini = h;
        nodes.push(el("li", { class: "log-hari", text: hari(h) }));
      }
      nodes.push(el("li", { class: `log-item k-${kumpulan(a.jenis)}` }, [
        el("span", { class: "log-masa", text: masa.format(new Date(a.ts)) }),
        el("div", { class: "log-isi" }, [
          el("div", { class: "log-atas" }, [
            el("strong", { text: a.nama }),
            el("span", { class: "chip", text: JENIS[a.jenis] ?? a.jenis }),
            a.tambah || a.buang ? el("span", { class: "baris-beza" }, [
              a.tambah ? el("span", { class: "plus", text: `+${a.tambah}` }) : null,
              a.buang ? el("span", { class: "minus", text: `−${a.buang}` }) : null,
              el("span", { class: "sr", text: " baris" }),
            ]) : null,
            cawanganBanyak ? el("span", { class: "muted small", text: namaCaw[a.cawangan] ?? a.cawangan }) : null,
          ]),
          el("p", { class: "log-ringkas", text: a.ringkas }),
        ]),
      ]));
    }
    if (!ada.length) nodes.push(el("li", { class: "kosong-teks", text: data.jumlah ? "Tiada aktiviti sepadan." : "Belum ada aktiviti dalam tempoh ini. Aktiviti direkod bila staf guna Latih bot." }));
    $("log").replaceChildren(...nodes);
    $("lagi").hidden = ada.length <= had;
    $("lagi").textContent = `Tunjuk lagi (${nombor(ada.length - had)} lagi)`;
    if (hariDipilih) {
      const buang = el("button", { type: "button", class: "btn small", text: `✕ ${pendek(hariDipilih)}` });
      buang.addEventListener("click", () => { hariDipilih = null; lukisLog(); });
      $("log-info").append(" ", buang);
    }
  }

  $("hari").addEventListener("change", muat);
  $("tapis").addEventListener("change", muat);
  $("cari").addEventListener("input", () => { had = LANGKAH; lukisLog(); });
  $("orang").addEventListener("change", () => { had = LANGKAH; lukisStaf(); lukisLog(); });
  $("jenis").addEventListener("change", () => { had = LANGKAH; lukisLog(); });
  $("lagi").addEventListener("click", () => { had += LANGKAH; lukisLog(); });
  $("cetak").addEventListener("click", () => {
    // Print the whole list, not just the first page of it.
    had = Infinity;
    lukisLog();
    print();
  });
  muat();
})();
