import Anthropic from "@anthropic-ai/sdk";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { parseArgs } from "node:util";
import { loadAgentTeam } from "./agents.ts";
import { answer, DEFAULT_MODEL, type BotReply, type ChatTurn, type Jejak, type Langkah, type SebabStaf, type Susulan, type Tempahan } from "./bot.ts";
import { smtpMailer, staffEmail, type StaffCase } from "./emel.ts";
import { appointmentUpdateText, bookingContext, bookingReply, fatihBooker, readAppointmentUpdate, validBookingDate, type AppointmentUpdate, type BookingStatus } from "./fatih.ts";
import { kandunganPaths, kandunganReader } from "./kandungan.ts";
import { notaRoster, rosterReader } from "./roster.ts";
import { appendRecord, DEFAULT_LOG_PATH, type ChatRecord } from "./log.ts";
import { createInboxServer, DEFAULT_INBOX_PATH, Inbox } from "./inbox.ts";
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
  /** The patient's WhatsApp profile name, when Meta sends it. */
  name?: string;
}

/** Pulls the patients' messages out of a webhook payload. Status updates and other events are ignored. */
export function parseWebhook(payload: unknown): IncomingWhatsApp[] {
  const messages: IncomingWhatsApp[] = [];
  const entries = (payload as { entry?: unknown[] })?.entry;
  if (!Array.isArray(entries)) return messages;
  for (const entry of entries) {
    for (const change of (entry as { changes?: unknown[] })?.changes ?? []) {
      const value = (change as { value?: { messages?: unknown[]; contacts?: unknown[] } })?.value;
      const names = new Map<string, string>();
      for (const contact of value?.contacts ?? []) {
        const c = contact as { wa_id?: unknown; profile?: { name?: unknown } };
        if (typeof c.wa_id === "string" && typeof c.profile?.name === "string") names.set(c.wa_id, c.profile.name);
      }
      for (const raw of value?.messages ?? []) {
        const message = raw as { id?: unknown; from?: unknown; type?: unknown; text?: { body?: unknown } };
        if (typeof message.id !== "string" || typeof message.from !== "string" || typeof message.type !== "string") continue;
        messages.push({
          id: message.id,
          from: message.from,
          type: message.type,
          text: typeof message.text?.body === "string" ? message.text.body : undefined,
          ...(names.has(message.from) ? { name: names.get(message.from) } : {}),
        });
      }
    }
  }
  return messages;
}

