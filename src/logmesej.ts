import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync, renameSync } from "node:fs";

// Log mesej: every WhatsApp message in and out, with what became of it: received, sent, delivered, read,
// failed or blocked, and why. The WhatsApp service writes it; the dashboard's "Log mesej" page reads it.
// It holds who and what kind, never what a message says: the text stays in the inbox.

export const DEFAULT_LOG_MESEJ = "data/log-mesej.jsonl";
/** Lines older than this are dropped when the file is tidied. */
export const SIMPAN_HARI = 30;
const MAX_BACA = 30 * 1024 * 1024;

export type StatusMesej = "diterima" | "dihantar" | "sampai" | "dibaca" | "gagal" | "disekat";
export const STATUS_MESEJ: readonly StatusMesej[] = ["diterima", "dihantar", "sampai", "dibaca", "gagal", "disekat"];

/** One message, as first seen: a patient's message received, or one sent (or not sent) to a patient. */
export interface RekodMesej {
  ts: string;
  /** Branch id. */
  cawangan: string;
  arah: "masuk" | "keluar";
  /** The patient's number or username id; "" when not known (a webhook refused before it was read). */
  telefon: string;
  /** The patient's WhatsApp name, for messages in. */
  nama?: string;
  /** WhatsApp's type: text, image, sticker, reaction, template, webhook… */
  jenis: string;
  oleh?: "pesakit" | "bot" | "staf" | "templat";
  status: StatusMesej;
  /** WhatsApp's message id: later news (receipts, failures) is matched by it. */
  waId?: string;
  /** Meta's error code, when there is one. */
  kod?: number;
  /** Why it failed or was blocked, in a few words. Never the message's text. */
  sebab?: string;
}

/** Later news about a message already in the log: a receipt from WhatsApp, or a failure. */
export interface KemasMesej {
  ts: string;
  kemas: true;
  waId: string;
  status: StatusMesej;
  kod?: number;
  sebab?: string;
}

type Baris = RekodMesej | KemasMesej;

// Meta's error codes (developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes), in plain words.
const SEBAB_KOD: Record<number, string> = {
  0: "Token Meta tidak sah",
  3: "App Meta tiada kebenaran",
  10: "Kebenaran Meta tidak cukup",
  100: "Data yang dihantar ke Meta salah",
  190: "Token Meta tamat atau tidak sah",
  368: "Akaun disekat sementara oleh Meta (polisi)",
  130429: "Had kadar API Meta",
  130472: "Meta uji: nombor ini dalam eksperimen",
  130497: "Meta tak benarkan mesej ke negara ini",
  131000: "Ralat Meta, cuba lagi",
  131005: "Akses ditolak oleh Meta",
  131008: "Data wajib tiada",
  131009: "Nilai parameter salah",
  131016: "Perkhidmatan Meta tergendala",
  131021: "Penerima sama dengan nombor klinik",
  131026: "Tak sampai: nombor tiada WhatsApp, pesakit sekat klinik, atau app terlalu lama",
  131031: "Akaun WhatsApp Business dikunci",
  131042: "Masalah bayaran akaun Meta",
  131045: "Sijil nombor telefon salah",
  131047: "Lebih 24 jam sejak pesakit mesej: perlu templat",
  131048: "Had spam: terlalu ramai sekat atau lapor",
  131049: "Meta tahan mesej ini (had ekosistem)",
  131050: "Pesakit pilih tak terima mesej pemasaran",
  131051: "Jenis mesej tidak disokong",
  131052: "Media pesakit tak dapat dimuat turun",
  131053: "Media tak dapat dimuat naik ke Meta",
  131056: "Terlalu banyak mesej ke nombor yang sama",
  131057: "Akaun dalam penyelenggaraan Meta",
  132000: "Bilangan isi templat salah",
  132001: "Templat tiada atau belum lulus",
  132005: "Teks templat terlalu panjang",
  132007: "Templat langgar polisi",
  132012: "Format isi templat salah",
  132015: "Templat dijeda",
  132016: "Templat dimatikan",
  133010: "Nombor klinik belum didaftar dengan Meta",
};

