import assert from "node:assert/strict";
import { mkdtempSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Server } from "node:http";
import { loadAgentTeam } from "../src/agents.ts";
import { createDashboardServer } from "../src/dashboard.ts";
import { createInboxServer, Inbox, STAFF_HOLD_MS, STAFF_REPLY_HOLD_MS, WINDOW_MS } from "../src/inbox.ts";
import { parseStatuses, parseWebhook, WhatsAppBot } from "../src/whatsapp.ts";

const PHONE = "60123456789";
const T0 = Date.parse("2026-12-18T02:00:00Z");

function clock(start = T0) {
  let now = start;
  return { now: () => now, advance: (ms: number) => { now += ms; } };
}

async function listen(server: Server): Promise<{ base: string; close: () => Promise<void> }> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("the inbox keeps the whole chat, skips repeats and survives a restart", () => {
  const path = join(mkdtempSync(join(tmpdir(), "inbox-")), "inbox.json");
  const c = clock();
  const inbox = new Inbox(path, c.now);
  inbox.incoming({ id: "wamid.1", from: PHONE, type: "text", text: "Boleh walk-in?", name: "Aminah" });
  inbox.incoming({ id: "wamid.1", from: PHONE, type: "text", text: "Boleh walk-in?" });
  inbox.incoming({ id: "wamid.2", from: PHONE, type: "image" });
  inbox.outgoing(PHONE, "Boleh je.", "bot", "wamid.out1");

  const chat = inbox.get(PHONE)!;
  assert.equal(chat.nama, "Aminah");
  assert.deepEqual(chat.mesej.map((m) => [m.dari, m.teks]), [["pesakit", "Boleh walk-in?"], ["pesakit", "[Gambar]"], ["bot", "Boleh je."]]);
  assert.equal(chat.belumBaca, 2);
  inbox.flush();
  assert.equal(statSync(path).mode & 0o777, 0o600);

  const again = new Inbox(path, c.now);
  assert.equal(again.get(PHONE)!.mesej.length, 3);
  assert.equal(again.list()[0]!.akhir!.teks, "Boleh je.");
});

test("receipts move ticks forward only", () => {
  const inbox = new Inbox(null);
  inbox.incoming({ id: "in", from: PHONE, type: "text", text: "Hai" });
  inbox.outgoing(PHONE, "Hai!", "bot", "out");
  inbox.receipt("out", "read");
  inbox.receipt("out", "delivered");
  assert.equal(inbox.get(PHONE)!.mesej[1]!.tanda, "dibaca");
});

test("a staff reply pauses the bot for 15 minutes, then it answers by itself; WhatsApp's 24-hour window limits replies", () => {
  const c = clock();
  const inbox = new Inbox(null, c.now);
  inbox.incoming({ id: "in", from: PHONE, type: "text", text: "Nak cakap dengan staf" });
  assert.equal(inbox.staffActive(PHONE), false);
  inbox.outgoing(PHONE, "Saya staf, boleh bantu.", "staf");
  assert.equal(inbox.staffActive(PHONE), true);
  assert.equal(inbox.get(PHONE)!.belumBaca, 0);
  c.advance(STAFF_REPLY_HOLD_MS - 60_000);
  inbox.outgoing(PHONE, "Ada lagi?", "staf");
  c.advance(STAFF_REPLY_HOLD_MS - 1);
  assert.equal(inbox.staffActive(PHONE), true, "each staff reply starts the 15 minutes again");
  c.advance(2);
  assert.equal(inbox.staffActive(PHONE), false, "back to the bot by itself");

  assert.equal(inbox.canReply(PHONE), true);
  c.advance(WINDOW_MS);
  assert.equal(inbox.canReply(PHONE), false);

  // "Ambil alih" holds 12 hours, and a staff reply does not shorten it.
  inbox.setStaff(PHONE, true);
  inbox.outgoing(PHONE, "Saya uruskan.", "staf");
  c.advance(STAFF_REPLY_HOLD_MS + 1);
  assert.equal(inbox.staffActive(PHONE), true);
  c.advance(STAFF_HOLD_MS);
  assert.equal(inbox.staffActive(PHONE), false);
  inbox.setStaff(PHONE, true);
  inbox.setStaff(PHONE, false);
  assert.equal(inbox.staffActive(PHONE), false);
});

