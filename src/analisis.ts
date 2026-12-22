import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { MessagesClient } from "./bot.ts";
import type { ChatRecord } from "./log.ts";
import { newItem, type OtakItem } from "./otak.ts";
import { malaysiaDate } from "./stats.ts";

// Chat export (CSV) and the weekly analysis: Claude reads a week of chats and tells the clinic
// why patients asked but did not book, what the clinic lacks, and what to do next.
// Lessons it proposes go to Otak bot as suggestions, so nothing reaches patients without staff approval.

export const ANALISIS_SETIAP_MS = 7 * 24 * 60 * 60 * 1000;
const SIMPAN_MINGGU = 26;

// ---------- Export ----------

const LAJUR = ["masa", "perbualan", "saluran", "bahagian", "pesakit", "bot", "tempahan", "perlu_staf", "sebab_staf", "tiada_dalam_faq", "kecemasan"] as const;

/** Malaysia time as "YYYY-MM-DD HH:MM". */
function masaMalaysia(ts: string): string {
  return new Date(Date.parse(ts) + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
}

function sel(value: string): string {
  // A leading = + - @ would run as a formula when the file is opened in a spreadsheet.
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The chats from `dari` to `hingga` (YYYY-MM-DD, Malaysia time, both included) as CSV.
 *  No phone numbers, names or e-mails: conversations are already pseudonyms, and patient text was masked when logged. */
export function eksportCsv(records: readonly ChatRecord[], dari: string, hingga: string): string {
  const rows = records
    .filter((r) => !r.error)
    .filter((r) => { const d = malaysiaDate(r.ts); return d >= dari && d <= hingga; })
    .map((r) => [
      masaMalaysia(r.ts), r.conversationId, r.channel, r.agentId, r.question, r.reply, r.tempahan ?? "",
      r.perluStaf ? "ya" : "", r.sebabStaf ?? "", r.maklumatTiada ? "ya" : "", r.kecemasan ? "ya" : "",
    ].map((v) => sel(String(v))).join(","));
  // The BOM makes Excel read Malay, Chinese and Tamil text correctly.
  return `\uFEFF${LAJUR.join(",")}\r\n${rows.map((row) => `${row}\r\n`).join("")}`;
}

// ---------- Numbers worked out by code, not by Claude ----------

export interface Metrik {
  perbualan: number;
  mesej: number;
  /** Conversations where an appointment request reached the clinic system. */
  tempah: number;
  /** Conversations that talked about appointments or prices. */
  berminat: number;
  /** Interested, but no appointment request. */
  takJadi: number;
  perluStaf: number;
  tiadaDalamFaq: number;
}

const AGEN_JUALAN = new Set(["en-razak", "kak-nina"]);

function kumpul(records: readonly ChatRecord[]): Map<string, ChatRecord[]> {
  const ikut = new Map<string, ChatRecord[]>();
  for (const r of records) {
    if (r.error) continue;
    const senarai = ikut.get(r.conversationId) ?? [];
    senarai.push(r);
    ikut.set(r.conversationId, senarai);
  }
  return ikut;
}

const ditempah = (chat: ChatRecord[]) => chat.some((r) => r.tempahan === "requested" || r.tempahan === "already_waiting");
const berminat = (chat: ChatRecord[]) => chat.some((r) => AGEN_JUALAN.has(r.agentId));

export function kiraMetrik(records: readonly ChatRecord[]): Metrik {
  const chats = [...kumpul(records).values()];
  const minat = chats.filter(berminat);
  return {
    perbualan: chats.length,
    mesej: chats.reduce((n, c) => n + c.length, 0),
    tempah: chats.filter(ditempah).length,
    berminat: minat.length,
    takJadi: minat.filter((c) => !ditempah(c)).length,
    perluStaf: records.filter((r) => !r.error && r.perluStaf).length,
    tiadaDalamFaq: records.filter((r) => !r.error && r.maklumatTiada).length,
  };
}

// ---------- The analysis ----------

export interface Analisis {
  dibuat: string;
  dari: string;
  hingga: string;
  metrik: Metrik;
  ringkasan: string;
  sebabTakJadi: { sebab: string; kali: number }[];
  kekurangan: { perkara: string; cadangan: string }[];
  tindakan: { tindakan: string; siapa: string }[];
  /** How many lessons went to Otak bot for staff to check. */
  pelajaranDihantar: number;
}

const SCHEMA = {
  type: "object",
  properties: {
    ringkasan: { type: "string" },
    sebab_tak_jadi: {
      type: "array",
      items: { type: "object", properties: { sebab: { type: "string" }, kali: { type: "integer" } }, required: ["sebab", "kali"], additionalProperties: false },
    },
    kekurangan: {
      type: "array",
      items: { type: "object", properties: { perkara: { type: "string" }, cadangan: { type: "string" } }, required: ["perkara", "cadangan"], additionalProperties: false },
    },
    tindakan: {
      type: "array",
      items: {
        type: "object",
        properties: { tindakan: { type: "string" }, siapa: { type: "string", enum: ["pengurus", "staf kaunter", "doktor", "bot"] } },
        required: ["tindakan", "siapa"],
        additionalProperties: false,
      },
    },
    pelajaran: {
      type: "array",
      items: {
        type: "object",
        properties: { jenis: { type: "string", enum: ["jawapan", "gaya"] }, soalan: { type: "string" }, jawapan: { type: "string" }, sebab: { type: "string" } },
        required: ["jenis", "soalan", "jawapan", "sebab"],
        additionalProperties: false,
      },
    },
  },
  required: ["ringkasan", "sebab_tak_jadi", "kekurangan", "tindakan", "pelajaran"],
  additionalProperties: false,
};

const RULES = `Anda penganalisis perniagaan untuk sebuah klinik di Malaysia. Anda diberi FAQ klinik dan semua perbualan WhatsApp seminggu antara pesakit dengan chatbot klinik (Kak Liza), dikumpul ikut perbualan, dengan hasil setiap satu. Tulis analisis mingguan untuk pengurus klinik.

Fokus utama: kenapa orang yang bertanya tentang temujanji, harga atau perkhidmatan tidak jadi membuat temujanji, dan apa yang klinik boleh buat supaya lebih ramai jadi datang.

Isi:
- ringkasan: 2 hingga 3 ayat tentang minggu ini.
- sebab_tak_jadi: sebab utama orang tidak jadi tempah, paling banyak 5, dari yang paling kerap. "kali" ialah anggaran bilangan perbualan. Contoh sebab: harga tiada atau dirasa mahal, perkhidmatan tiada, waktu tidak sesuai, bot tidak faham, bot lambat atau terlalu panjang, pesakit hanya bertanya.
- kekurangan: perkara yang klinik atau bot kurang (maklumat, perkhidmatan, harga, waktu, cara bot menjawab), paling banyak 5, setiap satu dengan cadangan yang praktikal.
- tindakan: paling banyak 5 tindakan konkrit untuk minggu depan, paling penting dahulu, dengan siapa yang patut buat.
- pelajaran: paling banyak 5 pelajaran untuk bot, dalam format Otak bot. "jawapan" untuk soalan yang kerap tetapi bot tidak dapat jawab: isi jawapan hanya dengan fakta dalam FAQ, atau biarkan kosong supaya staf isi. "gaya" untuk satu peraturan pendek cara membalas (soalan dibiarkan kosong).

Peraturan:
- Berdasarkan perbualan yang diberi sahaja. Jangan reka angka, harga atau fakta.
- Jangan masukkan nama, nombor telefon, IC, emel atau apa-apa yang boleh mengenal pasti pesakit.
- Jangan beri nasihat perubatan, diagnosis atau cadangan ubat.
- Tulis dalam bahasa Melayu yang mudah dan ringkas. Setiap item satu ayat pendek.
- Jika data terlalu sedikit untuk membuat kesimpulan, katakan begitu dalam ringkasan dan pulangkan senarai yang pendek atau kosong.`;

/** The seven days before `now`, Malaysia time, as YYYY-MM-DD. */
export function mingguLepas(now = new Date()): { dari: string; hingga: string } {
  return { dari: malaysiaDate(new Date(now.getTime() - 7 * 86_400_000)), hingga: malaysiaDate(new Date(now.getTime() - 86_400_000)) };
}

/** Asks Claude to analyse the chats from `dari` to `hingga`. Throws on an API error. */
export async function analisaChat(opts: {
  client: MessagesClient;
  model: string;
  faq: string;
  records: readonly ChatRecord[];
  dari: string;
  hingga: string;
  now?: Date;
}): Promise<{ analisis: Analisis; pelajaran: OtakItem[] }> {
  const now = opts.now ?? new Date();
  const dalam = opts.records.filter((r) => { const d = malaysiaDate(r.ts); return d >= opts.dari && d <= opts.hingga; });
  const metrik = kiraMetrik(dalam);
  const kosong: Analisis = {
    dibuat: now.toISOString(), dari: opts.dari, hingga: opts.hingga, metrik,
    ringkasan: "Tiada perbualan dalam tempoh ini.", sebabTakJadi: [], kekurangan: [], tindakan: [], pelajaranDihantar: 0,
  };
  const chats = [...kumpul(dalam).values()];
  if (!chats.length) return { analisis: kosong, pelajaran: [] };

  // Newest conversations first, cut to keep one analysis cheap.
  const teks = chats.reverse().slice(0, 200).map((chat, i) => {
    const hasil = ditempah(chat) ? "tempah" : chat.some((r) => r.perluStaf) ? "diserah kepada staf" : "tiada tempahan";
    const mesej = chat.slice(-12).map((r) => `Pesakit: ${r.question.slice(0, 300)}\nBot: ${r.reply.slice(0, 300)}`).join("\n");
    return `<perbualan no="${i + 1}" bahagian="${[...new Set(chat.map((r) => r.agentId))].join(",")}" hasil="${hasil}">\n${mesej}\n</perbualan>`;
  }).join("\n");
  const angka = `Perbualan: ${metrik.perbualan}. Bertanya temujanji atau harga: ${metrik.berminat}. Jadi tempah: ${metrik.tempah}. Bertanya tetapi tidak tempah: ${metrik.takJadi}. Soalan tiada dalam FAQ: ${metrik.tiadaDalamFaq}.`;

  const response = (await opts.client.beta.messages.create({
    model: opts.model,
    max_tokens: 16000,
    stream: false,
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    system: [{ type: "text", text: RULES }],
    messages: [{ role: "user", content: `<faq>\n${opts.faq}\n</faq>\n<angka>${angka}</angka>\n<perbualan_minggu_ini>\n${teks}\n</perbualan_minggu_ini>` }],
  })) as { stop_reason: string | null; content: { type: string; text?: string }[] };
  if (response.stop_reason === "refusal") throw new Error("Claude declined to analyse these chats.");
  const text = response.content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("");
  const p = JSON.parse(text) as Record<string, unknown>;

  const str = (v: unknown, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 5) as Record<string, unknown>[] : []);
  const pelajaran = list(p.pelajaran).flatMap((raw) => {
    const item = newItem(raw as { jenis: unknown }, "ai", now);
    return item ? [item] : [];
  });
  const analisis: Analisis = {
    ...kosong,
    ringkasan: str(p.ringkasan, 800) || kosong.ringkasan,
    sebabTakJadi: list(p.sebab_tak_jadi).map((s) => ({ sebab: str(s.sebab), kali: Math.max(0, Math.round(Number(s.kali) || 0)) })).filter((s) => s.sebab),
    kekurangan: list(p.kekurangan).map((k) => ({ perkara: str(k.perkara), cadangan: str(k.cadangan) })).filter((k) => k.perkara),
    tindakan: list(p.tindakan).map((t) => ({ tindakan: str(t.tindakan), siapa: str(t.siapa, 40) })).filter((t) => t.tindakan),
  };
  return { analisis, pelajaran };
}

// ---------- Kept on disk, per branch ----------

export function loadAnalisis(path: string): Analisis[] {
  if (!existsSync(path)) return [];
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(value) ? (value as Analisis[]) : [];
  } catch {
    return [];
  }
}

/** Adds an analysis, newest first, keeping half a year. */
export function simpanAnalisis(path: string, analisis: Analisis): void {
  const senarai = [analisis, ...loadAnalisis(path)].slice(0, SIMPAN_MINGGU);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(senarai, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
}
