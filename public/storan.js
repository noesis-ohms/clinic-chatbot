// Storan & database: sizes of saved data, the server's free disk, and archiving old logs. Owner only.
// Everything from the server goes in with textContent.
"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const TZ = "Asia/Kuala_Lumpur";
  const tarikhMasa = new Intl.DateTimeFormat("ms-MY", { timeZone: TZ, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const tarikh = new Intl.DateTimeFormat("ms-MY", { timeZone: TZ, day: "numeric", month: "long", year: "numeric" });
  const jam = new Intl.DateTimeFormat("ms-MY", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const STATUS = { ok: "OK", amaran: "Hampir penuh", kritikal: "Perlu dikosongkan" };
  let data = null;
  let pilihan = null;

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
  function saiz(b) {
    if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`;
    if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`;
    if (b >= 1024) return `${Math.round(b / 1024)} KB`;
    return `${b} B`;
  }
  function meter(nilai, had, status, label) {
    const m = el("div", { class: `meter ${status}`, role: "img", "aria-label": label });
    const bar = el("span");
    bar.style.width = `${Math.min(100, (nilai / had.kritikal) * 100)}%`;
    const tanda = el("i");
    tanda.style.left = `${(had.amaran / had.kritikal) * 100}%`;
    m.append(bar, tanda);
    return m;
  }

  async function muat() {
    $("semak").disabled = true;
    try {
      const r = await fetch("api/storan", { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.ralat || `HTTP ${r.status}`);
      data = d;
      $("msg").hidden = true;
      lukis();
    } catch (error) {
      $("msg").textContent = `Tidak dapat menyemak (${error.message}).`;
      $("msg").className = "msg error";
      $("msg").hidden = false;
    } finally {
      $("semak").disabled = false;
    }
  }

  function lukis() {
    const d = data;
    const masalah = d.item.filter((i) => i.status !== "ok");
    const cakeraMasalah = d.cakera && d.cakera.status !== "ok";
    $("status").className = `status ${d.status}`;
    $("status-ikon").textContent = d.status === "ok" ? "✓" : "!";
    $("status-tajuk").textContent = d.status === "ok" ? "Semua OK. Tiada yang perlu dikosongkan."
      : d.status === "kritikal" ? "Perlu dikosongkan sekarang" : "Hampir penuh: rancang untuk kosongkan";
    const apa = [...(cakeraMasalah ? [`ruang cakera tinggal ${saiz(d.cakera.bebas)}`] : []), ...masalah.map((i) => `${i.nama} (${saiz(i.bait)})`)];
    $("status-isi").textContent = d.status === "ok"
      ? "Data yang dibuang sendiri (gambar, Peti masuk, Log mesej) terus terurus. Page ini akan beri amaran di menu bila perlu."
      : `${apa.join(", ")}. Lihat cara urus di bawah.`;
    $("status").hidden = false;

    if (d.cakera) {
      const guna = d.cakera.jumlah - d.cakera.bebas;
      $("t-bebas").textContent = saiz(d.cakera.bebas);
      $("t-bebas-info").textContent = `daripada ${saiz(d.cakera.jumlah)} (${Math.round((d.cakera.bebas / d.cakera.jumlah) * 100)}% bebas)`;
      $("cakera-info").textContent = `${saiz(guna)} digunakan · ${saiz(d.cakera.bebas)} bebas`;
      const m = $("cakera-meter");
      m.className = `meter besar ${d.cakera.status}`;
      m.setAttribute("aria-label", `Cakera ${Math.round((guna / d.cakera.jumlah) * 100)}% penuh`);
      m.firstElementChild.style.width = `${(guna / d.cakera.jumlah) * 100}%`;
      $("cakera-kad").hidden = false;
    } else {
      $("t-bebas").textContent = "–";
      $("t-bebas-info").textContent = "tidak dapat dibaca";
    }
    $("t-data").textContent = saiz(d.jumlahData);
    $("t-masa").textContent = jam.format(new Date(d.masa));

    $("item").replaceChildren(...d.item.map((i) => {
      const urus = [];
      if (i.auto) urus.push(el("span", { text: `Auto: ${i.auto}` }));
      if (i.tindakan && i.status !== "ok") urus.push(el("span", { text: i.tindakan }));
      if (i.arkib) {
        urus.push(el("span", { text: i.arkib.rekodSejak ? `Rekod sejak ${tarikh.format(new Date(i.arkib.rekodSejak))}` : "Belum ada rekod" }));
        const b = el("button", { type: "button", class: `btn small${i.status !== "ok" ? " primary" : ""}`, text: "Arkibkan data lama" });
        b.disabled = !i.arkib.rekodSejak;
        b.addEventListener("click", () => buka(i));
        urus.push(b);
      }
      return el("li", {}, [
        el("div", {}, [el("div", { class: "nama", text: i.nama }), el("div", { class: "apa", text: i.apa })]),
        el("div", { class: "saiz" }, [saiz(i.bait), i.id === "lain" ? null : meter(i.bait, i.had, i.status, `${i.nama}: ${saiz(i.bait)}, had amaran ${saiz(i.had.amaran)}`)]),
        el("span", { class: `pil ${i.status}`, text: STATUS[i.status] }),
        urus.length ? el("p", { class: "urus" }, urus) : null,
      ]);
    }));

    $("arkib-kad").hidden = !d.arkib.length;
    $("arkib").replaceChildren(...d.arkib.map((a) => el("li", {}, [el("code", { text: a.nama }), el("span", { text: `${saiz(a.bait)} · ${tarikhMasa.format(new Date(a.masa))}` })])));
  }

  function buka(item) {
    pilihan = item;
    $("dlg-apa").textContent = `${item.nama}: ${saiz(item.bait)}.`;
    $("dlg-msg").hidden = true;
    $("dlg-ya").disabled = false;
    $("dlg-arkib").showModal();
  }
  $("dlg-batal").addEventListener("click", () => $("dlg-arkib").close());
  $("dlg-ya").addEventListener("click", async () => {
    if (!pilihan) return;
    $("dlg-ya").disabled = true;
    try {
      const r = await fetch("api/storan/arkib", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Dashboard": "1" },
        body: JSON.stringify({ sasaran: pilihan.arkib.sasaran, bulan: Number($("dlg-bulan").value) }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.ralat || `HTTP ${r.status}`);
      $("dlg-arkib").close();
      $("msg").textContent = d.dipindah
        ? `${d.dipindah.toLocaleString("ms-MY")} rekod sebelum ${tarikh.format(new Date(d.sebelum))} dipindahkan ke arkib. ${d.kekal.toLocaleString("ms-MY")} rekod kekal.`
        : `Tiada rekod sebelum ${tarikh.format(new Date(d.sebelum))}. Tiada apa diubah.`;
      $("msg").className = "msg ok";
      $("msg").hidden = false;
      await muat();
    } catch (error) {
      $("dlg-msg").textContent = `Tidak berjaya (${error.message}).`;
      $("dlg-msg").className = "msg error";
      $("dlg-msg").hidden = false;
      $("dlg-ya").disabled = false;
    }
  });
  $("semak").addEventListener("click", muat);
  muat();
})();
