import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadAgentTeam } from "../src/agents.ts";
import { buangKosJejak, createDashboardServer } from "../src/dashboard.ts";
import { appendRecord } from "../src/log.ts";

const team = loadAgentTeam("agents");

async function start(password?: string) {
  const logPath = join(mkdtempSync(join(tmpdir(), "dash-")), "log.jsonl");
  appendRecord(logPath, {
    ts: new Date().toISOString(), conversationId: "c1", channel: "terminal", agentId: "en-razak", question: "Boleh walk-in?", reply: "Boleh.",
    kecemasan: false, maklumatTiada: false, perluStaf: false, refusal: false, fallbackUsed: false, latencyMs: 900,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
  });
  const server = createDashboardServer({ logPath, team, password });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test("the dashboard serves its page and the stats from the log", async () => {
  const { base, close } = await start();
  try {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'self'/);
    assert.match(await page.text(), /Dashboard chatbot klinik/);

    const stats = await (await fetch(`${base}/api/stats?range=today`)).json();
    assert.equal(stats.totals.messages, 1);
    assert.equal(stats.recent[0].question, "Boleh walk-in?");
    assert.deepEqual(stats.agents.map((a: { nama: string }) => a.nama), ["Kak Liza", "En Razak", "Kak Nina", "En Ahmad"]);

    assert.equal((await fetch(`${base}/dashboard.js`)).status, 200);
    assert.equal((await fetch(`${base}/../package.json`)).status, 404);
    assert.equal((await fetch(`${base}/api/stats`, { method: "POST" })).status, 405);
  } finally {
    await close();
  }
});

test("buangKosJejak takes the reply cost out of the chat list, a chat and a reply's answer", () => {
  const senarai = [{ phone: "60123", akhir: { teks: "Hai", jejak: { langkah: [], kosUsd: 0.01 } } }];
  const chat = { phone: "60123", mesej: [{ teks: "Hai", jejak: { kosUsd: 0.02, langkah: [{ kosUsd: 0.001 }] } }] };
  const jawapan = { ok: true, mesej: { teks: "Hai", jejak: { kosUsd: 0.03 } } };
  for (const data of [senarai, chat, jawapan]) assert.ok(!JSON.stringify(buangKosJejak(data)).includes("kosUsd"));
  assert.deepEqual(buangKosJejak(chat), { phone: "60123", mesej: [{ teks: "Hai", jejak: { langkah: [{}] } }] });
});
