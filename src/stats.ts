import type { Agent } from "./agents.ts";
import type { ChatRecord } from "./log.ts";

/** Claude Opus 5.5 list prices, US dollars per million tokens (cache write is the 5-minute rate). */
const PRICE_PER_MTOK = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
const TIME_ZONE = "Asia/Kuala_Lumpur";
const LIST_LIMIT = 25;

export type RangeKey = "today" | "7d" | "30d" | "all";
export const RANGES: Record<RangeKey, string> = { today: "Hari ini", "7d": "7 hari", "30d": "30 hari", all: "Semua" };

export interface Stats {
  range: RangeKey;
  generatedAt: string;
  agents: { id: string; nama: string; peranan: string }[];
  totals: {
    conversations: number;
    messages: number;
    kecemasan: number;
    maklumatTiada: number;
    perluStaf: number;
    refusals: number;
    errors: number;
    fallbacks: number;
    avgLatencyMs: number | null;
    costUsd: number;
  };
  perDay: { date: string; byAgent: Record<string, number> }[];
  perAgent: { id: string; messages: number; maklumatTiada: number; perluStaf: number; kecemasan: number }[];
  gaps: Pick<ChatRecord, "ts" | "agentId" | "question">[];
  flagged: Pick<ChatRecord, "ts" | "conversationId" | "agentId" | "question" | "reply" | "kecemasan" | "perluStaf">[];
  recent: Pick<ChatRecord, "ts" | "conversationId" | "agentId" | "question" | "reply" | "error">[];
}

/** The calendar date of a timestamp in Malaysia, as YYYY-MM-DD. */
export function malaysiaDate(ts: string | Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ts));
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function costUsd(usage: ChatRecord["usage"]): number {
  return (
    (usage.input * PRICE_PER_MTOK.input +
      usage.output * PRICE_PER_MTOK.output +
      usage.cacheRead * PRICE_PER_MTOK.cacheRead +
      usage.cacheWrite * PRICE_PER_MTOK.cacheWrite) /
    1_000_000
  );
}

export function computeStats(records: ChatRecord[], agents: Agent[], range: RangeKey, now = new Date()): Stats {
  const today = malaysiaDate(now);
  const days = range === "today" ? 1 : range === "7d" ? 7 : range === "30d" ? 30 : null;
  const firstDay = days ? addDays(today, -(days - 1)) : null;
  const inRange = records
    .filter((record) => !firstDay || malaysiaDate(record.ts) >= firstDay)
    .sort((a, b) => a.ts.localeCompare(b.ts));

  const answered = inRange.filter((record) => !record.error);
  const latencies = answered.map((record) => record.latencyMs).filter((ms) => Number.isFinite(ms));

  // One row per day in the range, including days with no messages, so the chart has no gaps.
  const dates: string[] = [];
  const start = firstDay ?? (inRange[0] ? malaysiaDate(inRange[0].ts) : today);
  for (let date = start; date <= today; date = addDays(date, 1)) dates.push(date);
  const perDay = dates.map((date) => ({ date, byAgent: Object.fromEntries(agents.map((agent) => [agent.id, 0])) as Record<string, number> }));
  const dayIndex = new Map(perDay.map((row, i) => [row.date, i]));
  for (const record of answered) {
    const row = perDay[dayIndex.get(malaysiaDate(record.ts)) ?? -1];
    if (row) row.byAgent[record.agentId] = (row.byAgent[record.agentId] ?? 0) + 1;
  }

  const newestFirst = [...inRange].reverse();
  return {
    range,
    generatedAt: now.toISOString(),
    agents: agents.map(({ id, nama, peranan }) => ({ id, nama, peranan })),
    totals: {
      conversations: new Set(inRange.map((record) => record.conversationId)).size,
      messages: inRange.length,
      kecemasan: answered.filter((record) => record.kecemasan).length,
      maklumatTiada: answered.filter((record) => record.maklumatTiada).length,
      perluStaf: answered.filter((record) => record.perluStaf).length,
      refusals: answered.filter((record) => record.refusal).length,
      errors: inRange.length - answered.length,
      fallbacks: answered.filter((record) => record.fallbackUsed).length,
      avgLatencyMs: latencies.length ? Math.round(latencies.reduce((sum, ms) => sum + ms, 0) / latencies.length) : null,
      costUsd: inRange.reduce((sum, record) => sum + costUsd(record.usage), 0),
    },
    perDay,
    perAgent: agents.map((agent) => {
      const mine = answered.filter((record) => record.agentId === agent.id);
      return {
        id: agent.id,
        messages: mine.length,
        maklumatTiada: mine.filter((record) => record.maklumatTiada).length,
        perluStaf: mine.filter((record) => record.perluStaf).length,
        kecemasan: mine.filter((record) => record.kecemasan).length,
      };
    }),
    gaps: newestFirst
      .filter((record) => record.maklumatTiada && !record.error)
      .slice(0, LIST_LIMIT)
      .map(({ ts, agentId, question }) => ({ ts, agentId, question })),
    flagged: newestFirst
      .filter((record) => (record.kecemasan || record.perluStaf) && !record.error)
      .slice(0, LIST_LIMIT)
      .map(({ ts, conversationId, agentId, question, reply, kecemasan, perluStaf }) => ({ ts, conversationId, agentId, question, reply, kecemasan, perluStaf })),
    recent: newestFirst.slice(0, LIST_LIMIT).map(({ ts, conversationId, agentId, question, reply, error }) => ({ ts, conversationId, agentId, question, reply, error })),
  };
}
