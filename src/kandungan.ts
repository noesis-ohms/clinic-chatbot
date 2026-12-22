import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The two texts staff may change from the dashboard: the clinic FAQ and the reply style.
// The repository's files (faq.md, gaya.md) are the starting point. Once staff save a change it lives in the
// data folder (data/faq.md, data/gaya.md), which both the dashboard and the WhatsApp bot read, so a change
// is live from the next message without a deploy. Every save keeps the previous version in data/sejarah/.
// The safety rules (agents/peraturan-bersama.md) are not editable here.

export type Kandungan = "faq" | "gaya";
export const KANDUNGAN: readonly Kandungan[] = ["faq", "gaya"];

export interface KandunganPaths {
  /** The repository's copy, used until staff save a change. */
  base: string;
  /** Staff's copy, in the data volume. */
  live: string;
  /** Earlier versions. */
  history: string;
}

const MAX_BYTES = 300 * 1024;
const KEEP_VERSIONS = 30;

export function kandunganPaths(name: Kandungan, dataDir = "data", baseDir = "."): KandunganPaths {
  return { base: join(baseDir, `${name}.md`), live: join(dataDir, `${name}.md`), history: join(dataDir, "sejarah") };
}

export function readKandungan(paths: KandunganPaths): { teks: string; diubah: boolean; kemaskini: string | null } {
  const diubah = existsSync(paths.live);
  const file = diubah ? paths.live : paths.base;
  return { teks: readFileSync(file, "utf8"), diubah, kemaskini: diubah ? statSync(file).mtime.toISOString() : null };
}

/** A reader that rereads the file only when it changed, for the bot to call on every message. */
export function kandunganReader(paths: KandunganPaths): () => string {
  let cache = { key: "", text: "" };
  return () => {
    const file = existsSync(paths.live) ? paths.live : paths.base;
    const stamp = statSync(file);
    const key = `${file}:${stamp.mtimeMs}:${stamp.size}`;
    if (key !== cache.key) cache = { key, text: readFileSync(file, "utf8").trim() };
    return cache.text;
  };
}

/** Saves staff's new text, keeping the version it replaces. Returns an error, or null. */
export function saveKandungan(name: Kandungan, paths: KandunganPaths, teks: string, now = new Date()): string | null {
  const clean = teks.replace(/\r\n/g, "\n").trim();
  if (!clean) return "Teks kosong tidak boleh disimpan.";
  if (Buffer.byteLength(clean) > MAX_BYTES) return "Teks terlalu panjang.";
  const current = existsSync(paths.live) ? paths.live : paths.base;
  mkdirSync(paths.history, { recursive: true });
  if (existsSync(current)) copyFileSync(current, join(paths.history, `${name}-${now.toISOString().replace(/[:.]/g, "-")}.md`));
  const tmp = `${paths.live}.tmp`;
  writeFileSync(tmp, `${clean}\n`, { mode: 0o600 });
  renameSync(tmp, paths.live);
  // Keep the newest versions only.
  const old = versions(name, paths).slice(KEEP_VERSIONS);
  for (const v of old) rmSync(join(paths.history, v.id), { force: true });
  return null;
}

/** Earlier versions, newest first. */
export function versions(name: Kandungan, paths: KandunganPaths): { id: string; ts: string }[] {
  if (!existsSync(paths.history)) return [];
  return readdirSync(paths.history)
    .filter((file) => file.startsWith(`${name}-`) && file.endsWith(".md"))
    .map((id) => ({ id, ts: statSync(join(paths.history, id)).mtime.toISOString() }))
    .sort((a, b) => b.id.localeCompare(a.id));
}

export function restoreVersion(name: Kandungan, paths: KandunganPaths, id: string): string | null {
  if (!/^[a-z]+-[0-9TZ-]+\.md$/.test(id) || !id.startsWith(`${name}-`)) return "Versi tidak sah.";
  const file = join(paths.history, id);
  if (!existsSync(file)) return "Versi tiada.";
  return saveKandungan(name, paths, readFileSync(file, "utf8"));
}

export interface Edit {
  /** Text to find, copied exactly. Empty: add `ganti` at the end. */
  cari: string;
  ganti: string;
}

/** Applies one find-and-replace. The text to find must appear exactly once. */
export function applyEdit(teks: string, edit: Edit): { teks: string } | { ralat: string } {
  if (!edit.cari.trim()) {
    if (!edit.ganti.trim()) return { ralat: "Perubahan kosong." };
    return { teks: `${teks.trimEnd()}\n\n${edit.ganti.trim()}\n` };
  }
  const first = teks.indexOf(edit.cari);
  if (first === -1) return { ralat: "Teks asal sudah berubah atau tiada. Minta cadangan baharu." };
  if (teks.indexOf(edit.cari, first + 1) !== -1) return { ralat: "Teks asal muncul lebih sekali. Minta cadangan yang lebih tepat." };
  return { teks: teks.slice(0, first) + edit.ganti + teks.slice(first + edit.cari.length) };
}
