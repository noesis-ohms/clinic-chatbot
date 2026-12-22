import assert from "node:assert/strict";
import { mkdtempSync, utimesSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadAgentTeam } from "../src/agents.ts";
import type { MessagesClient } from "../src/bot.ts";
import { createDashboardServer } from "../src/dashboard.ts";
import type { ChatRecord } from "../src/log.ts";
import {
  addSuggestions, buildOtakPrompt, loadOtak, newItem, otakReader, removeItem, saveOtak, suggestLessons, updateItem,
  type Otak, type OtakItem,
} from "../src/otak.ts";
import { buildSharedPrompt } from "../src/prompt.ts";

const tmpPath = () => join(mkdtempSync(join(tmpdir(), "otak-")), "otak.json");
const empty = (): Otak => ({ items: [], cadanganTerakhir: null });

test("staff lessons are live at once, AI lessons wait for approval", () => {
  const staf = newItem({ jenis: "jawapan", soalan: "Ada parkir?", jawapan: "Ada, depan klinik." }, "staf")!;
  assert.equal(staf.status, "lulus");
  const ai = newItem({ jenis: "jawapan", soalan: "Buka cuti umum?", jawapan: "" }, "ai")!;
  assert.equal(ai.status, "cadangan");
  assert.equal(newItem({ jenis: "jawapan", jawapan: "tiada soalan" }, "staf"), null);
  assert.equal(newItem({ jenis: "lain", jawapan: "x" }, "staf"), null);
  assert.equal(newItem({ jenis: "gaya", jawapan: "Sebut nama doktor." }, "ai")!.soalan, "");
});

test("a lesson can't be approved without an answer", () => {
  const otak = empty();
  const item = newItem({ jenis: "jawapan", soalan: "Buka cuti umum?", jawapan: "" }, "ai")!;
  otak.items.push(item);
  assert.match(updateItem(otak, item.id, { status: "lulus" })!, /jawapan/);
  assert.equal(updateItem(otak, item.id, { jawapan: "Tutup cuti umum.", status: "lulus" }), null);
  assert.equal(otak.items[0]!.status, "lulus");
  assert.equal(updateItem(otak, item.id, { status: "entah" }), "Status tidak sah.");
  assert.equal(updateItem(otak, "tiada", {}), "Tiada.");
  assert.equal(removeItem(otak, item.id), true);
  assert.equal(otak.items.length, 0);
});

test("suggestions skip repeats of questions already there", () => {
  const otak = empty();
  const a = newItem({ jenis: "jawapan", soalan: "Ada parkir?", jawapan: "" }, "ai")!;
  const b = newItem({ jenis: "jawapan", soalan: "  ada PARKIR? ", jawapan: "" }, "ai")!;
  assert.equal(addSuggestions(otak, [a]), 1);
  assert.equal(addSuggestions(otak, [b]), 0);
  assert.ok(otak.cadanganTerakhir);
});

test("only approved lessons reach the bot, and the shared prompt carries them", () => {
  const otak = empty();
  otak.items.push(
    newItem({ jenis: "jawapan", soalan: "Ada parkir?", jawapan: "Ada, depan klinik." }, "staf")!,
    newItem({ jenis: "gaya", jawapan: "Sebut nama doktor bertugas." }, "staf")!,
    newItem({ jenis: "jawapan", soalan: "Rahsia?", jawapan: "Tak lulus lagi." }, "ai")!,
  );
  const text = buildOtakPrompt(otak);
  assert.match(text, /<otak>/);
  assert.match(text, /Ada, depan klinik/);
  assert.match(text, /nama doktor bertugas/);
  assert.doesNotMatch(text, /Tak lulus lagi/);
  assert.equal(buildOtakPrompt(empty()), "");
  const shared = buildSharedPrompt("PERATURAN", "FAQ", text);
  assert.ok(shared.indexOf("</faq>") < shared.indexOf("<otak>"));
});

test("the bot picks up a saved lesson without a restart", () => {
  const path = tmpPath();
  const read = otakReader(path);
  assert.equal(read(), "");
  const otak = loadOtak(path);
  otak.items.push(newItem({ jenis: "jawapan", soalan: "Ada parkir?", jawapan: "Ada, depan klinik." }, "staf")!);
  saveOtak(path, otak);
  utimesSync(path, new Date(), new Date(Date.now() + 5000)); // make sure the file time moves
  assert.match(read(), /depan klinik/);
});

