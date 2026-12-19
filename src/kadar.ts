import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

// The US dollar to ringgit rate, so the dashboard shows API costs in RM.
// Fetched from public daily-rate services (no key, nothing about the clinic is sent),
// kept on disk, and refreshed every 6 hours. Until a rate is fetched, an estimate is used.

export interface Kadar {
  /** Ringgit for one US dollar. */
  myr: number;
  /** When the rate was fetched (ISO), or null for the built-in estimate. */
  masa: string | null;
  /** The rate's own date, as the service gives it. */
  tarikh: string | null;
  sumber: string;
  anggaran: boolean;
}

export const KADAR_ANGGARAN: Kadar = { myr: 4.3, masa: null, tarikh: null, sumber: "anggaran", anggaran: true };
export const KADAR_SETIAP_MS = 6 * 60 * 60 * 1000;

const SUMBER: { nama: string; url: string; baca: (body: any) => { myr: unknown; tarikh: unknown } }[] = [
  { nama: "Frankfurter (ECB)", url: "https://api.frankfurter.dev/v1/latest?base=USD&symbols=MYR", baca: (b) => ({ myr: b?.rates?.MYR, tarikh: b?.date }) },
  { nama: "ExchangeRate-API", url: "https://open.er-api.com/v6/latest/USD", baca: (b) => ({ myr: b?.rates?.MYR, tarikh: String(b?.time_last_update_utc ?? "") }) },
];

/** The latest rate from the first service that answers with a sensible one. */
export async function ambilKadar(fetchImpl: typeof fetch = fetch, now = new Date()): Promise<Kadar> {
  const ralat: string[] = [];
  for (const s of SUMBER) {
    try {
      const res = await fetchImpl(s.url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { myr, tarikh } = s.baca(await res.json());
      if (typeof myr !== "number" || !(myr > 1 && myr < 20)) throw new Error("kadar tidak sah");
      return { myr, masa: now.toISOString(), tarikh: tarikh ? String(tarikh) : null, sumber: s.nama, anggaran: false };
    } catch (error) {
      ralat.push(`${s.nama}: ${error instanceof Error ? error.message : error}`);
    }
  }
  throw new Error(ralat.join("; "));
}

export function loadKadar(path: string): Kadar {
  if (!existsSync(path)) return KADAR_ANGGARAN;
  try {
    const k = JSON.parse(readFileSync(path, "utf8")) as Kadar;
    return typeof k?.myr === "number" && k.myr > 1 ? k : KADAR_ANGGARAN;
  } catch {
    return KADAR_ANGGARAN;
  }
}

export function saveKadar(path: string, kadar: Kadar): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(kadar));
  renameSync(tmp, path);
}
