import { readFileSync } from "node:fs";

/** Marks information the clinic has not filled in yet, e.g. `[ISI: waktu]`. */
const PLACEHOLDER = /\[ISI:[^\]]*\]/g;

export function loadFaq(path: string): string {
  const text = readFileSync(path, "utf8").trim();
  if (!text) throw new Error(`FAQ file is empty: ${path}`);
  return text;
}

export function unfilledPlaceholders(faq: string): string[] {
  return faq.match(PLACEHOLDER) ?? [];
}
