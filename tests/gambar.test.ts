import assert from "node:assert/strict";
import { mkdtempSync, utimesSync, readdirSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadAgentTeam } from "../src/agents.ts";
import { answer, type BotReply, type GambarInput, type MessagesClient } from "../src/bot.ts";
import { createDashboardServer } from "../src/dashboard.ts";
import { createInboxServer, Inbox } from "../src/inbox.ts";
import type { ChatRecord } from "../src/log.ts";
import sharp from "sharp";
import { graphMediaFetcher, jenisSebenar, kecilkan, MAX_MEDIA_BYTES, MediaStore, SIMPAN_MEDIA_MS, SISI_MAKS } from "../src/media.ts";
import { parseWebhook, WhatsAppBot, type IncomingWhatsApp } from "../src/whatsapp.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const PHONE = "60123456789";

async function listen(server: Server): Promise<{ base: string; close: () => Promise<void> }> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const reply = (text: string): BotReply => ({
  reply: text, agentId: "en-ahmad", kecemasan: false, maklumatTiada: false, perluStaf: false, refusal: false,
  fallbackUsed: false, model: "m", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
});

test("parseWebhook reads a picture's media id, type and caption", () => {
  const payload = { entry: [{ changes: [{ value: { messages: [
    { id: "m1", from: PHONE, type: "image", image: { id: "123456", mime_type: "image/jpeg", caption: "Ruam ni apa?" } },
  ] } }] }] };
  assert.deepEqual(parseWebhook(payload), [{ id: "m1", from: PHONE, type: "image", text: "Ruam ni apa?", media: { id: "123456", mime: "image/jpeg" } }]);
});

test("the bot answers a picture with Claude seeing it; the history and log keep only [Gambar] and the caption", async () => {
  const sent: string[] = [];
  const logged: ChatRecord[] = [];
  const got: (GambarInput | undefined)[] = [];
  let history: string[] = [];
  const bot = new WhatsAppBot({
    getReply: async (q, h, _l, gambar) => { got.push(gambar); history = h.map((t) => t.text); return reply(`jawapan: ${q}`); },
    send: async (_to, text) => { sent.push(text); },
    log: (r) => logged.push(r),
    pseudonym: () => "p",
  });
  const gambar = { mime: "image/png", data: PNG.toString("base64"), simpanId: "x" };
  await bot.handle({ id: "a", from: PHONE, type: "image", text: "Ruam ni apa?", media: { id: "1", mime: "image/png" }, gambar });
  assert.deepEqual(got[0], { mime: "image/png", data: gambar.data });
  assert.equal(logged[0]!.question, "[Gambar] Ruam ni apa?");
  await bot.handle({ id: "b", from: PHONE, type: "text", text: "Ok" });
  assert.deepEqual(history, ["[Gambar] Ruam ni apa?", "jawapan: Ruam ni apa?"]);
  assert.equal(got[1], undefined);

  // A picture that could not be fetched, and a voice message, get a short note instead.
  await bot.handle({ id: "c", from: PHONE, type: "image", media: { id: "2", mime: "image/png" } });
  await bot.handle({ id: "d", from: PHONE, type: "audio" });
  assert.match(sent.at(-2)!, /gambar tu tak dapat dibuka/);
  assert.match(sent.at(-1)!, /mesej bertulis dan gambar/);
});

test("the router and the agent both get the picture", async () => {
  const requests: { messages: { content: unknown }[] }[] = [];
  const responses = [
    { ejen: "en-ahmad", kecemasan: false, sebab: "gambar ruam", bahasa: "Malay" },
    { balasan: "Doktor perlu periksa ya.", maklumat_tiada: false, perlu_staf: false, tempahan: null, sebab_staf: null, susulan: null },
  ];
  const client = { beta: { messages: { create: async (p: { messages: { content: unknown }[] }) => {
    requests.push(p);
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(responses.shift()) }], usage: { input_tokens: 1, output_tokens: 1 } };
  } } } } as unknown as MessagesClient;
  const result = await answer({ client, team: loadAgentTeam("agents"), faq: "FAQ", question: "", gambar: { mime: "image/png", data: "QUJD" } });
  for (const r of requests) {
    const last = r.messages.at(-1)!.content as { type: string; source?: { data: string } }[];
    assert.equal(last[0]!.type, "image");
    assert.equal(last[0]!.source!.data, "QUJD");
  }
  assert.match(JSON.stringify(requests[1]!.messages.at(-1)), /hantar gambar di atas\] tanpa teks/);
  assert.equal(result.jejak?.ejen.bahan.includes("Gambar pesakit"), true);
});

