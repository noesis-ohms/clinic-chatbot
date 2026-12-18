import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { loadAgentTeam } from "../src/agents.ts";
import { createDashboardServer } from "../src/dashboard.ts";
import { ambilKlinikOS, bacaExcelRoster, gabung, loadRoster, notaRoster, type Syif } from "../src/roster.ts";

/** A roster laid out like KlinikOS's "Download": DAY | DATE | AM | PM, FULL merged across AM and PM. */
async function rosterExcel(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Doctor Roster");
  ws.addRow(["Doctor Roster December 2026 (Klinik Teratai Al-Fatih)"]);
  ws.addRow(["DAY", "DATE", "AM", "PM"]);
  ws.addRow(["Tuesday", new Date(Date.UTC(2026, 11, 1, 12)), "Dr LOCUM (AIMAN IDRIS BIN ABDUL WAHAB) · FULL", null]);
  ws.mergeCells("C3:D3");
  ws.addRow(["Wednesday", new Date(Date.UTC(2026, 11, 2, 12)), "Dr Noor Farihah Binti Asri 8am-5pm", "Dr LOCUM (NUR SYUHADA) 5pm-10pm"]);
  ws.addRow(["Thursday", new Date(Date.UTC(2026, 11, 3, 12)), "Dr Paan", "Dr LOCUM (Unassigned)"]);
  ws.addRow([null, null, "Dr Noor Farihah Binti Asri", null]); // a second doctor on the same date
  const setup = wb.addWorksheet("KlinikOS Doctor Setup");
  setup.addRow(["Shift", "Start Time", "End Time"]);
  setup.addRow(["AM", "08:00", "14:00"]);
  setup.addRow(["PM", "14:00", "22:00"]);
  setup.addRow(["Roster Name", "Staff ID", "Full Name", "Home Branch"]);
  setup.addRow(["Dr Paan", "TM-001", "Dr Farhan Bin Zulkifli", "Klinik Teratai Al-Fatih"]);
  setup.addRow(["Active Locum", "Locum ID"]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test("reads the KlinikOS roster Excel: FULL once, own times, locums, extra doctor rows, full names", async () => {
  const syif = await bacaExcelRoster(await rosterExcel());
  const ringkas = syif.map((s) => `${s.tarikh} ${s.mula}-${s.tamat} ${s.syif} ${s.doktor}${s.namaPenuh ? ` / ${s.namaPenuh}` : ""}${s.locum ? " L" : ""}`);
  assert.deepEqual(ringkas, [
    "2026-12-01 08:00-22:00 FULL Dr Aiman Idris Bin Abdul Wahab (locum) L",
    "2026-12-02 08:00-17:00 AM Dr Noor Farihah Binti Asri",
    "2026-12-02 17:00-22:00 PM Dr Nur Syuhada (locum) L",
    "2026-12-03 08:00-14:00 AM Dr Paan / Dr Farhan Bin Zulkifli",
    "2026-12-03 14:00-22:00 PM Doktor locum L",
    "2026-12-03 08:00-14:00 AM Dr Noor Farihah Binti Asri",
  ]);
  assert.ok(syif.every((s) => s.sumber === "muat-naik"));
});

test("an Excel without a roster gives nothing", async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Lain").addRow(["Nama", "Harga"]);
  assert.deepEqual(await bacaExcelRoster(Buffer.from(await wb.xlsx.writeBuffer())), []);
});

const s = (tarikh: string, doktor: string, sumber: Syif["sumber"] = "muat-naik"): Syif => ({ tarikh, mula: "08:00", tamat: "22:00", syif: "FULL", doktor, locum: false, sumber });

test("a new source replaces whole months and old months drop off", () => {
  const now = new Date("2026-12-18T02:00:00Z");
  const lama = [s("2026-09-01", "Dr Lama"), s("2026-12-01", "Dr A"), s("2026-12-20", "Dr B"), s("2027-01-02", "Dr C")];
  const baru = [s("2026-12-05", "Dr K", "klinikos")];
  assert.deepEqual(gabung(lama, baru, now).map((x) => x.doktor), ["Dr K", "Dr C"]);
});

test("the bot's roster note: today, tomorrow, and days not on the roster", () => {
  const nota = notaRoster({ syif: [s("2026-12-18", "Dr Noor Farihah Binti Asri"), { ...s("2026-12-19", "Dr Paan"), namaPenuh: "Dr Farhan Bin Zulkifli" }] }, new Date("2026-12-18T02:00:00Z"), 3);
  assert.match(nota, /Jumaat 18\/12\/2026 \(hari ini\): Dr Noor Farihah Binti Asri, 8 pagi hingga 10 malam/);
  assert.match(nota, /Sabtu 19\/12\/2026 \(esok\): Dr Paan \(Dr Farhan Bin Zulkifli\)/);
  assert.match(nota, /Ahad 20\/12\/2026: belum ada dalam jadual/);
  assert.match(nota, /jangan teka/);
});

test("the day follows Malaysia time, not UTC", () => {
  const nota = notaRoster({ syif: [] }, new Date("2026-12-18T17:00:00Z"), 1); // 1am on the 19th in Malaysia
  assert.match(nota, /Sabtu 19\/12\/2026 \(hari ini\)/);
});

function fakeKlinikOS(status: number, shifts: unknown[] = [], seen: string[] = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push(`${String(url)} ${new Headers(init?.headers).get("authorization")}`);
    return new Response(JSON.stringify(status === 200 ? { data: { shifts } } : { message: "no" }), { status });
  }) as typeof fetch;
}

