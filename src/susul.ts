import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { MessagesClient, TokenUsage } from "./bot.ts";
import { PERKHIDMATAN, type Perkhidmatan } from "./jualan.ts";
import type { TetapanJualan } from "./pakej.ts";

// Following up leads: someone asked about a service or a price, then went quiet without booking.
// Once, a few hours later and still inside WhatsApp's 24 hours, the bot sends one short, friendly message.
// Never to a chat that needed staff, was an emergency, booked, or said they do not want messages; never at night.
// The list holds phone numbers: readable by its owner only, and kept 30 days.

export interface Prospek {
  conversationId: string;
  /** The patient's last message, and the bot's last reply. */
  akhirPesakit: string;
  akhirBot: string;
  perkhidmatan: Perkhidmatan | null;
  pakej: string | null;
  /** Asked about a service, a price, an appointment or a package. */
  prospek: boolean;
  tempah: boolean;
  /** Needed staff or was an emergency: staff follow up, not the bot. */
  perluStaf: boolean;
  /** Said they do not want to be contacted. */
  tolak: boolean;
  bahasa: string;
  /** When the bot followed up (or decided not to), and what came of it. */
  disusul: string | null;
  susulDihantar?: boolean;
  dibalasSelepasSusul?: boolean;
  tempahSelepasSusul?: boolean;
}

export const prospekPath = (dataDir: string) => join(dataDir, "prospek.json");
const SIMPAN_MS = 30 * 86_400_000;
/** WhatsApp allows free messages 24 hours after the patient's last: stop an hour before. */
const TETINGKAP_MS = 23 * 3_600_000;
/** One follow-up per number in this long. */
const SEKALI_MS = 14 * 86_400_000;

export class SenaraiProspek {
  private data: Record<string, Prospek> = {};
  private readonly path: string | null;
  private readonly now: () => number;
  constructor(path: string | null, now: () => number = Date.now) {
    this.path = path;
    this.now = now;
    if (path && existsSync(path)) {
      try {
        const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
        if (raw && typeof raw === "object") this.data = raw as Record<string, Prospek>;
      } catch {
        this.data = {};
      }
    }
  }

  /** After each bot reply. */
  kemas(telefon: string, h: {
    conversationId: string; perkhidmatan?: Perkhidmatan | null; pakej?: string | null; prospek: boolean; tempah: boolean;
    perluStaf: boolean; tolak: boolean; bahasa?: string;
  }): void {
    const kini = new Date(this.now()).toISOString();
    const lama = this.data[telefon];
    const baruSusul = lama?.disusul && this.now() - Date.parse(lama.disusul) < SEKALI_MS ? lama : null;
    this.data[telefon] = {
      conversationId: h.conversationId,
      akhirPesakit: kini,
      akhirBot: kini,
      perkhidmatan: h.perkhidmatan ?? lama?.perkhidmatan ?? null,
      pakej: h.pakej ?? lama?.pakej ?? null,
      // A new session starts afresh, but staff, emergency and "no more messages" stay until the entry expires.
      prospek: h.prospek || Boolean(lama?.prospek && lama.conversationId === h.conversationId),
      tempah: h.tempah || Boolean(lama?.tempah && lama.conversationId === h.conversationId),
      perluStaf: h.perluStaf || Boolean(lama?.perluStaf && this.now() - Date.parse(lama.akhirPesakit) < TETINGKAP_MS),
      tolak: h.tolak || Boolean(lama?.tolak),
      bahasa: h.bahasa ?? lama?.bahasa ?? "Malay",
      disusul: lama?.disusul ?? null,
      ...(lama?.susulDihantar ? { susulDihantar: true } : {}),
      ...(baruSusul?.susulDihantar ? { dibalasSelepasSusul: true } : lama?.dibalasSelepasSusul ? { dibalasSelepasSusul: true } : {}),
      ...((baruSusul?.susulDihantar && h.tempah) || lama?.tempahSelepasSusul ? { tempahSelepasSusul: true } : {}),
    };
    this.simpan();
  }

  /** The patient wrote while the bot was paused (staff have the chat): no follow-up from the bot. */
  stafPegang(telefon: string): void {
    const p = this.data[telefon];
    if (p) {
      p.perluStaf = true;
      this.simpan();
    }
  }

  tanda(telefon: string, dihantar: boolean): void {
    const p = this.data[telefon];
    if (!p) return;
    p.disusul = new Date(this.now()).toISOString();
    if (dihantar) {
      p.susulDihantar = true;
      p.akhirBot = p.disusul;
      delete p.dibalasSelepasSusul;
      delete p.tempahSelepasSusul;
    }
    this.simpan();
  }

  semua(): Record<string, Prospek> {
    return this.data;
  }

