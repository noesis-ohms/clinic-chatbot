import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { MessagesClient } from "./bot.ts";
import type { ChatRecord } from "./log.ts";

// The bot's "otak" (brain): lessons it learns from the chats, used only once a staff member approves them.
// Each week (or when staff press the button) Claude reads the recent chats and suggests new answers or style fixes.
// Staff approve, edit or reject each one on the dashboard. Approved lessons go into every agent's prompt after the FAQ.
// Nothing is learned without a person approving it: a wrong price or medical claim must never spread on its own.

export const DEFAULT_OTAK_PATH = "data/otak.json";
/** How often the dashboard asks Claude for new suggestions by itself. */
export const SUGGEST_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ITEMS = 300;
const MAX_TEXT = 600;

export type OtakJenis = "jawapan" | "gaya";
export type OtakStatus = "cadangan" | "lulus" | "tolak";

export interface OtakItem {
  id: string;
  /** "jawapan": a question and its answer. "gaya": how to reply. */
  jenis: OtakJenis;
  /** The question, for "jawapan"; empty for "gaya". */
  soalan: string;
  /** The answer, or the style rule. Empty while staff have yet to write it. */
  jawapan: string;
  /** Why Claude suggested it (for staff only). */
  sebab: string;
  status: OtakStatus;
  sumber: "ai" | "staf";
  dibuat: string;
  dikemaskini: string;
}

export interface Otak {
  items: OtakItem[];
  /** When Claude last suggested lessons (ISO time). */
  cadanganTerakhir: string | null;
}

export function loadOtak(path: string): Otak {
  if (!existsSync(path)) return { items: [], cadanganTerakhir: null };
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as Partial<Otak>;
    return { items: Array.isArray(value.items) ? value.items : [], cadanganTerakhir: value.cadanganTerakhir ?? null };
  } catch {
    return { items: [], cadanganTerakhir: null };
  }
}

/** Writes the whole file at once (write, then rename), so the bot never reads half of it. */
export function saveOtak(path: string, otak: Otak): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(otak, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

const clean = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+\n/g, "\n").slice(0, MAX_TEXT) : "");

/** A new lesson. Staff's own lessons are approved at once; Claude's wait for staff. */
export function newItem(input: { jenis: unknown; soalan?: unknown; jawapan?: unknown; sebab?: unknown }, sumber: "ai" | "staf", now = new Date()): OtakItem | null {
  const jenis = input.jenis === "gaya" ? "gaya" : input.jenis === "jawapan" ? "jawapan" : null;
  if (!jenis) return null;
  const soalan = jenis === "jawapan" ? clean(input.soalan) : "";
  const jawapan = clean(input.jawapan);
  if (jenis === "jawapan" ? !soalan : !jawapan) return null;
  const at = now.toISOString();
  return { id: randomUUID(), jenis, soalan, jawapan, sebab: clean(input.sebab), status: sumber === "staf" ? "lulus" : "cadangan", sumber, dibuat: at, dikemaskini: at };
}

/** Staff edit a lesson or change its status. A lesson is approved only with an answer. Returns an error, or null. */
export function updateItem(otak: Otak, id: string, change: { soalan?: unknown; jawapan?: unknown; status?: unknown }, now = new Date()): string | null {
  const item = otak.items.find((i) => i.id === id);
  if (!item) return "Tiada.";
  if (change.soalan !== undefined && item.jenis === "jawapan") item.soalan = clean(change.soalan) || item.soalan;
  if (change.jawapan !== undefined) item.jawapan = clean(change.jawapan);
  if (change.status !== undefined) {
    if (change.status !== "lulus" && change.status !== "tolak" && change.status !== "cadangan") return "Status tidak sah.";
    if (change.status === "lulus" && !item.jawapan) return "Isi jawapan dahulu sebelum lulus.";
    item.status = change.status;
  }
  item.dikemaskini = now.toISOString();
  return null;
}

export function removeItem(otak: Otak, id: string): boolean {
  const before = otak.items.length;
  otak.items = otak.items.filter((i) => i.id !== id);
  return otak.items.length !== before;
}

/** Adds Claude's suggestions, skipping a question already in the brain, and keeps the file from growing forever. */
export function addSuggestions(otak: Otak, items: OtakItem[], now = new Date()): number {
  const known = new Set(otak.items.map((i) => key(i)));
  let added = 0;
  for (const item of items) {
    if (known.has(key(item))) continue;
    known.add(key(item));
    otak.items.push(item);
    added++;
  }
  // Rejected lessons go first when the list is too long, then the oldest.
  while (otak.items.length > MAX_ITEMS) {
    const index = otak.items.findIndex((i) => i.status === "tolak");
    otak.items.splice(index === -1 ? 0 : index, 1);
  }
  otak.cadanganTerakhir = now.toISOString();
  return added;
}

const key = (i: OtakItem) => `${i.jenis}|${(i.jenis === "jawapan" ? i.soalan : i.jawapan).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()}`;

