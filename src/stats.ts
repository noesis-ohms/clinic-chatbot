import type { Agent } from "./agents.ts";
import type { ChatRecord } from "./log.ts";

interface Prices { input: number; output: number; cacheRead: number; cacheWrite: number }

/** List prices, US dollars per million tokens (cache write is the 5-minute rate; Haiku's for prompts up to 100K tokens). */
const PRICE_PER_MTOK: Record<string, Prices> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};
/** Records without a model were written when the bot always used Claude Opus 5.5; an unknown model is priced the same, to err high. */
const FALLBACK_PRICES = PRICE_PER_MTOK["claude-opus-5-5"]!;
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
    /** Errors staff marked as dealt with (Tandakan selesai): not in `errors`. */
    errorsSelesai: number;
    fallbacks: number;
    avgLatencyMs: number | null;
    costUsd: number;
  };
  perDay: { date: string; byAgent: Record<string, number> }[];
  perAgent: { id: string; messages: number; maklumatTiada: number; perluStaf: number; kecemasan: number }[];
  gaps: Pick<ChatRecord, "ts" | "agentId" | "question">[];
  flagged: (Pick<ChatRecord, "ts" | "conversationId" | "agentId" | "question" | "reply" | "kecemasan" | "perluStaf" | "telefon" | "sebabStaf">
    & { susulan: { nama: string; email: string } | null; bilangan: number })[];
  recent: Pick<ChatRecord, "ts" | "conversationId" | "agentId" | "question" | "reply" | "error">[];
}

/** The calendar date of a timestamp in Malaysia, as YYYY-MM-DD. Malaysia is UTC+8 all year (no daylight saving),
 *  so plain arithmetic is exact, and far cheaper than a date formatter per record on a big log. */
export function malaysiaDate(ts: string | Date): string {
  return new Date(new Date(ts).getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function costUsd(usage: ChatRecord["usage"], model?: string): number {
  const price = (model && PRICE_PER_MTOK[model]) || FALLBACK_PRICES;
  return (
    (usage.input * price.input +
      usage.output * price.output +
      usage.cacheRead * price.cacheRead +
      usage.cacheWrite * price.cacheWrite) /
    1_000_000
  );
}

export function computeStats(records: readonly ChatRecord[], agents: Agent[], range: RangeKey, now = new Date(), ralatHingga: string | null = null): Stats {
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
  const followUps = new Map<string, { nama: string; email: string }>();
  for (const record of records) if (record.susulan) followUps.set(record.conversationId, record.susulan);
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
      errors: inRange.filter((record) => record.error && !(ralatHingga && record.ts <= ralatHingga)).length,
      errorsSelesai: inRange.filter((record) => record.error && ralatHingga && record.ts <= ralatHingga).length,
      fallbacks: answered.filter((record) => record.fallbackUsed).length,
      avgLatencyMs: latencies.length ? Math.round(latencies.reduce((sum, ms) => sum + ms, 0) / latencies.length) : null,
      costUsd: inRange.reduce((sum, record) => sum + costUsd(record.usage, record.model), 0),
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
    // One case per conversation: its newest message that needed staff, and whether any of them was an emergency.
    flagged: [...Map.groupBy(newestFirst.filter((record) => (record.kecemasan || record.perluStaf) && !record.error), (r) => r.conversationId).values()]
      .slice(0, 100)
      .map((group) => {
        const { ts, conversationId, agentId, question, reply, perluStaf, telefon, sebabStaf } = group[0]!;
        return {
          ts, conversationId, agentId, question, reply, perluStaf, telefon, sebabStaf,
          kecemasan: group.some((r) => r.kecemasan),
          bilangan: group.length,
          // The name and e-mail often come a message or two later in the same conversation.
          susulan: followUps.get(conversationId) ?? null,
        };
      }),
    recent: newestFirst.filter((r) => !(r.susulanAuto && !r.reply)).slice(0, LIST_LIMIT).map(({ ts, conversationId, agentId, question, reply, error }) => ({ ts, conversationId, agentId, question, reply, error })),
  };
}