test("pictures are kept 7 days, only under ids the store made", () => {
  let now = Date.now();
  const dir = join(mkdtempSync(join(tmpdir(), "media-")), "media");
  const store = new MediaStore(dir, () => now);
  const id = store.simpan({ mime: "image/png", data: PNG });
  assert.deepEqual(store.ambil(id), { mime: "image/png", data: PNG });
  assert.equal(store.ambil("../../etc/passwd"), null);
  assert.throws(() => store.simpan({ mime: "image/svg+xml", data: PNG }));
  now += SIMPAN_MEDIA_MS + 60_000;
  assert.equal(store.ambil(id), null);
  assert.equal(store.buangLama(), 1);
  assert.deepEqual(readdirSync(dir), []);
  // A file's age is its write time.
  const baru = store.simpan({ mime: "image/png", data: PNG });
  utimesSync(join(dir, `${baru}.png`), new Date(now), new Date(now));
  assert.equal(store.buangLama(), 0);
});

test("a picture is fetched from Meta with the token; big or odd files are refused", async () => {
  const calls: string[] = [];
  const fake = (meta: Record<string, unknown>, body = PNG) => (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push(`${String(url)} ${(init?.headers as Record<string, string>).Authorization}`);
    return String(url).startsWith("https://graph.facebook.com/")
      ? new Response(JSON.stringify(meta))
      : new Response(body);
  }) as typeof fetch;
  const ok = await graphMediaFetcher("tok", "v23.0", fake({ url: "https://lookaside.fbsbx.com/x", mime_type: "image/jpeg", file_size: 70 }))("999");
  assert.equal(ok.mime, "image/jpeg");
  assert.deepEqual(calls, ["https://graph.facebook.com/v23.0/999 Bearer tok", "https://lookaside.fbsbx.com/x Bearer tok"]);
  await assert.rejects(graphMediaFetcher("tok", "v23.0", fake({ url: "https://x", mime_type: "image/jpeg", file_size: MAX_MEDIA_BYTES + 1 }))("999"));
  await assert.rejects(graphMediaFetcher("tok", "v23.0", fake({ url: "https://x", mime_type: "application/pdf" }))("999"));
  await assert.rejects(graphMediaFetcher("tok", "v23.0", fake({ url: "https://x", mime_type: "image/png" }))("../me"));
});

test("staff see the picture in Peti masuk, through the dashboard", async () => {
  const store = new MediaStore(join(mkdtempSync(join(tmpdir(), "media-")), "media"));
  const simpanId = store.simpan({ mime: "image/png", data: PNG });
  const inbox = new Inbox(null);
  inbox.incoming({ id: "in", from: PHONE, type: "image", text: "Resit", gambar: { simpanId } } as IncomingWhatsApp & { gambar: { simpanId: string } });
  const mesej = inbox.get(PHONE)!.mesej[0]!;
  assert.equal(mesej.teks, "[Gambar] Resit");
  assert.equal(mesej.gambar, simpanId);

  const backend = await listen(createInboxServer({ inbox, media: store, token: "rahsia", send: async () => "w" }));
  const dash = await listen(createDashboardServer({ logPath: join(tmpdir(), "tiada.jsonl"), team: loadAgentTeam("agents"), inbox: { url: backend.base, token: "rahsia" } }));
  try {
    assert.equal((await fetch(`${backend.base}/media/${simpanId}`)).status, 401);
    const res = await fetch(`${dash.base}/api/inbox/media/${simpanId}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
    assert.equal((await fetch(`${dash.base}/api/inbox/media/00000000-0000-4000-8000-000000000000`)).status, 404);
  } finally {
    await Promise.all([backend.close(), dash.close()]);
  }
});

test("a big picture is made small as a JPEG; its real type wins over the label; non-pictures are refused", async () => {
  const besar = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: "#c33" } }).png().toBuffer();
  const kecil = await kecilkan({ mime: "image/jpeg", data: besar });
  assert.equal(kecil.mime, "image/jpeg");
  assert.equal(jenisSebenar(kecil.data), "image/jpeg");
  const { width, height } = await sharp(kecil.data).metadata();
  assert.equal(width, SISI_MAKS);
  assert.equal(height, 960);
  assert.ok(kecil.data.length < besar.length);
  assert.equal(jenisSebenar(PNG), "image/png");
  await assert.rejects(kecilkan({ mime: "image/jpeg", data: Buffer.from("%PDF-1.4 bukan gambar") }));
});
