"use strict";

const $ = (id) => document.getElementById(id);
const PERANAN = { masteradmin: "Master admin", manager: "Pengurus", staff: "Staf" };
let me = null;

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

// ---------- Own profile ----------

$("profil").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await post("api/saya", { nama: event.currentTarget.nama.value });
    show("profil-msg", "Nama disimpan.", true);
  } catch (error) {
    show("profil-msg", error.message);
  }
});

$("tukar").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (form.password.value !== form.ulang.value) return show("tukar-msg", "Kata laluan baru tidak sama.");
  try {
    await post("api/saya", { passwordLama: form.passwordLama.value, password: form.password.value });
    form.reset();
    show("tukar-msg", "Kata laluan ditukar. Peranti lain perlu log masuk semula.", true);
  } catch (error) {
    show("tukar-msg", error.message);
  }
});

// ---------- Accounts (master admin) ----------

async function loadUsers() {
  const response = await fetch("api/pengguna", { cache: "no-store" });
  if (!response.ok) return;
  const { pengguna } = await response.json();
  $("pengguna").replaceChildren(...pengguna.map((u) => {
    const self = u.username === me.username;
    const role = el("select", { "aria-label": `Peranan ${u.nama}` }, Object.entries(PERANAN).map(([value, label]) => {
      const option = el("option", { value, text: label });
      if (value === u.peranan) option.selected = true;
      return option;
    }));
    role.addEventListener("change", () => change(u, { peranan: role.value }, `Peranan ${u.nama} ditukar.`));

    const toggle = el("button", { type: "button", class: u.aktif ? "btn danger" : "btn", text: u.aktif ? "Nyahaktif" : "Aktifkan" });
    toggle.addEventListener("click", () => {
      if (u.aktif && !confirm(`Nyahaktifkan ${u.nama}? Mereka tidak boleh log masuk lagi.`)) return;
      change(u, { aktif: !u.aktif }, u.aktif ? `${u.nama} dinyahaktifkan.` : `${u.nama} diaktifkan.`);
    });
    const reset = el("button", { type: "button", class: "btn", text: "Set kata laluan" });
    reset.addEventListener("click", () => {
      const password = prompt(`Kata laluan sementara baru untuk ${u.nama} (8+ aksara):`);
      if (password) change(u, { password }, `Kata laluan ${u.nama} ditukar. Beritahu mereka kata laluan baru.`);
    });

    return el("tr", { class: u.aktif ? "" : "off" }, [
      el("td", { text: `${u.nama}${self ? " (anda)" : ""}` }),
      el("td", { text: u.username }),
      el("td", {}, [role]),
      el("td", {}, [el("span", { class: "tag", text: u.aktif ? "Aktif" : "Tidak aktif" })]),
      el("td", {}, [el("div", { class: "actions" }, [reset, self ? null : toggle])]),
    ]);
  }));
}

async function change(user, body, done) {
  try {
    await post(`api/pengguna/${user.username}`, body);
    show("pengguna-msg", done, true);
  } catch (error) {
    show("pengguna-msg", error.message);
  }
  loadUsers();
}

$("tambah").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  try {
    await post("api/pengguna", data);
    show("pengguna-msg", `${data.nama} ditambah sebagai ${PERANAN[data.peranan]}. Nama pengguna: ${data.username}`, true);
    form.reset();
    loadUsers();
  } catch (error) {
    show("pengguna-msg", error.message);
  }
});

window.saya.then((data) => {
  if (!data) return;
  me = data;
  $("saya-info").textContent = data.logMasuk
    ? `${data.nama} · ${data.username} · ${PERANAN[data.peranan]}`
    : "Mod tempatan: tiada log masuk.";
  $("profil").nama.value = data.nama;
  if (data.bolehAkaun) loadUsers();
});
