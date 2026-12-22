import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { loadAgentTeam } from "../src/agents.ts";
import { createDashboardServer } from "../src/dashboard.ts";
import { createInboxServer, Inbox } from "../src/inbox.ts";
import { gambarUntukHantar, jadiPelekat, MAX_PELEKAT_BYTES, MediaStore, PelekatStore, SISI_PELEKAT } from "../src/media.ts";
import { graphMessenger, parseWebhook, WhatsAppBot } from "../src/whatsapp.ts";

const PHONE = "60123456789";
const png = (w = 900, h = 600) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 200, g: 40, b: 90, alpha: 1 } } }).png().toBuffer();

async function listen(server: Server): Promise<{ base: string; close: () => Promise<void> }> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((r) => server.close(() => r())) };
}

test("stickers and reactions from WhatsApp are read, and the bot does not answer them", async () => {
  const payload = { entry: [{ changes: [{ value: { messages: [
    { id: "w1", from: PHONE, type: "sticker", sticker: { id: "123", mime_type: "image/webp", animated: false } },
    { id: "w2", from: PHONE, type: "reaction", reaction: { message_id: "wamid.bot", emoji: "👍" } },
    { id: "w3", from: PHONE, type: "reaction", reaction: { emoji: "👍" } },
  ] } }] }] };
  const [sticker, reaction, ...rest] = parseWebhook(payload);
  assert.deepEqual([sticker!.type, sticker!.media], ["sticker", { id: "123", mime: "image/webp" }]);
  assert.deepEqual(reaction!.reaksi, { waId: "wamid.bot", emoji: "👍" });
  assert.equal(rest.length, 0, "a reaction without its message is dropped");

  const sent: string[] = [];
  const bot = new WhatsAppBot({ getReply: async () => { throw new Error("no"); }, send: async (_t, x) => { sent.push(x); }, log: () => {}, pseudonym: (f) => f });
  await bot.handle(sticker!);
  await bot.handle(reaction!);
  assert.deepEqual(sent, []);
});

test("the inbox keeps stickers, big emoji text and reactions from both sides", () => {
  const inbox = new Inbox(null);
  inbox.incoming({ id: "w1", from: PHONE, type: "sticker", gambar: { simpanId: "id-pelekat" } });
  inbox.incoming({ id: "w2", from: PHONE, type: "text", text: "👍" });
  const chat = inbox.get(PHONE)!;
  assert.deepEqual([chat.mesej[0]!.pelekat, chat.mesej[0]!.gambar, chat.mesej[0]!.teks], ["id-pelekat", undefined, "[Pelekat]"]);
  assert.equal(inbox.reaksi(PHONE, "w2", "❤️", "pesakit")!.reaksi!.pesakit, "❤️");
  assert.equal(inbox.reaksi(PHONE, chat.mesej[1]!.id, "🙏", "staf")!.reaksi!.staf, "🙏");
  assert.equal(inbox.reaksi(PHONE, "w2", "", "pesakit")!.reaksi!.pesakit, undefined);
  assert.equal(inbox.reaksi(PHONE, chat.mesej[1]!.id, "", "staf")!.reaksi, undefined);
  assert.equal(inbox.reaksi(PHONE, "tiada", "👍", "pesakit"), null);
});

test("pictures and stickers are made to WhatsApp's rules", async () => {
  const g = await gambarUntukHantar({ mime: "", data: await png(3000, 2000) });
  const meta = await sharp(g.data).metadata();
  assert.deepEqual([g.mime, meta.width, meta.height], ["image/jpeg", 1600, 1067]);
  const p = await jadiPelekat({ mime: "", data: await png() });
  const pm = await sharp(p.data).metadata();
  assert.deepEqual([p.mime, pm.format, pm.width, pm.height, pm.hasAlpha], ["image/webp", "webp", SISI_PELEKAT, SISI_PELEKAT, true]);
  assert.ok(p.data.length <= MAX_PELEKAT_BYTES);
  await assert.rejects(gambarUntukHantar({ mime: "", data: Buffer.from("bukan") }), /Bukan gambar/);

  const store = new PelekatStore(mkdtempSync(join(tmpdir(), "pelekat-")));
  const id = store.simpan(p);
  assert.deepEqual(store.senarai(), [id]);
  assert.equal(store.ambil(id)!.data.length, p.data.length);
  assert.equal(store.ambil("../x"), null);
  assert.equal(store.buang(id), true);
  assert.deepEqual(store.senarai(), []);
});

