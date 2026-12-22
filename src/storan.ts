import { existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, closeSync, renameSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { gzipSync } from "node:zlib";

// Storan & database: how big each kind of saved data is, how much disk the server has left, and a warning
// before anything grows big enough to slow the dashboard or fill the disk. Most data clears itself
// (pictures 7 days, inbox 60 days, message log 30 days); the chat log and the training log only grow,
// and are archived on the owner's say: old lines go to a compressed file in data/arkib/.

export type StatusStoran = "ok" | "amaran" | "kritikal";

const MB = 1024 * 1024;
const GB = 1024 * MB;

export interface ItemStoran {
  id: string;
  nama: string;
  /** What it is, in a few words. */
  apa: string;
  bait: number;
  fail: number;
  /** Warn at, and critical at (bytes). */
  had: { amaran: number; kritikal: number };
  status: StatusStoran;
  /** How it clears itself, when it does. */
  auto?: string;
  /** What to do when it is too big. */
  tindakan?: string;
  /** Old lines can be archived (chat log, training log). */
  arkib?: { sasaran: string; rekodSejak: string | null };
}

export interface LaporanStoran {
  masa: string;
  status: StatusStoran;
  cakera: { jumlah: number; bebas: number; status: StatusStoran } | null;
  jumlahData: number;
  item: ItemStoran[];
  /** Earlier archives, newest first. */
  arkib: { nama: string; bait: number; masa: string }[];
}

/** One branch's files, as the dashboard knows them (src/cawangan.ts laluan). */
export interface FailCawangan {
  id: string;
  nama: string;
  log: string;
  inbox: string;
  media: string;
}

/** Size and file count of a file or a folder (links are not followed). */
export function saiz(path: string): { bait: number; fail: number } {
  if (!existsSync(path)) return { bait: 0, fail: 0 };
  const st = lstatSync(path);
  if (st.isSymbolicLink()) return { bait: 0, fail: 0 };
  if (!st.isDirectory()) return { bait: st.size, fail: 1 };
  let bait = 0;
  let fail = 0;
  for (const nama of readdirSync(path)) {
    const s = saiz(join(path, nama));
    bait += s.bait;
    fail += s.fail;
  }
  return { bait, fail };
}

const tahap = (bait: number, had: { amaran: number; kritikal: number }): StatusStoran =>
  bait >= had.kritikal ? "kritikal" : bait >= had.amaran ? "amaran" : "ok";
const PANGKAT: Record<StatusStoran, number> = { ok: 0, amaran: 1, kritikal: 2 };
const paling = (a: StatusStoran, b: StatusStoran): StatusStoran => (PANGKAT[a] >= PANGKAT[b] ? a : b);

/** The time of a JSON-lines file's first record: how far back it goes. */
function rekodPertama(path: string): string | null {
  if (!existsSync(path)) return null;
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(64 * 1024);
    const n = readSync(fd, buf, 0, buf.length, 0);
    for (const line of buf.subarray(0, n).toString("utf8").split("\n")) {
      try {
        const ts = (JSON.parse(line) as { ts?: unknown }).ts;
        if (typeof ts === "string") return ts;
      } catch {
        // A cut-off line: try the next.
      }
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

// Limits: the dashboard holds the whole chat log in memory and rewrites the inbox on each change; the
// message and training logs are read only up to 30 and 20 MB.
export const HAD = {
  log: { amaran: 100 * MB, kritikal: 250 * MB },
  inbox: { amaran: 30 * MB, kritikal: 80 * MB },
  media: { amaran: 1 * GB, kritikal: 3 * GB },
  logMesej: { amaran: 20 * MB, kritikal: 30 * MB },
  aktiviti: { amaran: 10 * MB, kritikal: 20 * MB },
  /** Disk: by free space left. */
  cakeraBebas: { amaran: 5 * GB, kritikal: 2 * GB },
};

export function semakStoran(dataDir: string, cawangan: FailCawangan[], now = new Date()): LaporanStoran {
  const item: ItemStoran[] = [];
  const tambah = (i: Omit<ItemStoran, "bait" | "fail" | "status">, path: string) => {
    const s = saiz(path);
    item.push({ ...i, ...s, status: tahap(s.bait, i.had) });
  };
  const banyak = cawangan.length > 1;
  for (const c of cawangan) {
    const ikut = banyak ? ` (${c.nama})` : "";
    tambah({
      id: `log:${c.id}`, nama: `Log chat${ikut}`, apa: "Setiap soalan dan jawapan bot, untuk Ringkasan, Analisis dan Laporan kos.", had: HAD.log,
      tindakan: "Arkibkan bulan lama. Dashboard jadi perlahan jika fail ini terlalu besar.",
      arkib: { sasaran: `log:${c.id}`, rekodSejak: rekodPertama(c.log) },
    }, c.log);
    tambah({ id: `inbox:${c.id}`, nama: `Peti masuk${ikut}`, apa: "Chat WhatsApp untuk staf.", had: HAD.inbox, auto: "Chat senyap lebih 60 hari dibuang sendiri." }, c.inbox);
    tambah({ id: `media:${c.id}`, nama: `Gambar & pelekat chat${ikut}`, apa: "Gambar daripada pesakit dan staf.", had: HAD.media, auto: "Dibuang sendiri selepas 7 hari." }, c.media);
  }
  const logMesej = join(dataDir, "log-mesej.jsonl");
  tambah({ id: "log-mesej", nama: "Log mesej", apa: "Status setiap mesej WhatsApp masuk dan keluar.", had: HAD.logMesej, auto: "Lebih 30 hari dibuang sendiri." }, logMesej);
  const aktiviti = join(dataDir, "aktiviti-latih.jsonl");
  tambah({
    id: "aktiviti", nama: "Aktiviti latih bot", apa: "Siapa latih bot dan apa yang dimasukkan.", had: HAD.aktiviti,
    tindakan: "Arkibkan bulan lama.", arkib: { sasaran: "aktiviti", rekodSejak: rekodPertama(aktiviti) },
  }, aktiviti);
  tambah({ id: "pelekat", nama: "Pelekat klinik", apa: "Pelekat simpanan staf.", had: { amaran: 50 * MB, kritikal: 100 * MB }, auto: "Paling banyak 60." }, join(dataDir, "pelekat"));
  tambah({ id: "arkib", nama: "Arkib", apa: "Data lama yang sudah diarkibkan (dimampatkan).", had: { amaran: 2 * GB, kritikal: 5 * GB }, tindakan: "Muat turun dari server dan simpan di tempat lain jika terlalu besar." }, join(dataDir, "arkib"));

  const jumlahData = saiz(dataDir).bait;
  const dikira = item.reduce((s, i) => s + i.bait, 0);
  item.push({
    id: "lain", nama: "Lain-lain", apa: "FAQ, versi lama, Otak bot, akaun, jadual doktor, analisis.", bait: Math.max(0, jumlahData - dikira), fail: 0,
    had: { amaran: 200 * MB, kritikal: 500 * MB }, status: "ok", auto: "Versi lama, analisis dan Otak bot ada had sendiri.",
  });

  let cakera: LaporanStoran["cakera"] = null;
  try {
    const fs = statfsSync(dataDir);
    const bebas = fs.bavail * fs.bsize;
    const jumlah = fs.blocks * fs.bsize;
    // Free space: below 5 GB (or 15%) a warning, below 2 GB (or 5%) critical.
    const status: StatusStoran = bebas < HAD.cakeraBebas.kritikal || bebas < jumlah * 0.05 ? "kritikal"
      : bebas < HAD.cakeraBebas.amaran || bebas < jumlah * 0.15 ? "amaran" : "ok";
    cakera = { jumlah, bebas, status };
  } catch {
    cakera = null;
  }

  const arkibDir = join(dataDir, "arkib");
  const arkib = existsSync(arkibDir)
    ? readdirSync(arkibDir).filter((n) => n.endsWith(".gz")).map((n) => {
      const st = statSync(join(arkibDir, n));
      return { nama: n, bait: st.size, masa: st.mtime.toISOString() };
    }).sort((a, b) => b.masa.localeCompare(a.masa))
    : [];

  const status = [cakera?.status ?? "ok", ...item.map((i) => i.status)].reduce(paling, "ok" as StatusStoran);
  return { masa: now.toISOString(), status, cakera, jumlahData, item, arkib };
}

/** Moves the lines of a JSON-lines log older than `sebelum` into a compressed file in `arkibDir`, named by the Malaysian date.
 *  Lines the WhatsApp service appends meanwhile are kept. Returns how many lines went, and the archive's name. */
export function arkibkan(path: string, arkibDir: string, sebelum: Date, now = new Date()): { dipindah: number; kekal: number; fail: string | null } {
  if (!existsSync(path)) return { dipindah: 0, kekal: 0, fail: null };
  const asal = readFileSync(path);
  const akhir = asal.lastIndexOf(0x0a) + 1;
  const lama: string[] = [];
  const baru: string[] = [];
  for (const line of asal.subarray(0, akhir).toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    let ts = "";
    try {
      ts = String((JSON.parse(line) as { ts?: unknown }).ts ?? "");
    } catch {
      // A damaged line stays where it is.
    }
    (ts && Date.parse(ts) < sebelum.getTime() ? lama : baru).push(line);
  }
  if (!lama.length) return { dipindah: 0, kekal: baru.length, fail: null };
  mkdirSync(arkibDir, { recursive: true, mode: 0o700 });
  const nama = `${basename(path).replace(/\.jsonl$/, "")}-sebelum-${new Date(sebelum.getTime() + 8 * 3_600_000).toISOString().slice(0, 10)}-${now.toISOString().replace(/[:.]/g, "-")}.jsonl.gz`;
  writeFileSync(join(arkibDir, nama), gzipSync(`${lama.join("\n")}\n`), { mode: 0o600 });
  // The newer lines, plus whatever came in while this ran (and a line cut off at the end).
  const tmp = `${path}.arkib-tmp`;
  const kemudian = readFileSync(path).subarray(akhir);
  writeFileSync(tmp, Buffer.concat([Buffer.from(baru.length ? `${baru.join("\n")}\n` : ""), kemudian]), { mode: 0o600 });
  const lagi = readFileSync(path).subarray(akhir + kemudian.length);
  if (lagi.length) writeFileSync(tmp, Buffer.concat([readFileSync(tmp), lagi]), { mode: 0o600 });
  renameSync(tmp, path);
  return { dipindah: lama.length, kekal: baru.length, fail: nama };
}
