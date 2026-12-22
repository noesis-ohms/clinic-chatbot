import Anthropic from "@anthropic-ai/sdk";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { parseArgs } from "node:util";
import { loadAgentTeam } from "./agents.ts";
import { answer, DEFAULT_MODEL, type GambarInput, type BotReply, type ChatTurn, type Jejak, type Langkah, type SebabStaf, type Susulan, type Tempahan } from "./bot.ts";
import { smtpMailer, staffEmail, type StaffCase } from "./emel.ts";
import { appointmentUpdateText, bookingContext, bookingReply, fatihBooker, readAppointmentUpdate, validBookingDate, type AppointmentUpdate, type BookingStatus } from "./fatih.ts";
import { kandunganPaths, kandunganReader } from "./kandungan.ts";
import { notaRoster, rosterReader } from "./roster.ts";
import { appendRecord, DEFAULT_LOG_PATH, readRecords, type ChatRecord } from "./log.ts";
import { bacaPakej, bacaTetapanJualan, notaPakej, pakejAktif, pakejPath, tetapanJualanPath } from "./pakej.ts";
import { bacaProspek, perluSusul, prospekPath, ringkasSusulan, SenaraiProspek, tulisSusulan } from "./susul.ts";
import { ringkasJualan } from "./jualan.ts";
import { emelJualan, masaHantarLaporan, tandaLaporanDihantar } from "./laporan-jualan.ts";
import { loadAnalisis } from "./analisis.ts";
import { createInboxServer, DEFAULT_INBOX_PATH, Inbox } from "./inbox.ts";
import { DEFAULT_OTAK_PATH, otakReader } from "./otak.ts";
import { FALLBACK_REPLY } from "./prompt.ts";
import { cawanganReader, laluan, UTAMA, type Cawangan } from "./cawangan.ts";
import { graphMediaFetcher, MediaStore, PelekatStore } from "./media.ts";
import { LogMesej, nilaiRalat, RalatWhatsApp, type RekodMesej, type ResitWhatsApp } from "./logmesej.ts";

// WhatsApp channel, through Meta's WhatsApp Cloud API.
// Meta sends each patient message to the webhook; the bot answers and replies through the Graph API.
// Run as `npm run whatsapp` with the WHATSAPP_* variables and ANTHROPIC_API_KEY set.

/** A chat that has been quiet this long starts afresh: new conversation, no history. */
const SESSION_IDLE_MS = 30 * 60 * 1000;
/** Earlier messages kept per chat (the bot itself replays at most this many). */
const MAX_HISTORY = 10;
/** Messages one number may send in an hour before the bot stops answering, to cap API cost. */
const HOURLY_LIMIT = 20;
/** WhatsApp's limit on one text message. */
const MAX_TEXT = 4096;
const MAX_BODY_BYTES = 1024 * 1024;

const LIMIT_REPLY =
  "Maaf, terlalu banyak mesej dalam masa singkat. Sila cuba lagi sebentar lagi atau hubungi klinik terus. / " +
  "Sorry, too many messages in a short time. Please try again later or contact the clinic directly.";
const TEXT_ONLY_REPLY =
  "Maaf, saya hanya boleh membaca mesej bertulis dan gambar. Sila taip soalan anda. / " +
  "Sorry, I can only read text messages and pictures. Please type your question.";
const IMAGE_FAILED_REPLY =
  "Maaf, gambar tu tak dapat dibuka. Boleh hantar sekali lagi, atau taip soalan anda? / " +
  "Sorry, I couldn't open that picture. Could you send it again, or type your question?";

/** One incoming message from Meta's webhook payload. */
export interface IncomingWhatsApp {
  id: string;
  from: string;
  type: string;
  text?: string;
  /** The patient's WhatsApp profile name, when Meta sends it. */
  name?: string;
  /** Meta's phone number ID of the clinic number the message was sent to: it picks the branch. */
  keNombor?: string;
  /** For a picture: Meta's media id and type. Its caption is in `text`. */
  media?: { id: string; mime: string };
  /** The picture itself, once fetched: base64 for Claude, and its id in the branch's MediaStore for staff. */
  gambar?: GambarInput & { simpanId?: string };
  /** For a reaction: the message reacted to (WhatsApp's id) and the emoji; an empty emoji takes the reaction away. */
  reaksi?: { waId: string; emoji: string };
}

/** Who a patient is: their phone number, or, when they use a WhatsApp username and hide it, Meta's
 *  business-scoped user id (BSUID: a country code, a dot and letters or digits, e.g. "MY.ab12"). */
export const ID_PESAKIT = /^(?:\d{1,20}|[A-Za-z]{2}\.[A-Za-z0-9_-]{1,128})$/;
export const adaNombor = (id: string): boolean => /^\d{1,20}$/.test(id);

