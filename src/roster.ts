import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import ExcelJS from "exceljs";

// The doctor roster: who is on duty, by date. It comes from KlinikOS (its read-only website
// roster feed, GET /api/public/v1/website-roster with a kow_ token) or from the roster Excel
// that KlinikOS downloads, uploaded on the dashboard. Each month is replaced whole by the
// newest source that has it, so a published KlinikOS month wins over an older upload.

export const DEFAULT_ROSTER_PATH = "data/roster.json";

export interface Syif {
  /** YYYY-MM-DD, Malaysia time. */
  tarikh: string;
  /** HH:MM, 24-hour. */
  mula: string;
  tamat: string;
  /** AM, PM, FULL or ON, as KlinikOS calls them. */
  syif: string;
  /** The doctor's name as patients know it (the roster name), e.g. "Dr Paan". */
  doktor: string;
  /** Full name, when it differs from the roster name. */
  namaPenuh?: string;
  locum: boolean;
  sumber: "klinikos" | "muat-naik";
}

export interface Roster {
  syif: Syif[];
  klinikos?: { masa: string };
  muatNaik?: { masa: string; oleh: string; fail: string };
}

const TAHAN_HARI = 62;

export function loadRoster(path = DEFAULT_ROSTER_PATH): Roster {
  if (!existsSync(path)) return { syif: [] };
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as Roster;
    return Array.isArray(data?.syif) ? data : { syif: [] };
  } catch {
    return { syif: [] };
  }
}

export function saveRoster(path: string, roster: Roster): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(roster, null, 1));
  renameSync(tmp, path);
}

/** Reads the roster again only when the file changes (the dashboard writes it, the bot reads it). */
export function rosterReader(path = DEFAULT_ROSTER_PATH): () => Roster {
  let cache = { key: "", roster: { syif: [] } as Roster };
  return () => {
    if (!existsSync(path)) return { syif: [] };
    const stamp = statSync(path);
    const key = `${stamp.mtimeMs}:${stamp.size}`;
    if (key !== cache.key) cache = { key, roster: loadRoster(path) };
    return cache.roster;
  };
}

/** Puts new shifts in: every month they cover is replaced whole. Old months drop off. */
export function gabung(lama: Syif[], baru: Syif[], now = new Date()): Syif[] {
  const bulan = new Set(baru.map((s) => s.tarikh.slice(0, 7)));
  const had = tarikhMalaysia(new Date(now.getTime() - TAHAN_HARI * 86_400_000));
  return [...lama.filter((s) => !bulan.has(s.tarikh.slice(0, 7))), ...baru]
    .filter((s) => s.tarikh >= had)
    .sort((a, b) => (a.tarikh + a.mula + a.doktor).localeCompare(b.tarikh + b.mula + b.doktor));
}

export function tarikhMalaysia(d: Date): string {
  return new Date(d.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

function tambahHari(tarikh: string, hari: number): string {
  return new Date(Date.parse(`${tarikh}T00:00:00Z`) + hari * 86_400_000).toISOString().slice(0, 10);
}

// ---------- KlinikOS ----------

export interface KlinikOSOptions {
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
  now?: Date;
}

/** The published shifts from KlinikOS, from the start of this month for 62 days. */
export async function ambilKlinikOS(options: KlinikOSOptions): Promise<Syif[]> {
  return (await ambilKlinikOSIkutCawangan(options)).flatMap((k) => k.syif);
}

/** The feed's shifts grouped by KlinikOS branch (its id and code). */
export async function ambilKlinikOSIkutCawangan({ url, token, fetchImpl = fetch, now = new Date() }: KlinikOSOptions): Promise<{ id: string; kod: string; syif: Syif[] }[]> {
  const from = `${tarikhMalaysia(now).slice(0, 7)}-01`;
  const to = tambahHari(from, 61);
  const endpoint = `${url.replace(/\/+$/, "")}/api/public/v1/website-roster?from=${from}&to=${to}`;
  const res = await fetchImpl(endpoint, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 401) throw new Error("Token KlinikOS salah atau sudah dibatalkan.");
  if (!res.ok) throw new Error(`KlinikOS membalas ${res.status}.`);
  const body = (await res.json()) as { data?: { shifts?: unknown[] } };
  const shifts = Array.isArray(body?.data?.shifts) ? body.data.shifts : [];
  const out = new Map<string, { id: string; kod: string; syif: Syif[] }>();
  for (const raw of shifts) {
    const s = raw as Record<string, unknown>;
    const id = String(s.branchId ?? "");
    const kumpulan = out.get(id) ?? { id, kod: String(s.branchCode ?? ""), syif: [] };
    out.set(id, kumpulan);
    const tarikh = String(s.date ?? "");
    const penuh = String(s.doctorName ?? "").trim();
    const alias = String(s.doctorAlias ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tarikh) || (!penuh && !alias)) continue;
    const locum = s.isLocum === true;
    const doktor = namaDoktor(alias || penuh, locum);
    kumpulan.syif.push({
      tarikh,
      mula: jam(String(s.startTime ?? "")) ?? "",
      tamat: jam(String(s.endTime ?? "")) ?? "",
      syif: String(s.shift ?? "").toUpperCase(),
      doktor,
      ...(penuh && penuh !== doktor && !locum ? { namaPenuh: penuh } : {}),
      locum,
      sumber: "klinikos",
    });
  }
  return [...out.values()];
}

/** Fetches KlinikOS and saves what it has, each branch's shifts in its own roster file. A shift whose branch
 *  matches no target goes to the first (the main branch). Months KlinikOS has not published keep their upload. */
export async function segerakKlinikOS(sasaran: string | { path: string; kod?: string }[], options: KlinikOSOptions): Promise<number> {
  const senarai = typeof sasaran === "string" ? [{ path: sasaran }] : sasaran;
  const kumpulan = await ambilKlinikOSIkutCawangan(options);
  const now = options.now ?? new Date();
  const ikutPath = new Map<string, Syif[]>(senarai.slice(0, 1).map((t) => [t.path, []]));
  for (const k of kumpulan) {
    const sama = (kod?: string) => Boolean(kod) && [k.id, k.kod].some((x) => x && x.toLowerCase() === kod!.toLowerCase());
    const t = senarai.find((x) => sama(x.kod)) ?? senarai[0]!;
    ikutPath.set(t.path, [...(ikutPath.get(t.path) ?? []), ...k.syif]);
  }
  let jumlah = 0;
  for (const [path, baru] of ikutPath) {
    const roster = loadRoster(path);
    saveRoster(path, { ...roster, syif: gabung(roster.syif, baru, now), klinikos: { masa: now.toISOString() } });
    jumlah += baru.length;
  }
  return jumlah;
}

// ---------- Uploaded Excel (KlinikOS "Download" of the doctor roster) ----------

const LALAI: Record<string, [string, string]> = { AM: ["08:00", "15:00"], PM: ["15:00", "22:00"], FULL: ["08:00", "22:00"] };

function jam(text: string): string | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(text.trim());
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
}

