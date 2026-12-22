import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadAgentTeam } from "../src/agents.ts";
import { cawanganUtama, idDaripada, laluan, loadCawangan, pasangLain, saveCawangan, semakCawangan, UTAMA } from "../src/cawangan.ts";
import { createDashboardServer } from "../src/dashboard.ts";
import { createInboxServer, Inbox } from "../src/inbox.ts";
import { appendRecord, type ChatRecord } from "../src/log.ts";
import { loadRoster, segerakKlinikOS } from "../src/roster.ts";
import { parseWebhook } from "../src/whatsapp.ts";

const JSON_POST = { "Content-Type": "application/json", "X-Dashboard": "1" };
const ENV = { WHATSAPP_PHONE_NUMBER_ID: "111111", FATIH_BRANCH_ID: "1", ALERT_EMAIL: "teratai@contoh.my" };

function rekod(question: string): ChatRecord {
  return {
    ts: new Date().toISOString(), conversationId: question, channel: "whatsapp", agentId: "kak-liza", question, reply: "Okay.",
    kecemasan: false, maklumatTiada: false, perluStaf: false, refusal: false, fallbackUsed: false, latencyMs: 500,
    usage: { input: 1000, output: 50, cacheRead: 0, cacheWrite: 0 },
  };
}

test("Teratai comes from the env; saved branches follow it, and saved values override the env", () => {
  const dir = mkdtempSync(join(tmpdir(), "cw-"));
  const path = join(dir, "cawangan.json");
  const [utama] = loadCawangan(path, ENV);
  assert.deepEqual(utama, { id: "teratai", nama: "Klinik Teratai Al-Fatih", waPhoneId: "111111", fatihBranchId: 1, klinikosBranch: "br-teratai", emel: "teratai@contoh.my" });
  saveCawangan(path, [{ id: "teratai", nama: "Klinik Teratai Al-Fatih", emel: "baru@contoh.my" }, { id: "tropika", nama: "Klinik Tropika Al-Fatih", waPhoneId: "222222" }]);
  const senarai = loadCawangan(path, ENV);
  assert.deepEqual(senarai.map((c) => c.id), ["teratai", "tropika"]);
  assert.equal(senarai[0]!.emel, "baru@contoh.my");
  assert.equal(senarai[0]!.waPhoneId, "111111");
});

test("the branch form is checked", () => {
  const senarai = loadCawangan("/tiada/cawangan.json", ENV);
  assert.equal(idDaripada("Klinik Tropika Al-Fatih"), "tropika");
  assert.equal(idDaripada("Klinik Fatih Setia Tropika"), "tropika");
  assert.deepEqual(semakCawangan({ nama: "Klinik Tropika Al-Fatih", waPhoneId: "222222", fatihBranchId: "2" }, senarai, true),
    { id: "tropika", nama: "Klinik Tropika Al-Fatih", waPhoneId: "222222", fatihBranchId: 2 });
  assert.match(String(semakCawangan({ nama: "Klinik Teratai Al-Fatih" }, senarai, true)), /sudah ada/);
  assert.match(String(semakCawangan({ nama: "Tropika", waPhoneId: "111111" }, senarai, true)), /sudah digunakan/);
  assert.match(String(semakCawangan({ nama: "Tropika", waPhoneId: "abc" }, senarai, true)), /nombor sahaja/);
  assert.match(String(semakCawangan({ nama: "Tropika", emel: "bukan emel" }, senarai, true)), /Emel/);
  assert.match(String(semakCawangan({ id: "tiada", nama: "Tiada" }, senarai, false)), /tiada/);
});

test("each branch keeps its data apart; Teratai stays where it was", () => {
  const dir = mkdtempSync(join(tmpdir(), "cw-"));
  const t = laluan("teratai", dir, ".");
  assert.equal(t.log, join(dir, "chat-log.jsonl"));
  assert.equal(t.faq.base, "faq.md");
  const p = laluan("tropika", dir, ".");
  assert.equal(p.log, join(dir, "cawangan", "tropika", "chat-log.jsonl"));
  assert.equal(p.faq.base, "faq-tropika.md");
  assert.equal(p.gaya.live, t.gaya.live);
  assert.equal(laluan("pontian", dir, ".").faq.base, "faq-baru.md");
});

