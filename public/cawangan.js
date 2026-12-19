// Cawangan: the clinic's branches and what each is connected to (WhatsApp number, Fatih, KlinikOS, e-mail).
"use strict";

const $ = (id) => document.getElementById(id);
let senarai = [];
let bolehUrus = false;
let sedangUbah = null;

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

function show(id, text, ok = false) {
  $(id).textContent = text;
  $(id).className = ok ? "msg ok" : "msg error";
  $(id).hidden = !text;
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

function chip(on, label) {
  return el("span", { class: on ? "chip" : "chip muted-chip", text: `${label} ${on ? "✓" : "–"}` });
}

function render() {
  $("tambah").hidden = !bolehUrus;
  $("senarai").replaceChildren(...senarai.map((c) => {
    const huruf = c.nama.replace(/klinik|al-fatih|fatih|setia/gi, " ").trim().slice(0, 2).toUpperCase() || "?";
    const ubah = bolehUrus ? el("button", { type: "button", class: "btn small", text: "Ubah" }) : null;
    ubah?.addEventListener("click", () => buka(c));
    return el("li", { class: "person" }, [
      el("span", { class: "avatar-mini", text: huruf, "aria-hidden": "true" }),
      el("span", { class: "who" }, [
        el("strong", { text: c.nama }),
        el("small", { text: c.id === "teratai" ? "Cawangan utama" : `Kod: ${c.id}` }),
      ]),
      bolehUrus ? el("span", { class: "row-actions" }, [
        chip(Boolean(c.waPhoneId), "WhatsApp"), chip(Boolean(c.fatihBranchId), "Fatih"),
        chip(Boolean(c.klinikosBranch), "KlinikOS"), chip(Boolean(c.emel), "Emel"), ubah,
      ]) : null,
    ]);
  }));
}

function buka(c) {
  sedangUbah = c;
  const f = $("borang");
  f.reset();
  $("borang-tajuk").textContent = c ? `Ubah ${c.nama}` : "Tambah cawangan";
  for (const name of ["nama", "waPhoneId", "fatihBranchId", "klinikosBranch", "emel"]) f.elements[name].value = c?.[name] ?? "";
  $("padam").hidden = !c || c.id === "teratai";
  show("borang-msg", "");
  $("borang-dlg").showModal();
}

async function muat() {
  const response = await fetch("api/cawangan", { cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) return show("msg", data.ralat || "Senarai cawangan tidak dapat dimuatkan.");
  senarai = data.senarai ?? [];
  bolehUrus = Boolean(data.bolehUrus);
  render();
}

$("tambah").addEventListener("click", () => buka(null));
$("batal").addEventListener("click", () => $("borang-dlg").close());
$("borang").addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData($("borang")));
  try {
    await post(sedangUbah ? `api/cawangan/${sedangUbah.id}` : "api/cawangan", body);
    $("borang-dlg").close();
    show("msg", sedangUbah ? "Cawangan dikemas kini." : "Cawangan ditambah. Pilih di menu tepi untuk isi FAQnya.", true);
    await muat();
  } catch (error) {
    show("borang-msg", error.message);
  }
});
$("padam").addEventListener("click", async () => {
  if (!sedangUbah || !confirm(`Buang ${sedangUbah.nama}? Bot cawangan ini berhenti menjawab. Data chat dan FAQnya disimpan.`)) return;
  try {
    await post(`api/cawangan/${sedangUbah.id}/padam`, {});
    $("borang-dlg").close();
    show("msg", "Cawangan dibuang.", true);
    await muat();
  } catch (error) {
    show("borang-msg", error.message);
  }
});
muat();
