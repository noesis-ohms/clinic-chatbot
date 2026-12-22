// The invite page: someone opens the link a master admin sent (jemput.html#<token>) and makes their account.
// The role comes from the invite; they choose their name, user name and password.
"use strict";

const $ = (id) => document.getElementById(id);
const PERANAN = { masteradmin: "Master admin", manager: "Pengurus", staff: "Staf" };
const dateFormat = new Intl.DateTimeFormat("ms-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "long" });

// Keep the token out of the address bar and history once read.
const token = location.hash.slice(1);
history.replaceState(null, "", location.pathname);

function bad(text) {
  $("memuat").hidden = true;
  $("tidak-sah-msg").textContent = text;
  $("tidak-sah").hidden = false;
}

async function start() {
  if (!/^[\w-]{20,64}$/.test(token)) return bad("Pautan ini tidak lengkap. Salin semula pautan penuh daripada mesej.");
  const response = await fetch(`api/sertai/${token}`, { cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) return bad(data.ralat || "Pautan ini tidak sah atau sudah tamat. Minta pautan baru daripada master admin.");
  $("sertai-info").textContent = `${data.oleh} menjemput anda sebagai ${PERANAN[data.peranan] ?? data.peranan}. Pautan sah hingga ${dateFormat.format(new Date(data.tamat))}.`;
  $("memuat").hidden = true;
  $("sertai").hidden = false;
  $("sertai").nama.focus();
}

$("sertai").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const show = (text) => {
    $("sertai-msg").textContent = text;
    $("sertai-msg").hidden = !text;
  };
  if (form.password.value !== form.ulang.value) return show("Kata laluan tidak sama.");
  const button = form.querySelector("button");
  button.disabled = true;
  show("");
  try {
    const response = await fetch(`api/sertai/${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Dashboard": "1" },
      body: JSON.stringify({ nama: form.nama.value, username: form.username.value, password: form.password.value }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.ralat || `HTTP ${response.status}`);
    location.href = "./";
  } catch (error) {
    show(error.message);
    button.disabled = false;
  }
});

start().catch(() => bad("Tidak dapat menyemak pautan. Cuba muat semula."));
