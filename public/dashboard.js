// Dashboard for the clinic chatbot. Reads api/stats (relative, so it also works under a path prefix such as /dashboard/) and draws everything with plain DOM and SVG.
// Every piece of text from the log is inserted with textContent, never as HTML.
"use strict";

const RANGES = [
  ["today", "Hari ini"],
  ["7d", "7 hari"],
  ["30d", "30 hari"],
  ["all", "Semua"],
];
const SERIES_VARS = ["--series-1", "--series-2", "--series-3", "--series-4"];
const REFRESH_MS = 30_000;
const SVG_NS = "http://www.w3.org/2000/svg";
const whenFormat = new Intl.DateTimeFormat("ms-MY", {
  timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const dayFormat = new Intl.DateTimeFormat("ms-MY", { timeZone: "UTC", day: "numeric", month: "short" });
const numberFormat = new Intl.NumberFormat("ms-MY");

let range = new URLSearchParams(location.search).get("range") || "7d";
let latest = null;
/** Bars grow in on the first draw only, not on every refresh. */
let pertama = true;

const $ = (id) => document.getElementById(id);

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key === "style") node.style.cssText = value; // set through CSSOM: the page's CSP blocks style attributes
    else node.setAttribute(key, value);
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    // Colors are CSS variables, which only work as style properties, not as SVG attributes.
    if (key === "fill") node.style.fill = value;
    else node.setAttribute(key, String(value));
  }
  return node;
}

function colorOf(stats, agentId) {
  const index = stats.agents.findIndex((agent) => agent.id === agentId);
  const name = SERIES_VARS[index] || "--text-secondary";
  return `var(${name})`;
}

function agentName(stats, agentId) {
  return stats.agents.find((agent) => agent.id === agentId)?.nama || agentId;
}

function agentChip(stats, agentId) {
  return el("span", { class: "agent-chip" }, [
    el("span", { class: "swatch", style: `background:${colorOf(stats, agentId)}`, "aria-hidden": "true" }),
    el("span", { text: agentName(stats, agentId) }),
  ]);
}

// ---------- Filters ----------

function renderFilters() {
  const group = $("range");
  group.replaceChildren(
    ...RANGES.map(([key, label]) => {
      const button = el("button", { type: "button", role: "radio", "aria-checked": String(key === range), text: label });
      button.addEventListener("click", () => {
        if (range === key) return;
        range = key;
        history.replaceState(null, "", `?range=${key}`);
        renderFilters();
        load();
      });
      return button;
    }),
  );
}

// ---------- Overview ----------

function tile(label, value, note, status, href) {
  return el(href ? "a" : "div", href ? { class: "tile", href } : { class: "tile" }, [
    el("span", { class: "label", text: label }),
    el("span", { class: "tile-value", text: value }),
    status
      ? el("span", { class: "status" }, [el("span", { class: `status-dot ${status.level}`, "aria-hidden": "true" }), el("span", { text: status.text })])
      : null,
    note ? el("span", { class: "tile-note", text: note }) : null,
  ]);
}

