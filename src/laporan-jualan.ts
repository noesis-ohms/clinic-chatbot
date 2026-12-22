import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Analisis } from "./analisis.ts";
import type { RingkasanJualan } from "./jualan.ts";
import type { RingkasanSusulan } from "./susul.ts";

// The weekly sales e-mail to the owner: last week's numbers, what people asked for, and three things to do.
// Counts only: no names, numbers or patients' words.

const HARI = ["Isnin", "Selasa", "Rabu", "Khamis", "Jumaat", "Sabtu", "Ahad"];

export function emelJualan(opts: {
  cawangan: string; r: RingkasanJualan; susul: RingkasanSusulan; analisis: Analisis | null; url?: string;
}): { subject: string; text: string } {
  const { r, susul, analisis } = opts;
  const kadar = r.kadar === null ? "-" : `${r.kadar}%`;
  const jamSibuk = r.ikutJam.indexOf(Math.max(...r.ikutJam));
  const hariSibuk = r.ikutHari.indexOf(Math.max(...r.ikutHari));
  const tindakan = (analisis?.tindakan ?? []).slice(0, 3);
  const text = [
    `Laporan jualan mingguan: ${opts.cawangan}`,
    `${r.dari} hingga ${r.hingga}`,
    "",
    `Perbualan: ${r.perbualan}`,
    `Prospek (tanya perkhidmatan, harga atau temujanji): ${r.prospek}`,
    `Jadi tempah melalui chat: ${r.tempah} (${kadar})`,
    `Tak jadi: ${r.takJadi}${r.keStaf ? `, ${r.keStaf} daripadanya diserah kepada staf` : ""}`,
    `Susulan oleh bot: ${susul.dihantar} dihantar, ${susul.dibalas} dibalas, ${susul.tempah} jadi tempah`,
    "",
    "Paling banyak ditanya:",
    ...(r.perkhidmatan.length ? r.perkhidmatan.slice(0, 3).map((p, i) => `${i + 1}. ${p.nama}: ${p.prospek} prospek, ${p.tempah} tempah`) : ["(tiada)"]),
    ...(r.prospek ? [`Paling sibuk: ${HARI[hariSibuk]}, sekitar pukul ${String(jamSibuk).padStart(2, "0")}:00`] : []),
    `Soalan bot tak dapat jawab: ${r.terlepas.reduce((n, t) => n + t.kali, 0)}`,
    "",
    ...(tindakan.length ? ["3 cadangan minggu ini:", ...tindakan.map((t, i) => `${i + 1}. ${t.tindakan} (${t.siapa})`), ""] : []),
    ...(opts.url ? [`Butiran penuh: ${opts.url}jualan.html`, ""] : []),
    "chatyclinic",
  ].join("\n");
  return { subject: `[Jualan] ${opts.cawangan}: ${r.prospek} prospek, ${r.tempah} tempah (${kadar})`, text };
}

/** Monday, 8 to 11 am Malaysia time, and not already sent this week. */
export function masaHantarLaporan(dataDir: string, now = new Date()): boolean {
  const my = new Date(now.getTime() + 8 * 3_600_000);
  if (my.getUTCDay() !== 1 || my.getUTCHours() < 8 || my.getUTCHours() >= 11) return false;
  const terakhir = bacaTerakhir(dataDir);
  return !terakhir || now.getTime() - Date.parse(terakhir) > 5 * 86_400_000;
}

const failTerakhir = (dataDir: string) => join(dataDir, "laporan-jualan.json");

function bacaTerakhir(dataDir: string): string | null {
  try {
    const p = failTerakhir(dataDir);
    return existsSync(p) ? ((JSON.parse(readFileSync(p, "utf8")) as { terakhir?: string }).terakhir ?? null) : null;
  } catch {
    return null;
  }
}

export function tandaLaporanDihantar(dataDir: string, now = new Date()): void {
  writeFileSync(failTerakhir(dataDir), JSON.stringify({ terakhir: now.toISOString() }), { mode: 0o600 });
}