test("parseWebhook says which clinic number a message came to", () => {
  const payload = { entry: [{ changes: [{ value: { metadata: { phone_number_id: "222222" }, messages: [{ id: "m1", from: "60123", type: "text", text: { body: "Hai" } }] } }] }] };
  assert.equal(parseWebhook(payload)[0]!.keNombor, "222222");
});

test("KlinikOS shifts go to each branch's roster; unknown branches go to the main one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cw-"));
  const shift = (branchId: string, branchCode: string, doctorName: string) =>
    ({ branchId, branchCode, date: "2026-12-20", startTime: "08:00", endTime: "22:00", shift: "FULL", doctorName, doctorAlias: "", isLocum: false });
  const shifts = [shift("br-teratai", "TRT", "Dr A"), shift("br-tropika", "TRP", "Dr B"), shift("br-lain", "LN", "Dr C")];
  const fetchImpl = (async () => new Response(JSON.stringify({ data: { shifts } }))) as typeof fetch;
  const teratai = join(dir, "teratai.json");
  const tropika = join(dir, "tropika.json");
  const jumlah = await segerakKlinikOS([{ path: teratai, kod: "br-teratai" }, { path: tropika, kod: "TRP" }], {
    url: "https://k.test", token: "kow_x", fetchImpl, now: new Date("2026-12-18T02:00:00Z"),
  });
  assert.equal(jumlah, 3);
  assert.deepEqual(loadRoster(teratai).syif.map((s) => s.doktor).sort(), ["Dr A", "Dr C"]);
  assert.deepEqual(loadRoster(tropika).syif.map((s) => s.doktor), ["Dr B"]);
});