/** Codes for a message that WhatsApp or the patient held back, rather than one that broke. */
const KOD_DISEKAT = new Set([368, 130429, 130472, 130497, 131026, 131031, 131047, 131048, 131049, 131050, 131056]);

export function statusUntukKod(kod: number | undefined): "gagal" | "disekat" {
  return kod !== undefined && KOD_DISEKAT.has(kod) ? "disekat" : "gagal";
}

export function sebabUntukKod(kod: number | undefined, tajuk?: string): string {
  if (kod !== undefined && SEBAB_KOD[kod]) return SEBAB_KOD[kod]!;
  return (tajuk ?? "").replace(/\s+/g, " ").trim().slice(0, 160) || "Ralat tidak diketahui";
}

/** Meta refused a call to the Graph API: its HTTP status and, when it said, its error code and title. */
export class RalatWhatsApp extends Error {
  readonly http: number;
  readonly kod?: number;
  readonly tajuk?: string;
  constructor(apa: string, http: number, detail: string) {
    super(`${apa} (${http}): ${detail.slice(0, 300)}`);
    this.name = "RalatWhatsApp";
    this.http = http;
    try {
      const e = (JSON.parse(detail) as { error?: { code?: unknown; message?: unknown; error_data?: { details?: unknown } } })?.error;
      if (typeof e?.code === "number") this.kod = e.code;
      const tajuk = typeof e?.error_data?.details === "string" ? e.error_data.details : typeof e?.message === "string" ? e.message : undefined;
      if (tajuk) this.tajuk = tajuk.slice(0, 300);
    } catch {
      // Not JSON: the code stays unknown.
    }
  }
}

/** What a failed send becomes in the log: failed or blocked, Meta's code, and why. */
export function nilaiRalat(error: unknown): { status: "gagal" | "disekat"; kod?: number; sebab: string } {
  if (error instanceof RalatWhatsApp) {
    return { status: statusUntukKod(error.kod), ...(error.kod !== undefined ? { kod: error.kod } : {}), sebab: sebabUntukKod(error.kod, error.tajuk ?? `HTTP ${error.http}`) };
  }
  const mesej = error instanceof Error ? error.message : String(error);
  if (/timeout|aborted/i.test(mesej)) return { status: "gagal", sebab: "Meta tidak menjawab (tamat masa)" };
  return { status: "gagal", sebab: /fetch failed|ENOTFOUND|ECONN/i.test(mesej) ? "Tak dapat sambung ke Meta" : "Ralat semasa menghantar" };
}

/** A receipt from WhatsApp, as Meta sends it in the webhook. */
export interface ResitWhatsApp {
  id: string;
  status: string;
  /** The patient. */
  penerima?: string;
  /** Meta's phone number ID of the clinic number: picks the branch. */
  keNombor?: string;
  kod?: number;
  tajuk?: string;
}

/** A receipt as news for the log: sent, delivered, read, or failed / blocked with why. Null for other statuses. */
export function kemasDariResit(r: ResitWhatsApp, now = new Date()): KemasMesej | null {
  const ts = now.toISOString();
  if (r.status === "sent") return { ts, kemas: true, waId: r.id, status: "dihantar" };
  if (r.status === "delivered") return { ts, kemas: true, waId: r.id, status: "sampai" };
  if (r.status === "read") return { ts, kemas: true, waId: r.id, status: "dibaca" };
  if (r.status === "failed") {
    return { ts, kemas: true, waId: r.id, status: statusUntukKod(r.kod), ...(r.kod !== undefined ? { kod: r.kod } : {}), sebab: sebabUntukKod(r.kod, r.tajuk) };
  }
  return null;
}