/** Pulls delivery and read receipts (sent, delivered, read, failed) out of a webhook payload. */
export function parseStatuses(payload: unknown): { id: string; status: string }[] {
  const statuses: { id: string; status: string }[] = [];
  const entries = (payload as { entry?: unknown[] })?.entry;
  if (!Array.isArray(entries)) return statuses;
  for (const entry of entries) {
    for (const change of (entry as { changes?: unknown[] })?.changes ?? []) {
      for (const raw of (change as { value?: { statuses?: unknown[] } })?.value?.statuses ?? []) {
        const status = raw as { id?: unknown; status?: unknown };
        if (typeof status.id === "string" && typeof status.status === "string") statuses.push({ id: status.id, status: status.status });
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
  getReply: (question: string, history: ChatTurn[], onLangkah?: (langkah: Langkah) => void) => Promise<BotReply>;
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
  /** True while staff have taken a chat over: the bot then reads along but does not answer. */
  paused?: (from: string) => boolean;
  now?: () => number;
}

/** Several messages from one person as one question: their texts, one per line. The newest message's id stands for them. */
function combine(messages: IncomingWhatsApp[]): IncomingWhatsApp {
  const last = messages.at(-1)!;
  if (messages.length === 1) return last;
  const texts = messages.flatMap((m) => (m.type === "text" && m.text?.trim() ? [m.text.trim()] : []));
  const name = messages.find((m) => m.name)?.name;
  return texts.length ? { ...last, type: "text", text: texts.join("\n"), ...(name ? { name } : {}) } : last;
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
      if (message.text?.trim()) {
        chat.history.push({ role: "user", text: message.text.trim() });
        chat.history.splice(0, Math.max(0, chat.history.length - MAX_HISTORY));
      }
      return;
    }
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
      const { tempahan, jejak, ...result } = await getReply(question, chat.history, (l) => this.options.langkah?.(message.from, l));
      let status: BookingStatus | undefined;
      if (tempahan && this.options.book) {
        status = validBookingDate(tempahan.tarikh, new Date(now)) ? await this.options.book(message.from, message.id, tempahan) : "invalid";
        result.reply = bookingReply(status, tempahan);
        if (status === "error") {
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
      chat.history.push({ role: "user", text: question }, { role: "assistant", text: result.reply, agentId: result.agentId });
      chat.history.splice(0, Math.max(0, chat.history.length - MAX_HISTORY));
      const needsStaff = result.perluStaf || result.kecemasan;
      log({
        ...base, ...result, ...(status ? { tempahan: status } : {}), latencyMs: this.now() - now,
        ...(needsStaff || result.susulan ? { telefon: message.from } : {}),
      });
      await this.followUp(chat, message, result, now);
    } catch (error) {
      this.options.langkah?.(message.from, null);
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
  /** Delivery and read receipts for messages sent. */
  onStatus?: (status: { id: string; status: string }) => void;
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
export function createWebhookServer({ verifyToken, appSecret, onMessage, onStatus, fatihToken, onAppointment }: WebhookOptions): Server {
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
  /** Resolves to WhatsApp's id for the message, used to match its delivery and read receipts. */
  return async (to: string, text: string): Promise<string | undefined> => {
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
    const result = (await response.json().catch(() => null)) as { messages?: { id?: unknown }[] } | null;
    const id = result?.messages?.[0]?.id;
    return typeof id === "string" ? id : undefined;
  };
}

/** E-mails new staff cases when SMTP_USER and SMTP_PASS are set (deploy/setup-email.sh). */
function mailStaff(): ((kes: StaffCase) => Promise<void>) | undefined {
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!user || !pass) {
    console.log("Staff e-mails: off (run deploy/setup-email.sh)");
    return undefined;
  }
  const to = process.env.ALERT_EMAIL || user;
  const mail = smtpMailer({
    host: process.env.SMTP_HOST || "smtp.gmail.com", port: Number(process.env.SMTP_PORT || 465), user, pass,
    from: `Chatbot klinik <${user}>`, to,
  });
  const dashboardUrl = process.env.DASHBOARD_HOST ? `https://${process.env.DASHBOARD_HOST}/dashboard/` : undefined;
  console.log("Staff e-mails: on");
  return async (kes) => {
    const { subject, text } = staffEmail(kes, dashboardUrl);
    await mail(subject, text);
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
  const sendRaw = graphSender(env("WHATSAPP_TOKEN"), env("WHATSAPP_PHONE_NUMBER_ID"), apiVersion);
  // Everything the bot sends also goes into the inbox, so staff see the whole chat on the dashboard.
  const inbox = new Inbox(values.inbox);
  // Docker stops the bot with SIGTERM: exit normally so the inbox's last changes are written.
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => process.exit(0));
  const send = async (to: string, text: string, jejak?: Jejak): Promise<void> => {
    try {
      inbox.outgoing(to, text, "bot", await sendRaw(to, text), false, undefined, jejak);
    } catch (error) {
      inbox.outgoing(to, text, "bot", undefined, true, undefined, jejak);
      throw error;
    }
  };
  const template = process.env.WHATSAPP_TEMPLATE_APPOINTMENT;
  const templateRaw = template
    ? graphTemplateSender(env("WHATSAPP_TOKEN"), env("WHATSAPP_PHONE_NUMBER_ID"), apiVersion, template, process.env.WHATSAPP_TEMPLATE_LANGUAGE || "ms")
    : undefined;
  const sendTemplate = templateRaw
    ? async (to: string, params: string[]) => {
      await templateRaw(to, params);
      inbox.outgoing(to, `[Templat] ${params.join(" · ")}`, "bot");
    }
    : undefined;
  env("ANTHROPIC_API_KEY");

  const client = new Anthropic();
  const model = process.env.CLAUDE_MODEL || DEFAULT_MODEL;
  const team = loadAgentTeam(values.agents);
  // FAQ and reply style: staff's edited copy in the data folder when there is one, reread when it changes.
  const readFaq = kandunganReader(kandunganPaths("faq", values.data));
  const readGaya = kandunganReader(kandunganPaths("gaya", values.data));
  const readRoster = rosterReader(`${values.data}/roster.json`);
  const readOtak = otakReader(values.otak);
  // Booking through the chat is open only when Fatih is set up (FATIH_URL, FATIH_TOKEN, FATIH_BRANCH_ID).
  const book = process.env.FATIH_URL && process.env.FATIH_TOKEN && process.env.FATIH_BRANCH_ID
    ? fatihBooker({ baseUrl: process.env.FATIH_URL, token: process.env.FATIH_TOKEN, branchId: Number(process.env.FATIH_BRANCH_ID) })
    : undefined;
  console.log(book ? "Appointment booking through Fatih: on" : "Appointment booking through Fatih: off");
  const bot = new WhatsAppBot({
    langkah: (from, l) => inbox.langkah(from, l),
    getReply: (question, history, onLangkah) => answer({ onLangkah,
      client, team, faq: readFaq(), gaya: readGaya(), question, history, model, booking: book ? bookingContext() : undefined, otak: readOtak(),
      jadual: notaRoster(readRoster()),
    }),
    book,
    send,
    log: (record) => appendRecord(values.log, record),
    paused: (from) => inbox.staffActive(from),
    notifyStaff: mailStaff(),
    pseudonym: (from) => createHmac("sha256", appSecret).update(from).digest("hex").slice(0, 12),
  });
  const port = Number(process.env.PORT ?? 3002);
  const host = process.env.HOST ?? "127.0.0.1";
  const onAppointment = (update: AppointmentUpdate) => {
    tellPatient(update, send, sendTemplate).catch((error) =>
      console.error(`Appointment ${update.appointmentId} update not sent: ${error instanceof Error ? error.message : error}`));
  };
  const onMessage = (message: IncomingWhatsApp) => {
    inbox.incoming(message);
    void bot.handle(message);
  };
  createWebhookServer({
    verifyToken, appSecret, onMessage, onStatus: ({ id, status }) => inbox.receipt(id, status), fatihToken: process.env.FATIH_TOKEN, onAppointment,
  }).listen(port, host, () => console.log(`WhatsApp webhook: http://${host}:${port}/webhook`));

  // The dashboard's way in: a separate port that Traefik does not route, locked with INBOX_TOKEN.
  const inboxToken = process.env.INBOX_TOKEN;
  if (inboxToken) {
    const inboxPort = Number(process.env.INBOX_PORT ?? 3003);
    createInboxServer({ inbox, token: inboxToken, send: sendRaw, onStaffReply: (phone, text) => bot.noteStaffReply(phone, text) })
      .listen(inboxPort, host, () => console.log(`Inbox for the dashboard: port ${inboxPort}`));
  } else {
    console.log("Inbox for the dashboard: off (set INBOX_TOKEN)");
  }
}
