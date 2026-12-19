"use strict";

const $ = (id) => document.getElementById(id);

/** Where to go after signing in: a page of this dashboard only. */
function next() {
  const ke = new URLSearchParams(location.search).get("ke") || "";
  return /^[a-z-]+\.html(#\w*)?$/.test(ke) ? ke : "./";
}

function show(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}

async function send(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Dashboard": "1" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.ralat || `HTTP ${response.status}`);
}

function wire(formId, path, msgId, check) {
  $(formId).addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    const problem = check?.(data);
    if (problem) return show(msgId, problem);
    const button = form.querySelector("button");
    button.disabled = true;
    show(msgId, "");
    try {
      await send(path, data);
      location.href = next();
    } catch (error) {
      show(msgId, error.message);
      button.disabled = false;
    }
  });
}

wire("masuk", "api/masuk", "masuk-msg");
wire("mula", "api/masuk/mula", "mula-msg", (data) => (data.password !== data.ulang ? "Kata laluan baru tidak sama." : null));

fetch("api/masuk/status", { cache: "no-store" }).then((r) => r.json()).then((status) => {
  const form = status.perluMula ? "mula" : "masuk";
  $(form).hidden = false;
  $(form).querySelector("input").focus();
}).catch(() => {
  $("masuk").hidden = false;
});