/** "USD 2.91 · 1 USD = RM4.24, kadar 19 Dis" — or says the rate is an estimate. */
function notaKadar(usd, kadar) {
  const rate = `1 USD = RM${kadar.myr.toFixed(2)}`;
  if (kadar.anggaran) return `USD ${usd.toFixed(2)} · ${rate} (anggaran)`;
  const when = new Date(kadar.masa).toLocaleString("ms-MY", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kuala_Lumpur" });
  return `USD ${usd.toFixed(2)} · ${rate}, dikemas ${when}`;
}

function renderOverview(stats) {
  const t = stats.totals;
  $("hero-conversations").textContent = numberFormat.format(t.conversations);
  $("hero-messages").textContent = `${numberFormat.format(t.messages)} mesej`;
  const latency = t.avgLatencyMs === null ? "–" : `${(t.avgLatencyMs / 1000).toFixed(1)} s`;
  $("tiles").replaceChildren(...[
    tile("Kecemasan", numberFormat.format(t.kecemasan), "Bot suruh hubungi 999",
      t.kecemasan > 0 ? { level: "critical", text: "Semak segera" } : null),
    tile("Perlu tindakan staf", numberFormat.format(t.perluStaf), "Temujanji, aduan, mahu bercakap dengan staf",
      t.perluStaf > 0 ? { level: "warning", text: "Perlu disusuli" } : null, "#tindakan"),
    tile("Tiada dalam FAQ", numberFormat.format(t.maklumatTiada), "Soalan yang bot tak dapat jawab", null, "#soalan"),
    tile("Purata masa balas", latency, "Dari soalan hingga balasan"),
    // Only the owner gets the cost; for everyone else it is null.
    typeof t.costUsd === "number" ? tile("Anggaran kos API", `RM ${(t.costUsd * stats.kadar.myr).toFixed(2)}`, notaKadar(t.costUsd, stats.kadar)) : null,
    tileRalat(stats),
  ].filter(Boolean));
}

/** Errors and refusals, with "Tandakan selesai" once staff have dealt with the errors. */
function tileRalat(stats) {
  const t = stats.totals;
  const selesai = t.errorsSelesai ? `, ${t.errorsSelesai} selesai` : "";
  const node = tile("Ralat dan ditolak", numberFormat.format(t.errors + t.refusals),
    `${t.errors} ralat${selesai}, ${t.refusals} ditolak, ${t.fallbacks} guna model sandaran`,
    t.errors > 0 ? { level: "warning", text: "Belum disemak" } : null);
  if (t.errors > 0 && bolehTandaRalat) {
    const button = el("button", { type: "button", class: "tile-action", text: "Tandakan selesai" });
    button.addEventListener("click", async () => {
      if (!confirm(`Tandakan ${t.errors} ralat sebagai selesai? Ralat baru selepas ini akan dikira semula.`)) return;
      button.disabled = true;
      const response = await fetch("api/ralat/selesai", { method: "POST", headers: { "Content-Type": "application/json", "X-Dashboard": "1" }, body: "{}" });
      if (!response.ok) {
        button.disabled = false;
        alert((await response.json().catch(() => ({}))).ralat || "Tidak dapat disimpan.");
        return;
      }
      load();
    });
    node.append(button);
  }
  return node;
}

// ---------- Daily stacked columns ----------

function niceMax(value) {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * magnitude >= value) return step * magnitude;
  }
  return 10 * magnitude;
}

function topRoundedRect(x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height);
  return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
}

