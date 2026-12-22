import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { BotReply, ChatTurn } from "../src/bot.ts";
import type { ChatRecord } from "../src/log.ts";
import type { AppointmentUpdate } from "../src/fatih.ts";
import { createWebhookServer, graphSender, parseWebhook, tellPatient, validSignature, WhatsAppBot, type IncomingWhatsApp } from "../src/whatsapp.ts";

const reply = (text: string): BotReply => ({
  reply: text, agentId: "kak-liza", kecemasan: false, maklumatTiada: false, perluStaf: false, refusal: false,
  fallbackUsed: false, model: "claude-haiku-5-5", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
});

function setup(getReply?: (q: string, h: ChatTurn[]) => Promise<BotReply>) {
  const sent: [string, string][] = [];
  const logged: ChatRecord[] = [];
  const histories: number[] = [];
  let now = 1_000_000;
  const bot = new WhatsAppBot({
    getReply: getReply ?? (async (q, h) => { histories.push(h.length); return reply(`jawapan: ${q}`); }),
    send: async (to, text) => { sent.push([to, text]); },
    log: (record) => logged.push(record),
    pseudonym: (from) => `p(${from})`,
    now: () => now,
  });
  return { bot, sent, logged, histories, advance: (ms: number) => { now += ms; } };
}
const text = (id: string, body: string, from = "60123456789"): IncomingWhatsApp => ({ id, from, type: "text", text: body });

test("parseWebhook reads text and other messages, ignoring status updates", () => {
  const payload = { entry: [{ changes: [
    { value: { messages: [{ id: "m1", from: "601", type: "text", text: { body: "Hai" } }, { id: "m2", from: "601", type: "image" }] } },
    { value: { statuses: [{ id: "s1" }] } },
  ] }] };
  assert.deepEqual(parseWebhook(payload), [
    { id: "m1", from: "601", type: "text", text: "Hai" },
    { id: "m2", from: "601", type: "image", text: undefined },
  ]);
  assert.deepEqual(parseWebhook({}), []);
  assert.deepEqual(parseWebhook(null), []);
});

test("validSignature accepts only the app secret's HMAC", () => {
  const body = Buffer.from('{"a":1}');
  const good = "sha256=" + createHmac("sha256", "secret").update(body).digest("hex");
  assert.equal(validSignature(body, good, "secret"), true);
  assert.equal(validSignature(body, good, "other"), false);
  assert.equal(validSignature(body, undefined, "secret"), false);
  assert.equal(validSignature(body, "sha256=abc", "secret"), false);
});

