// Analisis chat: shows the weekly analysis (src/analisis.ts), runs a new one, and downloads chats as CSV.
"use strict";

const $ = (id) => document.getElementById(id);
let senarai = [];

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

function show(text, ok = false) {
  $("msg").textContent = text;
  $("msg").className = ok ? "msg ok" : "msg error";
  $("msg").hidden = !text;
}

const tarikh = (d) => new Date(`${d}T00:00:00+08:00`).toLocaleDateString("ms-MY", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kuala_Lumpur" });

function tile(label, value, note) {
  return el("div", { class: "tile" }, [
    el("span", { class: "tile-label", text: label }),
    el("span", { class: "tile-value", text: String(value) }),
    note ? el("span", { class: "tile-note", text: note }) : null,
  ]);
}

function papar(a) {
  $("laporan").hidden = false;
  $("cetak").hidden = false;
  $("cetak-kaki").textContent = `Dicetak ${new Date().toLocaleString("ms-MY", { dateStyle: "medium", timeStyle: "short" })} · Angka dikira oleh sistem; ringkasan, sebab dan cadangan ditulis oleh AI.`;
  $("tempoh").textContent = `${tarikh(a.dari)} hingga ${tarikh(a.hingga)} · dibuat ${new Date(a.dibuat).toLocaleString("ms-MY", { dateStyle: "medium", timeStyle: "short" })}`;
  const m = a.metrik;
  const kadar = m.berminat ? `${Math.round((m.tempah / m.berminat) * 100)}% jadi tempah` : "";
  $("metrik").replaceChildren(
    tile("Perbualan", m.perbualan),
    tile("Tanya temujanji / harga", m.berminat),
    tile("Jadi tempah", m.tempah, kadar),
    tile("Tanya tapi tak tempah", m.takJadi),
    tile("Soalan tiada FAQ", m.tiadaDalamFaq),
  );
  $("ringkasan").textContent = a.ringkasan;
  const kosong = (text) => el("li", { class: "sub", text });
  $("sebab").replaceChildren(...(a.sebabTakJadi.length
    ? a.sebabTakJadi.map((s) => el("li", {}, [document.createTextNode(s.sebab), s.kali ? el("span", { class: "kali", text: ` · ${s.kali} perbualan` }) : null]))
    : [kosong("Tiada yang jelas minggu ini.")]));
  $("kurang").replaceChildren(...(a.kekurangan.length
    ? a.kekurangan.map((k) => el("li", {}, [document.createTextNode(k.perkara), el("span", { class: "sub", text: `Cadangan: ${k.cadangan}` })]))
    : [kosong("Tiada.")]));
  $("tindakan").replaceChildren(...(a.tindakan.length
    ? a.tindakan.map((t) => el("li", {}, [document.createTextNode(t.tindakan), t.siapa ? el("span", { class: "chip", text: t.siapa }) : null]))
    : [kosong("Tiada.")]));
  $("prompt-baiki").value = buatPrompt(a);
  const p = $("pelajaran");
  p.replaceChildren();
  if (a.pelajaranDihantar) {
    p.append(`${a.pelajaranDihantar} pelajaran baru dihantar ke Otak bot. Bot hanya guna selepas staf luluskan: `,
      el("a", { href: "latih.html#otak", text: "semak di Latih bot" }), ".");
  }
}

/** A prompt for Latih bot, built from the analysis: what to fix in the FAQ and reply style. */
function buatPrompt(a) {
  const baris = [`Berdasarkan analisis chat ${tarikh(a.dari)} hingga ${tarikh(a.hingga)}: ${a.metrik.berminat} orang tanya temujanji atau harga, ${a.metrik.tempah} jadi tempah, ${a.metrik.tiadaDalamFaq} soalan tiada dalam FAQ.`];
  if (a.sebabTakJadi.length) baris.push("", "Kenapa pesakit tak jadi tempah:", ...a.sebabTakJadi.map((s) => `- ${s.sebab}${s.kali ? ` (${s.kali} perbualan)` : ""}`));
  if (a.kekurangan.length) baris.push("", "Apa yang kurang:", ...a.kekurangan.map((k) => `- ${k.perkara}. Cadangan: ${k.cadangan}`));
  const bot = a.tindakan.filter((t) => t.siapa === "bot");
  if (bot.length) baris.push("", "Tindakan untuk bot:", ...bot.map((t) => `- ${t.tindakan}`));
  baris.push(
    "",
    "Tolong cadangkan perubahan pada FAQ dan Gaya balasan supaya lebih ramai pesakit jadi tempah. Utamakan yang paling memberi kesan.",
    "Jangan reka harga, waktu atau fakta yang tiada. Untuk maklumat yang staf perlu isi, tulis [ISI: apa yang perlu diisi].",
  );
  return baris.join("\n");
}

function isiPilih() {
  const pilih = $("pilih");
  pilih.replaceChildren(...senarai.map((a, i) => el("option", { value: String(i), text: `${tarikh(a.dari)} – ${tarikh(a.hingga)}` })));
  pilih.hidden = senarai.length < 2;
}

async function muat() {
  const response = await fetch("api/analisis", { cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) return show(data.ralat || "Tidak dapat memuatkan analisis.");
  senarai = data.senarai || [];
  $("jana").hidden = !data.bolehJana;
  $("jana").disabled = Boolean(data.sedangJana);
  $("kosong").hidden = senarai.length > 0;
  isiPilih();
  if (senarai[0]) papar(senarai[0]);
  const f = $("eksport");
  if (!f.dari.value) { f.dari.value = data.dari; f.hingga.value = data.hingga; }
}

$("cetak").addEventListener("click", () => window.print());

$("salin").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("prompt-baiki").value);
    $("salin").textContent = "Disalin ✓";
  } catch {
    $("prompt-baiki").select();
    $("salin").textContent = "Tekan Ctrl+C";
  }
  setTimeout(() => { $("salin").textContent = "Salin"; }, 2000);
});

// Latih bot picks the prompt up and puts it in its message box; staff still press send.
$("ke-latih").addEventListener("click", () => sessionStorage.setItem("latih-draf", $("prompt-baiki").value));

// The branch's name for the printed header.
fetch("api/cawangan", { cache: "no-store" }).then((r) => r.json()).then((d) => {
  const kini = (d.senarai || []).find((c) => c.id === (window.cawanganKini || "teratai"));
  if (kini) $("cetak-klinik").textContent = `Analisis chat mingguan · ${kini.nama}`;
}).catch(() => {});

$("pilih").addEventListener("change", () => papar(senarai[Number($("pilih").value)]));

$("jana").addEventListener("click", async () => {
  const button = $("jana");
  button.disabled = true;
  button.textContent = "Sedang menganalisa…";
  show("");
  try {
    const response = await fetch("api/analisis/jana", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Dashboard": "1" },
      body: "{}",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.ralat || `HTTP ${response.status}`);
    show("Analisis baru siap.", true);
    await muat();
  } catch (error) {
    show(error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Jana sekarang";
  }
});

$("eksport").addEventListener("submit", (event) => {
  event.preventDefault();
  const f = event.target;
  if (f.dari.value > f.hingga.value) return show("Tarikh mula selepas tarikh akhir.");
  const q = new URLSearchParams({ dari: f.dari.value, hingga: f.hingga.value });
  // A download link is not a fetch, so the branch is added here.
  if (window.cawanganKini && window.cawanganKini !== "teratai") q.set("cawangan", window.cawanganKini);
  location.href = `api/eksport?${q}`;
});

void muat();
