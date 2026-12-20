import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadAgentTeam } from "../src/agents.ts";
import { createDashboardServer } from "../src/dashboard.ts";
import { bacaLogMesej, ringkasLogMesej, type MesejLog } from "../src/logmesej.ts";

// The whole message flow, end to end: the real WhatsApp service, with Meta and Claude stood in for by
// tests/bantu/meta-palsu.mjs. Patients' messages come in through the signed webhook, the bot answers,
// staff reply from the inbox, Meta's receipts come back, and every step lands in the message log.

const RAHSIA = "rahsia-ujian";
const NOMBOR_KLINIK = "111222333";
const PESAKIT = "60123456789";
const LUAR_24_JAM = "60123456799";

const portBebas = () => new Promise<number>((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => resolve(p)); });
});
const tunggu = async (syarat: () => boolean, apa: string, ms = 15_000) => {
  const mula = Date.now();
  while (!syarat()) {
    if (Date.now() - mula > ms) throw new Error(`Timed out waiting for: ${apa}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

test("message flow: in, bot reply, staff reply, receipts, failures and blocks all reach the message log and its page", { timeout: 60_000 }, async () => {
  const data = mkdtempSync(join(tmpdir(), "aliran-"));
  const [port, inboxPort] = [await portBebas(), await portBebas()];
  const anak = spawn(process.execPath, [
    "--import", "./tests/bantu/meta-palsu.mjs", "src/whatsapp.ts",
    "--data", data, "--log", join(data, "chat-log.jsonl"), "--otak", join(data, "otak.json"), "--inbox", join(data, "inbox.json"),
  ], {
    env: {
      PATH: process.env.PATH, HOME: data, PORT: String(port), INBOX_PORT: String(inboxPort), INBOX_TOKEN: "token-ujian",
      WHATSAPP_TOKEN: "x", WHATSAPP_PHONE_NUMBER_ID: NOMBOR_KLINIK, WHATSAPP_APP_SECRET: RAHSIA, WHATSAPP_VERIFY_TOKEN: "v",
      ANTHROPIC_API_KEY: "sk-ujian",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let keluaran = "";
  anak.stdout.on("data", (d) => { keluaran += d; });
  anak.stderr.on("data", (d) => { keluaran += d; });
  try {
    await tunggu(() => keluaran.includes("WhatsApp webhook:") && keluaran.includes("Inbox for the dashboard:"), "the service to start");
    const webhook = async (payload: unknown, tandatangan = true) => {
      const badan = JSON.stringify(payload);
      const sig = createHmac("sha256", tandatangan ? RAHSIA : "salah").update(badan).digest("hex");
      return (await fetch(`http://127.0.0.1:${port}/webhook`, { method: "POST", body: badan, headers: { "x-hub-signature-256": `sha256=${sig}` } })).status;
    };
    const nilai = (value: unknown) => ({ entry: [{ changes: [{ value: { metadata: { phone_number_id: NOMBOR_KLINIK }, ...(value as object) } }] }] });
    const mesej = (id: string, from: string, teks: string, keNombor = NOMBOR_KLINIK) => ({
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: keNombor }, contacts: [{ wa_id: from, profile: { name: "Pesakit Ujian" } }],
        messages: [{ id, from, type: "text", text: { body: teks } }],
      } }] }],
    });
    const log = () => ringkasLogMesej(bacaLogMesej(join(data, "log-mesej.jsonl")), 1, null).senarai;
    const cari = (f: (m: MesejLog) => boolean) => log().find(f);

    // 1. A patient asks; the bot answers; Meta takes the reply.
    assert.equal(await webhook(mesej("wamid.MASUK1", PESAKIT, "Klinik buka pukul berapa?")), 200);
    await tunggu(() => Boolean(cari((m) => m.arah === "keluar" && m.oleh === "bot" && m.telefon === PESAKIT)), "the bot's reply");
    const masuk = cari((m) => m.waId === "wamid.MASUK1")!;
    assert.equal(masuk.status, "diterima");
    assert.equal(masuk.nama, "Pesakit Ujian");
    const balasan = cari((m) => m.arah === "keluar" && m.oleh === "bot" && m.telefon === PESAKIT)!;
    assert.equal(balasan.status, "dihantar");
    assert.match(balasan.waId ?? "", /^wamid\.KELUAR/);

    // 2. Meta's receipts move it to delivered, then read.
    await webhook(nilai({ statuses: [{ id: balasan.waId, status: "delivered", recipient_id: PESAKIT }] }));
    await webhook(nilai({ statuses: [{ id: balasan.waId, status: "read", recipient_id: PESAKIT }] }));
    await tunggu(() => cari((m) => m.waId === balasan.waId)?.status === "dibaca", "the read receipt");
    assert.ok(cari((m) => m.waId === balasan.waId)?.sampaiPada);

    // 3. The same message sent twice by Meta is logged once.
    await webhook(mesej("wamid.MASUK1", PESAKIT, "Klinik buka pukul berapa?"));

    // 4. Staff reply from the dashboard's inbox; Meta later says it could not be delivered (blocked).
    const auth = { Authorization: "Bearer token-ujian", "Content-Type": "application/json" };
    const staf = await fetch(`http://127.0.0.1:${inboxPort}/chats/${PESAKIT}/hantar`, { method: "POST", headers: auth, body: JSON.stringify({ teks: "Kami buka 8 pagi.", oleh: "Ali" }) });
    assert.equal(staf.status, 200);
    const dariStaf = cari((m) => m.oleh === "staf")!;
    assert.equal(dariStaf.status, "dihantar");
    await webhook(nilai({ statuses: [{ id: dariStaf.waId, status: "failed", recipient_id: PESAKIT, errors: [{ code: 131026, title: "Message undeliverable" }] }] }));
    await tunggu(() => cari((m) => m.waId === dariStaf.waId)?.status === "disekat", "the failed receipt");
    assert.equal(cari((m) => m.waId === dariStaf.waId)?.kod, 131026);

    // 5. A reply Meta refuses at once: past the 24-hour window.
    await webhook(mesej("wamid.MASUK2", LUAR_24_JAM, "Hai"));
    await tunggu(() => Boolean(cari((m) => m.arah === "keluar" && m.telefon === LUAR_24_JAM)), "the refused reply");
    const ditolak = cari((m) => m.arah === "keluar" && m.telefon === LUAR_24_JAM)!;
    assert.equal(ditolak.status, "disekat");
    assert.equal(ditolak.kod, 131047);
    assert.match(ditolak.sebab ?? "", /24 jam/);

    // 6. The AI fails: the patient's message is marked failed (they get the sorry message).
    await webhook(mesej("wamid.MASUK3", "60111111111", "GAGALAI tolong"));
    await tunggu(() => cari((m) => m.waId === "wamid.MASUK3")?.status === "gagal", "the AI failure note");

    // 7. A message to a clinic number no branch has, and a webhook with a bad signature: both blocked.
    await webhook(mesej("wamid.MASUK4", "60122222222", "Hai", "999999"));
    assert.equal(await webhook(mesej("wamid.PALSU", PESAKIT, "Hai"), false), 401);
    await tunggu(() => Boolean(cari((m) => m.waId === "wamid.MASUK4") && cari((m) => m.jenis === "webhook")), "the blocked messages");
    assert.equal(cari((m) => m.waId === "wamid.MASUK4")?.status, "disekat");
    assert.equal(cari((m) => m.jenis === "webhook")?.status, "disekat");
    assert.equal(cari((m) => m.waId === "wamid.PALSU"), undefined);

    const semua = log();
    assert.equal(semua.filter((m) => m.waId === "wamid.MASUK1").length, 1);
    // The log holds who and what kind, never what was said.
    const fail = JSON.stringify(bacaLogMesej(join(data, "log-mesej.jsonl")));
    for (const teks of ["Klinik buka", "Kami buka", "balasan ujian", "GAGALAI"]) assert.ok(!fail.includes(teks), teks);

    // 8. The dashboard's page reads the same file.
    const team = loadAgentTeam("agents");
    const server = createDashboardServer({ logPath: join(data, "chat-log.jsonl"), team, dataDir: data });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const r = await (await fetch(`${base}/api/log-mesej?hari=1`)).json();
      assert.equal(r.jumlah.masuk, 4);
      assert.equal(r.jumlah.dibaca, 1);
      assert.equal(r.jumlah.gagal, 1);
      assert.equal(r.jumlah.disekat, 4);
      assert.ok(r.terakhirMasuk && r.terakhirKeluar);
      assert.ok(r.sebab.some((s: { kod?: number }) => s.kod === 131047));
      assert.equal((await fetch(`${base}/log-mesej.html`)).status, 200);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  } finally {
    anak.kill("SIGTERM");
  }
});