test("the webhook gives the patient's name and the receipts", () => {
  const payload = {
    entry: [{ changes: [{ value: {
      contacts: [{ wa_id: PHONE, profile: { name: "Aminah" } }],
      messages: [{ id: "m1", from: PHONE, type: "text", text: { body: "Hai" } }],
      statuses: [{ id: "out1", status: "delivered" }],
    } }] }],
  };
  assert.equal(parseWebhook(payload)[0]!.name, "Aminah");
  assert.deepEqual(parseStatuses(payload), [{ id: "out1", status: "delivered" }]);
});

test("while staff have the chat, the bot reads along but does not answer", async () => {
  let paused = true;
  const sent: string[] = [];
  const questions: { question: string; history: number }[] = [];
  const bot = new WhatsAppBot({
    getReply: async (question, history) => {
      questions.push({ question, history: history.length });
      return {
        agentId: "kak-liza", reply: "Okay.", kecemasan: false, maklumatTiada: false, perluStaf: false, refusal: false, fallbackUsed: false,
        model: "m", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      };
    },
    send: async (_to, text) => { sent.push(text); },
    log: () => {},
    pseudonym: () => "x",
    paused: () => paused,
  });
  await bot.handle({ id: "1", from: PHONE, type: "text", text: "Doktor ada?" });
  bot.noteStaffReply(PHONE, "Ada, Dr Farhan.");
  assert.deepEqual(sent, []);

  paused = false;
  await bot.handle({ id: "2", from: PHONE, type: "text", text: "Terima kasih" });
  assert.deepEqual(sent, ["Okay."]);
  assert.equal(questions[0]!.history, 2, "the bot sees the patient's question and the staff answer");
});

test("inbox API: token required, staff can send, and the 24-hour window is enforced", async () => {
  const c = clock();
  const inbox = new Inbox(null, c.now);
  inbox.incoming({ id: "in", from: PHONE, type: "text", text: "Hai" });
  const sent: string[] = [];
  const notes: string[] = [];
  const { base, close } = await listen(createInboxServer({
    inbox, token: "rahsia", send: async (_to, text) => { sent.push(text); return "wamid.staf"; },
    onStaffReply: (_phone, text) => notes.push(text),
  }));
  const auth = { Authorization: "Bearer rahsia", "Content-Type": "application/json" };
  try {
    assert.equal((await fetch(`${base}/chats`)).status, 401);
    assert.equal((await fetch(`${base}/chats`, { headers: { Authorization: "Bearer salah" } })).status, 401);
    const list = await (await fetch(`${base}/chats`, { headers: auth })).json();
    assert.equal(list.chats[0].phone, PHONE);

    const reply = await fetch(`${base}/chats/${PHONE}/hantar`, { method: "POST", headers: auth, body: JSON.stringify({ teks: "Saya staf." }) });
    assert.equal(reply.status, 200);
    assert.deepEqual(sent, ["Saya staf."]);
    assert.deepEqual(notes, ["Saya staf."]);
    assert.equal(inbox.get(PHONE)!.mesej.at(-1)!.waId, "wamid.staf");
    assert.equal(inbox.staffActive(PHONE), true);

    const back = await fetch(`${base}/chats/${PHONE}/ambil`, { method: "POST", headers: auth, body: JSON.stringify({ staf: false }) });
    assert.equal((await back.json()).stafAktif, false);

    c.advance(WINDOW_MS + 1);
    const late = await fetch(`${base}/chats/${PHONE}/hantar`, { method: "POST", headers: auth, body: JSON.stringify({ teks: "Lewat" }) });
    assert.equal(late.status, 409);
    assert.equal(sent.length, 1);
    assert.equal((await fetch(`${base}/chats/60999999999`, { headers: auth })).status, 404);
  } finally {
    await close();
  }
});

test("an empty inbox token refuses everything", async () => {
  const { base, close } = await listen(createInboxServer({ inbox: new Inbox(null), token: "", send: async () => undefined }));
  try {
    assert.equal((await fetch(`${base}/chats`, { headers: { Authorization: "Bearer " } })).status, 401);
  } finally {
    await close();
  }
});

