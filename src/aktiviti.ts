import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";

// Who trained the bot, when, and what they put in: for the software owner only.
// One JSON line each, in the data folder. Staff questions to the Latih bot are kept short (300 characters).

export const JENIS_AKTIVITI = {
  tanya: "Tanya pembantu Latih bot",
  guna: "Guna cadangan pembantu",
  faq: "Edit FAQ",
  gaya: "Edit gaya balasan",
  pulih: "Pulihkan versi lama",
  harga: "Muat naik senarai harga",
  otak_tambah: "Tambah pelajaran Otak",
  otak_lulus: "Lulus pelajaran Otak",
  otak_tolak: "Tolak pelajaran Otak",
  otak_ubah: "Ubah pelajaran Otak",
  otak_padam: "Padam pelajaran Otak",
  otak_cadang: "Minta cadangan Otak",
  pakej: "Ubah pakej klinik",
  jualan: "Ubah tetapan jualan",
} as const;
export type JenisAktiviti = keyof typeof JENIS_AKTIVITI;

/** The kinds counted together on the owner's page. */
export const KUMPULAN: Record<JenisAktiviti, "tanya" | "kandungan" | "harga" | "otak"> = {
  tanya: "tanya", guna: "kandungan", faq: "kandungan", gaya: "kandungan", pulih: "kandungan", harga: "harga",
  otak_tambah: "otak", otak_lulus: "otak", otak_tolak: "otak", otak_ubah: "otak", otak_padam: "otak", otak_cadang: "otak",
  pakej: "kandungan", jualan: "kandungan",
};

export interface Aktiviti {
  ts: string;
  /** The account's username (stable) and name (as shown). */
  oleh: string;
  nama: string;
  cawangan: string;
  jenis: JenisAktiviti;
  /** What was put in, in a line or two. */
  ringkas: string;
  /** For edits: lines added and removed. */
  tambah?: number;
  buang?: number;
}

const MAX_RINGKAS = 300;
/** A year of activity is far below this; older lines are simply not read past it. */
const MAX_BACA_BYTES = 20 * 1024 * 1024;

export function catatAktiviti(path: string, a: Omit<Aktiviti, "ts">, now = new Date()): void {
  mkdirSync(dirname(path), { recursive: true });
  const baris: Aktiviti = { ts: now.toISOString(), ...a, ringkas: a.ringkas.replace(/\s+/g, " ").trim().slice(0, MAX_RINGKAS) };
  appendFileSync(path, `${JSON.stringify(baris)}\n`, { mode: 0o600 });
}

export function bacaAktiviti(path: string): Aktiviti[] {
  if (!existsSync(path)) return [];
  let teks = readFileSync(path, "utf8");
  if (statSync(path).size > MAX_BACA_BYTES) teks = teks.slice(-MAX_BACA_BYTES);
  return teks.split("\n").flatMap((line) => {
    try {
      const a = JSON.parse(line) as Aktiviti;
      return a && typeof a.ts === "string" && a.jenis in JENIS_AKTIVITI ? [a] : [];
    } catch {
      return [];
    }
  });
}

/** Lines added and removed between two texts, and the first lines added, for the summary. */
export function bezaBaris(lama: string, baru: string): { tambah: number; buang: number; contoh: string } {
  const kira = (teks: string) => {
    const m = new Map<string, number>();
    for (const l of teks.split("\n").map((x) => x.trim()).filter(Boolean)) m.set(l, (m.get(l) ?? 0) + 1);
    return m;
  };
  const a = kira(lama);
  const b = kira(baru);
  let tambah = 0;
  let buang = 0;
  const contoh: string[] = [];
  for (const [l, n] of b) {
    const lebih = n - (a.get(l) ?? 0);
    if (lebih > 0) {
      tambah += lebih;
      if (contoh.length < 2) contoh.push(l);
    }
  }
  for (const [l, n] of a) buang += Math.max(0, n - (b.get(l) ?? 0));
  return { tambah, buang, contoh: contoh.join(" · ") };
}

/** A day in Malaysia, YYYY-MM-DD. */
export function hariMalaysia(iso: string): string {
  return new Date(Date.parse(iso) + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export interface RingkasanOrang {
  oleh: string;
  nama: string;
  jumlah: number;
  ikut: Record<"tanya" | "kandungan" | "harga" | "otak", number>;
  hariAktif: number;
  barisTambah: number;
  terakhir: string;
}

export interface Ringkasan {
  dari: string;
  hingga: string;
  jumlah: number;
  orang: RingkasanOrang[];
  /** Every day in the range, oldest first, with each person's count. */
  hari: { tarikh: string; jumlah: number; ikutOrang: Record<string, number> }[];
  ikutJenis: Partial<Record<JenisAktiviti, number>>;
  /** Newest first. */
  senarai: Aktiviti[];
  rekodSejak: string | null;
}

/** The owner's summary of the last `bilHari` days (Malaysian days, today included), optionally for one branch. */
export function ringkasAktiviti(semua: Aktiviti[], bilHari: number, cawangan: string | null, now = new Date()): Ringkasan {
  const hingga = hariMalaysia(now.toISOString());
  const tarikh: string[] = [];
  for (let i = bilHari - 1; i >= 0; i--) tarikh.push(hariMalaysia(new Date(now.getTime() - i * 86_400_000).toISOString()));
  const dari = tarikh[0]!;
  const dalam = semua.filter((a) => {
    const h = hariMalaysia(a.ts);
    return h >= dari && h <= hingga && (!cawangan || a.cawangan === cawangan);
  });
  const orang = new Map<string, RingkasanOrang & { hari: Set<string> }>();
  const hari = new Map(tarikh.map((t) => [t, { tarikh: t, jumlah: 0, ikutOrang: {} as Record<string, number> }]));
  const ikutJenis: Partial<Record<JenisAktiviti, number>> = {};
  for (const a of dalam) {
    const o = orang.get(a.oleh) ?? { oleh: a.oleh, nama: a.nama, jumlah: 0, ikut: { tanya: 0, kandungan: 0, harga: 0, otak: 0 }, hariAktif: 0, barisTambah: 0, terakhir: a.ts, hari: new Set<string>() };
    o.jumlah++;
    o.ikut[KUMPULAN[a.jenis]]++;
    o.barisTambah += a.tambah ?? 0;
    o.hari.add(hariMalaysia(a.ts));
    if (a.ts >= o.terakhir) { o.terakhir = a.ts; o.nama = a.nama; }
    orang.set(a.oleh, o);
    const h = hari.get(hariMalaysia(a.ts));
    if (h) {
      h.jumlah++;
      h.ikutOrang[a.oleh] = (h.ikutOrang[a.oleh] ?? 0) + 1;
    }
    ikutJenis[a.jenis] = (ikutJenis[a.jenis] ?? 0) + 1;
  }
  return {
    dari, hingga, jumlah: dalam.length, ikutJenis,
    orang: [...orang.values()].map(({ hari: h, ...o }) => ({ ...o, hariAktif: h.size })).sort((a, b) => b.jumlah - a.jumlah || a.nama.localeCompare(b.nama)),
    hari: [...hari.values()],
    senarai: [...dalam].sort((a, b) => b.ts.localeCompare(a.ts)),
    rekodSejak: semua[0]?.ts ?? null,
  };
}