/** "8am", "5pm", "08:00", "17:30" → "HH:MM". */
function jamBebas(text: string): string | null {
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i.exec(text.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const ampm = m[3]?.toLowerCase();
  if (ampm === "pm" && h < 12) h += 12;
  if (ampm === "am" && h === 12) h = 0;
  if (h > 24) return null;
  return `${String(h).padStart(2, "0")}:${m[2] ?? "00"}`;
}

function namaDoktor(nama: string, locum: boolean): string {
  const bersih = nama.replace(/\s+/g, " ").trim();
  const dalam = /^Dr\.?\s*LOCUM\s*\(([^)]*)\)$/i.exec(bersih);
  if (dalam) {
    const n = dalam[1].trim();
    return !n || /^unassigned$/i.test(n) ? "Doktor locum" : `Dr ${titleCase(n)} (locum)`;
  }
  if (locum && !/locum/i.test(bersih)) return `${bersih} (locum)`;
  return bersih;
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s(])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());
}

function teksSel(value: ExcelJS.CellValue): string {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    if ("richText" in value) return value.richText.map((r) => r.text).join("");
    if ("text" in value) return String(value.text);
    if ("result" in value) return teksSel(value.result as ExcelJS.CellValue);
  }
  return String(value);
}

function tarikhSel(value: ExcelJS.CellValue): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const t = teksSel(value).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
}

/** One cell, e.g. "Dr Paan · FULL", "Dr Noor Farihah 8am-5pm", "Dr LOCUM (NUR SYUHADA) 5pm-10pm". */
function bacaSel(teks: string, lajur: "AM" | "PM", tarikh: string, masa: Record<string, [string, string]>, namaPenuh: Map<string, string>): Syif[] {
  const out: Syif[] = [];
  for (const baris of teks.split(/\r?\n/)) {
    let t = baris.replace(/\s+/g, " ").trim();
    if (!t || t === "-") continue;
    let syif: string = lajur;
    const full = /\s*[·•|-]\s*FULL$/i.exec(t);
    if (full) {
      syif = "FULL";
      t = t.slice(0, full.index).trim();
    }
    let [mula, tamat] = masa[syif] ?? LALAI[syif];
    const julat = /\s+(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?)\s*[-–]\s*(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?)$/i.exec(t);
    if (julat) {
      const a = jamBebas(julat[1]);
      const b = jamBebas(julat[2]);
      if (a && b) {
        [mula, tamat] = [a, b];
        t = t.slice(0, julat.index).trim();
      }
    }
    const locum = /\blocum\b/i.test(t);
    const doktor = namaDoktor(t, locum);
    const penuh = namaPenuh.get(t.toLowerCase());
    out.push({ tarikh, mula, tamat, syif, doktor, ...(penuh && penuh !== doktor ? { namaPenuh: penuh } : {}), locum, sumber: "muat-naik" });
  }
  return out;
}