/** Appends to the log file. Never throws: a log that cannot be written must not stop a message. */
export class LogMesej {
  readonly path: string;
  private readonly now: () => Date;
  constructor(path: string, now: () => Date = () => new Date()) {
    this.path = path;
    this.now = now;
  }

  private tulis(baris: Baris): void {
    try {
      appendFileSync(this.path, `${JSON.stringify(baris)}\n`, { mode: 0o600 });
    } catch (error) {
      console.error(`Message log not written: ${error instanceof Error ? error.message : error}`);
    }
  }

  catat(r: Omit<RekodMesej, "ts">): void {
    const rekod: RekodMesej = { ts: this.now().toISOString(), ...r };
    if (rekod.nama) rekod.nama = rekod.nama.slice(0, 80);
    if (rekod.sebab) rekod.sebab = rekod.sebab.slice(0, 200);
    this.tulis(rekod);
  }

  kemas(waId: string, status: StatusMesej, sebab?: string, kod?: number): void {
    this.tulis({ ts: this.now().toISOString(), kemas: true, waId, status, ...(kod !== undefined ? { kod } : {}), ...(sebab ? { sebab: sebab.slice(0, 200) } : {}) });
  }

  resit(r: ResitWhatsApp): void {
    const k = kemasDariResit(r, this.now());
    if (k) this.tulis(k);
  }

  /** Drops lines older than SIMPAN_HARI days, once the file has grown past a few MB. */
  pangkas(simpanHari = SIMPAN_HARI): void {
    try {
      if (!existsSync(this.path) || statSync(this.path).size < 4 * 1024 * 1024) return;
      const had = this.now().getTime() - simpanHari * 86_400_000;
      const kekal = readFileSync(this.path, "utf8").split("\n").filter((l) => {
        if (!l.trim()) return false;
        try {
          return Date.parse((JSON.parse(l) as Baris).ts) >= had;
        } catch {
          return false;
        }
      });
      const tmp = `${this.path}.tmp`;
      writeFileSync(tmp, kekal.length ? `${kekal.join("\n")}\n` : "", { mode: 0o600 });
      renameSync(tmp, this.path);
    } catch (error) {
      console.error(`Message log not tidied: ${error instanceof Error ? error.message : error}`);
    }
  }
}

export function bacaLogMesej(path: string): Baris[] {
  if (!existsSync(path)) return [];
  let teks = readFileSync(path, "utf8");
  if (teks.length > MAX_BACA) teks = teks.slice(teks.indexOf("\n", teks.length - MAX_BACA) + 1);
  const baris: Baris[] = [];
  for (const l of teks.split("\n")) {
    if (!l.trim()) continue;
    try {
      const b = JSON.parse(l) as Baris;
      if (typeof b?.ts === "string") baris.push(b);
    } catch {
      // A half-written line: skipped.
    }
  }
  return baris;
}

/** A message with all its news put together: where it stands now, and when each tick came. */
export interface MesejLog extends RekodMesej {
  /** When it reached the patient's phone, and when they read it. */
  sampaiPada?: string;
  dibacaPada?: string;
}

const PANGKAT: Record<StatusMesej, number> = { diterima: 0, dihantar: 1, sampai: 2, dibaca: 3, gagal: 4, disekat: 4 };

export interface RingkasanLogMesej {
  dari: string;
  hingga: string;
  jumlah: { semua: number; masuk: number; keluar: number; sampai: number; dibaca: number; gagal: number; disekat: number };
  /** The newest message in, and out, in the period: shows whether WhatsApp is still flowing. */
  terakhirMasuk: string | null;
  terakhirKeluar: string | null;
  /** Messages per day, by how they ended. */
  hari: { tarikh: string; masuk: number; keluar: number; gagal: number; disekat: number }[];
  /** Why messages failed or were blocked, most common first. */
  sebab: { sebab: string; status: "gagal" | "disekat"; kod?: number; bil: number }[];
  /** Newest first. */
  senarai: MesejLog[];
}