test("dashboard passes inbox requests on, with the dashboard header for changes", async () => {
  const inbox = new Inbox(null);
  inbox.incoming({ id: "in", from: PHONE, type: "text", text: "Hai" });
  const backend = await listen(createInboxServer({ inbox, token: "rahsia", send: async () => "w" }));
  const team = loadAgentTeam("agents");
  const dash = await listen(createDashboardServer({ logPath: join(tmpdir(), "tiada.jsonl"), team, inbox: { url: backend.base, token: "rahsia" } }));
  const off = await listen(createDashboardServer({ logPath: join(tmpdir(), "tiada.jsonl"), team }));
  try {
    const list = await (await fetch(`${dash.base}/api/inbox`)).json();
    assert.equal(list.chats[0].phone, PHONE);
    assert.equal((await fetch(`${dash.base}/api/inbox/${PHONE}`)).status, 200);

    const body = JSON.stringify({ teks: "Saya staf." });
    assert.equal((await fetch(`${dash.base}/api/inbox/${PHONE}/hantar`, { method: "POST", headers: { "Content-Type": "application/json" }, body })).status, 403);
    const sent = await fetch(`${dash.base}/api/inbox/${PHONE}/hantar`, { method: "POST", headers: { "Content-Type": "application/json", "X-Dashboard": "1" }, body });
    assert.equal(sent.status, 200);
    assert.equal(inbox.get(PHONE)!.mesej.at(-1)!.dari, "staf");

    assert.equal((await fetch(`${dash.base}/peti-masuk.html`)).status, 200);
    assert.equal((await fetch(`${off.base}/api/inbox`)).status, 503);
  } finally {
    await Promise.all([backend.close(), dash.close(), off.close()]);
  }
});

test("a bot reply keeps how it was made; the bot's current step shows until it is done", () => {
  let now = Date.parse("2026-12-19T02:00:00Z");
  const inbox = new Inbox(null, () => now);
  inbox.incoming({ id: "w1", from: "60111", type: "text", text: "Hai" });
  inbox.langkah("60111", { tahap: "ejen", ejen: "kak-liza", nama: "Kak Liza" });
  assert.equal(inbox.get("60111")!.sedang?.nama, "Kak Liza");
  assert.equal(inbox.list()[0]!.sedang?.tahap, "ejen");
  now += 121_000; // a step that never finished stops showing
  assert.equal(inbox.get("60111")!.sedang, null);
  inbox.langkah("60111", null);
  const jejak = {
    penyambut: { ejen: "kak-liza", sebab: "salam", kecemasan: false, ms: 1 },
    ejen: { id: "kak-liza", nama: "Kak Liza", peranan: "x", bahan: ["FAQ"], ms: 2 },
    semakan: { perluStaf: false, sebabStaf: null, maklumatTiada: false, tempahan: null, susulan: false, ditolak: false },
    kosUsd: 0.001,
  };
  inbox.outgoing("60111", "Hai!", "bot", "wa1", false, undefined, jejak);
  inbox.outgoing("60111", "Saya staf", "staf", "wa2", false, "Ali", jejak);
  const [, bot, staf] = inbox.get("60111")!.mesej;
  assert.deepEqual(bot!.jejak, jejak);
  assert.equal(staf!.jejak, undefined);
});

test("staff pin chats to the top and label them; pinned chats are kept past 60 days", async () => {
  const c = clock();
  const inbox = new Inbox(null, c.now);
  inbox.incoming({ id: "a", from: "60111111111", type: "text", text: "Lama" });
  c.advance(60_000);
  inbox.incoming({ id: "b", from: "60122222222", type: "text", text: "Baru" });
  assert.deepEqual(inbox.list().map((x) => x.phone), ["60122222222", "60111111111"]);

  const { base, close } = await listen(createInboxServer({ inbox, token: "rahsia", send: async () => undefined }));
  const auth = { Authorization: "Bearer rahsia", "Content-Type": "application/json" };
  try {
    const res = await fetch(`${base}/chats/60111111111/tanda`, { method: "POST", headers: auth, body: JSON.stringify({ pin: true, label: ["Temujanji", "Bukan label", "Aduan"] }) });
    assert.deepEqual(await res.json(), { pin: true, label: ["Temujanji", "Aduan"] });
  } finally {
    await close();
  }
  const [first] = inbox.list();
  assert.equal(first!.phone, "60111111111");
  assert.deepEqual(first!.label, ["Temujanji", "Aduan"]);
  inbox.tanda("60111111111", { label: [] });
  assert.deepEqual(inbox.list()[0]!.label, []);

  c.advance(61 * 24 * 60 * 60 * 1000);
  assert.deepEqual(inbox.list().map((x) => x.phone), ["60111111111"]);
});
