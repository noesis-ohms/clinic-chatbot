import Anthropic from "@anthropic-ai/sdk";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { parseArgs } from "node:util";
import { loadAgentTeam } from "./agents.ts";
import { answer, DEFAULT_MODEL, type BotReply, type ChatTurn, type Tempahan } from "./bot.ts";
import { appointmentUpdateText, bookingContext, bookingReply, fatihBooker, readAppointmentUpdate, validBookingDate, type AppointmentUpdate, type BookingStatus } from "./fatih.ts";
import { loadFaq } from "./faq.ts";
import { appendRecord, DEFAULT_LOG_PATH, type ChatRecord } from "./log.ts";
import { DEFAULT_OTAK_PATH, otakReader } from "./otak.ts";
import { FALLBACK_REPLY } from "./prompt.ts";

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
  "Maaf, saya hanya boleh membaca mesej bertulis. Sila taip soalan anda. / " +
  "Sorry, I can only read text messages. Please type your question.";

/** One incoming message from Meta's webhook payload. */
export interface IncomingWhatsApp {
  id: string;
  from: string;
  type: string;
  text?: string;
}

/** Pulls the patients' messages out of a webhook payload. Status updates and other events are ignored. */
export function parseWebhook(payload: unknown): IncomingWhatsApp[] {
  const messages: IncomingWhatsApp[] = [];
  const entries = (payload as { entry?: unknown[] })?.entry;
  if (!Array.isArray(entries)) return messages;
  for (const entry of entries) {
    for (const change of (entry as { changes?: unknown[] })?.changes ?? []) {
      const value = (change as { value?: { messages?: unknown[] } })?.value;
      for (const raw of value?.messages ?? []) {
        const message = raw as { id?: unknown; from?: unknown; type?: unknown; text?: { body?: unknown } };
        if (typeof message.id !== "string" || typeof message.from !== "string" || typeof message.type !== "string") continue;
        messages.push({
          id: message.id,
          from: message.from,
          type: message.type,
          text: typeof message.text?.body === "string" ? message.text.body : undefined,
        });
      }
    }
  }
  return messages;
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
}

export interface WhatsAppBotOptions {
  /** Gets the bot's reply; throws when the Claude API call fails. */
  getReply: (question: string, history: ChatTurn[]) => Promise<BotReply>;
  /** Sends a text message to a WhatsApp number. */
  send: (to: string, text: string) => Promise<void>;
  /** Stores one exchange in the chat log. */
  log: (record: ChatRecord) => void;
  /** Turns a phone number into a stable id for the log that does not reveal the number. */
  pseudonym: (from: string) => string;
  /** Sends a confirmed appointment request to the clinic (Fatih). Without it, requests are not sent. */
  book?: (from: string, messageId: string, tempahan: Tempahan) => Promise<BookingStatus>;
  now?: () => number;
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
    if (this.seen.has(message.id)) return Promise.resolve();
    this.seen.add(message.id);
    if (this.seen.size > 5000) this.seen.delete(this.seen.values().next().value!);

    const chat = this.chatFor(message.from);
    chat.queue = chat.queue.then(() => this.process(chat, message)).catch((error) => {
      console.error(`WhatsApp message ${message.id} failed: ${error instanceof Error ? error.message : error}`);
    });
    return chat.queue;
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
        lastSeen: now, history: [], recent: [], limitNoticeSent: false, queue: Promise.resolve(),
      };
      this.chats.set(from, chat);
    }
    chat.lastSeen = now;
    return chat;
  }

  private async process(chat: Chat, message: IncomingWhatsApp): Promise<void> {
    const { send, log, getReply } = this.options;
    const now = this.now();
    chat.recent = chat.recent.filter((time) => now - time < 60 * 60 * 1000);
    if (chat.recent.length >= HOURLY_LIMIT) {
      if (!chat.limitNoticeSent) {
        chat.limitNoticeSent = true;
        await send(message.from, LIMIT_REPLY);
      }
      return;
    }
    chat.recent.push(now);
    chat.limitNoticeSent = false;

    const question = message.text?.trim();
    if (message.type !== "text" || !question) {
      await send(message.from, TEXT_ONLY_REPLY);
      return;
    }

    const base = { ts: new Date(now).toISOString(), conversationId: chat.conversationId, channel: "whatsapp", question };
    try {
      const { tempahan, ...result } = await getReply(question, chat.history);
      let status: BookingStatus | undefined;
      if (tempahan && this.options.book) {
        status = validBookingDate(tempahan.tarikh, new Date(now)) ? await this.options.book(message.from, message.id, tempahan) : "invalid";
        result.reply = bookingReply(status, tempahan);
        if (status === "error") result.perluStaf = true;
      }
      await send(message.from, result.reply.slice(0, MAX_TEXT));
      chat.history.push({ role: "user", text: question }, { role: "assistant", text: result.reply, agentId: result.agentId });
      chat.history.splice(0, Math.max(0, chat.history.length - MAX_HISTORY));
      log({ ...base, ...result, ...(status ? { tempahan: status } : {}), latencyMs: this.now() - now });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log({
        ...base, agentId: "", reply: "", kecemasan: false, maklumatTiada: false, perluStaf: false,
        refusal: false, fallbackUsed: false, latencyMs: this.now() - now,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, error: reason,
      });
      await send(message.from, FALLBACK_REPLY);
    }
  }
}