/** Pulls the patients' messages out of a webhook payload. Status updates and other events are ignored. */
export function parseWebhook(payload: unknown): IncomingWhatsApp[] {
  const messages: IncomingWhatsApp[] = [];
  const entries = (payload as { entry?: unknown[] })?.entry;
  if (!Array.isArray(entries)) return messages;
  for (const entry of entries) {
    for (const change of (entry as { changes?: unknown[] })?.changes ?? []) {
      const value = (change as { value?: { messages?: unknown[]; contacts?: unknown[]; metadata?: { phone_number_id?: unknown } } })?.value;
      const keNombor = typeof value?.metadata?.phone_number_id === "string" ? value.metadata.phone_number_id : undefined;
      const names = new Map<string, string>();
      for (const contact of value?.contacts ?? []) {
        const c = contact as { wa_id?: unknown; user_id?: unknown; profile?: { name?: unknown } };
        if (typeof c.profile?.name !== "string") continue;
        for (const id of [c.wa_id, c.user_id]) if (typeof id === "string") names.set(id, c.profile.name);
      }
      for (const raw of value?.messages ?? []) {
        const message = raw as {
          id?: unknown; from?: unknown; from_user_id?: unknown; type?: unknown; text?: { body?: unknown };
          image?: { id?: unknown; mime_type?: unknown; caption?: unknown }; sticker?: { id?: unknown; mime_type?: unknown };
          reaction?: { message_id?: unknown; emoji?: unknown };
        };
        // The phone number when Meta gives it (it keeps the chat the clinic already has), else the username's id.
        const from = [message.from, message.from_user_id].find((id): id is string => typeof id === "string" && ID_PESAKIT.test(id));
        if (typeof message.id !== "string" || typeof message.type !== "string") continue;
        if (!from) {
          console.error("WhatsApp message skipped: no phone number or username id in a form the bot knows.");
          continue;
        }
        const image = message.type === "image" && typeof message.image?.id === "string" ? message.image
          : message.type === "sticker" && typeof message.sticker?.id === "string" ? message.sticker : undefined;
        const reaction = message.type === "reaction" && typeof message.reaction?.message_id === "string" ? message.reaction : undefined;
        if (message.type === "reaction" && !reaction) continue;
        messages.push({
          id: message.id,
          from,
          type: message.type,
          text: typeof message.text?.body === "string" ? message.text.body : image && "caption" in image && typeof image.caption === "string" ? image.caption : undefined,
          ...(image ? { media: { id: image.id as string, mime: typeof image.mime_type === "string" ? image.mime_type : "" } } : {}),
          ...(reaction ? { reaksi: { waId: reaction.message_id as string, emoji: typeof reaction.emoji === "string" ? reaction.emoji.slice(0, 16) : "" } } : {}),
          ...(names.has(from) ? { name: names.get(from) } : {}),
          ...(keNombor ? { keNombor } : {}),
        });
      }
    }
  }
  return messages;
}

/** Pulls delivery and read receipts (sent, delivered, read, failed) out of a webhook payload, with Meta's error for a failure. */
export function parseStatuses(payload: unknown): ResitWhatsApp[] {
  const statuses: ResitWhatsApp[] = [];
  const entries = (payload as { entry?: unknown[] })?.entry;
  if (!Array.isArray(entries)) return statuses;
  for (const entry of entries) {
    for (const change of (entry as { changes?: unknown[] })?.changes ?? []) {
      const value = (change as { value?: { statuses?: unknown[]; metadata?: { phone_number_id?: unknown } } })?.value;
      const keNombor = typeof value?.metadata?.phone_number_id === "string" ? value.metadata.phone_number_id : undefined;
      for (const raw of value?.statuses ?? []) {
        const status = raw as {
          id?: unknown; status?: unknown; recipient_id?: unknown; recipient_user_id?: unknown;
          errors?: { code?: unknown; title?: unknown; message?: unknown; error_data?: { details?: unknown } }[];
        };
        if (typeof status.id !== "string" || typeof status.status !== "string") continue;
        const penerima = [status.recipient_id, status.recipient_user_id].find((id): id is string => typeof id === "string" && ID_PESAKIT.test(id));
        const ralat = Array.isArray(status.errors) ? status.errors[0] : undefined;
        const tajuk = [ralat?.error_data?.details, ralat?.message, ralat?.title].find((t): t is string => typeof t === "string");
        statuses.push({
          id: status.id, status: status.status,
          ...(penerima ? { penerima } : {}), ...(keNombor ? { keNombor } : {}),
          ...(typeof ralat?.code === "number" ? { kod: ralat.code } : {}), ...(tajuk ? { tajuk: tajuk.slice(0, 300) } : {}),
        });
      }
    }
  }
  return statuses;
}