test("the bot replies, logs with a pseudonym, keeps history and skips repeats", async () => {
  const { bot, sent, logged, histories } = setup();
  await bot.handle(text("m1", "Pukul berapa buka?"));
  await bot.handle(text("m1", "Pukul berapa buka?"));
  await bot.handle(text("m2", "Sabtu?"));
  assert.deepEqual(sent.map(([, t]) => t), ["jawapan: Pukul berapa buka?", "jawapan: Sabtu?"]);
  assert.deepEqual(histories, [0, 2]);
  assert.equal(logged.length, 2);
  assert.equal(logged[0]!.channel, "whatsapp");
  assert.equal(logged[0]!.conversationId, logged[1]!.conversationId);
  assert.match(logged[0]!.conversationId, /^wa-p\(/);
});

test("a chat quiet for over 30 minutes starts a new conversation", async () => {
  const { bot, logged, histories, advance } = setup();
  await bot.handle(text("m1", "Hai"));
  advance(31 * 60 * 1000);
  await bot.handle(text("m2", "Hai lagi"));
  assert.notEqual(logged[0]!.conversationId, logged[1]!.conversationId);
  assert.deepEqual(histories, [0, 0]);
});

test("non-text messages get a text-only note and are not sent to Claude", async () => {
  const { bot, sent, logged } = setup();
  await bot.handle({ id: "m1", from: "601", type: "audio" });
  assert.equal(sent.length, 1);
  assert.match(sent[0]![1], /mesej bertulis/);
  assert.equal(logged.length, 0);
});

test("one number is limited to 20 messages an hour, with one notice", async () => {
  const { bot, sent, histories } = setup();
  for (let i = 0; i < 23; i++) await bot.handle(text(`m${i}`, `soalan ${i}`));
  assert.equal(histories.length, 20);
  assert.equal(sent.length, 21);
  assert.match(sent[20]![1], /terlalu banyak/);
});

test("an API failure sends the fallback reply and logs the error", async () => {
  const { bot, sent, logged } = setup(async () => { throw new Error("boom"); });
  await bot.handle(text("m1", "Hai"));
  assert.match(sent[0]![1], /hubungi klinik/);
  assert.equal(logged[0]!.error, "boom");
});

test("the webhook verifies its URL and only accepts signed posts", async () => {
  const received: IncomingWhatsApp[] = [];
  const server = createWebhookServer({ verifyToken: "vt", appSecret: "secret", onMessage: (m) => received.push(m) });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const ok = await fetch(`${base}/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=123`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), "123");
    assert.equal((await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=no&hub.challenge=1`)).status, 403);

    const body = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id: "m1", from: "601", type: "text", text: { body: "Hai" } }] } }] }] });
    const sign = (secret: string) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
    assert.equal((await fetch(`${base}/webhook`, { method: "POST", body, headers: { "x-hub-signature-256": sign("wrong") } })).status, 401);
    assert.equal(received.length, 0);
    assert.equal((await fetch(`${base}/webhook`, { method: "POST", body, headers: { "x-hub-signature-256": sign("secret") } })).status, 200);
    assert.deepEqual(received, [{ id: "m1", from: "601", type: "text", text: "Hai" }]);
  } finally {
    server.close();
  }
});

test("a confirmed booking goes to Fatih and the patient gets the clinic's answer", async () => {
  const booked: [string, string, string][] = [];
  const tempahan = { tarikh: "2099-01-05", masa: "pagi" as const, nama: "Ali", sebab: "Demam", doktor: null };
  const sent: [string, string][] = [];
  const logged: ChatRecord[] = [];
  let next: BotReply["tempahan"] = tempahan;
  const bot = new WhatsAppBot({
    getReply: async () => ({ ...reply("Baik."), agentId: "en-razak", tempahan: next }),
    send: async (to, body) => { sent.push([to, body]); },
    log: (record) => logged.push(record),
    pseudonym: (from) => `p(${from})`,
    book: async (from, id, t) => { booked.push([from, id, t.tarikh]); return "requested"; },
    now: () => Date.parse("2098-12-30T02:00:00Z"),
  });

  await bot.handle(text("m1", "ya"));
  assert.deepEqual(booked, [["60123456789", "m1", "2099-01-05"]]);
  assert.match(sent[0]![1], /dah dihantar.*Staf akan sahkan/);
  assert.equal(logged[0]!.tempahan, "requested");
  assert.equal(JSON.stringify(logged[0]).includes("Demam"), false); // the request's details are not logged

  next = { ...tempahan, tarikh: "2098-12-30" }; // today: not sent
  await bot.handle(text("m2", "ya"));
  assert.equal(booked.length, 1);
  assert.match(sent[1]![1], /dari esok/);
  assert.equal(logged[1]!.tempahan, "invalid");
});

test("Fatih's signed appointment update is accepted; anything else is refused", async () => {
  const updates: AppointmentUpdate[] = [];
  const server = createWebhookServer({ verifyToken: "vt", appSecret: "secret", onMessage: () => {}, fatihToken: "ftok", onAppointment: (u) => updates.push(u) });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/whatsapp/fatih/appointment`;
  const body = JSON.stringify({ appointment_id: 7, status: "booked", phone: "60123456789", date: "2026-12-21", time: "10:30", branch: "Klinik Teratai", branch_phone: "012-600 9784" });
  const sign = (key: string, b = body) => "sha256=" + createHmac("sha256", key).update(b).digest("hex");
  try {
    assert.equal((await fetch(url, { method: "POST", body, headers: { "x-fatih-signature": sign("wrong") } })).status, 401);
    assert.equal((await fetch(url, { method: "POST", body })).status, 401);
    const bad = JSON.stringify({ status: "maybe" });
    assert.equal((await fetch(url, { method: "POST", body: bad, headers: { "x-fatih-signature": sign("ftok", bad) } })).status, 422);
    assert.equal(updates.length, 0);
    assert.equal((await fetch(url, { method: "POST", body, headers: { "x-fatih-signature": sign("ftok") } })).status, 200);
    assert.deepEqual(updates, [{ appointmentId: 7, status: "booked", phone: "60123456789", date: "2026-12-21", time: "10:30", branch: "Klinik Teratai", branchPhone: "012-600 9784" }]);
  } finally {
    server.close();
  }
});

test("the patient is told by text, or by the approved template when text is refused", async () => {
  const update: AppointmentUpdate = { appointmentId: 7, status: "booked", phone: "60123456789", date: "2026-12-21", time: "10:30", branch: "Klinik Teratai", branchPhone: "012-600 9784" };
  const texts: string[] = [];
  await tellPatient(update, async (_to, t) => { texts.push(t); });
  assert.match(texts[0]!, /Klinik Teratai disahkan: Isnin.*jam 10:30.*012-600 9784/);

  const templates: string[][] = [];
  await tellPatient({ ...update, status: "declined" }, async () => { throw new Error("outside 24h"); }, async (_to, params) => { templates.push(params); });
  assert.equal(templates[0]![0], "Klinik Teratai");
  assert.match(templates[0]![1]!, /tidak dapat dipenuhi/);

  await assert.rejects(tellPatient(update, async () => { throw new Error("outside 24h"); }));
});

test("messages sent while the bot is still answering get one reply together", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const questions: string[] = [];
  const { bot, sent } = setup(async (q) => {
    questions.push(q);
    if (questions.length === 1) await gate;
    return reply(`jawapan: ${q}`);
  });
  const first = bot.handle(text("m1", "Hai"));
  await new Promise((r) => setImmediate(r));
  const rest = [bot.handle(text("m2", "Nak tanya")), bot.handle(text("m3", "Harga scaling gigi?")), bot.handle(text("m2", "Nak tanya"))];
  release();
  await Promise.all([first, ...rest]);
  assert.deepEqual(questions, ["Hai", "Nak tanya\nHarga scaling gigi?"]);
  assert.equal(sent.length, 2);
});

test("the reply goes out with how it was made; the live step is cleared; the trace stays out of the log", async () => {
  const steps: unknown[] = [];
  const sentJejak: unknown[] = [];
  const logged: ChatRecord[] = [];
  const jejak = {
    penyambut: { ejen: "kak-liza", sebab: "salam", kecemasan: false, ms: 1 },
    ejen: { id: "kak-liza", nama: "Kak Liza", peranan: "x", bahan: ["FAQ"], ms: 2 },
    semakan: { perluStaf: false, sebabStaf: null, maklumatTiada: false, tempahan: null, susulan: false, ditolak: false },
    kosUsd: 0.001,
  };
  const bot = new WhatsAppBot({
    getReply: async (_q, _h, onLangkah) => {
      onLangkah?.({ tahap: "penyambut" });
      return { ...reply("Hai!"), jejak };
    },
    send: async (_to, _text, j) => { sentJejak.push(j); },
    langkah: (from, l) => steps.push([from, l]),
    log: (record) => logged.push(record),
    pseudonym: (from) => from,
  });
  await bot.handle(text("m1", "Hai"));
  assert.deepEqual(steps, [["60123456789", { tahap: "penyambut" }], ["60123456789", null]]);
  assert.deepEqual(sentJejak, [jejak]);
  assert.equal("jejak" in logged[0]!, false);
});

test("someone on a WhatsApp username: their message comes in under Meta's user id, and the reply goes to 'recipient'", async () => {
  const payload = { entry: [{ changes: [{ value: {
    metadata: { phone_number_id: "111" },
    contacts: [{ user_id: "MY.Ab12cd", profile: { name: "Ani" } }],
    messages: [{ id: "u1", from_user_id: "MY.Ab12cd", type: "text", text: { body: "Salam" } }],
  } }] }] };
  assert.deepEqual(parseWebhook(payload), [{ id: "u1", from: "MY.Ab12cd", type: "text", text: "Salam", name: "Ani", keNombor: "111" }]);
  // The phone number wins when Meta gives both, so the chat the clinic already has goes on.
  const both = { entry: [{ changes: [{ value: { messages: [{ id: "u2", from: "60123456789", from_user_id: "MY.Ab12cd", type: "text", text: { body: "Hi" } }] } }] }] };
  assert.equal(parseWebhook(both)[0]!.from, "60123456789");
  // Anything else in "from" is not a patient.
  assert.deepEqual(parseWebhook({ entry: [{ changes: [{ value: { messages: [{ id: "u3", from: "../x", type: "text" }] } }] }] }), []);

  const bodies: Record<string, unknown>[] = [];
  const fetchFn = async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ messages: [{ id: "w" }] }));
  };
  const real = globalThis.fetch;
  globalThis.fetch = fetchFn as typeof fetch;
  try {
    await graphSender("tok", "111", "v23.0")("MY.Ab12cd", "Waalaikumussalam");
    await graphSender("tok", "111", "v23.0")("60123456789", "Hai");
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(bodies[0]!.recipient, "MY.Ab12cd");
  assert.equal("to" in bodies[0]!, false);
  assert.equal(bodies[1]!.to, "60123456789");
});

test("after each reply the lead list is told; a follow-up joins the same conversation", async () => {
  const jawab: { from: string; conversationId: string; perkhidmatan: unknown; status?: string }[] = [];
  const sent: string[] = [];
  const bot = new WhatsAppBot({
    getReply: async () => ({ ...reply("RM80."), perkhidmatan: "vaksin" }),
    send: async (_to, t) => { sent.push(t); },
    log: () => undefined,
    pseudonym: (from) => `p(${from})`,
    onJawab: (from, info) => jawab.push({ from, conversationId: info.conversationId, perkhidmatan: info.reply.perkhidmatan, ...(info.status ? { status: info.status } : {}) }),
  });
  await bot.handle(text("w1", "Harga vaksin flu?"));
  assert.deepEqual(jawab, [{ from: "60123456789", conversationId: jawab[0]!.conversationId, perkhidmatan: "vaksin" }]);
  bot.noteSusulan("60123456789", "wa-lama", "Nak saya buatkan temujanji?");
  await bot.handle(text("w2", "Ya"));
  assert.equal(jawab[1]!.conversationId, "wa-lama");
});
