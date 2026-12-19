import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadAgentTeam } from "../src/agents.ts";
import { analisaChat, eksportCsv, kiraMetrik, mingguLepas } from "../src/analisis.ts";
import type { MessagesClient } from "../src/bot.ts";
import { createDashboardServer, type Analisa } from "../src/dashboard.ts";
import { appendRecord, type ChatRecord } from "../src/log.ts";
import { loadOtak } from "../src/otak.ts";

const JSON_POST = { "Content-Type": "application/json", "X-Dashboard": "1" };

function rekod(conversationId: string, agentId: string, question: string, extra: Partial<ChatRecord> = {}): ChatRecord {
  return {
    ts: "2026-12-15T03:00:00.000Z", conversationId, channel: "whatsapp", agentId, question, reply: "Okay.",
    kecemasan: false, maklumatTiada: false, perluStaf: false, refusal: false, fallbackUsed: false, latencyMs: 500,
    usage: { input: 1000, output: 50, cacheRead: 0, cacheWrite: 0 }, ...extra,
  };
}

const CHATS = [
  rekod("wa-a", "kak-nina", "Berapa harga scan?"),
  rekod("wa-a", "kak-liza", "Mahal la"),
  rekod("wa-b", "en-razak", "Nak tempah Isnin", { tempahan: "requested" }),
  rekod("wa-c", "kak-liza", "Buka pukul berapa?", { maklumatTiada: true }),
  rekod("wa-d", "kak-liza", "x", { error: "WhatsApp send failed (401)" }),
];

test("the numbers come from code: who asked, who booked, who did not", () => {
  assert.deepEqual(kiraMetrik(CHATS), { perbualan: 3, mesej: 4, tempah: 1, berminat: 2, takJadi: 1, perluStaf: 0, tiadaDalamFaq: 1 });
});

test("the export is CSV in Malaysia time, without phone numbers, and safe to open in Excel", () => {
  const chats = [
    rekod("wa-a", "kak-liza", '=HYPERLINK("x")', { telefon: "60123456789", susulan: { nama: "Ali", email: "ali@contoh.my" } }),
    rekod("wa-a", "kak-liza", "Satu, dua\nbaris"),
    rekod("wa-z", "kak-liza", "lain hari", { ts: "2026-12-20T03:00:00.000Z" }),
  ];
  const csv = eksportCsv(chats, "2026-12-15", "2026-12-15");
  const lines = csv.split("\r\n");
  assert.ok(csv.startsWith("\uFEFFmasa,perbualan,saluran,bahagian,pesakit,bot,"));
  assert.match(lines[1]!, /^2026-12-15 11:00,wa-a,whatsapp,kak-liza,"'=HYPERLINK\(""x""\)",Okay\./);
  assert.match(csv, /"Satu, dua\nbaris"/);
  assert.doesNotMatch(csv, /60123456789|ali@contoh|lain hari/);
});

test("Claude's analysis is read and cut to size; its lessons become Otak suggestions", async () => {
  let prompt = "";
  const client = {
    beta: {
      messages: {
        create: async (params: { messages: { content: string }[] }) => {
          prompt = params.messages[0]!.content;
          return {
            stop_reason: "end_turn",
            content: [{
              type: "text",
              text: JSON.stringify({
                ringkasan: "Ramai tanya harga scan.",
                sebab_tak_jadi: [{ sebab: "Harga scan dirasa mahal", kali: 1 }, { sebab: "", kali: 3 }],
                kekurangan: [{ perkara: "Tiada pakej scan", cadangan: "Buat pakej" }],
                tindakan: [{ tindakan: "Semak harga scan", siapa: "pengurus" }],
                pelajaran: [{ jenis: "jawapan", soalan: "Ada pakej scan?", jawapan: "", sebab: "Ditanya 2 kali" }],
              }),
            }],
          };
        },
      },
    },
  } as unknown as MessagesClient;
  const { analisis, pelajaran } = await analisaChat({ client, model: "m", faq: "FAQ", records: CHATS, dari: "2026-12-12", hingga: "2026-12-18" });
  assert.match(prompt, /hasil="tempah"/);
  assert.match(prompt, /Jadi tempah: 1\./);
  assert.equal(analisis.ringkasan, "Ramai tanya harga scan.");
  assert.deepEqual(analisis.sebabTakJadi, [{ sebab: "Harga scan dirasa mahal", kali: 1 }]);
  assert.equal(pelajaran.length, 1);
  assert.equal(pelajaran[0]!.status, "cadangan");

  const kosong = await analisaChat({ client, model: "m", faq: "FAQ", records: CHATS, dari: "2027-01-01", hingga: "2027-01-07" });
  assert.equal(kosong.analisis.metrik.perbualan, 0);
});

test("dashboard: export, run an analysis, and see it kept; lessons wait for staff", async () => {
  const dir = mkdtempSync(join(tmpdir(), "an-"));
  const logPath = join(dir, "chat-log.jsonl");
  for (const r of CHATS) appendRecord(logPath, r);
  const analisa: Analisa = async (_l, dari, hingga) => ({
    analisis: {
      dibuat: new Date().toISOString(), dari, hingga, metrik: kiraMetrik(CHATS), ringkasan: "Ok", sebabTakJadi: [], kekurangan: [], tindakan: [], pelajaranDihantar: 0,
    },
    pelajaran: [{ id: "00000000-0000-4000-8000-000000000001", jenis: "gaya", soalan: "", jawapan: "Sebut harga dahulu.", status: "cadangan", sumber: "ai", dibuat: "", dikemas: "" } as never],
  });
  const server = createDashboardServer({ logPath, team: loadAgentTeam("agents"), dataDir: dir, otakPath: join(dir, "otak.json"), kesPath: null, usersPath: null, analisa });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const csv = await fetch(`${base}/api/eksport?dari=2026-12-15&hingga=2026-12-15`);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-disposition") ?? "", /chat-teratai-2026-12-15-2026-12-15\.csv/);
    assert.match(await csv.text(), /Berapa harga scan\?/);
    assert.equal((await fetch(`${base}/api/eksport?dari=x&hingga=2026-12-15`)).status, 400);

    let data = await (await fetch(`${base}/api/analisis`)).json();
    assert.deepEqual(data.senarai, []);
    assert.equal(data.bolehJana, true);
    assert.equal((await fetch(`${base}/api/analisis/jana`, { method: "POST", body: "{}" })).status, 403);
    const jana = await fetch(`${base}/api/analisis/jana`, { method: "POST", headers: JSON_POST, body: JSON.stringify({ dari: "2026-12-12", hingga: "2026-12-18" }) });
    assert.equal(jana.status, 200);
    assert.equal((await jana.json()).pelajaranDihantar, 1);
    data = await (await fetch(`${base}/api/analisis`)).json();
    assert.equal(data.senarai.length, 1);
    assert.equal(data.senarai[0].dari, "2026-12-12");
    const otak = loadOtak(join(dir, "otak.json"));
    assert.equal(otak.items[0]!.status, "cadangan");
    assert.equal(otak.cadanganTerakhir, null);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("last week is the seven days before today, Malaysia time", () => {
  assert.deepEqual(mingguLepas(new Date("2026-12-19T01:00:00Z")), { dari: "2026-12-12", hingga: "2026-12-18" });
});
