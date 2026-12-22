import type { ChatRecord } from "./log.ts";
import { malaysiaDate } from "./stats.ts";

// Sales: which chats were leads (asked about a service, a price or a package), which booked, which were lost,
// what people ask for most and when, and what the bot could not answer. Worked out by code from the chat log.

/** What a patient asks about, as the bot tags each reply. A fixed list, so the numbers add up. */
export const PERKHIDMATAN = {
  konsultasi: "Konsultasi doktor",
  vaksin: "Vaksin",
  pemeriksaan_kesihatan: "Pemeriksaan kesihatan",
  ujian_makmal: "Ujian darah & makmal",
  prosedur: "Prosedur kecil",
  kesihatan_wanita: "Kesihatan wanita",
  kanak_kanak: "Kanak-kanak & bayi",
  penyakit_kronik: "Penyakit kronik",
  sijil_mc: "MC & surat",
  ubat: "Ubat & barang",
  panel_insurans: "Panel & insurans",
  lain: "Lain-lain",
} as const;
export type Perkhidmatan = keyof typeof PERKHIDMATAN;

export function readPerkhidmatan(value: unknown): Perkhidmatan | null {
  return typeof value === "string" && Object.hasOwn(PERKHIDMATAN, value) ? (value as Perkhidmatan) : null;
}

/** An appointment request reached the clinic system. */
const ditempah = (r: ChatRecord) => r.tempahan === "requested" || r.tempahan === "already_waiting";
/** The booking and price agents: a chat they answered is a lead, as in the weekly analysis. */
const AGEN_JUALAN = new Set(["en-razak", "kak-nina"]);

export interface RingkasanJualan {
  dari: string;
  hingga: string;
  perbualan: number;
  /** Chats that asked about a service, a price, an appointment or a package. */
  prospek: number;
  tempah: number;
  /** Leads with no appointment request. */
  takJadi: number;
  /** tempah / prospek, 0–100, or null with no leads. */
  kadar: number | null;
  /** Leads that needed staff (they may have booked by phone). */
  keStaf: number;
  perkhidmatan: { id: Perkhidmatan; nama: string; prospek: number; tempah: number }[];
  /** Leads by hour of day, Malaysia time (0–23). */
  ikutJam: number[];
  /** Leads by day of the week, Monday first. */
  ikutHari: number[];
  pakej: { id: string; ditawar: number; tempah: number }[];
  /** Questions the bot could not answer from the FAQ, the same question once with how often, most asked first. */
  terlepas: { ts: string; perkhidmatan: string | null; soalan: string; kali: number }[];
  /** Per day: leads and bookings. */
  harian: { tarikh: string; prospek: number; tempah: number }[];
}

const MY = 8 * 3_600_000;

/** Missed questions: the same words (case, spaces and punctuation aside) count as one, newest wording kept. */
function kumpulTerlepas(records: readonly ChatRecord[]): RingkasanJualan["terlepas"] {
  const ikut = new Map<string, RingkasanJualan["terlepas"][number]>();
  for (const r of [...records].reverse()) {
    if (!r.maklumatTiada) continue;
    const kunci = r.question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const ada = ikut.get(kunci);
    if (ada) ada.kali++;
    else ikut.set(kunci, { ts: r.ts, perkhidmatan: r.perkhidmatan ? PERKHIDMATAN[r.perkhidmatan] : null, soalan: r.question.slice(0, 300), kali: 1 });
  }
  return [...ikut.values()].sort((a, b) => b.kali - a.kali || b.ts.localeCompare(a.ts)).slice(0, 30);
}

export function ringkasJualan(records: readonly ChatRecord[], bilHari: number, now = new Date()): RingkasanJualan {
  const hingga = malaysiaDate(now);
  const dari = malaysiaDate(new Date(now.getTime() - (bilHari - 1) * 86_400_000));
  // The bot's own follow-ups are counted from the follow-up list (src/susul.ts), not here.
  const dalam = records.filter((r) => !r.error && !r.susulanAuto && (() => { const d = malaysiaDate(r.ts); return d >= dari && d <= hingga; })());
  const chats = new Map<string, ChatRecord[]>();
  for (const r of dalam) chats.set(r.conversationId, [...(chats.get(r.conversationId) ?? []), r]);

  const perkhidmatan = new Map<Perkhidmatan, { prospek: number; tempah: number }>();
  const pakej = new Map<string, { ditawar: number; tempah: number }>();
  const ikutJam = Array<number>(24).fill(0);
  const ikutHari = Array<number>(7).fill(0);
  const harian = new Map<string, { prospek: number; tempah: number }>();
  for (let d = 0; d < bilHari; d++) harian.set(malaysiaDate(new Date(now.getTime() - (bilHari - 1 - d) * 86_400_000)), { prospek: 0, tempah: 0 });
  let prospek = 0, tempah = 0, keStaf = 0;

  for (const chat of chats.values()) {
    const tags = [...new Set(chat.flatMap((r) => (r.perkhidmatan ? [r.perkhidmatan] : [])))] as Perkhidmatan[];
    const pakejDitawar = [...new Set(chat.flatMap((r) => (r.pakej ? [r.pakej] : [])))];
    const lead = tags.length > 0 || pakejDitawar.length > 0 || chat.some((r) => AGEN_JUALAN.has(r.agentId));
    if (!lead) continue;
    const jadi = chat.some(ditempah);
    prospek++;
    if (jadi) tempah++;
    if (!jadi && chat.some((r) => r.perluStaf)) keStaf++;
    for (const t of tags.length ? tags : ["lain" as const]) {
      const p = perkhidmatan.get(t) ?? { prospek: 0, tempah: 0 };
      p.prospek++;
      if (jadi) p.tempah++;
      perkhidmatan.set(t, p);
    }
    for (const id of pakejDitawar) {
      const p = pakej.get(id) ?? { ditawar: 0, tempah: 0 };
      p.ditawar++;
      if (jadi) p.tempah++;
      pakej.set(id, p);
    }
    const mula = new Date(Date.parse(chat[0]!.ts) + MY);
    ikutJam[mula.getUTCHours()]!++;
    ikutHari[(mula.getUTCDay() + 6) % 7]!++;
    const h = harian.get(malaysiaDate(chat[0]!.ts));
    if (h) {
      h.prospek++;
      if (jadi) h.tempah++;
    }
  }

  return {
    dari, hingga,
    perbualan: chats.size,
    prospek, tempah, takJadi: prospek - tempah,
    kadar: prospek ? Math.round((tempah / prospek) * 100) : null,
    keStaf,
    perkhidmatan: [...perkhidmatan].map(([id, p]) => ({ id, nama: PERKHIDMATAN[id], ...p })).sort((a, b) => Number(a.id === "lain") - Number(b.id === "lain") || b.prospek - a.prospek || b.tempah - a.tempah),
    ikutJam, ikutHari,
    pakej: [...pakej].map(([id, p]) => ({ id, ...p })).sort((a, b) => b.ditawar - a.ditawar),
    terlepas: kumpulTerlepas(dalam),
    harian: [...harian].map(([tarikh, h]) => ({ tarikh, ...h })),
  };
}
