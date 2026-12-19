import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Patients' pictures from WhatsApp: fetched from Meta once, shown to Claude with the message,
// and kept for staff on the dashboard for 7 days only. They can hold health details: keep them private.

export const SIMPAN_MEDIA_MS = 7 * 24 * 60 * 60 * 1000;
/** WhatsApp's own limit for images. */
export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;

/** The picture types Claude can read, with the file ending each is kept under. */
const JENIS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
const MIME_IKUT_EXT = Object.fromEntries(Object.entries(JENIS).map(([mime, ext]) => [ext, mime]));
const ID = /^[0-9a-f-]{36}$/;

export interface Gambar {
  mime: string;
  data: Buffer;
}

export function jenisGambar(mime: string): boolean {
  return mime in JENIS;
}

/** One folder of pictures. Names are ids this store makes, so no name from outside reaches the disk. */
export class MediaStore {
  private readonly dir: string;
  private readonly now: () => number;

  constructor(dir: string, now: () => number = Date.now) {
    this.dir = dir;
    this.now = now;
  }

  simpan(gambar: Gambar): string {
    const ext = JENIS[gambar.mime];
    if (!ext) throw new Error(`Unsupported image type ${gambar.mime}`);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    writeFileSync(join(this.dir, `${id}.${ext}`), gambar.data, { mode: 0o600 });
    return id;
  }

  ambil(id: string): Gambar | null {
    if (!ID.test(id)) return null;
    for (const [ext, mime] of Object.entries(MIME_IKUT_EXT)) {
      const path = join(this.dir, `${id}.${ext}`);
      if (existsSync(path)) {
        if (this.now() - statSync(path).mtimeMs > SIMPAN_MEDIA_MS) return null;
        return { mime, data: readFileSync(path) };
      }
    }
    return null;
  }

  /** Deletes pictures older than 7 days. Returns how many went. */
  buangLama(): number {
    if (!existsSync(this.dir)) return 0;
    let n = 0;
    for (const name of readdirSync(this.dir)) {
      const path = join(this.dir, name);
      if (this.now() - statSync(path).mtimeMs > SIMPAN_MEDIA_MS) {
        unlinkSync(path);
        n++;
      }
    }
    return n;
  }
}

/** Downloads a WhatsApp media item: Meta gives a short-lived link for the id, which needs the token too. */
export function graphMediaFetcher(token: string, apiVersion: string, fetchFn: typeof fetch = fetch) {
  const auth = { Authorization: `Bearer ${token}` };
  return async (mediaId: string): Promise<Gambar> => {
    if (!/^\d{1,30}$/.test(mediaId)) throw new Error("Bad media id");
    const info = await fetchFn(`https://graph.facebook.com/${apiVersion}/${mediaId}`, { headers: auth, signal: AbortSignal.timeout(15_000) });
    if (!info.ok) throw new Error(`Media lookup failed (${info.status})`);
    const meta = (await info.json()) as { url?: unknown; mime_type?: unknown; file_size?: unknown };
    const mime = typeof meta.mime_type === "string" ? meta.mime_type.split(";")[0]!.trim() : "";
    if (!jenisGambar(mime)) throw new Error(`Unsupported image type ${mime}`);
    if (typeof meta.file_size === "number" && meta.file_size > MAX_MEDIA_BYTES) throw new Error("Image too large");
    if (typeof meta.url !== "string" || !meta.url.startsWith("https://")) throw new Error("No media link");
    const file = await fetchFn(meta.url, { headers: auth, signal: AbortSignal.timeout(30_000) });
    if (!file.ok) throw new Error(`Media download failed (${file.status})`);
    const data = Buffer.from(await file.arrayBuffer());
    if (data.length > MAX_MEDIA_BYTES) throw new Error("Image too large");
    return { mime, data };
  };
}
