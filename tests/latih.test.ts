import assert from "node:assert/strict";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadAgentTeam } from "../src/agents.ts";
import type { MessagesClient } from "../src/bot.ts";
import { createDashboardServer } from "../src/dashboard.ts";
import {
  applyEdit, kandunganPaths, kandunganReader, readKandungan, restoreVersion, saveKandungan, versions,
} from "../src/kandungan.ts";
import { askLatih } from "../src/latih.ts";
import { buildSharedPrompt } from "../src/prompt.ts";

function dirs() {
  const root = mkdtempSync(join(tmpdir(), "latih-"));
  writeFileSync(join(root, "faq.md"), "# FAQ\n\n## Waktu\nBuka 8.30 pagi.\n");
  writeFileSync(join(root, "gaya.md"), "# Gaya\n- Pendek.\n");
  return { root, data: join(root, "data") };
}

test("the reply style sits between the safety rules and the FAQ", () => {
  const prompt = buildSharedPrompt("PERATURAN", "FAQ", "", "GAYA");
  assert.ok(prompt.indexOf("PERATURAN") < prompt.indexOf("GAYA") && prompt.indexOf("GAYA") < prompt.indexOf("<faq>"));
  const team = loadAgentTeam("agents");
  assert.doesNotMatch(team.sharedRules, /20 patah perkataan/, "length rules live in gaya.md");
  assert.match(team.sharedRules, /Kecemasan/);
});

test("staff edits go to the data folder, keep the old version and can be undone", () => {
  const { root, data } = dirs();
  const paths = kandunganPaths("faq", data, root);
  assert.equal(readKandungan(paths).diubah, false);
  assert.equal(saveKandungan("faq", paths, "  "), "Teks kosong tidak boleh disimpan.");
  assert.equal(saveKandungan("faq", paths, "# FAQ\n\n## Waktu\nBuka 9 pagi.", new Date("2026-12-18T01:00:00Z")), null);
  const now = readKandungan(paths);
  assert.equal(now.diubah, true);
  assert.match(now.teks, /9 pagi/);

  const [old] = versions("faq", paths);
  assert.ok(old);
  assert.equal(restoreVersion("faq", paths, old.id), null);
  assert.match(readKandungan(paths).teks, /8\.30 pagi/);
  assert.equal(restoreVersion("faq", paths, "../../etc/passwd"), "Versi tidak sah.");
  assert.equal(restoreVersion("gaya", paths, old.id), "Versi tidak sah.");
});

test("the bot rereads the FAQ when staff change it", () => {
  const { root, data } = dirs();
  const paths = kandunganPaths("faq", data, root);
  const read = kandunganReader(paths);
  assert.match(read(), /8\.30 pagi/);
  saveKandungan("faq", paths, "# FAQ\nBuka 24 jam.");
  utimesSync(paths.live, new Date(), new Date(Date.now() + 5000));
  assert.match(read(), /24 jam/);
});

test("a change applies only when its text is found exactly once", () => {
  assert.deepEqual(applyEdit("a b c", { cari: "b", ganti: "B" }), { teks: "a B c" });
  assert.match((applyEdit("a b b", { cari: "b", ganti: "B" }) as { ralat: string }).ralat, /lebih sekali/);
  assert.match((applyEdit("a b c", { cari: "x", ganti: "B" }) as { ralat: string }).ralat, /berubah/);
  assert.deepEqual(applyEdit("a\n", { cari: "", ganti: "## Baru" }), { teks: "a\n\n## Baru\n" });
});

function fakeClient(body: unknown) {
  const requests: { messages: { role: string; content: string }[]; system: { text: string }[] }[] = [];
  const client = {
    beta: { messages: { create: async (params: (typeof requests)[number]) => {
      requests.push(params);
      return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body) }], usage: { input_tokens: 1, output_tokens: 1 } };
    } } },
  } as unknown as MessagesClient;
  return { client, requests };
}

