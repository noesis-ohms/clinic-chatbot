import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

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

/** The picture's real type, from its first bytes. Meta's label can be wrong, and Claude refuses a picture whose label doesn't match. */
export function jenisSebenar(data: Buffer): string | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.length >= 6 && /^GIF8[79]a$/.test(data.subarray(0, 6).toString("latin1"))) return "image/gif";
  if (data.length >= 12 && data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/** Longest side, in pixels, of a picture shown to Claude. Enough to read a receipt; fewer tokens than full size. */
export const SISI_MAKS = 1280;

/** Makes a picture small enough for Claude: at most SISI_MAKS a side, as a JPEG. If it can't, the picture is kept as it is,
 *  under its real type. Throws only if it isn't a picture Claude can read. */
export async function kecilkan(gambar: Gambar): Promise<Gambar> {
  const mime = jenisSebenar(gambar.data);
  if (!mime) throw new Error("Not a picture");
  try {
    const data = await sharp(gambar.data, { limitInputPixels: 50_000_000 })
      .rotate()
      .resize({ width: SISI_MAKS, height: SISI_MAKS, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 75, mozjpeg: true })
      .toBuffer();
    return { mime: "image/jpeg", data };
  } catch (error) {
    console.error(`Picture not made smaller, sent as it is: ${error instanceof Error ? error.message : error}`);
    return { mime, data: gambar.data };
  }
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
  /** With asal, the file comes as it is (a sticker stays a WEBP); otherwise it is made small for Claude. */
  return async (mediaId: string, asal = false): Promise<Gambar> => {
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
    if (!asal) return kecilkan({ mime, data });
    const sebenar = jenisSebenar(data);
    if (!sebenar) throw new Error("Not a picture");
    return { mime: sebenar, data };
  };
}

// ---------- What staff send ----------

/** Longest side of a picture staff send: sharp on a phone, well under WhatsApp's 5 MB. */
export const SISI_HANTAR = 1600;

/** A picture staff send to a patient, as a JPEG. Throws "Bukan gambar" for anything that isn't a picture. */
export async function gambarUntukHantar(gambar: Gambar): Promise<Gambar> {
  if (!jenisSebenar(gambar.data)) throw new Error("Bukan gambar");
  const data = await sharp(gambar.data, { limitInputPixels: 50_000_000 })
    .rotate()
    .resize({ width: SISI_HANTAR, height: SISI_HANTAR, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 80, mozjpeg: true })
    .toBuffer();
  return { mime: "image/jpeg", data };
}

/** WhatsApp's sticker rules: WEBP, 512 × 512, at most 100 KB (animated: 500 KB). */
export const SISI_PELEKAT = 512;
export const MAX_PELEKAT_BYTES = 100 * 1024;
export const MAX_PELEKAT_ANIMASI_BYTES = 500 * 1024;

/** Any picture as a sticker: 512 × 512 on a clear background, as a WEBP under 100 KB. */
export async function jadiPelekat(gambar: Gambar): Promise<Gambar> {
  if (!jenisSebenar(gambar.data)) throw new Error("Bukan gambar");
  const asas = sharp(gambar.data, { limitInputPixels: 50_000_000, animated: false })
    .rotate()
    .resize({ width: SISI_PELEKAT, height: SISI_PELEKAT, fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } });
  for (const quality of [80, 60, 40, 25]) {
    const data = await asas.clone().webp({ quality, effort: 4 }).toBuffer();
    if (data.length <= MAX_PELEKAT_BYTES) return { mime: "image/webp", data };
  }
  throw new Error("Gambar ini terlalu rumit untuk jadi pelekat. Cuba gambar lain.");
}

/** A sticker someone sent: kept as it is when it already meets WhatsApp's rules, otherwise remade. */
export async function pelekatSah(gambar: Gambar): Promise<Gambar> {
  if (jenisSebenar(gambar.data) === "image/webp" && gambar.data.length <= MAX_PELEKAT_ANIMASI_BYTES) {
    const meta = await sharp(gambar.data).metadata().catch(() => null);
    if (meta?.width === SISI_PELEKAT && meta.height === SISI_PELEKAT) return { mime: "image/webp", data: gambar.data };
  }
  return jadiPelekat(gambar);
}

/** The clinic's own stickers, for staff to send: kept until staff remove them. */
export const MAX_PELEKAT = 60;

export class PelekatStore {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  /** Ids, newest first. */
  senarai(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((name) => /^[0-9a-f-]{36}\.webp$/.test(name))
      .map((name) => ({ id: name.slice(0, 36), masa: statSync(join(this.dir, name)).mtimeMs }))
      .sort((a, b) => b.masa - a.masa)
      .map((x) => x.id);
  }

  simpan(pelekat: Gambar): string {
    if (pelekat.mime !== "image/webp") throw new Error("Pelekat mesti WEBP");
    if (this.senarai().length >= MAX_PELEKAT) throw new Error(`Had ${MAX_PELEKAT} pelekat. Buang yang lama dahulu.`);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    writeFileSync(join(this.dir, `${id}.webp`), pelekat.data, { mode: 0o600 });
    return id;
  }

  ambil(id: string): Gambar | null {
    if (!ID.test(id)) return null;
    const path = join(this.dir, `${id}.webp`);
    return existsSync(path) ? { mime: "image/webp", data: readFileSync(path) } : null;
  }

  buang(id: string): boolean {
    if (!ID.test(id)) return false;
    const path = join(this.dir, `${id}.webp`);
    if (!existsSync(path)) return false;
    unlinkSync(path);
    return true;
  }
}