test("the inbox API answers for the branch asked for", async () => {
  const teratai = new Inbox(null);
  const tropika = new Inbox(null);
  teratai.incoming({ id: "a", from: "60111111111", type: "text", text: "Teratai" });
  tropika.incoming({ id: "b", from: "60222222222", type: "text", text: "Tropika" });
  const server = createInboxServer({
    inbox: teratai, token: "rahsia", send: async () => "w",
    cawangan: (id) => (id === "tropika" ? { inbox: tropika, send: async () => "w" } : null),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const auth = { Authorization: "Bearer rahsia" };
  try {
    assert.equal((await (await fetch(`${base}/chats`, { headers: auth })).json()).chats[0].phone, "60111111111");
    assert.equal((await (await fetch(`${base}/chats?cawangan=tropika`, { headers: auth })).json()).chats[0].phone, "60222222222");
    assert.equal((await fetch(`${base}/chats?cawangan=tiada`, { headers: auth })).status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("dashboard: add Tropika, then its stats, FAQ and report are its own", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cw-"));
  const logPath = join(dir, "chat-log.jsonl");
  appendRecord(logPath, rekod("Soalan Teratai"));
  const server = createDashboardServer({ logPath, team: loadAgentTeam("agents"), dataDir: dir, kesPath: null, usersPath: null });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(`${base}/cawangan.html`)).status, 200);
    const tambah = await fetch(`${base}/api/cawangan`, { method: "POST", headers: JSON_POST, body: JSON.stringify({ nama: "Klinik Tropika Al-Fatih", waPhoneId: "222222" }) });
    assert.equal(tambah.status, 201);
    assert.equal((await tambah.json()).id, "tropika");
    const senarai = await (await fetch(`${base}/api/cawangan`)).json();
    assert.deepEqual(senarai.senarai.map((c: { id: string }) => c.id), ["teratai", "tropika"]);

    appendRecord(join(dir, "cawangan", "tropika", "chat-log.jsonl"), rekod("Soalan Tropika"));
    const statsTeratai = await (await fetch(`${base}/api/stats?range=all`)).json();
    const statsTropika = await (await fetch(`${base}/api/stats?range=all&cawangan=tropika`)).json();
    assert.deepEqual(statsTeratai.recent.map((r: { question: string }) => r.question), ["Soalan Teratai"]);
    assert.deepEqual(statsTropika.recent.map((r: { question: string }) => r.question), ["Soalan Tropika"]);
    assert.equal((await fetch(`${base}/api/stats?cawangan=tiada`)).status, 400);

    // Tropika's FAQ starts from faq-tropika.md; saving it leaves Teratai's alone.
    const faq = await (await fetch(`${base}/api/kandungan/faq?cawangan=tropika`)).json();
    assert.match(faq.teks, /Klinik Tropika Al-Fatih/);
    const simpan = await fetch(`${base}/api/kandungan/faq?cawangan=tropika`, { method: "POST", headers: JSON_POST, body: JSON.stringify({ teks: "# FAQ Tropika baru" }) });
    assert.equal(simpan.status, 200);
    assert.equal(readFileSync(join(dir, "cawangan", "tropika", "faq.md"), "utf8"), "# FAQ Tropika baru\n");
    assert.equal(existsSync(join(dir, "faq.md")), false);

    const laporan = await (await fetch(`${base}/api/laporan?cawangan=tropika`)).json();
    assert.equal(laporan.cawangan, "Klinik Tropika Al-Fatih");
    assert.equal(laporan.mesej, 1);

    const ubah = await fetch(`${base}/api/cawangan/tropika`, { method: "POST", headers: JSON_POST, body: JSON.stringify({ nama: "Klinik Tropika Al-Fatih", emel: "tropika@contoh.my" }) });
    assert.equal(ubah.status, 200);
    assert.equal((await fetch(`${base}/api/cawangan/teratai/padam`, { method: "POST", headers: JSON_POST, body: "{}" })).status, 400);
    assert.equal((await fetch(`${base}/api/cawangan/tropika/padam`, { method: "POST", headers: JSON_POST, body: "{}" })).status, 200);
    assert.equal((await fetch(`${base}/api/stats?cawangan=tropika`)).status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("dashboard: errors marked as dealt with leave the count; new ones count again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cw-"));
  const logPath = join(dir, "chat-log.jsonl");
  const ralat = (ts: string): ChatRecord => ({ ...rekod("x"), ts, agentId: "", reply: "", error: "WhatsApp send failed (401)" });
  appendRecord(logPath, ralat(new Date(Date.now() - 60_000).toISOString()));
  const server = createDashboardServer({ logPath, team: loadAgentTeam("agents"), dataDir: dir, kesPath: null, usersPath: null });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await (await fetch(`${base}/api/stats?range=all`)).json()).totals.errors, 1);
    assert.equal((await fetch(`${base}/api/ralat/selesai`, { method: "POST", body: "{}" })).status, 403);
    assert.equal((await fetch(`${base}/api/ralat/selesai`, { method: "POST", headers: JSON_POST, body: "{}" })).status, 200);
    let stats = await (await fetch(`${base}/api/stats?range=all`)).json();
    assert.equal(stats.totals.errors, 0);
    assert.equal(stats.totals.errorsSelesai, 1);
    assert.equal(stats.ralatSelesai.oleh, "Tempatan");
    appendRecord(logPath, ralat(new Date(Date.now() + 1_000).toISOString()));
    stats = await (await fetch(`${base}/api/stats?range=all`)).json();
    assert.equal(stats.totals.errors, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("another clinic's install: no Teratai name, roster or FAQ", () => {
  const lain = { NAMA_PASANG: "amal", KLINIK_NAMA: "Klinik Amal" } as NodeJS.ProcessEnv;
  assert.equal(pasangLain(lain), true);
  assert.equal(pasangLain({ NAMA_PASANG: "klinik" } as NodeJS.ProcessEnv), false);
  assert.equal(pasangLain({} as NodeJS.ProcessEnv), false);
  assert.deepEqual([cawanganUtama(lain).nama, cawanganUtama(lain).klinikosBranch], ["Klinik Amal", undefined]);
  assert.equal(cawanganUtama({ NAMA_PASANG: "amal" } as NodeJS.ProcessEnv).nama, "Klinik");
  assert.equal(cawanganUtama({} as NodeJS.ProcessEnv).nama, "Klinik Teratai Al-Fatih");
  const asal = process.env.NAMA_PASANG;
  try {
    process.env.NAMA_PASANG = "amal";
    assert.equal(laluan(UTAMA, "data", ".").faq.base, "faq-baru.md");
    delete process.env.NAMA_PASANG;
    assert.equal(laluan(UTAMA, "data", ".").faq.base, "faq.md");
  } finally {
    if (asal === undefined) delete process.env.NAMA_PASANG;
    else process.env.NAMA_PASANG = asal;
  }
});