/** Checks Meta's X-Hub-Signature-256 header: an HMAC of the raw body with the app secret. */
export function validSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  const match = /^sha256=([0-9a-f]{64})$/i.exec(header ?? "");
  if (!match) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  const given = Buffer.from(match[1]!, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

interface Chat {
  conversationId: string;
  lastSeen: number;
  history: ChatTurn[];
  recent: number[];
  limitNoticeSent: boolean;
  /** Messages from one number are answered one at a time, in order. */
  queue: Promise<void>;
  /** Messages that came while the bot was still answering: answered together, as one. */
  pending: IncomingWhatsApp[];
  /** The open staff case in this conversation: staff are e-mailed once when it opens, once when details come. */
  kes?: { sebab: SebabStaf | null; kecemasan: boolean; susulan?: Susulan };
}

export interface WhatsAppBotOptions {
  /** Gets the bot's reply; throws when the Claude API call fails. */
  getReply: (question: string, history: ChatTurn[], onLangkah?: (langkah: Langkah) => void, gambar?: GambarInput) => Promise<BotReply>;
  /** Sends a text message to a WhatsApp number; a bot reply comes with how it was made. */
  send: (to: string, text: string, jejak?: Jejak) => Promise<void>;
  /** What the bot is doing for this number right now (null when done), for the dashboard. */
  langkah?: (from: string, langkah: Langkah | null) => void;
  /** Stores one exchange in the chat log. */
  log: (record: ChatRecord) => void;
  /** Turns a phone number into a stable id for the log that does not reveal the number. */
  pseudonym: (from: string) => string;
  /** Sends a confirmed appointment request to the clinic (Fatih). Without it, requests are not sent. */
  book?: (from: string, messageId: string, tempahan: Tempahan) => Promise<BookingStatus>;
  /** Tells the clinic about a chat that needs staff (by e-mail). Failures are logged, never shown to the patient. */
  notifyStaff?: (kes: StaffCase) => Promise<void>;
  /** Notes a patient's message the bot did not answer as it should (rate limit, AI error), for the message log. */
  nota?: (waId: string, status: "gagal" | "disekat", sebab: string) => void;
  /** True while staff have taken a chat over: the bot then reads along but does not answer. */
  paused?: (from: string) => boolean;
  /** After each reply: for following up leads (src/susul.ts). */
  onJawab?: (from: string, info: { conversationId: string; reply: Omit<BotReply, "tempahan" | "jejak">; status?: BookingStatus }) => void;
  now?: () => number;
}

/** Several messages from one person as one question: their texts and captions, one per line, with the newest picture.
 *  The newest message's id stands for them. */
function combine(messages: IncomingWhatsApp[]): IncomingWhatsApp {
  const last = messages.at(-1)!;
  if (messages.length === 1) return last;
  const texts = messages.flatMap((m) => ((m.type === "text" || m.type === "image") && m.text?.trim() ? [m.text.trim()] : []));
  const name = messages.find((m) => m.name)?.name;
  const withImage = messages.findLast((m) => m.type === "image");
  if (withImage) return { ...last, type: "image", text: texts.join("\n"), media: withImage.media, gambar: withImage.gambar, ...(name ? { name } : {}) };
  return texts.length ? { ...last, type: "text", text: texts.join("\n"), ...(name ? { name } : {}) } : last;
}

/** How a message is kept in the history and the log: a picture is "[Gambar]" and its caption. */
function asText(message: IncomingWhatsApp): string {
  const text = message.text?.trim() ?? "";
  return message.type === "image" ? `[Gambar]${text ? ` ${text}` : ""}` : text;
}

/** Answers patients' WhatsApp messages: keeps each chat's recent history, limits how fast one number can send. */
export class WhatsAppBot {
  private readonly chats = new Map<string, Chat>();
  private readonly seen = new Set<string>();
  private readonly options: WhatsAppBotOptions;
  private readonly now: () => number;

  constructor(options: WhatsAppBotOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  /** Queues a message. Resolves once it has been answered. Meta resends messages, so repeats are skipped. */
  handle(message: IncomingWhatsApp): Promise<void> {
    // A sticker or a reaction (a thumbs-up, a "thank you") needs no answer: staff see it in the inbox.
    if (message.type === "sticker" || message.type === "reaction") return Promise.resolve();
    if (this.seen.has(message.id)) return Promise.resolve();
    this.seen.add(message.id);
    if (this.seen.size > 5000) this.seen.delete(this.seen.values().next().value!);

    const chat = this.chatFor(message.from);
    chat.pending.push(message);
    // People often send several short messages in a row. Those that arrive while the bot is still answering
    // get one reply together, instead of one slow reply each.
    if (chat.pending.length === 1) {
      chat.queue = chat.queue.then(() => this.process(chat, combine(chat.pending.splice(0)))).catch((error) => {
        console.error(`WhatsApp message ${message.id} failed: ${error instanceof Error ? error.message : error}`);
      });
    }
    return chat.queue;
  }

  /** Staff answered this number from the dashboard: the bot keeps it in the history for when it answers again. */
  noteStaffReply(from: string, text: string): void {
    const chat = this.chatFor(from);
    chat.history.push({ role: "assistant", text });
    chat.history.splice(0, Math.max(0, chat.history.length - MAX_HISTORY));
  }

  /** The bot followed up this number by itself: the message joins the history, and a reply soon after stays in the same conversation. */
  noteSusulan(from: string, conversationId: string, text: string): void {
    const chat = this.chatFor(from);
    chat.conversationId = conversationId;
    chat.history.push({ role: "assistant", text });
    chat.history.splice(0, Math.max(0, chat.history.length - MAX_HISTORY));
  }

  /** Opens a staff case on the first message that needs staff, and e-mails the clinic about it and about the patient's details. */
  private async followUp(chat: Chat, message: IncomingWhatsApp, result: BotReply, now: number): Promise<void> {
    const emails: StaffCase[] = [];
    const base = { telefon: message.from, namaWhatsApp: message.name, masa: new Date(now) };
    if ((result.perluStaf || result.kecemasan) && (!chat.kes || (result.kecemasan && !chat.kes.kecemasan))) {
      chat.kes = { sebab: result.sebabStaf ?? chat.kes?.sebab ?? null, kecemasan: result.kecemasan, susulan: result.susulan ?? chat.kes?.susulan };
      emails.push({ ...base, jenis: "baru", sebab: chat.kes.sebab, kecemasan: chat.kes.kecemasan, susulan: chat.kes.susulan });
    } else if (chat.kes && result.susulan && !chat.kes.susulan) {
      chat.kes.susulan = result.susulan;
      emails.push({ ...base, jenis: "butiran", sebab: chat.kes.sebab, kecemasan: chat.kes.kecemasan, susulan: result.susulan });
    }
    if (!this.options.notifyStaff) return;
    for (const kes of emails) {
      try {
        await this.options.notifyStaff(kes);
      } catch (error) {
        console.error(`Staff e-mail not sent: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  private chatFor(from: string): Chat {
    const now = this.now();
    for (const [number, chat] of this.chats) {
      if (now - chat.lastSeen > SESSION_IDLE_MS) this.chats.delete(number);
    }
    let chat = this.chats.get(from);
    if (!chat) {
      chat = {
        conversationId: `wa-${this.options.pseudonym(`${from}:${now}`)}`,
        lastSeen: now, history: [], recent: [], limitNoticeSent: false, queue: Promise.resolve(), pending: [],
      };
      this.chats.set(from, chat);
    }
    chat.lastSeen = now;
    return chat;
  }

  private async process(chat: Chat, message: IncomingWhatsApp): Promise<void> {
    const { send, log, getReply } = this.options;
    const now = this.now();
    if (this.options.paused?.(message.from)) {
      if (asText(message)) {
        chat.history.push({ role: "user", text: asText(message) });
        chat.history.splice(0, Math.max(0, chat.history.length - MAX_HISTORY));
      }
      return;
    }
    chat.recent = chat.recent.filter((time) => now - time < 60 * 60 * 1000);
    if (chat.recent.length >= HOURLY_LIMIT) {
      this.options.nota?.(message.id, "disekat", `Had ${HOURLY_LIMIT} mesej sejam: bot tidak jawab`);
      if (!chat.limitNoticeSent) {
        chat.limitNoticeSent = true;
        await send(message.from, LIMIT_REPLY);
      }
      return;
    }
    chat.recent.push(now);
    chat.limitNoticeSent = false;

    const question = message.text?.trim() ?? "";
    if (message.type === "image" && !message.gambar) {
      await send(message.from, IMAGE_FAILED_REPLY);
      return;
    }
    if (!(message.type === "text" && question) && message.type !== "image") {
      await send(message.from, TEXT_ONLY_REPLY);
      return;
    }
    const gambar = message.gambar ? { mime: message.gambar.mime, data: message.gambar.data } : undefined;

    const base = { ts: new Date(now).toISOString(), conversationId: chat.conversationId, channel: "whatsapp", question: asText(message) };
    try {
      const { tempahan, jejak, ...result } = await getReply(question, chat.history, (l) => this.options.langkah?.(message.from, l), gambar);
      let status: BookingStatus | undefined;
      if (tempahan && this.options.book) {
        status = validBookingDate(tempahan.tarikh, new Date(now)) ? await this.options.book(message.from, message.id, tempahan) : "invalid";
        result.reply = bookingReply(status, tempahan);
        if (status === "error" || status === "no_phone") {
          result.perluStaf = true;
          result.sebabStaf = "temujanji";
        }
      }
      if (jejak && status) {
        jejak.semakan.tempahan = status;
        jejak.semakan.perluStaf = result.perluStaf;
      }
      this.options.langkah?.(message.from, null);
      await send(message.from, result.reply.slice(0, MAX_TEXT), jejak);
      chat.history.push({ role: "user", text: asText(message) }, { role: "assistant", text: result.reply, agentId: result.agentId });
      chat.history.splice(0, Math.max(0, chat.history.length - MAX_HISTORY));
      const needsStaff = result.perluStaf || result.kecemasan;
      log({
        ...base, ...result, ...(status ? { tempahan: status } : {}), latencyMs: this.now() - now,
        ...(needsStaff || result.susulan ? { telefon: message.from } : {}),
      });
      try {
        this.options.onJawab?.(message.from, { conversationId: chat.conversationId, reply: result, ...(status ? { status } : {}) });
      } catch (error) {
        console.error(`Lead list not updated: ${error instanceof Error ? error.message : error}`);
      }
      await this.followUp(chat, message, result, now);
    } catch (error) {
      this.options.langkah?.(message.from, null);
      const reason = error instanceof Error ? error.message : String(error);
      // Meta refused the reply itself (past the 24-hour window, blocked…): a sorry message would be refused too.
      // The message log already shows the refused reply and why.
      const ditolakMeta = error instanceof RalatWhatsApp;
      if (!ditolakMeta) this.options.nota?.(message.id, "gagal", "Bot tak dapat jawab (ralat AI): mesej maaf dihantar");
      log({
        ...base, agentId: "", reply: "", kecemasan: false, maklumatTiada: false, perluStaf: false,
        refusal: false, fallbackUsed: false, latencyMs: this.now() - now,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, error: reason,
      });
      if (!ditolakMeta) await send(message.from, FALLBACK_REPLY);
    }
  }
}

export interface WebhookOptions {
  verifyToken: string;
  appSecret: string;
  onMessage: (message: IncomingWhatsApp) => void;
  /** Delivery and read receipts for messages sent. */
  onStatus?: (status: ResitWhatsApp) => void;
  /** A webhook call that was refused (bad signature, too large): for the message log. */
  onDitolak?: (sebab: string) => void;
  /** Fatih's token: it signs its appointment updates (X-Fatih-Signature). Without it, updates are refused. */
  fatihToken?: string;
  onAppointment?: (update: AppointmentUpdate) => void;
}

/** Sends Fatih's news about a WhatsApp appointment request to the patient. Falls back to an approved template. */
export async function tellPatient(
  update: AppointmentUpdate,
  send: (to: string, text: string) => Promise<void>,
  sendTemplate?: (to: string, params: string[]) => Promise<void>,
): Promise<void> {
  const { text, short } = appointmentUpdateText(update);
  try {
    await send(update.phone, text);
  } catch (error) {
    // Outside WhatsApp's 24-hour window only an approved template can be sent.
    if (!sendTemplate) throw error;
    await sendTemplate(update.phone, [update.branch ?? "klinik", short]);
  }
}

/** The webhook Meta calls: GET to verify the URL once, POST for each event. Any path ending in /webhook. */
export function createWebhookServer({ verifyToken, appSecret, onMessage, onStatus, onDitolak, fatihToken, onAppointment }: WebhookOptions): Server {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname.endsWith("/fatih/appointment") && req.method === "POST") {
      const body = await readBody(req);
      const signature = req.headers["x-fatih-signature"] as string | undefined;
      if (!body || !fatihToken || !onAppointment || !validSignature(body, signature, fatihToken)) {
        res.writeHead(401).end();
        return;
      }
      let update: AppointmentUpdate | null = null;
      try {
        update = readAppointmentUpdate(JSON.parse(body.toString("utf8")));
      } catch {
        update = null;
      }
      res.writeHead(update ? 200 : 422).end();
      if (update) onAppointment(update);
      return;
    }
    if (!url.pathname.endsWith("/webhook")) {
      res.writeHead(404).end();
      return;
    }
    if (req.method === "GET") {
      const ok = url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === verifyToken;
      res.writeHead(ok ? 200 : 403, { "Content-Type": "text/plain" }).end(ok ? (url.searchParams.get("hub.challenge") ?? "") : "");
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const body = await readBody(req);
    if (!body || !validSignature(body, req.headers["x-hub-signature-256"] as string | undefined, appSecret)) {
      // Nothing from the body is logged: it is not known to be Meta's.
      console.error(body ? "Webhook refused: bad signature (check WHATSAPP_APP_SECRET)." : "Webhook refused: body too large.");
      onDitolak?.(body ? "Webhook ditolak: tandatangan salah (semak WHATSAPP_APP_SECRET)" : "Webhook ditolak: terlalu besar");
      res.writeHead(401).end();
      return;
    }
    // Answer Meta at once; replies go out through the Graph API when ready.
    res.writeHead(200).end();
    let payload: unknown;
    try {
      payload = JSON.parse(body.toString("utf8"));
    } catch {
      return;
    }
    for (const message of parseWebhook(payload)) onMessage(message);
    if (onStatus) for (const status of parseStatuses(payload)) onStatus(status);
  });
}

async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Where a message goes: "to" for a phone number, "recipient" for a username's id. */
function penerima(id: string): { to: string } | { recipient: string } {
  return adaNombor(id) ? { to: id } : { recipient: id };
}

/** Sends an approved message template (for messages outside WhatsApp's 24-hour window). */
export function graphTemplateSender(token: string, phoneNumberId: string, apiVersion: string, name: string, language: string) {
  return async (to: string, params: string[]): Promise<void> => {
    const response = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", ...penerima(to), type: "template",
        template: { name, language: { code: language }, components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }] },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new RalatWhatsApp("WhatsApp template send failed", response.status, detail);
    }
  };
}

/** Sends a text message through the WhatsApp Cloud API. */
export function graphSender(token: string, phoneNumberId: string, apiVersion: string) {
  /** Resolves to WhatsApp's id for the message, used to match its delivery and read receipts. */
  return async (to: string, text: string): Promise<string | undefined> => {
    const response = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...penerima(to), type: "text", text: { body: text, preview_url: false } }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new RalatWhatsApp("WhatsApp send failed", response.status, detail);
    }
    const result = (await response.json().catch(() => null)) as { messages?: { id?: unknown }[] } | null;
    const id = result?.messages?.[0]?.id;
    return typeof id === "string" ? id : undefined;
  };
}

/** Pictures, stickers and reactions staff send from the dashboard. Each resolves to WhatsApp's id for the message. */
export interface Messenger {
  gambar: (to: string, gambar: { mime: string; data: Buffer }, kapsyen?: string) => Promise<string | undefined>;
  pelekat: (to: string, pelekat: { mime: string; data: Buffer }) => Promise<string | undefined>;
  reaksi: (to: string, waId: string, emoji: string) => Promise<string | undefined>;
}

export function graphMessenger(token: string, phoneNumberId: string, apiVersion: string, fetchFn: typeof fetch = fetch): Messenger {
  const base = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}`;
  const auth = { Authorization: `Bearer ${token}` };
  // A file goes to Meta first; the message then names it by the id Meta gives.
  const muatNaik = async (fail: { mime: string; data: Buffer }): Promise<string> => {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", fail.mime);
    form.append("file", new Blob([new Uint8Array(fail.data)], { type: fail.mime }), fail.mime === "image/webp" ? "pelekat.webp" : "gambar.jpg");
    const response = await fetchFn(`${base}/media`, { method: "POST", headers: auth, body: form, signal: AbortSignal.timeout(45_000) });
    const detail = await response.text().catch(() => "");
    let result: { id?: unknown } | null = null;
    try { result = JSON.parse(detail) as { id?: unknown }; } catch { result = null; }
    if (!response.ok || typeof result?.id !== "string") throw new RalatWhatsApp("WhatsApp media upload failed", response.status, detail);
    return result.id;
  };
  const hantar = async (to: string, isi: Record<string, unknown>): Promise<string | undefined> => {
    const response = await fetchFn(`${base}/messages`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...penerima(to), ...isi }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new RalatWhatsApp("WhatsApp send failed", response.status, detail);
    }
    const result = (await response.json().catch(() => null)) as { messages?: { id?: unknown }[] } | null;
    const id = result?.messages?.[0]?.id;
    return typeof id === "string" ? id : undefined;
  };
  return {
    gambar: async (to, gambar, kapsyen) => hantar(to, { type: "image", image: { id: await muatNaik(gambar), ...(kapsyen ? { caption: kapsyen } : {}) } }),
    pelekat: async (to, pelekat) => hantar(to, { type: "sticker", sticker: { id: await muatNaik(pelekat) } }),
    reaksi: (to, waId, emoji) => hantar(to, { type: "reaction", reaction: { message_id: waId, emoji } }),
  };
}

/** E-mails new staff cases when SMTP_USER and SMTP_PASS are set (deploy/setup-email.sh), to the branch's address. */
function mailStaff(cawangan: Cawangan): ((kes: StaffCase) => Promise<void>) | undefined {
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!user || !pass) {
    console.log("Staff e-mails: off (run deploy/setup-email.sh)");
    return undefined;
  }
  const to = cawangan.emel || process.env.ALERT_EMAIL || user;
  const mail = smtpMailer({
    host: process.env.SMTP_HOST || "smtp.gmail.com", port: Number(process.env.SMTP_PORT || 465), user, pass,
    from: `chatyclinic <${user}>`, to,
  });
  const dashboardUrl = process.env.DASHBOARD_HOST ? `https://${process.env.DASHBOARD_HOST}/dashboard/` : undefined;
  console.log(`Staff e-mails (${cawangan.nama}): on`);
  return async (kes) => {
    const { subject, text } = staffEmail(kes, dashboardUrl);
    await mail(cawangan.id === UTAMA ? subject : `[${cawangan.nama}] ${subject}`, text);
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      data: { type: "string", default: "data" },
      agents: { type: "string", default: "agents" },
      log: { type: "string", default: DEFAULT_LOG_PATH },
      otak: { type: "string", default: DEFAULT_OTAK_PATH },
      inbox: { type: "string", default: DEFAULT_INBOX_PATH },
    },
  });
  const env = (name: string): string => {
    const value = process.env[name];
    if (!value) {
      console.error(`Set ${name} before starting the WhatsApp bot.`);
      process.exit(1);
    }
    return value;
  };
  const appSecret = env("WHATSAPP_APP_SECRET");
  const verifyToken = env("WHATSAPP_VERIFY_TOKEN");
  const apiVersion = process.env.WHATSAPP_API_VERSION || "v23.0";
  const token = env("WHATSAPP_TOKEN");
  env("WHATSAPP_PHONE_NUMBER_ID");
  env("ANTHROPIC_API_KEY");
  // Docker stops the bot with SIGTERM: exit normally so the inboxes' last changes are written.
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => process.exit(0));

  const client = new Anthropic();
  const model = process.env.CLAUDE_MODEL || DEFAULT_MODEL;
  const team = loadAgentTeam(values.agents);
  const readGaya = kandunganReader(kandunganPaths("gaya", values.data));
  // Branches (src/cawangan.ts): a bot, inbox and WhatsApp number each, made the first time a branch is needed,
  // so a branch added on the dashboard works without a restart.
  const senaraiCawangan = cawanganReader(`${values.data}/cawangan.json`);
  const fatihReady = Boolean(process.env.FATIH_URL && process.env.FATIH_TOKEN);
  const template = process.env.WHATSAPP_TEMPLATE_APPOINTMENT;
  const ambilMedia = graphMediaFetcher(token, apiVersion);
  // Log mesej: every message in and out and what became of it, for the dashboard (src/logmesej.ts).
  const jurnal = new LogMesej(`${values.data}/log-mesej.jsonl`);
  /** A send that writes itself into the message log: sent (with WhatsApp's id), or failed or blocked and why. */
  const dicatat = <A extends unknown[]>(cawangan: string, jenis: string, oleh: RekodMesej["oleh"], hantar: (to: string, ...a: A) => Promise<string | undefined>) =>
    async (to: string, ...a: A): Promise<string | undefined> => {
      const asas = { cawangan, arah: "keluar" as const, telefon: to, jenis, oleh };
      try {
        const waId = await hantar(to, ...a);
        jurnal.catat({ ...asas, status: "dihantar", ...(waId ? { waId } : {}) });
        return waId;
      } catch (error) {
        jurnal.catat({ ...asas, ...nilaiRalat(error) });
        throw error;
      }
    };
  type Cabang = {
    cawangan: Cawangan; inbox: Inbox; bot: WhatsAppBot; media: MediaStore; messenger: Messenger;
    prospek: SenaraiProspek; dataDir: string; log: string;
    sendRaw: (to: string, text: string) => Promise<string | undefined>;
    send: (to: string, text: string, jejak?: Jejak) => Promise<void>;
    sendTemplate?: (to: string, params: string[]) => Promise<void>;
  };
  const cabang = new Map<string, Cabang>();
  const cabangFor = (id: string): Cabang | null => {
    const cawangan = senaraiCawangan().find((c) => c.id === id);
    if (!cawangan?.waPhoneId) return null;
    const ada = cabang.get(id);
    if (ada && JSON.stringify(ada.cawangan) === JSON.stringify(cawangan)) return ada;
    // A branch's settings changed: a new bot with them, keeping its inbox (one file, one writer).
    const tempat = laluan(id, values.data, ".", { log: values.log, otak: values.otak, inbox: values.inbox });
    // Everything the bot sends also goes into the inbox, so staff see the whole chat on the dashboard.
    const inbox = ada?.inbox ?? new Inbox(tempat.inbox);
    // Patients' pictures, for staff on the dashboard: deleted after 7 days.
    const media = ada?.media ?? new MediaStore(`${tempat.data}/media`);
    const sendGraph = graphSender(token, cawangan.waPhoneId, apiVersion);
    const sendBot = dicatat(id, "text", "bot", sendGraph);
    // Staff's messages from the dashboard.
    const sendRaw = dicatat(id, "text", "staf", sendGraph);
    const send = async (to: string, text: string, jejak?: Jejak): Promise<void> => {
      try {
        inbox.outgoing(to, text, "bot", await sendBot(to, text), false, undefined, jejak);
      } catch (error) {
        inbox.outgoing(to, text, "bot", undefined, true, undefined, jejak);
        throw error;
      }
    };
    const templateGraph = template
      ? graphTemplateSender(token, cawangan.waPhoneId, apiVersion, template, process.env.WHATSAPP_TEMPLATE_LANGUAGE || "ms")
      : undefined;
    const templateRaw = templateGraph
      ? dicatat(id, "template", "templat", async (to: string, params: string[]) => { await templateGraph(to, params); return undefined; })
      : undefined;
    const sendTemplate = templateRaw
      ? async (to: string, params: string[]) => {
        await templateRaw(to, params);
        inbox.outgoing(to, `[Templat] ${params.join(" · ")}`, "bot");
      }
      : undefined;
    // FAQ: staff's edited copy in the branch's data folder when there is one, reread when it changes.
    const readFaq = kandunganReader(tempat.faq);
    const readRoster = rosterReader(tempat.roster);
    const readOtak = otakReader(tempat.otak);
    // Leads, for the follow-up (src/susul.ts), and the branch's packages (src/pakej.ts).
    const prospek = ada?.prospek ?? new SenaraiProspek(prospekPath(tempat.data));
    const bacaPakejCawangan = () => bacaPakej(pakejPath(tempat.data));
    // Booking through the chat is open only when Fatih is set up and the branch has its Fatih number.
    const book = fatihReady && cawangan.fatihBranchId
      ? fatihBooker({ baseUrl: process.env.FATIH_URL!, token: process.env.FATIH_TOKEN!, branchId: cawangan.fatihBranchId })
      : undefined;
    console.log(`${cawangan.nama}: booking through Fatih ${book ? "on" : "off"}`);
    const bot = new WhatsAppBot({
      langkah: (from, l) => inbox.langkah(from, l),
      getReply: (question, history, onLangkah, gambar) => answer({ onLangkah, gambar,
        client, team, faq: readFaq(), gaya: readGaya(), question, history, model, booking: book ? bookingContext() : undefined, otak: readOtak(),
        jadual: notaRoster(readRoster(), new Date(), 14, cawangan.nama),
        ...(() => { const p = bacaPakejCawangan(); return { pakej: notaPakej(p), pakejId: pakejAktif(p).map((x) => x.id) }; })(),
      }),
      onJawab: (from, { conversationId, reply, status }) => prospek.kemas(from, {
        conversationId,
        perkhidmatan: reply.perkhidmatan ?? null,
        pakej: reply.pakej ?? null,
        prospek: Boolean(reply.perkhidmatan || reply.pakej || reply.agentId === "en-razak" || reply.agentId === "kak-nina"),
        tempah: status === "requested" || status === "already_waiting" || status === "duplicate",
        perluStaf: reply.perluStaf || reply.kecemasan || status === "staff_followup" || status === "error" || status === "no_phone",
        tolak: reply.takMahuDihubungi === true,
        ...(reply.bahasa ? { bahasa: reply.bahasa } : {}),
      }),
      // Fatih books under a phone number: someone on a username is booked by staff in the chat.
      book: book ? (from, id, t) => (adaNombor(from) ? book(from, id, t) : Promise.resolve<BookingStatus>("no_phone")) : undefined,
      send,
      log: (record) => appendRecord(tempat.log, record),
      nota: (waId, status, sebab) => jurnal.kemas(waId, status, sebab),
      paused: (from) => inbox.staffActive(from),
      notifyStaff: mailStaff(cawangan),
      pseudonym: (from) => createHmac("sha256", appSecret).update(from).digest("hex").slice(0, 12),
    });
    const graph = graphMessenger(token, cawangan.waPhoneId, apiVersion);
    const messenger: Messenger = {
      gambar: dicatat(id, "image", "staf", graph.gambar),
      pelekat: dicatat(id, "sticker", "staf", graph.pelekat),
      reaksi: dicatat(id, "reaction", "staf", graph.reaksi),
    };
    const baru: Cabang = { cawangan, inbox, bot, media, messenger, sendRaw, send, sendTemplate, prospek, dataDir: tempat.data, log: tempat.log };
    cabang.set(id, baru);
    return baru;
  };
  const utama = cabangFor(UTAMA)!;
  /** The branch whose WhatsApp number a message came to. Without the number (old payloads), the main branch. */
  const cabangUntuk = (keNombor?: string): Cabang | null => {
    if (!keNombor) return utama;
    const c = senaraiCawangan().find((x) => x.waPhoneId === keNombor);
    return c ? cabangFor(c.id) : null;
  };
  const port = Number(process.env.PORT ?? 3002);
  const host = process.env.HOST ?? "127.0.0.1";
  const onAppointment = (update: AppointmentUpdate) => {
    // Fatih's news goes out from the number the patient booked through: its branch, or the branch they last chatted with.
    const ikutFatih = update.branchId ? senaraiCawangan().find((c) => c.fatihBranchId === update.branchId) : undefined;
    const terakhir = [...cabang.values()]
      .map((c) => ({ c, masa: c.inbox.get(update.phone)?.terakhirPesakit ?? "" }))
      .filter((x) => x.masa).sort((a, b) => b.masa.localeCompare(a.masa))[0]?.c;
    const pilih = (ikutFatih && cabangFor(ikutFatih.id)) || terakhir || utama;
    tellPatient(update, pilih.send, pilih.sendTemplate).catch((error) =>
      console.error(`Appointment ${update.appointmentId} update not sent: ${error instanceof Error ? error.message : error}`));
  };
  // Meta sometimes sends a message twice: it goes into the log once.
  const dilihat = new Set<string>();
  const onMessage = (message: IncomingWhatsApp) => {
    const c = cabangUntuk(message.keNombor);
    const ulang = dilihat.has(message.id);
    if (!ulang) {
      dilihat.add(message.id);
      if (dilihat.size > 5000) dilihat.delete(dilihat.values().next().value!);
      jurnal.catat({
        cawangan: c?.cawangan.id ?? UTAMA, arah: "masuk", telefon: message.from, ...(message.name ? { nama: message.name } : {}),
        jenis: message.type, oleh: "pesakit", waId: message.id,
        ...(c ? { status: "diterima" } : { status: "disekat", sebab: `Nombor klinik ini (ID ${message.keNombor}) belum ada cawangan` }),
      });
    }
    if (!c) {
      console.error("A message came to a WhatsApp number no branch has: add its phone number ID on the dashboard's Cawangan page.");
      return;
    }
    if (message.reaksi) {
      c.inbox.reaksi(message.from, message.reaksi.waId, message.reaksi.emoji, "pesakit");
      return;
    }
    if (message.type === "sticker" && message.media) {
      // A sticker is kept as it is (a WEBP, often animated), for staff to see. The bot does not answer stickers.
      void ambilMedia(message.media.id, true)
        .then((g) => c.media.simpan(g))
        .catch((error: unknown) => {
          console.error(`WhatsApp sticker not fetched: ${error instanceof Error ? error.message : error}`);
          jurnal.kemas(message.id, "gagal", "Pelekat tak dapat dimuat turun dari Meta");
          return undefined;
        })
        .then((simpanId) => c.inbox.incoming({ ...message, ...(simpanId ? { gambar: { simpanId } } : {}) }));
      return;
    }
    if (message.type !== "image" || !message.media) {
      c.inbox.incoming(message);
      void c.bot.handle(message);
      return;
    }
    // A picture is fetched from Meta first, so Claude and staff both see it. If that fails, the bot says so.
    void ambilMedia(message.media.id)
      .then((g) => ({ ...message, gambar: { mime: g.mime, data: g.data.toString("base64"), simpanId: c.media.simpan(g) } }))
      .catch((error: unknown) => {
        console.error(`WhatsApp picture not fetched: ${error instanceof Error ? error.message : error}`);
        jurnal.kemas(message.id, "gagal", "Gambar tak dapat dimuat turun dari Meta");
        return message;
      })
      .then((m) => {
        c.inbox.incoming(m);
        void c.bot.handle(m);
      });
  };
  // Following up leads who went quiet (off until staff turn it on, per branch, on the Jualan page). Every 10 minutes.
  const susulSemua = async () => {
    for (const cw of senaraiCawangan()) {
      if (!cw.waPhoneId) continue;
      const tetapan = bacaTetapanJualan(tetapanJualanPath(laluan(cw.id, values.data, ".", { log: values.log, otak: values.otak, inbox: values.inbox }).data));
      if (!tetapan.susulanAktif) continue;
      const c = cabangFor(cw.id);
      if (!c) continue;
      const now = Date.now();
      let dibuat = 0;
      for (const [telefon, p] of Object.entries(c.prospek.semua())) {
        if (dibuat >= 20) break;
        const stafTerlibat = c.inbox.staffActive(telefon) || c.inbox.adaStaf(telefon, Date.parse(p.akhirPesakit) - 24 * 3_600_000);
        if (!perluSusul(p, tetapan, now, stafTerlibat)) continue;
        dibuat++;
        const mula = Date.now();
        try {
          const sejarah = (c.inbox.get(telefon)?.mesej ?? []).filter((m) => m.teks).map((m) => ({ dari: m.dari, teks: m.teks }));
          const t = await tulisSusulan({ client, model, bahasa: p.bahasa, perkhidmatan: p.perkhidmatan, sejarah });
          if (t.hantar) {
            await c.send(telefon, t.mesej);
            c.bot.noteSusulan(telefon, p.conversationId, t.mesej);
          }
          c.prospek.tanda(telefon, t.hantar);
          appendRecord(c.log, {
            ts: new Date().toISOString(), conversationId: p.conversationId, channel: "whatsapp", agentId: "susulan", question: "", reply: t.hantar ? t.mesej : "",
            kecemasan: false, maklumatTiada: false, perluStaf: false, refusal: false, fallbackUsed: false, latencyMs: Date.now() - mula,
            model, usage: t.usage, susulanAuto: true, ...(p.perkhidmatan ? { perkhidmatan: p.perkhidmatan } : {}),
          });
        } catch (error) {
          // Not tried again for this lead: a failed send is in the message log.
          c.prospek.tanda(telefon, false);
          console.error(`Lead follow-up not sent: ${error instanceof Error ? error.message : error}`);
        }
      }
    }
  };
  // The weekly sales e-mail, Monday morning, to the address set on the Jualan page (needs SMTP, as staff e-mails).
  const laporanMingguan = () => {
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    if (!user || !pass) return;
    for (const cw of senaraiCawangan()) {
      const l = laluan(cw.id, values.data, ".", { log: values.log, otak: values.otak, inbox: values.inbox });
      const tetapan = bacaTetapanJualan(tetapanJualanPath(l.data));
      if (!tetapan.laporanEmel || !masaHantarLaporan(l.data)) continue;
      const now = new Date();
      const r = ringkasJualan(readRecords(l.log), 7, new Date(now.getTime() - 86_400_000));
      const susul = ringkasSusulan(bacaProspek(prospekPath(l.data)), now.getTime() - 7 * 86_400_000, tetapan);
      const analisis = loadAnalisis(`${l.data}/analisis.json`)[0] ?? null;
      const segar = analisis && now.getTime() - Date.parse(analisis.dibuat) < 8 * 86_400_000 ? analisis : null;
      const { subject, text } = emelJualan({
        cawangan: cw.nama, r, susul, analisis: segar, url: process.env.DASHBOARD_HOST ? `https://${process.env.DASHBOARD_HOST}/dashboard/` : undefined,
      });
      tandaLaporanDihantar(l.data, now);
      smtpMailer({
        host: process.env.SMTP_HOST || "smtp.gmail.com", port: Number(process.env.SMTP_PORT || 465), user, pass,
        from: `chatyclinic <${user}>`, to: tetapan.laporanEmel,
      })(subject, text)
        .then(() => console.log(`Weekly sales e-mail (${cw.nama}): sent`))
        .catch((error) => console.error(`Weekly sales e-mail not sent: ${error instanceof Error ? error.message : error}`));
    }
  };
  setInterval(laporanMingguan, 30 * 60 * 1000).unref();
  let susulBerjalan = false;
  setInterval(() => {
    if (susulBerjalan) return;
    susulBerjalan = true;
    susulSemua().catch((error) => console.error(`Lead follow-up run failed: ${error instanceof Error ? error.message : error}`))
      .finally(() => { susulBerjalan = false; });
  }, 10 * 60 * 1000).unref();

  // Pictures are kept 7 days: cleared hourly.
  // The message log keeps 30 days.
  const buangGambar = () => { for (const c of cabang.values()) c.media.buangLama(); jurnal.pangkas(); };
  setTimeout(buangGambar, 10_000).unref();
  setInterval(buangGambar, 60 * 60 * 1000).unref();
  createWebhookServer({
    verifyToken, appSecret, onMessage, fatihToken: process.env.FATIH_TOKEN, onAppointment,
    onStatus: (resit) => {
      for (const c of cabang.values()) c.inbox.receipt(resit.id, resit.status);
      jurnal.resit(resit);
    },
    // A refused webhook call goes into the log at most once a minute: the address is public.
    onDitolak: (() => {
      let terakhir = 0;
      return (sebab: string) => {
        if (Date.now() - terakhir < 60_000) return;
        terakhir = Date.now();
        jurnal.catat({ cawangan: UTAMA, arah: "masuk", telefon: "", jenis: "webhook", status: "disekat", sebab });
      };
    })(),
  }).listen(port, host, () => console.log(`WhatsApp webhook: http://${host}:${port}/webhook`));

  // The dashboard's way in: a separate port that Traefik does not route, locked with INBOX_TOKEN.
  const inboxToken = process.env.INBOX_TOKEN;
  if (inboxToken) {
    const inboxPort = Number(process.env.INBOX_PORT ?? 3003);
    const untukInbox = (c: Cabang) => ({
      inbox: c.inbox, media: c.media, send: c.sendRaw, messenger: c.messenger,
      onStaffReply: (phone: string, text: string) => c.bot.noteStaffReply(phone, text),
      onDisekat: (phone: string, jenis: string, sebab: string) =>
        jurnal.catat({ cawangan: c.cawangan.id, arah: "keluar", telefon: phone, jenis, oleh: "staf", status: "disekat", sebab }),
    });
    // The clinic's own stickers, the same for every branch.
    const pelekat = new PelekatStore(`${values.data}/pelekat`);
    createInboxServer({
      ...untukInbox(utama), token: inboxToken, pelekat,
      cawangan: (id) => { const c = cabangFor(id); return c ? untukInbox(c) : null; },
    })
      .listen(inboxPort, host, () => console.log(`Inbox for the dashboard: port ${inboxPort}`));
  } else {
    console.log("Inbox for the dashboard: off (set INBOX_TOKEN)");
  }
}
