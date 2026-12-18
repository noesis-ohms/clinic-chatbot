import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { TokenUsage } from "./bot.ts";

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
  const records: ChatRecord[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line) as ChatRecord;
      if (typeof record.ts === "string" && typeof record.agentId === "string") records.push(record);
    } catch {
      // Skip a damaged line rather than hide the whole log.
    }
  }
  return records;
}