const hariMy = (iso: string): string => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 10);

/** Puts each message together with its news, for one branch (or all, with null), over the last `bilHari` days. */
export function ringkasLogMesej(semua: Baris[], bilHari: number, cawangan: string | null, now = new Date()): RingkasanLogMesej {
  const mula = now.getTime() - bilHari * 86_400_000;
  const ikutWaId = new Map<string, MesejLog>();
  const mesej: MesejLog[] = [];
  for (const b of semua) {
    if ("kemas" in b) {
      const m = ikutWaId.get(b.waId);
      if (!m) continue;
      if (b.status === "sampai") m.sampaiPada ??= b.ts;
      if (b.status === "dibaca") { m.dibacaPada ??= b.ts; m.sampaiPada ??= b.ts; }
      // Ticks only move forward; a failure stays a failure.
      if (PANGKAT[b.status] > PANGKAT[m.status]) {
        m.status = b.status;
        if (b.kod !== undefined) m.kod = b.kod;
        if (b.sebab) m.sebab = b.sebab;
      }
      continue;
    }
    const m: MesejLog = { ...b };
    mesej.push(m);
    if (m.waId) ikutWaId.set(m.waId, m);
  }
  const dalam = mesej.filter((m) => Date.parse(m.ts) >= mula && (cawangan === null || m.cawangan === cawangan));
  const jumlah = { semua: dalam.length, masuk: 0, keluar: 0, sampai: 0, dibaca: 0, gagal: 0, disekat: 0 };
  const hari = new Map<string, { tarikh: string; masuk: number; keluar: number; gagal: number; disekat: number }>();
  const sebab = new Map<string, { sebab: string; status: "gagal" | "disekat"; kod?: number; bil: number }>();
  let terakhirMasuk: string | null = null;
  let terakhirKeluar: string | null = null;
  for (const m of dalam) {
    const h = hariMy(m.ts);
    const sehari = hari.get(h) ?? { tarikh: h, masuk: 0, keluar: 0, gagal: 0, disekat: 0 };
    hari.set(h, sehari);
    if (m.arah === "masuk" && m.telefon) { jumlah.masuk++; sehari.masuk++; if (!terakhirMasuk || m.ts > terakhirMasuk) terakhirMasuk = m.ts; }
    if (m.arah === "keluar") { jumlah.keluar++; sehari.keluar++; if (m.status !== "gagal" && m.status !== "disekat" && (!terakhirKeluar || m.ts > terakhirKeluar)) terakhirKeluar = m.ts; }
    if (m.status === "sampai") jumlah.sampai++;
    if (m.status === "dibaca") jumlah.dibaca++;
    if (m.status === "gagal" || m.status === "disekat") {
      jumlah[m.status]++;
      sehari[m.status]++;
      const kunci = `${m.status}|${m.sebab ?? ""}`;
      const s = sebab.get(kunci) ?? { sebab: m.sebab ?? "Ralat tidak diketahui", status: m.status, ...(m.kod !== undefined ? { kod: m.kod } : {}), bil: 0 };
      s.bil++;
      sebab.set(kunci, s);
    }
  }
  // Every day in the period, quiet ones too, so the chart has no gaps.
  const senaraiHari = [];
  for (let i = bilHari - 1; i >= 0; i--) {
    const t = hariMy(new Date(now.getTime() - i * 86_400_000).toISOString());
    senaraiHari.push(hari.get(t) ?? { tarikh: t, masuk: 0, keluar: 0, gagal: 0, disekat: 0 });
  }
  return {
    dari: new Date(mula).toISOString(),
    hingga: now.toISOString(),
    jumlah,
    terakhirMasuk,
    terakhirKeluar,
    hari: senaraiHari,
    sebab: [...sebab.values()].sort((a, b) => b.bil - a.bil),
    senarai: dalam.sort((a, b) => b.ts.localeCompare(a.ts)),
  };
}
