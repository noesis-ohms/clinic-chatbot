import assert from "node:assert/strict";
import { test } from "node:test";
import { loadAgentTeam } from "../src/agents.ts";
import { readSusulan, type BotReply } from "../src/bot.ts";
import { staffEmail, type StaffCase } from "../src/emel.ts";
import type { ChatRecord } from "../src/log.ts";
import { computeStats } from "../src/stats.ts";
import { WhatsAppBot } from "../src/whatsapp.ts";

const PHONE = "60123456789";

function reply(extra: Partial<BotReply>): BotReply {
  return {
    reply: "Okay.", agentId: "en-ahmad", kecemasan: false, maklumatTiada: false, perluStaf: false, refusal: false, fallbackUsed: false,
    model: "m", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ...extra,
  };
}

test("only a real-looking name and e-mail count as follow-up details", () => {
  assert.deepEqual(readSusulan({ nama_penuh: "  Siti  Aminah binti Ali ", email: "Siti@Gmail.com " }), { nama: "Siti Aminah binti Ali", email: "siti@gmail.com" });
  assert.equal(readSusulan({ nama_penuh: "Siti", email: "bukan-email" }), null);
  assert.equal(readSusulan({ nama_penuh: "", email: "a@b.com" }), null);
  assert.equal(readSusulan(null), null);
});

test("a chat that needs staff is e-mailed once, then again when the details come", async () => {
  const replies = [
    reply({ perluStaf: true, sebabStaf: "aduan" }),
    reply({ perluStaf: false, susulan: { nama: "Siti Aminah", email: "siti@gmail.com" } }),
    reply({ perluStaf: true, sebabStaf: "aduan" }),
    reply({ kecemasan: true, perluStaf: true }),
  ];
  const emails: StaffCase[] = [];
  const logged: ChatRecord[] = [];
  const bot = new WhatsAppBot({
    getReply: async () => replies.shift()!,
    send: async () => {},
    log: (record) => logged.push(record),
    pseudonym: () => "p",
    notifyStaff: async (kes) => { emails.push(kes); },
  });
  const ask = (id: string, text: string) => bot.handle({ id, from: PHONE, type: "text", text, name: "Siti" });
  await ask("1", "Saya nak buat aduan");
  await ask("2", "Siti Aminah, siti@gmail.com");
  await ask("3", "Bila staf call?");
  await ask("4", "Tiba-tiba sesak nafas");

  assert.deepEqual(emails.map((e) => [e.jenis, e.kecemasan]), [["baru", false], ["butiran", false], ["baru", true]]);
  assert.equal(emails[0]!.telefon, PHONE);
  assert.equal(emails[0]!.namaWhatsApp, "Siti");
  assert.equal(emails[0]!.sebab, "aduan");
  assert.equal(emails[1]!.susulan?.email, "siti@gmail.com");
  assert.equal(logged[0]!.telefon, PHONE, "flagged messages keep the number");
  assert.equal(logged[1]!.telefon, PHONE, "so do messages with follow-up details");
  assert.equal(logged[1]!.susulan?.nama, "Siti Aminah");
});

test("ordinary chats keep no phone number and send no e-mail", async () => {
  const emails: StaffCase[] = [];
  const logged: ChatRecord[] = [];
  const bot = new WhatsAppBot({
    getReply: async () => reply({}), send: async () => {}, log: (r) => logged.push(r), pseudonym: () => "p",
    notifyStaff: async (kes) => { emails.push(kes); },
  });
  await bot.handle({ id: "1", from: PHONE, type: "text", text: "Buka pukul berapa?" });
  assert.equal(emails.length, 0);
  assert.equal(logged[0]!.telefon, undefined);
});

test("a failed e-mail does not stop the reply", async () => {
  const sent: string[] = [];
  const bot = new WhatsAppBot({
    getReply: async () => reply({ perluStaf: true, sebabStaf: "temujanji" }), send: async (_to, text) => { sent.push(text); },
    log: () => {}, pseudonym: () => "p", notifyStaff: async () => { throw new Error("SMTP down"); },
  });
  await bot.handle({ id: "1", from: PHONE, type: "text", text: "Nak batal temujanji" });
  assert.deepEqual(sent, ["Okay."]);
});

test("the staff e-mail has contact details and a link, but no message text", () => {
  const { subject, text } = staffEmail({
    jenis: "baru", telefon: PHONE, namaWhatsApp: "Siti", sebab: "keputusan_ujian", kecemasan: false, masa: new Date("2026-12-18T02:00:00Z"),
  }, "https://klinik.example/dashboard/");
  assert.match(subject, /Tindakan baru: Keputusan ujian · \+60 12-345 6789/);
  assert.match(text, /Telefon: \+60 12-345 6789/);
  assert.match(text, /Nama penuh: \(belum diberi\)/);
  assert.match(text, /https:\/\/klinik\.example\/dashboard\/peti-masuk\.html#60123456789/);

  const urgent = staffEmail({ jenis: "baru", telefon: PHONE, sebab: null, kecemasan: true, masa: new Date() });
  assert.match(urgent.subject, /KECEMASAN/);
  const details = staffEmail({
    jenis: "butiran", telefon: PHONE, sebab: "aduan", kecemasan: false, susulan: { nama: "Siti Aminah", email: "siti@gmail.com" }, masa: new Date(),
  });
  assert.match(details.subject, /Butiran susulan: Siti Aminah/);
  assert.match(details.text, /Email: siti@gmail\.com/);
});

test("the staff action list shows the number and the details given later", () => {
  const base = {
    channel: "whatsapp", agentId: "en-ahmad", reply: "Okay.", kecemasan: false, maklumatTiada: false, refusal: false, fallbackUsed: false,
    latencyMs: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const now = new Date();
  const records: ChatRecord[] = [
    { ...base, ts: new Date(now.getTime() - 60_000).toISOString(), conversationId: "c1", question: "Aduan", perluStaf: true, sebabStaf: "aduan", telefon: PHONE },
    { ...base, ts: now.toISOString(), conversationId: "c1", question: "[emel]", perluStaf: false, telefon: PHONE, susulan: { nama: "Siti Aminah", email: "siti@gmail.com" } },
  ];
  const stats = computeStats(records, loadAgentTeam("agents").agents, "today", now);
  assert.equal(stats.flagged.length, 1);
  assert.equal(stats.flagged[0]!.telefon, PHONE);
  assert.equal(stats.flagged[0]!.sebabStaf, "aduan");
  assert.deepEqual(stats.flagged[0]!.susulan, { nama: "Siti Aminah", email: "siti@gmail.com" });
});
