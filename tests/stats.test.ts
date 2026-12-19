import assert from "node:assert/strict";
import { test } from "node:test";
import { loadAgentTeam } from "../src/agents.ts";
import type { ChatRecord } from "../src/log.ts";
import { computeStats, costUsd, malaysiaDate } from "../src/stats.ts";

const agents = loadAgentTeam("agents").agents;
const NOW = new Date("2026-12-11T04:00:00Z"); // 12:00 in Malaysia

function rec(ts: string, overrides: Partial<ChatRecord> = {}): ChatRecord {
  return {
    ts, conversationId: "c1", channel: "terminal", agentId: "kak-liza", question: "q", reply: "r",
    kecemasan: false, maklumatTiada: false, perluStaf: false, refusal: false, fallbackUsed: false,
    latencyMs: 1000, usage: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }, ...overrides,
  };
}

test("days are counted in Malaysia time", () => {
  assert.equal(malaysiaDate("2026-12-10T16:30:00Z"), "2026-12-11");
  assert.equal(malaysiaDate("2026-12-10T15:59:00Z"), "2026-12-10");
});

test("cost uses each model's list prices, and Opus 5.5's for records without a model", () => {
  const million = { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 };
  assert.equal(costUsd(million), 4 + 20 + 0.2 + 5);
  assert.equal(costUsd(million, "claude-haiku-5-5"), 0.1 + 0.5 + 0.01 + 0.125);
  assert.equal(costUsd(million, "claude-sonnet-5-5"), 2 + 10 + 0.1 + 2.5);
});

test("totals, per-day rows and lists follow the chosen range", () => {
  const records = [
    rec("2026-11-01T02:00:00Z", { conversationId: "old" }),
    rec("2026-12-10T02:00:00Z", { conversationId: "a", agentId: "kak-nina", maklumatTiada: true, question: "Ada panel X?" }),
    rec("2026-12-11T01:00:00Z", { conversationId: "b", agentId: "en-ahmad", kecemasan: true, perluStaf: true, latencyMs: 3000 }),
    rec("2026-12-11T01:05:00Z", { conversationId: "b", agentId: "", error: "API down", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }),
  ];

  const week = computeStats(records, agents, "7d", NOW);
  assert.equal(week.perDay.length, 7);
  assert.equal(week.perDay.at(-1)!.date, "2026-12-11");
  assert.equal(week.perDay.at(-1)!.byAgent["en-ahmad"], 1);
  assert.equal(week.perDay.at(-2)!.byAgent["kak-nina"], 1);
  assert.deepEqual(
    { ...week.totals, costUsd: undefined },
    { conversations: 2, messages: 3, kecemasan: 1, maklumatTiada: 1, perluStaf: 1, refusals: 0, errors: 1, errorsSelesai: 0, fallbacks: 0, avgLatencyMs: 2000, costUsd: undefined },
  );
  assert.equal(week.totals.costUsd, 8);
  assert.deepEqual(week.gaps.map((g) => g.question), ["Ada panel X?"]);
  assert.equal(week.flagged.length, 1);
  assert.equal(week.recent[0]!.error, "API down");
  assert.deepEqual(week.perAgent.map((row) => row.messages), [0, 0, 1, 1]);

  assert.equal(computeStats(records, agents, "today", NOW).totals.messages, 2);
  assert.equal(computeStats(records, agents, "all", NOW).totals.messages, 4);
});

test("an empty log gives zero totals and one empty day for today", () => {
  const stats = computeStats([], agents, "all", NOW);
  assert.equal(stats.totals.messages, 0);
  assert.equal(stats.totals.avgLatencyMs, null);
  assert.deepEqual(stats.perDay.map((d) => d.date), ["2026-12-11"]);
});