  private simpan(): void {
    const had = this.now() - SIMPAN_MS;
    for (const [t, p] of Object.entries(this.data)) if (Date.parse(p.akhirPesakit) < had) delete this.data[t];
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

export function bacaProspek(path: string): Record<string, Prospek> {
  try {
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, Prospek>) : {};
  } catch {
    return {};
  }
}

/** Whether this lead is due its one follow-up now. */
export function perluSusul(p: Prospek, tetapan: TetapanJualan, now: number, stafTerlibat = false): boolean {
  if (!tetapan.susulanAktif || !p.prospek || p.tempah || p.perluStaf || p.tolak || stafTerlibat) return false;
  if (p.disusul && now - Date.parse(p.disusul) < SEKALI_MS) return false;
  const senyap = now - Date.parse(p.akhirPesakit);
  if (senyap < tetapan.susulanSelepasJam * 3_600_000 || senyap > TETINGKAP_MS) return false;
  // Not at night: 9 am to 9 pm, Malaysia time.
  const jam = new Date(now + 8 * 3_600_000).getUTCHours();
  return jam >= 9 && jam < 21;
}

export interface RingkasanSusulan {
  dihantar: number;
  dibalas: number;
  tempah: number;
  /** Leads waiting for their follow-up right now. */
  menunggu: number;
}

export function ringkasSusulan(semua: Record<string, Prospek>, sejak: number, tetapan: TetapanJualan, now = Date.now()): RingkasanSusulan {
  const s = Object.values(semua).filter((p) => p.susulDihantar && p.disusul && Date.parse(p.disusul) >= sejak);
  return {
    dihantar: s.length,
    dibalas: s.filter((p) => p.dibalasSelepasSusul).length,
    tempah: s.filter((p) => p.tempahSelepasSusul).length,
    menunggu: Object.values(semua).filter((p) => p.prospek && !p.tempah && !p.perluStaf && !p.tolak && !p.disusul
      && now - Date.parse(p.akhirPesakit) < TETINGKAP_MS).length,
  };
}

const SCHEMA = {
  type: "object",
  properties: { hantar: { type: "boolean" }, mesej: { type: "string" } },
  required: ["hantar", "mesej"],
  additionalProperties: false,
};

const PERATURAN = `Anda Kak Liza, pembantu WhatsApp sebuah klinik di Malaysia. Beberapa jam lalu seseorang bertanya tentang perkhidmatan klinik kemudian senyap tanpa membuat temujanji. Tulis SATU mesej susulan yang pendek dan mesra untuk mereka.

Mesej:
- Paling banyak 2 ayat pendek, dalam bahasa yang diberi.
- Sambung dari apa yang mereka tanya, dan tawarkan bantuan seterusnya: buat temujanji melalui chat ini, atau jawab soalan lain.
- Jangan ulang harga atau fakta yang tiada dalam perbualan. Jangan reka diskaun, tarikh tamat atau slot.
- Jangan memaksa, jangan menakut-nakutkan tentang kesihatan, jangan beri nasihat perubatan.
- Jangan sebut "susulan automatik" atau bahawa anda bot.

Isi hantar sebagai false (dan mesej kosong) jika susulan tidak sesuai: mereka sudah berkata terima kasih dan selesai, sudah berkata akan datang sendiri, topik sensitif atau kesihatan yang membimbangkan, aduan, kecemasan, atau mereka nampak tidak mahu diganggu.`;

/** Asks Claude for the follow-up message. Throws on an API error. */
export async function tulisSusulan(opts: {
  client: MessagesClient; model: string; bahasa: string; perkhidmatan: Perkhidmatan | null;
  sejarah: { dari: "pesakit" | "bot" | "staf"; teks: string }[];
}): Promise<{ hantar: boolean; mesej: string; usage: TokenUsage }> {
  const perbualan = opts.sejarah.slice(-10).map((m) => `${m.dari === "pesakit" ? "Pesakit" : "Klinik"}: ${m.teks.slice(0, 400)}`).join("\n");
  const response = (await opts.client.beta.messages.create({
    model: opts.model,
    max_tokens: 2000,
    stream: false,
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
    system: [{ type: "text", text: PERATURAN }],
    messages: [{
      role: "user",
      content: `Bahasa mesej: ${opts.bahasa}.\nTopik: ${opts.perkhidmatan ? PERKHIDMATAN[opts.perkhidmatan] : "tidak pasti"}.\n<perbualan>\n${perbualan}\n</perbualan>`,
    }],
  })) as unknown as { stop_reason: string | null; content: { type: string; text?: string }[]; usage?: Record<string, number | null | undefined> };
  const u = response.usage ?? {};
  const usage = { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 };
  if (response.stop_reason === "refusal") return { hantar: false, mesej: "", usage };
  try {
    const p = JSON.parse(response.content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("")) as { hantar?: unknown; mesej?: unknown };
    const mesej = typeof p.mesej === "string" ? p.mesej.trim().slice(0, 600) : "";
    return { hantar: p.hantar === true && mesej.length > 0, mesej, usage };
  } catch {
    return { hantar: false, mesej: "", usage };
  }
}