function showTooltip(event, title, rows, total) {
  const tip = $("tooltip");
  tip.replaceChildren(
    el("div", { class: "tt-title", text: title }),
    ...rows.map(([color, name, value]) =>
      el("div", { class: "tt-row" }, [
        el("span", { class: "tt-key", style: `background:${color}`, "aria-hidden": "true" }),
        el("strong", { text: numberFormat.format(value) }),
        el("span", { text: name }),
      ]),
    ),
    total === undefined ? null : el("div", { class: "tt-row" }, [el("strong", { text: numberFormat.format(total) }), el("span", { text: "jumlah" })]),
  );
  tip.hidden = false;
  const box = event.target.getBoundingClientRect();
  const x = event.clientX ?? box.left + box.width / 2;
  const y = event.clientY ?? box.top;
  const left = Math.min(x + 14, window.innerWidth - tip.offsetWidth - 8);
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.max(8, y - tip.offsetHeight - 12)}px`;
}

function hideTooltip() {
  $("tooltip").hidden = true;
}

function renderDailyChart(stats) {
  const container = $("daily-chart");
  $("legend").replaceChildren(
    ...stats.agents.map((agent) =>
      el("li", {}, [el("span", { class: "swatch", style: `background:${colorOf(stats, agent.id)}`, "aria-hidden": "true" }), el("span", { text: agent.nama })]),
    ),
  );

  const days = stats.perDay;
  const totals = days.map((day) => Object.values(day.byAgent).reduce((sum, n) => sum + n, 0));
  const maxTotal = Math.max(0, ...totals);
  if (maxTotal === 0) {
    container.replaceChildren(el("p", { class: "empty-chart", text: "Tiada mesej dalam julat ini." }));
  } else {
    const width = Math.max(320, container.clientWidth || 800);
    const height = 240;
    const m = { top: 18, right: 8, bottom: 26, left: 36 };
    const plotW = width - m.left - m.right;
    const plotH = height - m.top - m.bottom;
    const yMax = niceMax(maxTotal);
    const y = (value) => m.top + plotH - (value / yMax) * plotH;
    const band = plotW / days.length;
    const barW = Math.max(2, Math.min(24, band * 0.7));

    const chart = svg("svg", { class: pertama ? "tumbuh" : "", viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": "Mesej sehari mengikut ejen. Butiran dalam jadual di bawah." });
    for (let i = 0; i <= 4; i++) {
      const value = (yMax / 4) * i;
      const yy = y(value);
      if (i > 0) chart.append(svg("line", { class: "gridline", x1: m.left, x2: width - m.right, y1: yy, y2: yy }));
      const label = svg("text", { x: m.left - 8, y: yy + 4, "text-anchor": "end" });
      label.textContent = numberFormat.format(value);
      chart.append(label);
    }

    const labelEvery = Math.ceil(days.length / 10);
    const labelCaps = days.length <= 14;
    days.forEach((day, i) => {
      const cx = m.left + band * i + band / 2;
      const x = cx - barW / 2;
      const group = svg("g", { class: "seg", tabindex: 0, role: "img" });
      const stack = stats.agents.map((agent) => [agent, day.byAgent[agent.id] || 0]).filter(([, n]) => n > 0);
      let base = 0;
      stack.forEach(([agent, n], j) => {
        const yTop = y(base + n);
        const yBottom = y(base) - (j > 0 ? 2 : 0); // 2px surface gap between segments
        const h = Math.max(0, yBottom - yTop);
        const isTop = j === stack.length - 1;
        const fill = colorOf(stats, agent.id);
        const mark = isTop ? svg("path", { d: topRoundedRect(x, yTop, barW, h, 4), fill }) : svg("rect", { x, y: yTop, width: barW, height: h, fill });
        mark.style.animationDelay = `${i * 18}ms`;
        group.append(mark);
        base += n;
      });
      // A hit area the full height of the column, wider than the bar.
      group.append(svg("rect", { x: m.left + band * i, y: m.top, width: band, height: plotH, fill: "transparent" }));
      const title = dayFormat.format(new Date(`${day.date}T00:00:00Z`));
      const rows = stats.agents.map((agent) => [colorOf(stats, agent.id), agent.nama, day.byAgent[agent.id] || 0]);
      group.setAttribute("aria-label", `${title}: ${totals[i]} mesej`);
      const show = (event) => showTooltip(event, title, rows, totals[i]);
      group.addEventListener("pointermove", show);
      group.addEventListener("focus", show);
      group.addEventListener("pointerleave", hideTooltip);
      group.addEventListener("blur", hideTooltip);
      chart.append(group);

      if (labelCaps && totals[i] > 0) {
        const cap = svg("text", { x: cx, y: y(totals[i]) - 5, "text-anchor": "middle" });
        cap.textContent = numberFormat.format(totals[i]);
        chart.append(cap);
      }
      if (i % labelEvery === 0) {
        const label = svg("text", { x: cx, y: height - 8, "text-anchor": "middle" });
        label.textContent = title;
        chart.append(label);
      }
    });
    chart.append(svg("line", { class: "baseline", x1: m.left, x2: width - m.right, y1: y(0), y2: y(0) }));
    container.replaceChildren(chart);
  }

  $("daily-table").replaceChildren(
    table(
      ["Tarikh", ...stats.agents.map((agent) => agent.nama), "Jumlah"],
      days.map((day, i) => [
        dayFormat.format(new Date(`${day.date}T00:00:00Z`)),
        ...stats.agents.map((agent) => numberFormat.format(day.byAgent[agent.id] || 0)),
        numberFormat.format(totals[i]),
      ]),
      { numeric: (col) => col > 0 },
    ),
  );
}

// ---------- Agents ----------

function renderAgents(stats) {
  const max = Math.max(1, ...stats.perAgent.map((row) => row.messages));
  $("agent-bars").replaceChildren(
    el("div", { class: pertama ? "bars tumbuh" : "bars" },
      stats.perAgent.map((row) => {
        const agent = stats.agents.find((a) => a.id === row.id);
        return el("div", { class: "bar-row" }, [
          el("div", { class: "bar-name" }, [el("span", { text: agent.nama }), el("small", { text: agent.peranan })]),
          el("div", { class: "bar-track" }, [
            el("div", { class: "bar", style: `width:${(row.messages / max) * 85}%;background:${colorOf(stats, row.id)}` }),
            el("span", { class: "bar-value", text: numberFormat.format(row.messages) }),
          ]),
        ]);
      }),
    ),
  );
  $("agent-table").replaceChildren(
    table(
      ["Ejen", "Peranan", "Mesej", "Tiada dalam FAQ", "Perlu staf", "Kecemasan"],
      stats.perAgent.map((row) => {
        const agent = stats.agents.find((a) => a.id === row.id);
        return [agent.nama, agent.peranan, ...[row.messages, row.maklumatTiada, row.perluStaf, row.kecemasan].map((n) => numberFormat.format(n))];
      }),
      { numeric: (col) => col > 1 },
    ),
  );
}

// ---------- Lists ----------

function table(headers, rows, { numeric = () => false, classes = [], rowClass = () => "" } = {}) {
  return el("div", { class: "table-scroll" }, [
    el("table", {}, [
      el("thead", {}, [el("tr", {}, headers.map((h, col) => el("th", { class: numeric(col) ? "num" : "", text: h })))]),
      el("tbody", {}, rows.map((row, index) =>
        el("tr", rowClass(index) ? { class: rowClass(index) } : {}, row.map((cell, col) => {
          const cls = [numeric(col) ? "num" : "", classes[col] || ""].join(" ").trim();
          const td = el("td", cls ? { class: cls } : {});
          if (cell instanceof Node) td.append(cell);
          else td.textContent = cell ?? "";
          return td;
        })),
      )),
    ]),
  ]);
}

function list(id, rows, emptyText, headers, classes, rowClass) {
  $(id).replaceChildren(rows.length ? table(headers, rows, { classes, rowClass }) : el("p", { class: "empty-list", text: emptyText }));
}

const SEBAB_LABEL = { temujanji: "Temujanji", aduan: "Aduan", keputusan_ujian: "Keputusan ujian", bercakap_staf: "Mahu cakap dengan staf", lain: "Perlu staf" };

function flagLabel(row) {
  if (row.kecemasan) return el("span", { class: "status" }, [el("span", { class: "status-dot critical", "aria-hidden": "true" }), el("span", { text: "Kecemasan" })]);
  return el("span", { class: "status" }, [el("span", { class: "status-dot warning", "aria-hidden": "true" }), el("span", { text: SEBAB_LABEL[row.sebabStaf] || "Perlu staf" })]);
}

function formatPhone(phone) {
  if (!/^\d+$/.test(phone)) return "Pengguna username";
  return phone.startsWith("60") ? `+60 ${phone.slice(2, 4)}-${phone.slice(4, 7)} ${phone.slice(7)}` : `+${phone}`;
}

/** The patient's number, opening the chat in Peti masuk. Messages logged before numbers were kept have none. */
function phoneCell(row) {
  if (!row.telefon) return el("span", { class: "subtle-cell", text: "–" });
  return el("a", { href: `peti-masuk.html#${row.telefon}`, class: "phone-link", text: formatPhone(row.telefon) });
}

