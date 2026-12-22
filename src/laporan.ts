import type { ChatRecord } from "./log.ts";
import { costUsd, malaysiaDate } from "./stats.ts";

// The monthly cost report the software owner claims from the clinic: the Claude API cost
// of the bot's replies in one month (Malaysia time), in RM, plus a service charge and the server's monthly upkeep.

export const CAJ_LALAI = 20;
/** Server upkeep, RM a month: the VPS, its domain and keeping it running. */
export const SERVER_LALAI = 500;

export interface Token {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface LaporanHari {
  tarikh: string;
  mesej: number;
  kosUsd: number;
  /** All tokens of the day's replies, of every kind. */
  token: number;
}

export interface Laporan {
  bulan: string;
  mesej: number;
  perbualan: number;
  kosUsd: number;
  kosRm: number;
  /** Ringgit for one US dollar, as used in this report. */
  kadar: number;
  cajPeratus: number;
  cajRm: number;
  serverRm: number;
  jumlahRm: number;
  token: Token;
  hari: LaporanHari[];
}

const sen = (rm: number) => Math.round(rm * 100) / 100;

/** The months that have messages, newest first ("YYYY-MM"). */
export function bulanAda(records: readonly ChatRecord[]): string[] {
  return [...new Set(records.map((r) => malaysiaDate(r.ts).slice(0, 7)))].sort().reverse();
}

export function laporanBulan(records: readonly ChatRecord[], bulan: string, kadar: number, cajPeratus = CAJ_LALAI, serverRm = SERVER_LALAI): Laporan {
  const hari = new Map<string, LaporanHari>();
  const perbualan = new Set<string>();
  let mesej = 0;
  let kosUsd = 0;
  const token: Token = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const r of records) {
    const tarikh = malaysiaDate(r.ts);
    if (!tarikh.startsWith(bulan)) continue;
    const kos = costUsd(r.usage, r.model);
    mesej++;
    kosUsd += kos;
    perbualan.add(r.conversationId);
    const u = r.usage;
    token.input += u.input;
    token.output += u.output;
    token.cacheRead += u.cacheRead;
    token.cacheWrite += u.cacheWrite;
    const h = hari.get(tarikh) ?? { tarikh, mesej: 0, kosUsd: 0, token: 0 };
    h.mesej++;
    h.kosUsd += kos;
    h.token += u.input + u.output + u.cacheRead + u.cacheWrite;
    hari.set(tarikh, h);
  }
  // Rounded to the sen once, so the lines on the report add up to its total.
  const kosRm = sen(kosUsd * kadar);
  const cajRm = sen((kosRm * cajPeratus) / 100);
  return {
    bulan, mesej, perbualan: perbualan.size, kosUsd, kosRm, kadar, cajPeratus, cajRm, serverRm: sen(serverRm),
    jumlahRm: sen(kosRm + cajRm + serverRm), token,
    hari: [...hari.values()].sort((a, b) => a.tarikh.localeCompare(b.tarikh)),
  };
}
