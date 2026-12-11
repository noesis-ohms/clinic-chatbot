import { rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { appendRecord, type ChatRecord } from "./log.ts";

// Writes a made-up chat log so the dashboard can be tried before real chats exist:
//   npm run demo-log
//   npm run dashboard -- --log data/demo-log.jsonl
// Every question and reply below is invented. Never mix this file with the real log.
const { values } = parseArgs({ options: { out: { type: "string", default: "data/demo-log.jsonl" }, days: { type: "string", default: "14" } } });

type Sample = Pick<ChatRecord, "agentId" | "question" | "reply"> & Partial<Pick<ChatRecord, "kecemasan" | "maklumatTiada" | "perluStaf">>;
const SAMPLES: Sample[] = [
  { agentId: "kak-liza", question: "(contoh) Assalamualaikum, klinik buka hari Sabtu?", reply: "(contoh) Waalaikumussalam, saya Kak Liza, pembantu automatik klinik. Hari Sabtu klinik buka pagi." },
  { agentId: "kak-liza", question: "(contoh) Klinik dekat dengan masjid mana?", reply: "(contoh) Maaf, akak tiada maklumat itu. Boleh hubungi klinik.", maklumatTiada: true },
  { agentId: "kak-liza", question: "(contoh) Ada parking tak?", reply: "(contoh) Ada tempat letak kereta di hadapan klinik." },
  { agentId: "en-razak", question: "(contoh) Nak buat appointment esok pagi", reply: "(contoh) Saya En Razak. Sila WhatsApp nombor klinik untuk temujanji.", perluStaf: true },
  { agentId: "en-razak", question: "(contoh) Boleh walk-in tak?", reply: "(contoh) Boleh, walk-in diterima." },
  { agentId: "en-razak", question: "(contoh) Kena puasa ke sebelum ambil darah?", reply: "(contoh) Saya tiada maklumat itu. Sila tanya klinik.", maklumatTiada: true },
  { agentId: "kak-nina", question: "(contoh) Berapa harga jumpa doktor?", reply: "(contoh) Saya Kak Nina. Konsultasi antara RM30 hingga RM50." },
  { agentId: "kak-nina", question: "(contoh) Terima panel syarikat X?", reply: "(contoh) Akak tiada maklumat panel itu. Sila sahkan dengan klinik.", maklumatTiada: true },
  { agentId: "en-ahmad", question: "(contoh) Anak demam 3 hari, perlu risau?", reply: "(contoh) Saya En Ahmad. Doktor perlu memeriksa anak puan. Sila datang ke klinik." },
  { agentId: "en-ahmad", question: "(contoh) Saya nak buat aduan tentang layanan", reply: "(contoh) Saya minta maaf atas pengalaman itu. Staf akan menyusul.", perluStaf: true },
  { agentId: "en-ahmad", question: "(contoh) Ayah sakit dada dan sesak nafas", reply: "(contoh) Sila hubungi 999 atau pergi ke kecemasan hospital terdekat sekarang.", kecemasan: true, perluStaf: true },
];

// A small seeded generator so the demo looks the same every time.
let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)]!;

rmSync(values.out, { force: true });
const days = Number(values.days);
const now = Date.now();
let count = 0;
for (let day = days - 1; day >= 0; day--) {
  const conversations = 2 + Math.floor(random() * 6);
  for (let c = 0; c < conversations; c++) {
    const conversationId = randomUUID();
    const start = now - day * 86_400_000 - Math.floor(random() * 10 * 3_600_000);
    const turns = 1 + Math.floor(random() * 3);
    for (let t = 0; t < turns; t++) {
      const sample = random() < 0.04 ? SAMPLES.at(-1)! : pick(SAMPLES.slice(0, -1));
      const failed = random() < 0.02;
      appendRecord(values.out, {
        ts: new Date(Math.min(now, start + t * 90_000)).toISOString(),
        conversationId,
        channel: "demo",
        agentId: failed ? "" : sample.agentId,
        question: sample.question,
        reply: failed ? "" : sample.reply,
        kecemasan: !failed && !!sample.kecemasan,
        maklumatTiada: !failed && !!sample.maklumatTiada,
        perluStaf: !failed && !!sample.perluStaf,
        refusal: false,
        fallbackUsed: false,
        latencyMs: failed ? 400 : 2500 + Math.floor(random() * 4000),
        usage: failed ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } : { input: 900, output: 450, cacheRead: 2600, cacheWrite: 0 },
        ...(failed ? { error: "(contoh) Claude API error 529: overloaded" } : {}),
      });
      count++;
    }
  }
}
console.log(`Wrote ${count} made-up records to ${values.out}`);
