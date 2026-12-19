import assert from "node:assert/strict";
import { test } from "node:test";
import { bulanAda, laporanBulan } from "../src/laporan.ts";
import type { ChatRecord } from "../src/log.ts";

const rec = (ts: string, conversationId: string, input: number): ChatRecord => ({
  ts, conversationId, channel: "whatsapp", agentId: "kak-liza", question: "q", reply: "r", kecemasan: false, maklumatTiada: false,
  perluStaf: false, refusal: false, fallbackUsed: false, latencyMs: 1, model: "claude-haiku-5-5",
  usage: { input, output: 0, cacheRead: 0, cacheWrite: 0 },
});

test("a month's report: Malaysia-time days, cost in RM, the service charge, and a total that adds up", () => {
  const records = [
    rec("2026-11-30T16:30:00Z", "a", 1_000_000), // 4.30pm on 30 Nov UTC = 12.30am on 1 Dec in Malaysia
    rec("2026-12-01T03:00:00Z", "a", 1_000_000),
    rec("2026-12-15T03:00:00Z", "b", 2_000_000),
    rec("2026-11-10T03:00:00Z", "c", 5_000_000),
  ];
  const l = laporanBulan(records, "2026-12", 4.25, 20);
  assert.equal(l.mesej, 3);
  assert.equal(l.perbualan, 2);
  assert.ok(Math.abs(l.kosUsd - 0.4) < 1e-9); // 4M input tokens at USD 0.10 per million
  assert.equal(l.kosRm, 1.7);
  assert.equal(l.cajRm, 0.34);
  assert.equal(l.jumlahRm, 2.04);
  assert.deepEqual(l.hari.map((h) => [h.tarikh, h.mesej]), [["2026-12-01", 2], ["2026-12-15", 1]]);
  assert.deepEqual(bulanAda(records), ["2026-12", "2026-11"]);
});

test("a month with no replies claims nothing", () => {
  const l = laporanBulan([], "2027-01", 4.25);
  assert.deepEqual([l.mesej, l.kosRm, l.cajRm, l.jumlahRm, l.cajPeratus], [0, 0, 0, 0, 20]);
});