test("reads KlinikOS's website roster feed", async () => {
  const seen: string[] = [];
  const shifts = [
    { date: "2026-12-19", startTime: "08:00:00", endTime: "22:00:00", shift: "FULL", doctorName: "Dr Farhan Bin Zulkifli", doctorAlias: "Dr Paan", isLocum: false },
    { date: "2026-12-20", startTime: "08:00", endTime: "15:00", shift: "am", doctorName: "Dr LOCUM (NUR SYUHADA)", doctorAlias: "", isLocum: true },
    { date: "bukan tarikh", doctorName: "Dr X" },
  ];
  const out = await ambilKlinikOS({ url: "https://klinikos.test/", token: "kow_abc", fetchImpl: fakeKlinikOS(200, shifts, seen), now: new Date("2026-12-18T02:00:00Z") });
  assert.deepEqual(seen, ["https://klinikos.test/api/public/v1/website-roster?from=2026-12-01&to=2027-01-31 Bearer kow_abc"]);
  assert.deepEqual(out, [
    { tarikh: "2026-12-19", mula: "08:00", tamat: "22:00", syif: "FULL", doktor: "Dr Paan", namaPenuh: "Dr Farhan Bin Zulkifli", locum: false, sumber: "klinikos" },
    { tarikh: "2026-12-20", mula: "08:00", tamat: "15:00", syif: "AM", doktor: "Dr Nur Syuhada (locum)", locum: true, sumber: "klinikos" },
  ]);
  await assert.rejects(ambilKlinikOS({ url: "https://k.test", token: "kow_x", fetchImpl: fakeKlinikOS(401) }), /Token KlinikOS salah/);
});

const JSON_POST = { "Content-Type": "application/json", "X-Dashboard": "1" };

test("dashboard: upload the roster Excel, then KlinikOS replaces the months it has published", async () => {
  const dir = mkdtempSync(join(tmpdir(), "roster-"));
  const now = new Date();
  const bulanIni = new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 7);
  let shifts: unknown[] = [];
  const server = createDashboardServer({
    logPath: join(dir, "log.jsonl"), team: loadAgentTeam("agents"), dataDir: dir, kesPath: null, usersPath: null,
    klinikos: { url: "https://klinikos.test", token: "kow_abc", fetchImpl: (async () => new Response(JSON.stringify({ data: { shifts } }))) as typeof fetch },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(`${base}/jadual.html`)).status, 200);

    const bad = await fetch(`${base}/api/jadual/muat-naik`, { method: "POST", headers: JSON_POST, body: JSON.stringify({ fail: "x.xlsx", data: "bukan excel" }) });
    assert.equal(bad.status, 400);
    const bare = await fetch(`${base}/api/jadual/muat-naik`, { method: "POST", body: JSON.stringify({ data: "" }) });
    assert.equal(bare.status, 403);

    const up = await fetch(`${base}/api/jadual/muat-naik`, {
      method: "POST", headers: JSON_POST, body: JSON.stringify({ fail: "roster.xlsx", data: (await rosterExcel()).toString("base64") }),
    });
    assert.equal(up.status, 200);
    assert.deepEqual(await up.json(), { ok: true, bilangan: 6, bulan: ["2026-12"] });
    assert.equal(loadRoster(join(dir, "roster.json")).muatNaik?.fail, "roster.xlsx");

    // KlinikOS publishes this month: its shifts take this month over.
    shifts = [{ date: `${bulanIni}-15`, startTime: "08:00", endTime: "22:00", shift: "FULL", doctorName: "Dr K", doctorAlias: "", isLocum: false }];
    assert.equal((await fetch(`${base}/api/jadual/segerak`, { method: "POST", headers: JSON_POST, body: "{}" })).status, 200);
    const jadual = await (await fetch(`${base}/api/jadual`)).json();
    assert.equal(jadual.klinikos.disambung, true);
    assert.equal(jadual.klinikos.ralat, null);
    assert.ok(jadual.klinikos.terakhir);
    assert.equal(jadual.bolehUrus, true);
    assert.ok(jadual.syif.some((x: Syif) => x.doktor === "Dr K" && x.sumber === "klinikos"));
    assert.ok(jadual.syif.every((x: Syif) => x.tarikh >= `${bulanIni}-01`));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
