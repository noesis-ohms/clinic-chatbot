import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { TokenUsage } from "./bot.ts";
import type { Perkhidmatan } from "./jualan.ts";

/** Where the chat log is kept. It holds patients' messages: keep it private and out of git. */
export const DEFAULT_LOG_PATH = "data/chat-log.jsonl";

/** One question and its reply, as kept in the chat log and read by the dashboard. */
export interface ChatRecord {
  ts: string;
  conversationId: string;
  channel: string;
  agentId: string;
  question: string;
  reply: string;
  kecemasan: boolean;
  maklumatTiada: boolean;
  perluStaf: boolean;
  refusal: boolean;
  fallbackUsed: boolean;
  latencyMs: number;
  /** The Claude model used; missing on records written before the model could change (those used Claude Opus 5.5). */
  model?: string;
  usage: TokenUsage;
  /** What the clinic system did with an appointment request sent from this message (requested, error, ...). */
  tempahan?: string;
  /** Set when the Claude API call failed and no reply was sent. */
  error?: string;
  /** The patient's WhatsApp number, kept only on messages that need staff, so staff can call back. */
  telefon?: string;
  /** Why staff are needed (temujanji, aduan, ...). */
  sebabStaf?: string | null;
  /** The full name and e-mail the patient gave for staff to follow up. */
  susulan?: { nama: string; email: string } | null;
  /** What the patient asked about (src/jualan.ts), for the sales numbers. */
  perkhidmatan?: Perkhidmatan | null;
  /** The id of a clinic package the bot offered or talked about in this reply. */
  pakej?: string | null;
  /** A follow-up message the bot sent by itself to a lead who went quiet (not a reply to the patient). */
  susulanAuto?: boolean;
}

const IC_NUMBER = /\b\d{6}-?\d{2}-?\d{4}\b/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/g;
const PHONE = /(?:\+?6?0)[\d\s-]{7,12}\d/g;

/** Masks IC numbers, e-mail addresses and phone numbers a patient typed, before the text is stored. */
export function redactPatientText(text: string): string {
  return text.replace(IC_NUMBER, "[IC]").replace(EMAIL, "[emel]").replace(PHONE, "[telefon]");
}

/** Masks IC numbers in a reply. Phone numbers stay, since replies give the clinic's own number. */
export function redactReply(text: string): string {
  return text.replace(IC_NUMBER, "[IC]");
}

export function appendRecord(path: string, record: ChatRecord): void {
  mkdirSync(dirname(path), { recursive: true });
  const stored: ChatRecord = { ...record, question: redactPatientText(record.question), reply: redactReply(record.reply) };
  appendFileSync(path, JSON.stringify(stored) + "\n", { mode: 0o600 });
}

/** Reads the log, skipping lines that are not valid records (for example a line cut off mid-write). */
export function readRecords(path: string): ChatRecord[] {
  if (!existsSync(path)) return [];
  return parseLines(readFileSync(path, "utf8"));
}

function parseLines(text: string, into: ChatRecord[] = []): ChatRecord[] {
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line) as ChatRecord;
      if (typeof record.ts === "string" && typeof record.agentId === "string") into.push(record);
    } catch {
      // Skip a damaged line rather than hide the whole log.
    }
  }
  return into;
}

/** Reads the log once, then only what was appended since: the dashboard asks for it on every page load.
 *  The returned array is shared; callers must not change it. */
export function recordsReader(path: string): () => readonly ChatRecord[] {
  let records: ChatRecord[] = [];
  let offset = 0;
  return () => {
    const size = existsSync(path) ? statSync(path).size : 0;
    if (size < offset) {
      records = []; // the log was replaced or emptied
      offset = 0;
    }
    if (size > offset) {
      const buffer = Buffer.alloc(size - offset);
      const fd = openSync(path, "r");
      try {
        readSync(fd, buffer, 0, buffer.length, offset);
      } finally {
        closeSync(fd);
      }
      // Only whole lines: a line still being written is read next time.
      const end = buffer.lastIndexOf(0x0a) + 1;
      if (end > 0) {
        records = parseLines(buffer.subarray(0, end).toString("utf8"), records);
        offset += end;
      }
    }
    return records;
  };
}