/** The approved lessons as prompt text, after the FAQ. Empty when there are none. */
export function buildOtakPrompt(otak: Otak): string {
  const approved = otak.items.filter((i) => i.status === "lulus" && i.jawapan);
  if (!approved.length) return "";
  const answers = approved.filter((i) => i.jenis === "jawapan").map((i) => `- Soalan: ${i.soalan}\n  Jawapan: ${i.jawapan}`);
  const styles = approved.filter((i) => i.jenis === "gaya").map((i) => `- ${i.jawapan}`);
  return [
    "<otak>",
    "Pelajaran yang staf klinik sudah luluskan. Ia lebih baru daripada FAQ: jika bercanggah, ikut pelajaran ini.",
    answers.length ? `Jawapan:\n${answers.join("\n")}` : "",
    styles.length ? `Gaya balasan:\n${styles.join("\n")}` : "",
    "</otak>",
  ].filter(Boolean).join("\n");
}

/** Reads the brain's prompt text, again only when the file has changed, so approvals reach the bot at once. */
export function otakReader(path: string): () => string {
  let seen = -1;
  let text = "";
  return () => {
    const mtime = existsSync(path) ? statSync(path).mtimeMs : 0;
    if (mtime !== seen) {
      seen = mtime;
      text = buildOtakPrompt(loadOtak(path));
    }
    return text;
  };
}

const SUGGEST_SCHEMA = {
  type: "object",
  properties: {
    cadangan: {
      type: "array",
      items: {
        type: "object",
        properties: {
          jenis: { type: "string", enum: ["jawapan", "gaya"] },
          soalan: { type: "string" },
          jawapan: { type: "string" },
          sebab: { type: "string" },
        },
        required: ["jenis", "soalan", "jawapan", "sebab"],
        additionalProperties: false,
      },
    },
  },
  required: ["cadangan"],
  additionalProperties: false,
};

const SUGGEST_RULES = `Anda membantu staf sebuah klinik di Malaysia memperbaiki chatbot WhatsApp mereka. Anda diberi FAQ klinik, pelajaran yang sudah ada, dan mesej pesakit minggu lalu dengan balasan bot. Cadangkan paling banyak 10 pelajaran baru yang paling berguna. Staf akan menyemak setiap satu sebelum digunakan.

Jenis pelajaran:
- "jawapan": soalan yang pesakit selalu tanya tetapi bot tidak dapat jawab dengan baik. Tulis soalan dalam bentuk umum (bukan ayat seorang pesakit). Isi jawapan hanya dengan fakta yang ada dalam FAQ atau pelajaran sedia ada. Jika jawapannya tidak diketahui, biarkan jawapan kosong: staf akan mengisinya.
- "gaya": satu peraturan pendek tentang cara membalas, jika balasan bot jelas kurang baik (terlalu panjang, kaku, mengulang, salah faham). Soalan dibiarkan kosong.

Jangan sekali-kali:
- mencadangkan nasihat perubatan, diagnosis, dos atau pilihan ubat;
- memasukkan nama, nombor telefon, IC atau apa-apa yang boleh mengenal pasti pesakit;
- mereka harga, waktu atau fakta yang tiada dalam FAQ;
- mengulang pelajaran atau isi FAQ yang sudah ada.

Jawapan mesti ringkas: paling banyak 20 patah perkataan, bahasa Melayu santai. "sebab" ialah satu ayat untuk staf: berapa kali ia ditanya atau apa yang tidak kena. Jika tiada yang berguna, pulangkan senarai kosong.`;

/** Asks Claude for new lessons from recent chats. Returns them as suggestions for staff, or throws on an API error. */
export async function suggestLessons(opts: {
  client: MessagesClient;
  model: string;
  faq: string;
  otak: Otak;
  records: ChatRecord[];
  now?: Date;
}): Promise<OtakItem[]> {
  const now = opts.now ?? new Date();
  const since = now.getTime() - SUGGEST_EVERY_MS;
  const recent = opts.records.filter((r) => !r.error && Date.parse(r.ts) >= since).slice(-300);
  if (!recent.length) return [];
  const chats = recent
    .map((r) => `${r.maklumatTiada ? "[tiada dalam FAQ] " : ""}${r.perluStaf ? "[perlu staf] " : ""}Pesakit: ${r.question.slice(0, 300)}\nBot: ${r.reply.slice(0, 300)}`)
    .join("\n---\n");
  const existing = opts.otak.items.filter((i) => i.status !== "tolak")
    .map((i) => (i.jenis === "jawapan" ? `- (jawapan) ${i.soalan}` : `- (gaya) ${i.jawapan}`)).join("\n");
  const response = (await opts.client.beta.messages.create({
    model: opts.model,
    max_tokens: 16000,
    stream: false,
    output_config: { effort: "medium", format: { type: "json_schema", schema: SUGGEST_SCHEMA } },
    system: [{ type: "text", text: SUGGEST_RULES }],
    messages: [{
      role: "user",
      content: `<faq>\n${opts.faq}\n</faq>\n<pelajaran_sedia_ada>\n${existing || "(tiada)"}\n</pelajaran_sedia_ada>\n<mesej_minggu_lalu>\n${chats}\n</mesej_minggu_lalu>`,
    }],
  })) as { stop_reason: string | null; content: { type: string; text?: string }[] };
  if (response.stop_reason === "refusal") return [];
  const text = response.content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("");
  let parsed: { cadangan?: unknown };
  try {
    parsed = JSON.parse(text) as { cadangan?: unknown };
  } catch {
    return [];
  }
  const list = Array.isArray(parsed.cadangan) ? parsed.cadangan.slice(0, 10) : [];
  return list.flatMap((raw) => {
    const item = newItem(raw as { jenis: unknown }, "ai", now);
    return item ? [item] : [];
  });
}