export interface WebhookOptions {
  verifyToken: string;
  appSecret: string;
  onMessage: (message: IncomingWhatsApp) => void;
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
export function createWebhookServer({ verifyToken, appSecret, onMessage, fatihToken, onAppointment }: WebhookOptions): Server {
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

/** Sends an approved message template (for messages outside WhatsApp's 24-hour window). */
export function graphTemplateSender(token: string, phoneNumberId: string, apiVersion: string, name: string, language: string) {
  return async (to: string, params: string[]): Promise<void> => {
    const response = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", to, type: "template",
        template: { name, language: { code: language }, components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }] },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`WhatsApp template send failed (${response.status}): ${detail.slice(0, 300)}`);
    }
  };
}

/** Sends a text message through the WhatsApp Cloud API. */
export function graphSender(token: string, phoneNumberId: string, apiVersion: string) {
  return async (to: string, text: string): Promise<void> => {
    const response = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: text, preview_url: false } }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`WhatsApp send failed (${response.status}): ${detail.slice(0, 300)}`);
    }
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      faq: { type: "string", default: "faq.md" },
      agents: { type: "string", default: "agents" },
      log: { type: "string", default: DEFAULT_LOG_PATH },
      otak: { type: "string", default: DEFAULT_OTAK_PATH },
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
  const send = graphSender(env("WHATSAPP_TOKEN"), env("WHATSAPP_PHONE_NUMBER_ID"), apiVersion);
  const template = process.env.WHATSAPP_TEMPLATE_APPOINTMENT;
  const sendTemplate = template
    ? graphTemplateSender(env("WHATSAPP_TOKEN"), env("WHATSAPP_PHONE_NUMBER_ID"), apiVersion, template, process.env.WHATSAPP_TEMPLATE_LANGUAGE || "ms")
    : undefined;
  env("ANTHROPIC_API_KEY");

  const client = new Anthropic();
  const model = process.env.CLAUDE_MODEL || DEFAULT_MODEL;
  const team = loadAgentTeam(values.agents);
  const faq = loadFaq(values.faq);
  const readOtak = otakReader(values.otak);
  // Booking through the chat is open only when Fatih is set up (FATIH_URL, FATIH_TOKEN, FATIH_BRANCH_ID).
  const book = process.env.FATIH_URL && process.env.FATIH_TOKEN && process.env.FATIH_BRANCH_ID
    ? fatihBooker({ baseUrl: process.env.FATIH_URL, token: process.env.FATIH_TOKEN, branchId: Number(process.env.FATIH_BRANCH_ID) })
    : undefined;
  console.log(book ? "Appointment booking through Fatih: on" : "Appointment booking through Fatih: off");
  const bot = new WhatsAppBot({
    getReply: (question, history) => answer({ client, team, faq, question, history, model, booking: book ? bookingContext() : undefined, otak: readOtak() }),
    book,
    send,
    log: (record) => appendRecord(values.log, record),
    pseudonym: (from) => createHmac("sha256", appSecret).update(from).digest("hex").slice(0, 12),
  });
  const port = Number(process.env.PORT ?? 3002);
  const host = process.env.HOST ?? "127.0.0.1";
  const onAppointment = (update: AppointmentUpdate) => {
    tellPatient(update, send, sendTemplate).catch((error) =>
      console.error(`Appointment ${update.appointmentId} update not sent: ${error instanceof Error ? error.message : error}`));
  };
  createWebhookServer({ verifyToken, appSecret, onMessage: (message) => void bot.handle(message), fatihToken: process.env.FATIH_TOKEN, onAppointment })
    .listen(port, host, () => console.log(`WhatsApp webhook: http://${host}:${port}/webhook`));
}
