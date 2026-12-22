import { randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import type { Jejak, Langkah } from "./bot.ts";
import { gambarUntukHantar, jadiPelekat, pelekatSah, type Gambar, type MediaStore, type PelekatStore } from "./media.ts";

// The inbox: every WhatsApp chat (patient, bot and staff messages), so staff can read and answer from the dashboard.
// The WhatsApp service owns it and is the only writer. The dashboard reaches it through a small internal API.
// It holds phone numbers and message text: the file is readable by its owner only, and old chats are dropped.

export const DEFAULT_INBOX_PATH = "data/inbox.json";
/** WhatsApp allows ordinary messages only this long after the patient's last message. */
export const WINDOW_MS = 24 * 60 * 60 * 1000;
/** "Ambil alih": staff take the chat and the bot stays quiet this long, or until they hand it back. */
export const STAFF_HOLD_MS = 12 * 60 * 60 * 1000;
/** After a staff reply the bot stays quiet this long, then answers again by itself (each staff reply starts it again). */
export const STAFF_REPLY_HOLD_MS = 15 * 60 * 1000;
/** Chats quiet for longer than this are removed. */
const KEEP_MS = 60 * 24 * 60 * 60 * 1000;
const MAX_MESSAGES = 300;
const MAX_TEXT = 4096;

export type Dari = "pesakit" | "bot" | "staf";
export type Tanda = "dihantar" | "sampai" | "dibaca" | "gagal";

export interface InboxMessage {
  id: string;
  /** WhatsApp's own message id, to match delivery and read receipts. */
  waId?: string;
  dari: Dari;
  teks: string;
  ts: string;
  tanda?: Tanda;
  /** For staff replies: who wrote it. */
  oleh?: string;
  /** For bot replies: how the reply was made (src/bot.ts). */
  jejak?: Jejak;
  /** A picture (from the patient or staff), by its id in the branch's MediaStore (kept 7 days). */
  gambar?: string;
  /** A sticker, the same way. */
  pelekat?: string;
  /** Emoji reactions to this message, from the patient and from staff. */
  reaksi?: { pesakit?: string; staf?: string };
}

/** What the bot is doing for a chat right now, as the dashboard shows it. */
export interface Sedang {
  tahap: "penyambut" | "ejen";
  ejen?: string;
  nama?: string;
  sejak: string;
}

export interface InboxChat {
  phone: string;
  nama: string;
  mesej: InboxMessage[];
  /** Time of the patient's last message: WhatsApp's 24-hour window starts there. */
  terakhirPesakit: string | null;
  belumBaca: number;
  /** While this is in the future, staff have the chat and the bot does not answer. */
  stafHingga: string | null;
  /** Pinned chats stay at the top of the list and are not cleared after 60 days. */
  pin?: boolean;
  /** Labels staff gave the chat, from LABEL_CHAT. */
  label?: string[];
}

/** The labels staff can give a chat. */
export const LABEL_CHAT = ["Pesakit baru", "Temujanji", "Susulan", "Harga", "Aduan", "Penting", "Selesai"] as const;

export interface ChatSummary {
  phone: string;
  nama: string;
  akhir: InboxMessage | null;
  belumBaca: number;
  stafAktif: boolean;
  bolehBalas: boolean;
  sedang: Sedang | null;
  pin: boolean;
  label: string[];
}

const MEDIA_LABELS: Record<string, string> = {
  image: "[Gambar]",
  audio: "[Mesej suara]",
  video: "[Video]",
  document: "[Dokumen]",
  sticker: "[Pelekat]",
  location: "[Lokasi]",
  contacts: "[Kenalan]",
};
const TANDA_ORDER: Record<Tanda, number> = { dihantar: 1, sampai: 2, dibaca: 3, gagal: 4 };

export class Inbox {
  private chats = new Map<string, InboxChat>();
  private sedang = new Map<string, Sedang>();
  private readonly path: string | null;
  private readonly now: () => number;
  private saveTimer: NodeJS.Timeout | null = null;

  /** With no path the inbox lives in memory only (tests). */
  constructor(path: string | null, now: () => number = Date.now) {
    this.path = path;
    this.now = now;
    if (path) process.once("exit", () => this.flush());
    if (path && existsSync(path)) {
      try {
        const saved = JSON.parse(readFileSync(path, "utf8")) as { chats?: InboxChat[] };
        for (const chat of saved.chats ?? []) if (chat?.phone) this.chats.set(chat.phone, chat);
      } catch (error) {
        console.error(`Inbox file unreadable, starting empty: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  /** A message from a patient. Repeats of the same WhatsApp message are ignored. */
  incoming(message: { id: string; from: string; type: string; text?: string; name?: string; gambar?: { simpanId?: string } }): void {
    const chat = this.chatFor(message.from, message.name);
    if (chat.mesej.some((m) => m.waId === message.id)) return;
    const label = MEDIA_LABELS[message.type] ?? `[${message.type}]`;
    const teks = message.type === "text" ? (message.text ?? "") : message.type === "image" && message.text?.trim() ? `${label} ${message.text.trim()}` : label;
    const masuk: InboxMessage = { id: randomUUID(), waId: message.id, dari: "pesakit", teks: teks.slice(0, MAX_TEXT), ts: this.iso() };
    if (message.gambar?.simpanId) masuk[message.type === "sticker" ? "pelekat" : "gambar"] = message.gambar.simpanId;
    this.push(chat, masuk);
    chat.terakhirPesakit = this.iso();
    chat.belumBaca += 1;
    this.save();
  }

  /** A message the bot or staff sent (or tried to send). */
  outgoing(
    phone: string, teks: string, dari: "bot" | "staf", waId?: string, failed = false, oleh?: string, jejak?: Jejak,
    lampiran?: { gambar?: string; pelekat?: string },
  ): InboxMessage {
    const chat = this.chatFor(phone);
    const message: InboxMessage = { id: randomUUID(), dari, teks: teks.slice(0, MAX_TEXT), ts: this.iso(), tanda: failed ? "gagal" : "dihantar" };
    if (lampiran?.gambar) message.gambar = lampiran.gambar;
    if (lampiran?.pelekat) message.pelekat = lampiran.pelekat;
    if (waId) message.waId = waId;
    if (oleh) message.oleh = oleh.slice(0, 80);
    if (jejak && dari === "bot") message.jejak = jejak;
    this.push(chat, message);
    if (dari === "staf") {
      // Back to the bot 15 minutes after the last staff reply; a longer "Ambil alih" is kept.
      const hingga = this.now() + STAFF_REPLY_HOLD_MS;
      if (!chat.stafHingga || Date.parse(chat.stafHingga) < hingga) chat.stafHingga = new Date(hingga).toISOString();
      chat.belumBaca = 0;
    }
    this.save();
    return message;
  }

  /** A delivery or read receipt from WhatsApp. Ticks only move forward. */
  receipt(waId: string, status: string): void {
    const tanda: Tanda | null = status === "sent" ? "dihantar" : status === "delivered" ? "sampai" : status === "read" ? "dibaca" : status === "failed" ? "gagal" : null;
    if (!tanda) return;
    for (const chat of this.chats.values()) {
      const message = chat.mesej.find((m) => m.waId === waId);
      if (!message) continue;
      if (!message.tanda || TANDA_ORDER[tanda] > TANDA_ORDER[message.tanda]) {
        message.tanda = tanda;
        this.save();
      }
      return;
    }
  }

  /** A reaction: the patient's names the message by WhatsApp's id, staff's by the inbox's own id. An empty emoji takes it away.
   *  Returns the message reacted to, or null. */
  reaksi(phone: string, idMesej: string, emoji: string, dari: "pesakit" | "staf"): InboxMessage | null {
    const message = this.chats.get(phone)?.mesej.find((m) => (dari === "pesakit" ? m.waId === idMesej : m.id === idMesej));
    if (!message) return null;
    const reaksi = { ...message.reaksi };
    if (emoji) reaksi[dari] = emoji.slice(0, 16);
    else delete reaksi[dari];
    if (Object.keys(reaksi).length) message.reaksi = reaksi;
    else delete message.reaksi;
    this.save();
    return message;
  }

  staffActive(phone: string): boolean {
    const until = this.chats.get(phone)?.stafHingga;
    return Boolean(until && Date.parse(until) > this.now());
  }

  /** Staff wrote in this chat since `sejak` (ms). */
  adaStaf(phone: string, sejak: number): boolean {
    return Boolean(this.chats.get(phone)?.mesej.some((m) => m.dari === "staf" && Date.parse(m.ts) > sejak));
  }

  canReply(phone: string): boolean {
    const last = this.chats.get(phone)?.terakhirPesakit;
    return Boolean(last && this.now() - Date.parse(last) < WINDOW_MS);
  }

  /** Pins or unpins a chat, and sets its labels. Unknown labels are dropped. */
  tanda(phone: string, change: { pin?: unknown; label?: unknown }): boolean {
    const chat = this.chats.get(phone);
    if (!chat) return false;
    if (typeof change.pin === "boolean") chat.pin = change.pin;
    if (Array.isArray(change.label)) {
      chat.label = LABEL_CHAT.filter((l) => (change.label as unknown[]).includes(l));
    }
    this.save();
    return true;
  }

  /** Staff take the chat (the bot goes quiet) or hand it back to the bot. */
  setStaff(phone: string, staff: boolean): boolean {
    const chat = this.chats.get(phone);
    if (!chat) return false;
    chat.stafHingga = staff ? new Date(this.now() + STAFF_HOLD_MS).toISOString() : null;
    this.save();
    return true;
  }

  markRead(phone: string): boolean {
    const chat = this.chats.get(phone);
    if (!chat) return false;
    if (chat.belumBaca) {
      chat.belumBaca = 0;
      this.save();
    }
    return true;
  }

  /** The bot started a step for this number, or finished (null). Kept in memory only. */
  langkah(phone: string, langkah: Langkah | null): void {
    if (!langkah) this.sedang.delete(phone);
    else this.sedang.set(phone, { ...langkah, sejak: this.iso() });
  }

  private sedangFor(phone: string): Sedang | null {
    const s = this.sedang.get(phone);
    // A step older than two minutes is a reply that never finished.
    return s && this.now() - Date.parse(s.sejak) < 120_000 ? s : null;
  }

  list(): ChatSummary[] {
    this.prune();
    return [...this.chats.values()]
      .map((chat) => ({
        phone: chat.phone,
        nama: chat.nama,
        akhir: chat.mesej.at(-1) ?? null,
        belumBaca: chat.belumBaca,
        stafAktif: this.staffActive(chat.phone),
        bolehBalas: this.canReply(chat.phone),
        sedang: this.sedangFor(chat.phone),
        pin: chat.pin === true,
        label: chat.label ?? [],
      }))
      .sort((a, b) => Number(b.pin) - Number(a.pin) || (b.akhir?.ts ?? "").localeCompare(a.akhir?.ts ?? ""));
  }

  get(phone: string): (InboxChat & { stafAktif: boolean; bolehBalas: boolean; sedang: Sedang | null }) | null {
    const chat = this.chats.get(phone);
    return chat ? { ...chat, stafAktif: this.staffActive(phone), bolehBalas: this.canReply(phone), sedang: this.sedangFor(phone) } : null;
  }

  private chatFor(phone: string, name?: string): InboxChat {
    let chat = this.chats.get(phone);
    if (!chat) {
      chat = { phone, nama: "", mesej: [], terakhirPesakit: null, belumBaca: 0, stafHingga: null };
      this.chats.set(phone, chat);
    }
    if (name?.trim()) chat.nama = name.trim().slice(0, 100);
    return chat;
  }

  private push(chat: InboxChat, message: InboxMessage): void {
    chat.mesej.push(message);
    if (chat.mesej.length > MAX_MESSAGES) chat.mesej.splice(0, chat.mesej.length - MAX_MESSAGES);
  }

  private prune(): void {
    const cutoff = this.now() - KEEP_MS;
    let changed = false;
    for (const [phone, chat] of this.chats) {
      const last = chat.mesej.at(-1)?.ts;
      if (!chat.pin && (!last || Date.parse(last) < cutoff)) {
        this.chats.delete(phone);
        changed = true;
      }
    }
    if (changed) this.save();
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }

  /** Saving rewrites the whole file, so a burst of messages and receipts is saved once, a second later. */
  private save(): void {
    if (!this.path || this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 1000);
    this.saveTimer.unref();
  }

  /** Writes the inbox to disk now. Also runs when the process exits. */
  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ chats: [...this.chats.values()] }), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

// ---------- Internal API (for the dashboard only) ----------

export interface InboxServerOptions {
  inbox: Inbox;
  /** Shared with the dashboard. Without it every request is refused. */
  token: string;
  /** Patients' pictures, served to the dashboard at GET /media/:id. */
  media?: MediaStore;
  /** Sends a staff message through WhatsApp; returns WhatsApp's message id. */
  send: (to: string, text: string) => Promise<string | undefined>;
  /** Sends staff's pictures, stickers and reactions through WhatsApp. */
  messenger?: {
    gambar: (to: string, gambar: Gambar, kapsyen?: string) => Promise<string | undefined>;
    pelekat: (to: string, pelekat: Gambar) => Promise<string | undefined>;
    reaksi: (to: string, waId: string, emoji: string) => Promise<string | undefined>;
  };
  /** Tells the bot what staff said, so it keeps the thread when it takes over again. */
  onStaffReply?: (phone: string, text: string) => void;
  /** The clinic's stickers, the same for every branch. */
  pelekat?: PelekatStore;
  /** A staff message WhatsApp would not take (past the 24-hour window): for the message log. */
  onDisekat?: (phone: string, jenis: string, sebab: string) => void;
  /** Another branch's inbox, for requests with ?cawangan=<id>. Null when there is no such branch. */
  cawangan?: (id: string) => Pick<InboxServerOptions, "inbox" | "send" | "onStaffReply" | "media" | "messenger" | "onDisekat"> | null;
}

/** A picture staff send: at most 5 MB, as base64 in JSON. */
const MAX_GAMBAR_BODY = 7 * 1024 * 1024;
const LUAR_24_JAM = "Lebih 24 jam sejak pesakit mesej: balasan staf tidak dihantar";
/** The emoji WhatsApp takes as a reaction: one emoji, maybe with a skin tone or joiners. */
const SATU_EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\u200d|\ufe0f|\u20e3|[#*0-9])+$/u;

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) return null;
    chunks.push(chunk as Buffer);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function hasToken(header: string | undefined, token: string): boolean {
  const given = Buffer.from(/^Bearer (.+)$/.exec(header ?? "")?.[1] ?? "");
  const expected = Buffer.from(token);
  return token.length > 0 && given.length === expected.length && timingSafeEqual(given, expected);
}

/** GET /chats, GET /chats/:phone, POST /chats/:phone/hantar {teks}, POST /chats/:phone/ambil {staf}, POST /chats/:phone/baca,
 *  POST /chats/:phone/tanda {pin?, label?}, POST /chats/:phone/gambar {data, kapsyen?}, POST /chats/:phone/pelekat {id | media},
 *  POST /chats/:phone/reaksi {mesej, emoji}, GET /pelekat, GET /pelekat/:id, POST /pelekat {data | media}, POST /pelekat/:id/buang */
export function createInboxServer(options: InboxServerOptions): Server {
  return createServer(async (req, res) => {
    if (!hasToken(req.headers.authorization, options.token)) return json(res, 401, { ralat: "Ditolak." });
    const url = new URL(req.url ?? "/", "http://localhost");
    const pilih = url.searchParams.get("cawangan");
    const cabang = pilih && options.cawangan ? options.cawangan(pilih) : options;
    if (!cabang) return json(res, 404, { ralat: "Cawangan ini belum ada nombor WhatsApp." });
    const { inbox, send, onStaffReply, media, messenger, onDisekat } = cabang;
    const pelekat = options.pelekat;
    if (url.pathname === "/chats" && req.method === "GET") return json(res, 200, { chats: inbox.list() });
    const fail = (res2: ServerResponse, g: Gambar) => {
      res2.writeHead(200, { "Content-Type": g.mime, "Content-Length": g.data.length, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res2.end(g.data);
    };

    // The clinic's stickers.
    if (url.pathname === "/pelekat" && req.method === "GET") return json(res, 200, { pelekat: pelekat?.senarai() ?? [] });
    const pelekatMatch = /^\/pelekat\/([0-9a-f-]{36})(\/buang)?$/.exec(url.pathname);
    if (pelekatMatch && req.method === "GET" && !pelekatMatch[2]) {
      const g = pelekat?.ambil(pelekatMatch[1]!);
      return g ? fail(res, g) : json(res, 404, { ralat: "Pelekat tiada." });
    }
    if (pelekatMatch?.[2] && req.method === "POST") {
      return pelekat?.buang(pelekatMatch[1]!) ? json(res, 200, { ok: true }) : json(res, 404, { ralat: "Pelekat tiada." });
    }
    if (url.pathname === "/pelekat" && req.method === "POST") {
      if (!pelekat) return json(res, 503, { ralat: "Pelekat belum aktif." });
      const body = await readJson(req, MAX_GAMBAR_BODY);
      if (!body) return json(res, 400, { ralat: "Gambar terlalu besar (had 5 MB) atau data tidak sah." });
      try {
        // From a file staff chose, or a sticker a patient sent (kept 7 days in the branch's pictures).
        const dariMedia = typeof body.media === "string" ? media?.ambil(body.media) : null;
        if (typeof body.media === "string" && !dariMedia) return json(res, 404, { ralat: "Pelekat itu sudah dipadam." });
        const g = dariMedia ? await pelekatSah(dariMedia) : await jadiPelekat({ mime: "", data: Buffer.from(String(body.data ?? ""), "base64") });
        return json(res, 200, { id: pelekat.simpan(g) });
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        return json(res, 400, { ralat: /^(Bukan|Had|Gambar)/.test(message) ? (message === "Bukan gambar" ? "Fail ini bukan gambar." : message) : "Gambar ini tidak dapat dijadikan pelekat." });
      }
    }
    const mediaMatch = /^\/media\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (mediaMatch && req.method === "GET") {
      const gambar = media?.ambil(mediaMatch[1]!);
      if (!gambar) return json(res, 404, { ralat: "Gambar tiada atau sudah dipadam." });
      res.writeHead(200, { "Content-Type": gambar.mime, "Content-Length": gambar.data.length, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(gambar.data);
      return;
    }
    const match = /^\/chats\/(\d{6,20}|[A-Za-z]{2}\.[A-Za-z0-9_-]{1,128})(?:\/(hantar|ambil|baca|tanda|gambar|pelekat|reaksi))?$/.exec(url.pathname);
    if (!match) return json(res, 404, { ralat: "Tiada." });
    const [, phone, action] = match as unknown as [string, string, string | undefined];
    const chat = inbox.get(phone);
    if (!chat) return json(res, 404, { ralat: "Chat tiada." });
    if (!action && req.method === "GET") return json(res, 200, chat);
    if (!action || req.method !== "POST") return json(res, 405, { ralat: "Tidak dibenarkan." });
    const body = await readJson(req, action === "gambar" ? MAX_GAMBAR_BODY : undefined);
    if (!body) return json(res, 400, { ralat: action === "gambar" ? "Gambar terlalu besar (had 5 MB)." : "Data tidak sah." });
    const oleh = typeof body.oleh === "string" ? body.oleh : undefined;

    if (action === "baca") {
      inbox.markRead(phone);
      return json(res, 200, { ok: true });
    }
    if (action === "tanda") {
      inbox.tanda(phone, body);
      const semasa = inbox.get(phone)!;
      return json(res, 200, { pin: semasa.pin === true, label: semasa.label ?? [] });
    }
    if (action === "ambil") {
      inbox.setStaff(phone, body.staf === true);
      return json(res, 200, { ok: true, stafAktif: inbox.staffActive(phone) });
    }
    if (!inbox.canReply(phone) && (action === "gambar" || action === "pelekat" || action === "reaksi")) {
      onDisekat?.(phone, action === "gambar" ? "image" : action === "pelekat" ? "sticker" : "reaction", LUAR_24_JAM);
      return json(res, 409, { ralat: "Sudah lebih 24 jam sejak pesakit mesej. WhatsApp hanya benarkan balasan selepas pesakit mesej semula." });
    }
    if (action === "reaksi") {
      const emoji = typeof body.emoji === "string" ? body.emoji : "";
      if (emoji && !SATU_EMOJI.test(emoji)) return json(res, 400, { ralat: "Reaksi mesti satu emoji." });
      const sasaran = chat.mesej.find((m) => m.id === body.mesej);
      if (!sasaran?.waId) return json(res, 404, { ralat: "Mesej ini tidak boleh diberi reaksi." });
      if (!messenger) return json(res, 503, { ralat: "Reaksi belum aktif." });
      try {
        await messenger.reaksi(phone, sasaran.waId, emoji);
      } catch (error) {
        console.error(`Staff reaction not sent: ${error instanceof Error ? error.message : error}`);
        return json(res, 502, { ralat: "WhatsApp tidak menerima reaksi ini. Cuba lagi sebentar." });
      }
      return json(res, 200, inbox.reaksi(phone, sasaran.id, emoji, "staf"));
    }
    if (action === "gambar" || action === "pelekat") {
      if (!messenger || !media) return json(res, 503, { ralat: "Hantar gambar belum aktif." });
      let g: Gambar | null = null;
      const kapsyen = action === "gambar" && typeof body.kapsyen === "string" ? body.kapsyen.trim().slice(0, 1024) : "";
      try {
        if (action === "gambar") g = await gambarUntukHantar({ mime: "", data: Buffer.from(String(body.data ?? ""), "base64") });
        else {
          const asal = typeof body.id === "string" ? pelekat?.ambil(body.id) : typeof body.media === "string" ? media.ambil(body.media) : null;
          g = asal ? await pelekatSah(asal) : null;
        }
      } catch {
        g = null;
      }
      if (!g) return json(res, 400, { ralat: action === "gambar" ? "Fail ini bukan gambar." : "Pelekat tiada atau sudah dipadam." });
      // Kept like a patient's picture (7 days), so the chat shows what staff sent.
      const simpanId = media.simpan(g);
      const teksSimpan = action === "gambar" ? `[Gambar]${kapsyen ? ` ${kapsyen}` : ""}` : "[Pelekat]";
      try {
        const waId = action === "gambar" ? await messenger.gambar(phone, g, kapsyen || undefined) : await messenger.pelekat(phone, g);
        const message = inbox.outgoing(phone, teksSimpan, "staf", waId, false, oleh, undefined, { [action]: simpanId });
        onStaffReply?.(phone, teksSimpan);
        return json(res, 200, message);
      } catch (error) {
        console.error(`Staff ${action === "gambar" ? "picture" : "sticker"} not sent: ${error instanceof Error ? error.message : error}`);
        return json(res, 502, { ralat: "WhatsApp tidak menerima fail ini. Cuba lagi sebentar." });
      }
    }
    const teks = typeof body.teks === "string" ? body.teks.trim() : "";
    if (!teks) return json(res, 400, { ralat: "Tulis mesej dahulu." });
    if (teks.length > MAX_TEXT) return json(res, 400, { ralat: "Mesej terlalu panjang." });
    if (!inbox.canReply(phone)) {
      onDisekat?.(phone, "text", LUAR_24_JAM);
      return json(res, 409, { ralat: "Sudah lebih 24 jam sejak pesakit mesej. WhatsApp hanya benarkan balasan selepas pesakit mesej semula." });
    }
    try {
      const waId = await send(phone, teks);
      const message = inbox.outgoing(phone, teks, "staf", waId, false, oleh);
      onStaffReply?.(phone, teks);
      return json(res, 200, message);
    } catch (error) {
      console.error(`Staff message to a chat not sent: ${error instanceof Error ? error.message : error}`);
      return json(res, 502, { ralat: "WhatsApp tidak menerima mesej ini. Cuba lagi sebentar." });
    }
  });
}
