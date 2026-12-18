// Profil saya (#profil) and Pengguna (#pengguna): people, their roles, and invite links.
"use strict";

const $ = (id) => document.getElementById(id);
const PERANAN = { masteradmin: "Master admin", manager: "Pengurus", staff: "Staf" };
const dateFormat = new Intl.DateTimeFormat("ms-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short" });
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

function initials(nama) {
  return nama.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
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

// ---------- Views ----------

function showView() {
  const want = location.hash === "#profil" || !me?.bolehAkaun ? "profil" : "pengguna";
  for (const name of ["profil", "pengguna"]) {
    const view = $(`view-${name}`);
    const on = name === want;
    view.hidden = !on;
    if (on) {
      view.classList.remove("r-masuk");
      void view.offsetWidth;
      view.classList.add("r-masuk");
    }
  }
  document.title = `${want === "profil" ? "Profil saya" : "Pengguna"} · Chatbot klinik`;
}
window.addEventListener("hashchange", showView);

// ---------- Own profile ----------

function fillProfile() {
  $("p-avatar").textContent = initials(me.nama);
  $("p-nama").textContent = me.nama;
  $("p-info").textContent = me.logMasuk ? `@${me.username} · ${window.namaPeranan(me)}` : "Mod tempatan: tiada log masuk.";
  $("profil").nama.value = me.nama;
}

$("profil").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await post("api/saya", { nama: event.currentTarget.nama.value });
    me.nama = event.currentTarget.nama.value.trim().replace(/\s+/g, " ");
    fillProfile();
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

// ---------- People ----------

/** The owner's account is theirs alone; only the owner manages master admins. */
function canEdit(u) {
  return !u.pemilik && u.username !== me.username && (me.pemilik || u.peranan !== "masteradmin");
}

function personRow(u) {
  const self = u.username === me.username;
  const who = el("div", { class: "who" }, [
    el("strong", { text: `${u.nama}${self ? " (anda)" : ""}` }),
    el("small", { text: `@${u.username}${u.dijemputOleh ? ` · dijemput oleh ${u.dijemputOleh}` : ""}` }),
  ]);

  let role;
  if (canEdit(u)) {
    const options = Object.entries(PERANAN).filter(([value]) => me.pemilik || value !== "masteradmin");
    role = el("select", { class: "role-select", "aria-label": `Peranan ${u.nama}` }, options.map(([value, label]) => {
      const option = el("option", { value, text: label });
      if (value === u.peranan) option.selected = true;
      return option;
    }));
    role.addEventListener("change", () => change(u, { peranan: role.value }, `${u.nama} kini ${PERANAN[role.value]}.`));
  } else {
    role = el("span", { class: u.pemilik ? "chip owner" : "chip", text: u.pemilik ? "Pemilik" : PERANAN[u.peranan] });
  }

  const actions = el("div", { class: "row-actions" });
  if (canEdit(u)) {
    const reset = el("button", { type: "button", class: "btn small", text: "Set semula kata laluan" });
    reset.addEventListener("click", () => {
      const password = prompt(`Kata laluan sementara baru untuk ${u.nama} (8+ aksara):`);
      if (password) change(u, { password }, `Kata laluan ${u.nama} ditukar. Beritahu mereka kata laluan baru.`);
    });
    const toggle = el("button", { type: "button", class: u.aktif ? "btn small danger" : "btn small", text: u.aktif ? "Nyahaktif" : "Aktifkan" });
    toggle.addEventListener("click", () => {
      if (u.aktif && !confirm(`Nyahaktifkan ${u.nama}? Mereka tidak boleh log masuk lagi.`)) return;
      change(u, { aktif: !u.aktif }, u.aktif ? `${u.nama} dinyahaktifkan.` : `${u.nama} diaktifkan semula.`);
    });
    actions.append(reset, toggle);
  }

  return el("li", { class: u.aktif ? "person" : "person off" }, [
    el("span", { class: "avatar-mini", text: initials(u.nama), "aria-hidden": "true" }),
    who,
    u.aktif ? el("span") : el("span", { class: "chip muted-chip", text: "Tidak aktif" }),
    role,
    actions,
  ]);
}

function inviteRow(j) {
  const cancel = el("button", { type: "button", class: "btn small", text: "Batal" });
  cancel.addEventListener("click", async () => {
    try {
      await post(`api/pengguna/jemput/${j.id}/batal`, {});
      show("pengguna-msg", "Jemputan dibatalkan. Pautannya tidak boleh digunakan lagi.", true);
    } catch (error) {
      show("pengguna-msg", error.message);
    }
    loadUsers();
  });
  return el("li", { class: "person invite" }, [
    el("span", { class: "avatar-mini ghost", "aria-hidden": "true" }, [window.ikon("pengguna", 16)]),
    el("div", { class: "who" }, [
      el("strong", { text: j.nota || "Belum diisi" }),
      el("small", { text: `Oleh ${j.oleh} · tamat ${dateFormat.format(new Date(j.tamat))}` }),
    ]),
    el("span"),
    el("span", { class: "chip", text: PERANAN[j.peranan] }),
    el("div", { class: "row-actions" }, [cancel]),
  ]);
}

async function loadUsers() {
  const response = await fetch("api/pengguna", { cache: "no-store" });
  if (!response.ok) return;
  const { pengguna, jemputan } = await response.json();
  pengguna.sort((a, b) => Number(Boolean(b.pemilik)) - Number(Boolean(a.pemilik)));
  $("pengguna").replaceChildren(...pengguna.map(personRow));
  $("jemputan").replaceChildren(...jemputan.map(inviteRow));
  $("jemputan-wrap").hidden = jemputan.length === 0;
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

// ---------- Invite dialog ----------

const dialog = $("jemput");

$("buka-jemput").addEventListener("click", () => {
  $("jemput-form").reset();
  $("jemput-form").hidden = false;
  $("jemput-siap").hidden = true;
  show("jemput-msg", "");
  dialog.showModal();
});
$("jemput-batal").addEventListener("click", () => dialog.close());
$("siap").addEventListener("click", () => dialog.close());
dialog.addEventListener("close", loadUsers);

$("jemput-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const peranan = form.peranan.value;
    const { token, jemputan } = await post("api/pengguna/jemput", { peranan, nota: form.nota.value });
    const url = new URL(`jemput.html#${token}`, location.href).href;
    $("pautan").value = url;
    $("siap-info").textContent = `${jemputan.nota ? `Untuk ${jemputan.nota}, sebagai` : "Sebagai"} ${PERANAN[peranan]}. Hantar pautan ini kepada mereka.`;
    $("hantar-wa").href = `https://wa.me/?text=${encodeURIComponent(`Sila cipta akaun dashboard chatbot klinik di pautan ini (sah 7 hari, sekali guna):\n${url}`)}`;
    $("salin").textContent = "Salin";
    form.hidden = true;
    $("jemput-siap").hidden = false;
    $("pautan").select();
  } catch (error) {
    show("jemput-msg", error.message);
  } finally {
    button.disabled = false;
  }
});

$("salin").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("pautan").value);
  } catch {
    $("pautan").select();
    document.execCommand("copy");
  }
  $("salin").textContent = "Disalin ✓";
});

// ---------- Start ----------

window.saya.then((data) => {
  if (!data) return;
  me = data;
  fillProfile();
  $("pick-admin").hidden = !me.pemilik;
  if (location.hash !== "#profil" && !me.bolehAkaun) {
    history.replaceState(null, "", "#profil");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else {
    showView();
  }
  if (me.bolehAkaun) loadUsers();
});