/** Reads the doctor roster Excel that KlinikOS downloads: DAY | DATE | AM | PM. */
export async function bacaExcelRoster(data: Buffer): Promise<Syif[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(data as unknown as ArrayBuffer);

  // The setup sheet, when there is one: shift hours and roster name → full name.
  const masa: Record<string, [string, string]> = { ...LALAI };
  const namaPenuh = new Map<string, string>();
  for (const sheet of workbook.worksheets) {
    let dalamNama = false;
    sheet.eachRow((row) => {
      const a = teksSel(row.getCell(1).value).trim();
      const b = teksSel(row.getCell(2).value).trim();
      const c = teksSel(row.getCell(3).value).trim();
      if (/^(AM|PM|FULL|ON)$/i.test(a) && jam(b) && jam(c)) masa[a.toUpperCase()] = [jam(b)!, jam(c)!];
      if (/^roster name$/i.test(a)) dalamNama = true;
      else if (/^active locum$/i.test(a)) dalamNama = false;
      else if (dalamNama && a && c) namaPenuh.set(a.toLowerCase(), c);
    });
  }

  const out: Syif[] = [];
  for (const sheet of workbook.worksheets) {
    let lajur: { tarikh: number; am: number; pm: number } | null = null;
    let semasa: string | null = null;
    sheet.eachRow((row) => {
      // A FULL shift is one cell merged across AM and PM: read it once, from its first cell.
      const sel = (i: number) => {
        const cell = row.getCell(i);
        return cell.isMerged && cell.master !== cell ? "" : teksSel(cell.value).trim();
      };
      if (!lajur) {
        const kepala: Record<string, number> = {};
        row.eachCell((cell, i) => {
          kepala[teksSel(cell.value).trim().toUpperCase()] = i;
        });
        if (kepala.DATE && kepala.AM) lajur = { tarikh: kepala.DATE, am: kepala.AM, pm: kepala.PM ?? 0 };
        return;
      }
      const tarikh = tarikhSel(row.getCell(lajur.tarikh).value);
      if (tarikh) semasa = tarikh;
      else if (teksSel(row.getCell(lajur.tarikh).value).trim()) return; // a note row, not a date
      if (!semasa) return;
      out.push(...bacaSel(sel(lajur.am), "AM", semasa, masa, namaPenuh));
      if (lajur.pm) out.push(...bacaSel(sel(lajur.pm), "PM", semasa, masa, namaPenuh));
    });
  }
  const dilihat = new Set<string>();
  return out.filter((s) => {
    const k = `${s.tarikh}|${s.mula}|${s.tamat}|${s.doktor}`;
    return dilihat.has(k) ? false : (dilihat.add(k), true);
  });
}

// ---------- For the bot ----------

const HARI = ["Ahad", "Isnin", "Selasa", "Rabu", "Khamis", "Jumaat", "Sabtu"];

function masaLisan(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  if (Number.isNaN(h)) return hhmm;
  const bahagian = h < 12 ? "pagi" : h < 14 ? "tengah hari" : h < 19 ? "petang" : "malam";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${m ? `.${String(m).padStart(2, "0")}` : ""} ${bahagian}`;
}

export function labelTarikh(tarikh: string): string {
  const d = new Date(`${tarikh}T00:00:00Z`);
  const [y, mo, da] = tarikh.split("-");
  return `${HARI[d.getUTCDay()]} ${Number(da)}/${Number(mo)}/${y}`;
}

/** The next two weeks of the roster, as prompt text for the bot. */
export function notaRoster(roster: Roster, now = new Date(), hari = 14, klinik = "Klinik Teratai"): string {
  const hariIni = tarikhMalaysia(now);
  const akhir = tambahHari(hariIni, hari - 1);
  const ikutTarikh = new Map<string, Syif[]>();
  for (const s of roster.syif) {
    if (s.tarikh < hariIni || s.tarikh > akhir) continue;
    ikutTarikh.set(s.tarikh, [...(ikutTarikh.get(s.tarikh) ?? []), s]);
  }
  const baris: string[] = [];
  for (let i = 0; i < hari; i++) {
    const t = tambahHari(hariIni, i);
    const syif = ikutTarikh.get(t);
    const label = `${labelTarikh(t)}${i === 0 ? " (hari ini)" : i === 1 ? " (esok)" : ""}`;
    if (!syif) {
      baris.push(`- ${label}: belum ada dalam jadual`);
      continue;
    }
    const doktor = syif.map((s) => `${s.doktor}${s.namaPenuh ? ` (${s.namaPenuh})` : ""}${s.mula && s.tamat ? `, ${masaLisan(s.mula)} hingga ${masaLisan(s.tamat)}` : ""}`);
    baris.push(`- ${label}: ${doktor.join("; ")}`);
  }
  return [
    `Jadual doktor bertugas di ${klinik} (tarikh hari ini: ${labelTarikh(hariIni)}):`,
    ...baris,
    "Guna jadual ini untuk soalan doktor mana yang bertugas. Jadual boleh berubah, jadi sebut \"ikut jadual semasa\".",
    "Hari yang belum ada dalam jadual: jangan teka, minta pesakit semak dengan staf.",
    "Jika pesakit mahu doktor tertentu, cadangkan tempah temujanji dahulu.",
  ].join("\n");
}