test("staff send pictures, stickers and reactions from the dashboard", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inbox-media-"));
  const inbox = new Inbox(null);
  const media = new MediaStore(join(dir, "media"));
  const pelekat = new PelekatStore(join(dir, "pelekat"));
  inbox.incoming({ id: "wamid.p", from: PHONE, type: "text", text: "Terima kasih" });
  const sent: string[] = [];
  const notes: string[] = [];
  const messenger = {
    gambar: async (_to: string, g: { mime: string }, kapsyen?: string) => { sent.push(`gambar ${g.mime} ${kapsyen ?? ""}`); return "wamid.g"; },
    pelekat: async (_to: string, g: { mime: string }) => { sent.push(`pelekat ${g.mime}`); return "wamid.s"; },
    reaksi: async (_to: string, waId: string, emoji: string) => { sent.push(`reaksi ${waId} ${emoji}`); return "wamid.r"; },
  };
  const backend = await listen(createInboxServer({ inbox, token: "t", send: async () => "w", media, messenger, pelekat, onStaffReply: (_p, t) => notes.push(t) }));
  const dash = createDashboardServer({ logPath: join(dir, "log.jsonl"), team: loadAgentTeam("agents"), dataDir: join(dir, "data"), inbox: { url: backend.base, token: "t" } });
  const front = await listen(dash);
  const headers = { "Content-Type": "application/json", "X-Dashboard": "1" };
  const post = (path: string, body: unknown) => fetch(`${front.base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  try {
    const data = (await png()).toString("base64");
    const r1 = await post(`/api/inbox/${PHONE}/gambar`, { data, kapsyen: "Peta klinik" });
    assert.equal(r1.status, 200);
    const m1 = await r1.json();
    assert.deepEqual([m1.teks, m1.waId, typeof m1.gambar], ["[Gambar] Peta klinik", "wamid.g", "string"]);
    assert.equal((await fetch(`${front.base}/api/inbox/media/${m1.gambar}`)).headers.get("content-type"), "image/jpeg");
    assert.equal((await post(`/api/inbox/${PHONE}/gambar`, { data: Buffer.from("x").toString("base64") })).status, 400);

    const tambah = await (await post("/api/inbox/pelekat", { data })).json();
    assert.deepEqual((await (await fetch(`${front.base}/api/inbox/pelekat`)).json()).pelekat, [tambah.id]);
    assert.equal((await fetch(`${front.base}/api/inbox/pelekat/${tambah.id}`)).headers.get("content-type"), "image/webp");
    const m2 = await (await post(`/api/inbox/${PHONE}/pelekat`, { id: tambah.id })).json();
    assert.deepEqual([m2.teks, typeof m2.pelekat], ["[Pelekat]", "string"]);
    // A sticker already sent can be kept as one of the clinic's own.
    assert.equal((await post("/api/inbox/pelekat", { media: m2.pelekat })).status, 200);
    assert.equal((await post(`/api/inbox/pelekat/${tambah.id}/buang`, {})).status, 200);

    const patient = inbox.get(PHONE)!.mesej[0]!;
    assert.equal((await post(`/api/inbox/${PHONE}/reaksi`, { mesej: patient.id, emoji: "👍🏽" })).status, 200);
    assert.equal((await post(`/api/inbox/${PHONE}/reaksi`, { mesej: patient.id, emoji: "hai" })).status, 400);
    assert.equal(inbox.get(PHONE)!.mesej[0]!.reaksi!.staf, "👍🏽");
    assert.deepEqual(sent, ["gambar image/jpeg Peta klinik", "pelekat image/webp", "reaksi wamid.p 👍🏽"]);
    assert.deepEqual(notes, ["[Gambar] Peta klinik", "[Pelekat]"]);
    assert.equal((await fetch(`${front.base}/api/inbox/${PHONE}/gambar`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 403);
  } finally {
    await front.close();
    await backend.close();
  }
});

test("Meta gets the file first, then a message naming it", async () => {
  const calls: { url: string; body: unknown }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: init.body instanceof FormData ? Object.fromEntries([...init.body.keys()].map((k) => [k, true])) : JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(url.endsWith("/media") ? { id: "m1" } : { messages: [{ id: "wamid.x" }] }), { status: 200 });
  }) as typeof fetch;
  const m = graphMessenger("tok", "999", "v23.0", fakeFetch);
  assert.equal(await m.pelekat("MY.abc", { mime: "image/webp", data: Buffer.from("x") }), "wamid.x");
  assert.equal(await m.reaksi(PHONE, "wamid.p", "👍"), "wamid.x");
  assert.deepEqual(calls.map((c) => c.url), ["https://graph.facebook.com/v23.0/999/media", "https://graph.facebook.com/v23.0/999/messages", "https://graph.facebook.com/v23.0/999/messages"]);
  assert.deepEqual(calls[0]!.body, { messaging_product: true, type: true, file: true });
  assert.deepEqual(calls[1]!.body, { messaging_product: "whatsapp", recipient: "MY.abc", type: "sticker", sticker: { id: "m1" } });
  assert.deepEqual(calls[2]!.body, { messaging_product: "whatsapp", to: PHONE, type: "reaction", reaction: { message_id: "wamid.p", emoji: "👍" } });
});
