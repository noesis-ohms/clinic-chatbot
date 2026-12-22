import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { kandunganPaths, type KandunganPaths } from "./kandungan.ts";

// One system, many clinic branches. Each branch has its own WhatsApp number, FAQ, brain (otak), doctor roster,
// inbox and chat log; the agents, safety rules, reply style and staff accounts are shared.
// Teratai is the first branch: its data stays where it always was (data/), so nothing moves. Other branches keep
// theirs in data/cawangan/<id>/. The list lives in data/cawangan.json; Teratai's settings default to the env.

export const UTAMA = "teratai";

export interface Cawangan {
  id: string;
  nama: string;
  /** Meta's phone number ID for this branch's WhatsApp number. */
  waPhoneId?: string;
  /** The branch number in Fatih, for appointments. */
  fatihBranchId?: number;
  /** The branch in KlinikOS's roster feed: its id (e.g. br-teratai) or code. */
  klinikosBranch?: string;
  /** Where staff e-mails for this branch go. */
  emel?: string;
}

export interface Laluan {
  data: string;
  log: string;
  otak: string;
  roster: string;
  inbox: string;
  faq: KandunganPaths;
  gaya: KandunganPaths;
}

const ID = /^[a-z][a-z0-9-]{1,29}$/;

/** Another clinic's own install on the same server (docs/pasang-klien.md): none of Teratai's defaults apply. */
export function pasangLain(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.NAMA_PASANG && env.NAMA_PASANG !== "klinik");
}

export function cawanganUtama(env: NodeJS.ProcessEnv = process.env): Cawangan {
  const fatih = Number(env.FATIH_BRANCH_ID);
  const lain = pasangLain(env);
  return {
    id: UTAMA,
    nama: env.KLINIK_NAMA?.trim().slice(0, 60) || (lain ? "Klinik" : "Klinik Teratai Al-Fatih"),
    ...(env.WHATSAPP_PHONE_NUMBER_ID ? { waPhoneId: env.WHATSAPP_PHONE_NUMBER_ID } : {}),
    ...(Number.isInteger(fatih) && fatih > 0 ? { fatihBranchId: fatih } : {}),
    ...(lain ? {} : { klinikosBranch: "br-teratai" }),
    ...(env.ALERT_EMAIL ? { emel: env.ALERT_EMAIL } : {}),
  };
}

/** All branches, Teratai first. What staff saved overrides Teratai's env defaults. */
export function loadCawangan(path: string, env: NodeJS.ProcessEnv = process.env): Cawangan[] {
  let saved: Cawangan[] = [];
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (Array.isArray(raw)) saved = raw.filter((c): c is Cawangan => typeof c?.id === "string" && ID.test(c.id) && typeof c.nama === "string");
  } catch {
    // no file yet: Teratai only
  }
  const utama = { ...cawanganUtama(env), ...buang(saved.find((c) => c.id === UTAMA)) };
  return [utama, ...saved.filter((c) => c.id !== UTAMA)];
}

/** Drops empty fields so they don't hide Teratai's env defaults. */
function buang(c: Cawangan | undefined): Partial<Cawangan> {
  if (!c) return {};
  return Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined && v !== null && v !== "")) as Partial<Cawangan>;
}

export function saveCawangan(path: string, senarai: Cawangan[]): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(senarai, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

/** Rereads the list only when the file changed: the WhatsApp bot picks up a new branch without a restart. */
export function cawanganReader(path: string, env: NodeJS.ProcessEnv = process.env): () => Cawangan[] {
  let cache = { key: "", list: [] as Cawangan[] };
  return () => {
    // Saves replace the file (tmp + rename), so the inode changes even when two saves share a millisecond.
    const st = existsSync(path) ? statSync(path) : null;
    const key = st ? `${st.ino}:${st.mtimeMs}:${st.size}` : "-";
    if (key !== cache.key) cache = { key, list: loadCawangan(path, env) };
    return cache.list;
  };
}

/** Checks a branch from the dashboard form. Returns the clean branch, or an error. */
export function semakCawangan(input: Record<string, unknown>, senarai: Cawangan[], baru: boolean): Cawangan | string {
  const nama = String(input.nama ?? "").trim();
  if (nama.length < 3 || nama.length > 80) return "Isi nama cawangan.";
  const id = baru ? idDaripada(String(input.id ?? "") || nama) : String(input.id ?? "");
  if (!ID.test(id)) return "Kod cawangan tidak sah.";
  if (baru && senarai.some((c) => c.id === id)) return "Cawangan ini sudah ada.";
  if (!baru && !senarai.some((c) => c.id === id)) return "Cawangan tiada.";
  const waPhoneId = String(input.waPhoneId ?? "").trim();
  if (waPhoneId && !/^\d{6,20}$/.test(waPhoneId)) return "WhatsApp phone number ID mesti nombor sahaja.";
  if (waPhoneId && senarai.some((c) => c.id !== id && c.waPhoneId === waPhoneId)) return "Nombor WhatsApp ini sudah digunakan cawangan lain.";
  const fatihText = String(input.fatihBranchId ?? "").trim();
  const fatih = Number(fatihText);
  if (fatihText && !(Number.isInteger(fatih) && fatih > 0)) return "ID cawangan Fatih mesti nombor.";
  const klinikos = String(input.klinikosBranch ?? "").trim();
  if (klinikos && !/^[\w-]{2,60}$/.test(klinikos)) return "ID cawangan KlinikOS tidak sah.";
  const emel = String(input.emel ?? "").trim();
  if (emel && !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(emel)) return "Emel tidak sah.";
  return {
    id, nama,
    ...(waPhoneId ? { waPhoneId } : {}),
    ...(fatihText ? { fatihBranchId: fatih } : {}),
    ...(klinikos ? { klinikosBranch: klinikos } : {}),
    ...(emel ? { emel } : {}),
  };
}

export function idDaripada(nama: string): string {
  const kata = nama.toLowerCase().replace(/klinik|al-fatih|fatih|setia/g, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return (kata || "cawangan").slice(0, 30).replace(/-+$/, "");
}

/** Where a branch's data lives. Teratai keeps the original paths. */
export function laluan(id: string, dataDir = "data", baseDir = ".", utama?: Partial<Laluan>): Laluan {
  const gaya = kandunganPaths("gaya", dataDir, baseDir);
  if (id === UTAMA) {
    return {
      data: dataDir,
      log: utama?.log ?? join(dataDir, "chat-log.jsonl"),
      otak: utama?.otak ?? join(dataDir, "otak.json"),
      roster: utama?.roster ?? join(dataDir, "roster.json"),
      inbox: utama?.inbox ?? join(dataDir, "inbox.json"),
      // Another clinic's install starts from the blank FAQ, never Teratai's.
      faq: pasangLain() ? { ...kandunganPaths("faq", dataDir, baseDir), base: join(baseDir, "faq-baru.md") } : kandunganPaths("faq", dataDir, baseDir),
      gaya,
    };
  }
  const data = join(dataDir, "cawangan", id);
  mkdirSync(data, { recursive: true });
  // The repository's starting FAQ for this branch (faq-<id>.md), or a blank page staff fill in.
  const sendiri = join(baseDir, `faq-${id}.md`);
  return {
    data,
    log: join(data, "chat-log.jsonl"),
    otak: join(data, "otak.json"),
    roster: join(data, "roster.json"),
    inbox: join(data, "inbox.json"),
    faq: { base: existsSync(sendiri) ? sendiri : join(baseDir, "faq-baru.md"), live: join(data, "faq.md"), history: join(data, "sejarah") },
    gaya,
  };
}