test("the assistant sees the FAQ and chats, and its proposals are checked against the files", async () => {
  const { client, requests } = fakeClient({
    balasan: "Saya cadang tukar waktu.",
    cadangan: [
      { fail: "faq", cari: "Buka 8.30 pagi.", ganti: "Buka 8 pagi.", sebab: "Waktu baru" },
      { fail: "faq", cari: "tiada teks ini", ganti: "x", sebab: "Salah" },
      { fail: "peraturan", cari: "", ganti: "x", sebab: "Tak dibenarkan" },
    ],
  });
  const reply = await askLatih({
    client, model: "m", faq: "## Waktu\nBuka 8.30 pagi.", gaya: "- Pendek.", rules: "PERATURAN", otak: "", now: Date.parse("2026-12-18T00:00:00Z"),
    records: [{
      ts: "2026-12-17T00:00:00Z", conversationId: "c", channel: "whatsapp", agentId: "kak-liza", question: "Ada parkir?", reply: "Tiada maklumat.",
      kecemasan: false, maklumatTiada: true, perluStaf: false, refusal: false, fallbackUsed: false, latencyMs: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
    turns: [{ role: "assistant", text: "hai" }, { role: "user", text: "Baiki bot" }, { role: "user", text: "tolong" }],
  });
  assert.equal(reply.cadangan.length, 2, "only faq and gaya may be changed");
  assert.equal(reply.cadangan[0]!.boleh, true);
  assert.equal(reply.cadangan[1]!.boleh, false);
  const sent = requests[0]!;
  assert.deepEqual(sent.messages, [{ role: "user", content: "Baiki bot\n\ntolong" }]);
  assert.match(sent.system[1]!.text, /\[tiada dalam FAQ\] Pesakit: Ada parkir\?/);
  assert.match(sent.system[1]!.text, /<peraturan_keselamatan>\nPERATURAN/);

  await assert.rejects(askLatih({ client, model: "m", faq: "", gaya: "", rules: "", otak: "", records: [], turns: [] }), /Tulis soalan/);
});

test("dashboard: edit, apply a proposal, undo, and the assistant needs a key", async () => {
  const { root, data } = dirs();
  const server = createDashboardServer({
    logPath: join(root, "log.jsonl"), team: loadAgentTeam("agents"), dataDir: data, baseDir: root,
    latih: async () => ({ balasan: "Okay.", cadangan: [] }),
    bacaHargaAi: async (bahan) => ({
      format: "ai", skipped: [],
      lines: [{ group: "Imbasan", name: "teks" in bahan ? "Scan dari jadual" : `Scan dari ${bahan.mime}`, min: 90, max: 90 }],
    }),
  });
  const off = createDashboardServer({ logPath: join(root, "log.jsonl"), team: loadAgentTeam("agents"), dataDir: data, baseDir: root });
  await Promise.all([server, off].map((s) => new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve))));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const offBase = `http://127.0.0.1:${(off.address() as AddressInfo).port}`;
  const headers = { "Content-Type": "application/json", "X-Dashboard": "1" };
  const post = (url: string, body: unknown, h: Record<string, string> = headers) => fetch(url, { method: "POST", headers: h, body: JSON.stringify(body) });
  try {
    let faq = await (await fetch(`${base}/api/kandungan/faq`)).json();
    assert.equal(faq.diubah, false);
    assert.equal((await fetch(`${base}/api/kandungan/peraturan`)).status, 404);

    assert.equal((await post(`${base}/api/kandungan/faq`, { teks: "x" }, { "Content-Type": "application/json" })).status, 403);
    assert.equal((await post(`${base}/api/kandungan/faq/guna`, { cari: "Buka 8.30 pagi.", ganti: "Buka 8 pagi." })).status, 200);
    faq = await (await fetch(`${base}/api/kandungan/faq`)).json();
    assert.match(faq.teks, /Buka 8 pagi\./);
    assert.equal(faq.sejarah.length, 1);
    assert.equal((await post(`${base}/api/kandungan/faq/guna`, { cari: "Buka 8.30 pagi.", ganti: "y" })).status, 400);

    assert.equal((await post(`${base}/api/kandungan/faq/pulih`, { id: faq.sejarah[0].id })).status, 200);
    assert.match((await (await fetch(`${base}/api/kandungan/faq`)).json()).teks, /8\.30 pagi/);

    // A price list: a preview first, then saved into the FAQ, as a new version, by the preview's id.
    const csv = Buffer.from("Nama,Harga\nFBC,25\nScan perut,80\n").toString("base64");
    const semak = await post(`${base}/api/harga`, { nama: "harga.csv", jenis: "servis", data: csv });
    assert.equal(semak.status, 200);
    const pratonton = await semak.json();
    assert.deepEqual([pratonton.baris, pratonton.format, pratonton.senarai[0].harga, pratonton.senarai.length], [2, "biasa", "RM25", 2]);
    assert.doesNotMatch((await (await fetch(`${base}/api/kandungan/faq`)).json()).teks, /FBC/);
    assert.equal((await post(`${base}/api/harga/guna`, { id: "tiada" })).status, 400);
    assert.equal((await post(`${base}/api/harga/guna`, { id: pratonton.id })).status, 200);
    assert.equal((await post(`${base}/api/harga/guna`, { id: pratonton.id })).status, 400, "a draft is used once");
    const selepas = await (await fetch(`${base}/api/kandungan/faq`)).json();
    assert.match(selepas.teks, /- FBC: RM25/);
    assert.match(selepas.teks, /8\.30 pagi/);

    // Columns it can't find, a PDF or a photo: Claude reads them. Without a key, only Excel and CSV.
    const pelik = Buffer.from("Perkara;Ringgit\nScan;90\n").toString("base64");
    assert.equal((await (await post(`${base}/api/harga`, { nama: "x.csv", jenis: "servis", data: pelik })).json()).senarai[0].nama, "Scan dari jadual");
    const pdf = Buffer.from("%PDF-1.4 senarai").toString("base64");
    const dariPdf = await (await post(`${base}/api/harga`, { nama: "harga.pdf", jenis: "servis", data: pdf })).json();
    assert.deepEqual([dariPdf.format, dariPdf.senarai[0].nama], ["ai", "Scan dari application/pdf"]);
    assert.equal((await post(`${base}/api/harga`, { nama: "harga.pdf", jenis: "servis", data: csv })).status, 400, "not really a PDF");
    assert.equal((await post(`${offBase}/api/harga`, { nama: "harga.pdf", jenis: "servis", data: pdf })).status, 400);
    assert.equal((await post(`${offBase}/api/harga`, { nama: "x.csv", jenis: "servis", data: pelik })).status, 400);
    assert.equal((await post(`${base}/api/harga`, { nama: "x.doc", jenis: "servis", data: csv })).status, 400);
    assert.equal((await post(`${base}/api/harga`, { nama: "harga.csv", jenis: "servis", data: csv }, { "Content-Type": "application/json" })).status, 403);

    assert.equal((await post(`${base}/api/kandungan/gaya`, { teks: "# Gaya\n- Mesra." })).status, 200);
    assert.match((await (await fetch(`${base}/api/kandungan/gaya`)).json()).teks, /Mesra/);

    assert.equal((await (await post(`${base}/api/latih`, { mesej: [{ role: "user", text: "hai" }] })).json()).balasan, "Okay.");
    assert.equal((await post(`${offBase}/api/latih`, { mesej: [] })).status, 503);
    assert.equal((await fetch(`${base}/latih.html`)).status, 200);
  } finally {
    await Promise.all([server, off].map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
  }
});