function contactCell(row) {
  if (!row.susulan) return el("span", { class: "subtle-cell", text: "Belum diberi" });
  return el("span", { class: "contact" }, [el("span", { text: row.susulan.nama }), el("a", { href: `mailto:${row.susulan.email}`, text: row.susulan.email })]);
}

let kesFilter = "belum";

function renderKesFilter() {
  $("kes-filter").replaceChildren(
    ...[["belum", "Belum selesai"], ["semua", "Semua"]].map(([key, label]) => {
      const button = el("button", { type: "button", role: "radio", "aria-checked": String(key === kesFilter), text: label });
      button.addEventListener("click", () => {
        if (kesFilter === key) return;
        kesFilter = key;
        renderKesFilter();
        if (latest) renderLists(latest);
      });
      return button;
    }),
  );
}

/** Tick when a case is settled: who, when and an optional note are kept. */
function checkCell(row) {
  const done = row.status?.selesai;
  const box = el("input", { type: "checkbox", "aria-label": "Tanda selesai" });
  box.checked = Boolean(done);
  box.addEventListener("change", async () => {
    let nota = "";
    if (box.checked) {
      const answer = prompt("Nota (pilihan) — apa yang dibuat?", "");
      if (answer === null) { box.checked = false; return; }
      nota = answer.trim();
    }
    box.disabled = true;
    try {
      const response = await fetch(`api/kes/${encodeURIComponent(row.conversationId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Dashboard": "1" },
        body: JSON.stringify({ selesai: box.checked, nota }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await load();
      window.kemasMenu?.();
    } catch (error) {
      box.checked = !box.checked;
      box.disabled = false;
      alert(`Tidak dapat simpan (${error.message}).`);
    }
  });
  const parts = [box];
  if (done) {
    parts.push(el("span", { class: "check-by", text: `${row.status.oleh} · ${whenFormat.format(new Date(row.status.masa))}` }));
    if (row.status.nota) parts.push(el("span", { class: "check-note", text: row.status.nota }));
  }
  return el("label", { class: "check" }, parts);
}

function questionCell(row) {
  if (!(row.bilangan > 1)) return row.question;
  return el("span", {}, [el("span", { text: row.question }), el("span", { class: "count-chip", text: `${row.bilangan} mesej` })]);
}

function renderLists(stats) {
  const open = stats.flagged.filter((row) => !row.status?.selesai);
  $("pending").textContent = open.length ? `${numberFormat.format(open.length)} belum selesai` : "";
  const rows = kesFilter === "belum" ? open : stats.flagged;
  list("flagged",
    rows.map((row) => [checkCell(row), whenFormat.format(new Date(row.ts)), flagLabel(row), phoneCell(row), contactCell(row), questionCell(row), agentChip(stats, row.agentId)]),
    kesFilter === "belum" && stats.flagged.length ? "Semua kes dalam julat ini sudah selesai. ✓" : "Tiada yang perlu disusuli dalam julat ini.",
    ["Selesai", "Masa", "Jenis", "Telefon", "Nama dan email", "Soalan pesakit", "Ejen"],
    ["", "when", "", "nowrap", "", "msg", ""],
    (index) => (rows[index].status?.selesai ? "done" : ""));
  list("gaps",
    stats.gaps.map((row) => [whenFormat.format(new Date(row.ts)), agentChip(stats, row.agentId), row.question]),
    "Semua soalan dalam julat ini dijawab daripada FAQ.",
    ["Masa", "Ejen", "Soalan pesakit"],
    ["when", "", "msg"]);
}

// ---------- Loading ----------

function render(stats) {
  renderOverview(stats);
  renderDailyChart(stats);
  renderAgents(stats);
  renderLists(stats);
  pertama = false;
  const label = RANGES.find(([key]) => key === stats.range)?.[1] ?? "";
  $("updated").textContent = `${label} · dikemas kini ${whenFormat.format(new Date(stats.generatedAt))}`;
}

// Managers and master admins may mark errors as dealt with.
let bolehTandaRalat = false;
window.saya.then((me) => {
  bolehTandaRalat = Boolean(me?.bolehLatih);
  if (latest && bolehTandaRalat) renderOverview(latest);
});

async function load() {
  const content = $("content");
  content.classList.add("loading");
  try {
    const response = await fetch(`api/stats?range=${encodeURIComponent(range)}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    latest = await response.json();
    render(latest);
    $("load-error").hidden = true;
  } catch (error) {
    const banner = $("load-error");
    banner.textContent = `Tidak dapat memuatkan data (${error.message}). Paparan di bawah mungkin lama.`;
    banner.hidden = false;
  } finally {
    content.classList.remove("loading");
  }
}

let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => latest && renderDailyChart(latest), 150);
});

// ---------- Views (the side menu's Ringkasan, Perlu tindakan, Soalan tiada FAQ) ----------

const VIEWS = { ringkasan: "Ringkasan", tindakan: "Perlu tindakan staf", soalan: "Soalan tiada dalam FAQ" };

function showView() {
  const name = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : "ringkasan";
  for (const view of document.querySelectorAll(".view")) {
    const on = view.dataset.view === name;
    view.hidden = !on;
    if (on) {
      view.classList.remove("r-masuk");
      void view.offsetWidth; // restart the entrance
      view.classList.add("r-masuk");
    }
  }
  $("view-title").textContent = VIEWS[name];
  document.title = `${VIEWS[name]} · chatyclinic`;
  // The chart measures its width, which is zero while hidden.
  if (name === "ringkasan" && latest) renderDailyChart(latest);
}
window.addEventListener("hashchange", showView);

showView();
renderFilters();
renderKesFilter();
load();
setInterval(load, REFRESH_MS);