function record(question: string, ts: string): ChatRecord {
  return {
    ts, conversationId: "c1", channel: "whatsapp", agentId: "kak-liza", question, reply: "Maaf, tiada maklumat.",
    kecemasan: false, maklumatTiada: true, perluStaf: false, refusal: false, fallbackUsed: false, latencyMs: 1,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
  };
}

function fakeClient(body: unknown) {
  const requests: { messages: { content: string }[] }[] = [];
  const client = {
    beta: {
      messages: {
        create: async (params: { messages: { content: string }[] }) => {
          requests.push(params);
          return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body) }], usage: { input_tokens: 1, output_tokens: 1 } };
        },
      },
    },
  } as unknown as MessagesClient;
  return { client, requests };
}

test("suggestions come only from last week's chats and arrive as proposals", async () => {
  const now = new Date("2026-12-18T00:00:00Z");
  const { client, requests } = fakeClient({
    cadangan: [
      { jenis: "jawapan", soalan: "Ada parkir?", jawapan: "", sebab: "Ditanya 3 kali." },
      { jenis: "jawapan", soalan: "", jawapan: "tiada soalan", sebab: "rosak" },
    ],
  });
  const items = await suggestLessons({
    client, model: "m", faq: "FAQ", otak: empty(), now,
    records: [record("Ada parkir?", "2026-12-17T00:00:00Z"), record("Soalan lama", "2026-11-01T00:00:00Z")],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0]!.status, "cadangan");
  assert.equal(items[0]!.sumber, "ai");
  assert.match(requests[0]!.messages[0]!.content, /Ada parkir\?/);
  assert.doesNotMatch(requests[0]!.messages[0]!.content, /Soalan lama/);

  const none = await suggestLessons({ client, model: "m", faq: "", otak: empty(), now, records: [] });
  assert.equal(none.length, 0);
  assert.equal(requests.length, 1, "no chats, no call");
});

async function startDashboard(suggest?: () => Promise<OtakItem[]>) {
  const otakPath = tmpPath();
  const server = createDashboardServer({ logPath: join(tmpdir(), "tiada.jsonl"), team: loadAgentTeam("agents"), otakPath, suggest });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = { "Content-Type": "application/json", "X-Dashboard": "1" }) =>
    fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  return { base, post, otakPath, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test("dashboard: staff add, approve, edit and delete lessons", async () => {
  const suggestion = newItem({ jenis: "jawapan", soalan: "Buka cuti umum?", jawapan: "" }, "ai")!;
  const { base, post, otakPath, close } = await startDashboard(async () => [suggestion]);
  try {
    const added = await post("/api/otak", { jenis: "jawapan", soalan: "Ada parkir?", jawapan: "Ada, depan klinik." });
    assert.equal(added.status, 201);
    assert.equal((await post("/api/otak", { jenis: "jawapan", soalan: "Tiada jawapan" })).status, 400);

    const run = await (await post("/api/otak/cadang", {})).json();
    assert.equal(run.tambah, 1);

    let state = await (await fetch(`${base}/api/otak`)).json();
    assert.equal(state.bolehCadang, true);
    assert.equal(state.items[0].status, "cadangan", "proposals first");

    assert.equal((await post(`/api/otak/${suggestion.id}`, { status: "lulus" })).status, 400);
    assert.equal((await post(`/api/otak/${suggestion.id}`, { jawapan: "Tutup cuti umum.", status: "lulus" })).status, 200);
    assert.match(buildOtakPrompt(loadOtak(otakPath)), /Tutup cuti umum/);

    assert.equal((await post(`/api/otak/${suggestion.id}/padam`, {})).status, 200);
    state = await (await fetch(`${base}/api/otak`)).json();
    assert.equal(state.items.length, 1);
    assert.equal((await post("/api/otak/00000000-0000-0000-0000-000000000000", {})).status, 404);
  } finally {
    await close();
  }
});

test("dashboard: changes need the dashboard header and JSON, and suggestions need a key", async () => {
  const { post, close } = await startDashboard();
  try {
    assert.equal((await post("/api/otak", { jenis: "gaya", jawapan: "x" }, { "Content-Type": "text/plain" })).status, 403);
    assert.equal((await post("/api/otak", { jenis: "gaya", jawapan: "x" }, { "Content-Type": "application/json" })).status, 403);
    assert.equal((await post("/api/otak/cadang", {})).status, 503);
  } finally {
    await close();
  }
});
