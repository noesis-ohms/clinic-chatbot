import type Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_AGENT_ID, findAgent, type AgentTeam } from "./agents.ts";
import { costUsd } from "./stats.ts";
import { PERKHIDMATAN, readPerkhidmatan, type Perkhidmatan } from "./jualan.ts";
import { buildAgentPrompt, buildRouterPrompt, buildSharedPrompt, FALLBACK_REPLY } from "./prompt.ts";

/** The model the bot uses unless CLAUDE_MODEL names another. Haiku 5.5 is the low-cost choice for FAQ answers. */
export const DEFAULT_MODEL = "claude-haiku-5-5";

/** Models the API can rerun on a fallback model when they decline. Claude Haiku 5.5 has no server-side fallback. */
const SERVER_FALLBACK = /^claude-(fable-5|opus-5|sonnet-5-5)/;

/** Earlier messages replayed with each question. Older ones are forgotten. */
const MAX_HISTORY_MESSAGES = 10;

/** One earlier message in a chat. Plain text only: thinking blocks are never replayed. */
export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
  /** For assistant turns: the agent who wrote it. */
  agentId?: string;
}

/** The part of the Anthropic client the bot uses, so tests can pass a fake. */
export interface MessagesClient {
  beta: { messages: Pick<Anthropic["beta"]["messages"], "create"> };
}

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** An appointment request the patient confirmed in the chat. Only En Razak fills it, and only when booking is open. */
export interface Tempahan {
  /** YYYY-MM-DD */
  tarikh: string;
  masa: "pagi" | "petang" | "malam" | null;
  nama: string | null;
  sebab: string | null;
  doktor: string | null;
}

/** Booking through the chat: open on channels that can send it to the clinic (WhatsApp), with today's date. */
export interface BookingContext {
  /** Today in the clinic's time zone, e.g. "Jumaat, 18 Disember 2026 (2026-12-18)". */
  today: string;
}

export interface BotReply {
  reply: string;
  agentId: string;
  /** The router judged the message to suggest an emergency. */
  kecemasan: boolean;
  /** The patient asked something the FAQ does not answer. */
  maklumatTiada: boolean;
  /** The patient needs a person, for example to book or to complain. */
  perluStaf: boolean;
  /** A model declined and the fallback reply was sent. */
  refusal: boolean;
  /** A fallback model served at least one of the two requests. */
  fallbackUsed: boolean;
  /** The model the requests were sent to, for pricing. */
  model: string;
  usage: TokenUsage;
  /** A confirmed appointment request to send to the clinic; null when there is none. */
  tempahan?: Tempahan | null;
  /** Why staff are needed, when they are. */
  sebabStaf?: SebabStaf | null;
  /** The patient's full name and e-mail for staff to follow up, once given. */
  susulan?: Susulan | null;
  /** How the reply was made, step by step, for staff to see on the dashboard. */
  jejak?: Jejak;
  /** What the patient asked about, for the sales numbers. */
  perkhidmatan?: Perkhidmatan | null;
  /** The id of a clinic package offered or talked about in this reply. */
  pakej?: string | null;
  /** The patient said they do not want to be contacted again. */
  takMahuDihubungi?: boolean;
  /** The patient's language, as the router read it. */
  bahasa?: string;
}

/** The steps behind one reply: who picked the agent and why, what the agent read, what was decided. */
export interface Jejak {
  penyambut: { ejen: string; sebab: string; kecemasan: boolean; ms: number };
  ejen: { id: string; nama: string; peranan: string; bahan: string[]; ms: number };
  semakan: {
    perluStaf: boolean;
    sebabStaf: SebabStaf | null;
    maklumatTiada: boolean;
    /** Set by the channel after a booking was sent: dihantar, invalid, error... */
    tempahan: string | null;
    susulan: boolean;
    ditolak: boolean;
  };
  /** What the two requests cost, at list prices, in US dollars. */
  kosUsd: number;
}

/** What the bot is doing right now, for the dashboard: picking the agent, then that agent writing. */
export type Langkah = { tahap: "penyambut" } | { tahap: "ejen"; ejen: string; nama: string };

export const SEBAB_STAF = ["temujanji", "aduan", "keputusan_ujian", "bercakap_staf", "lain"] as const;
export type SebabStaf = (typeof SEBAB_STAF)[number];

export interface Susulan {
  nama: string;
  email: string;
}

export interface AnswerInput {
  client: MessagesClient;
  team: AgentTeam;
  faq: string;
  question: string;
  history?: ChatTurn[];
  /** Defaults to DEFAULT_MODEL. */
  model?: string;
  /** Set where the channel can send a booking to the clinic. Without it, booking through the chat is closed. */
  booking?: BookingContext;
  /** Lessons staff approved on the dashboard (src/otak.ts), as prompt text. */
  otak?: string;
  /** The clinic's reply style (gaya.md, editable on the dashboard). */
  gaya?: string;
  /** Who is on duty in the next two weeks (src/roster.ts notaRoster), as prompt text. */
  jadual?: string;
  /** Told as each step starts. */
  onLangkah?: (langkah: Langkah) => void;
  /** A picture the patient sent with this message (base64), shown to the router and the agent. */
  gambar?: GambarInput;
  /** The branch's active packages (src/pakej.ts notaPakej), as prompt text. */
  pakej?: string;
  /** Ids of those packages: a `pakej` the model names outside them is dropped. */
  pakejId?: readonly string[];
}

export interface GambarInput {
  mime: string;
  /** Base64. */
  data: string;
}

type ImageMime = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

/** The patient's last message for the API: text, or the picture and its caption. */
function userContent(text: string, gambar: GambarInput | undefined) {
  if (!gambar) return text;
  return [
    { type: "image" as const, source: { type: "base64" as const, media_type: gambar.mime as ImageMime, data: gambar.data } },
    { type: "text" as const, text },
  ];
}

type CreateParams = Parameters<MessagesClient["beta"]["messages"]["create"]>[0];
type Message = Anthropic.Beta.BetaMessage;

/** Settings both requests share. Where the model has one, a decline is retried on a fallback model in the same call. */
function common(model: string) {
  return SERVER_FALLBACK.test(model)
    ? ({ model, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } satisfies Partial<CreateParams>)
    : ({ model } satisfies Partial<CreateParams>);
}

const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    balasan: { type: "string" },
    maklumat_tiada: { type: "boolean" },
    perlu_staf: { type: "boolean" },
    tempahan: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          properties: {
            tarikh: { type: "string" },
            masa: { anyOf: [{ type: "string", enum: ["pagi", "petang", "malam"] }, { type: "null" }] },
            nama: { anyOf: [{ type: "string" }, { type: "null" }] },
            sebab: { anyOf: [{ type: "string" }, { type: "null" }] },
            doktor: { anyOf: [{ type: "string" }, { type: "null" }] },
          },
          required: ["tarikh", "masa", "nama", "sebab", "doktor"],
          additionalProperties: false,
        },
      ],
    },
    sebab_staf: { anyOf: [{ type: "null" }, { type: "string", enum: [...SEBAB_STAF] }] },
    susulan: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          properties: { nama_penuh: { type: "string" }, email: { type: "string" } },
          required: ["nama_penuh", "email"],
          additionalProperties: false,
        },
      ],
    },
    perkhidmatan: { anyOf: [{ type: "null" }, { type: "string", enum: Object.keys(PERKHIDMATAN) }] },
    pakej: { anyOf: [{ type: "null" }, { type: "string" }] },
    tak_mahu_dihubungi: { type: "boolean" },
  },
  required: ["balasan", "maklumat_tiada", "perlu_staf", "tempahan", "sebab_staf", "susulan", "perkhidmatan", "pakej", "tak_mahu_dihubungi"],
  additionalProperties: false,
};

export async function answer({ client, team, faq, question, history = [], model = DEFAULT_MODEL, booking, otak = "", gaya = "", jadual = "", onLangkah, gambar, pakej = "", pakejId = [] }: AnswerInput): Promise<BotReply> {
  const recent = recentHistory(history);
  const mula = Date.now();
  onLangkah?.({ tahap: "penyambut" });
  const messages = recent.map((turn) => ({ role: turn.role, content: turn.text }));
  const previousAgentId = recent.findLast((turn) => turn.role === "assistant")?.agentId;

  const route = await routeMessage(client, model, team, recent, question, previousAgentId, gambar);
  const agent = findAgent(team, route.agentId);
  const lepasPenyambut = Date.now();
  onLangkah?.({ tahap: "ejen", ejen: agent.id, nama: agent.nama });


  // The shared rules and FAQ come first and are cached once for all four agents; each agent's part follows.
  const response = await create(client, {
    ...common(model),
    max_tokens: 16000,
    output_config: { effort: "medium", format: { type: "json_schema", schema: ANSWER_SCHEMA } },
    system: [
      { type: "text", text: buildSharedPrompt(team.sharedRules, faq, otak, gaya), cache_control: { type: "ephemeral" } },
      { type: "text", text: buildAgentPrompt(agent), cache_control: { type: "ephemeral" } },
      { type: "text", text: bookingNote(booking) },
      ...(jadual ? [{ type: "text" as const, text: jadual }] : []),
      ...(pakej ? [{ type: "text" as const, text: pakej }] : []),
      // Last, so it wins over the Malay instructions, FAQ and earlier Malay replies.
      { type: "text", text: languageNote(route.bahasa) },
    ],
    // Every part answers as Kak Liza, so a handover is never mentioned to the patient.
    messages: [...messages, { role: "user", content: userContent(gambar ? `[Pesakit hantar gambar di atas]${question ? `\n${question}` : " tanpa teks."}` : question, gambar) }],
  });

  const usage = addUsage(route.usage, readUsage(response));
  const fallbackUsed = route.fallbackUsed || servedByFallback(response);
  const parsed = response.stop_reason === "refusal" ? null : parseJson(response);
  const reply = typeof parsed?.balasan === "string" ? parsed.balasan.trim() : "";
  const jejak = (semakan: Jejak["semakan"]): Jejak => ({
    penyambut: { ejen: agent.id, sebab: route.sebab, kecemasan: route.kecemasan, ms: lepasPenyambut - mula },
    ejen: {
      id: agent.id, nama: agent.nama, peranan: agent.peranan, ms: Date.now() - lepasPenyambut,
      bahan: [
        `Bahasa: ${route.bahasa}`,
        ...(gambar ? ["Gambar pesakit"] : []), "Peraturan bersama", "FAQ", ...(gaya ? ["Gaya balasan"] : []), ...(otak ? ["Otak bot"] : []), ...(jadual ? ["Jadual doktor"] : []), ...(pakej ? ["Pakej klinik"] : []),
        booking ? "Tempahan dibuka" : "Tempahan ditutup", `${recent.length} mesej sebelum ini`,
      ],
    },
    semakan,
    kosUsd: costUsd(usage, model),
  });

  if (!reply) {
    return {
      reply: FALLBACK_REPLY, agentId: agent.id, kecemasan: route.kecemasan, maklumatTiada: false, perluStaf: true, refusal: true, fallbackUsed, model, usage,
      jejak: jejak({ perluStaf: true, sebabStaf: null, maklumatTiada: false, tempahan: null, susulan: false, ditolak: true }),
    };
  }
  const perluStaf = parsed?.perlu_staf === true;
  const sebabStaf = perluStaf ? readSebab(parsed?.sebab_staf) : null;
  const susulan = readSusulan(parsed?.susulan);
  const pakejDisebut = typeof parsed?.pakej === "string" && pakejId.includes(parsed.pakej) ? parsed.pakej : null;
  return {
    perkhidmatan: readPerkhidmatan(parsed?.perkhidmatan),
    pakej: pakejDisebut,
    takMahuDihubungi: parsed?.tak_mahu_dihubungi === true,
    bahasa: route.bahasa,
    jejak: jejak({ perluStaf, sebabStaf, maklumatTiada: parsed?.maklumat_tiada === true, tempahan: null, susulan: Boolean(susulan), ditolak: false }),
    reply,
    tempahan: booking && agent.id === BOOKING_AGENT_ID ? readTempahan(parsed?.tempahan) : null,
    agentId: agent.id,
    kecemasan: route.kecemasan,
    maklumatTiada: parsed?.maklumat_tiada === true,
    perluStaf,
    sebabStaf,
    susulan,
    refusal: false,
    fallbackUsed,
    model,
    usage,
  };
}

const MALAY = /^(malay|melayu|bahasa (melayu|malaysia))$/i;

/** The router's name for the patient's language, or Malay when it gave nothing usable. */
export function readBahasa(value: unknown): string {
  const text = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  return /^[\p{L} ()-]{2,40}$/u.test(text) && !MALAY.test(text) ? text : "Malay";
}

/** Tells the answering agent which language to write in. */
function languageNote(bahasa: string): string {
  return bahasa === "Malay"
    ? "Bahasa balasan: Melayu."
    : `Reply language: ${bahasa}. Write the whole \`balasan\` in ${bahasa}, even though the instructions, the FAQ and earlier replies are in Malay. ` +
        "Translate any fixed wording or forms from the FAQ, the reply style or the lessons. Keep clinic and doctor names, addresses, phone numbers, prices, dates and times exactly as written. " +
        "Do not use Malay words like akak, dah, tak or boleh je.";
}

/** The only agent who may send an appointment request. */
const BOOKING_AGENT_ID = "en-razak";

/** The part of the system prompt that changes every day, after the cached parts. */
function bookingNote(booking: BookingContext | undefined): string {
  return booking
    ? `Tarikh hari ini: ${booking.today}. Tempahan temujanji melalui chat ini: dibuka.`
    : "Tempahan temujanji melalui chat ini: ditutup. Medan tempahan mesti null.";
}

function readSebab(value: unknown): SebabStaf {
  return (SEBAB_STAF as readonly unknown[]).includes(value) ? (value as SebabStaf) : "lain";
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** The patient's name and e-mail, only when both look real. */
export function readSusulan(value: unknown): Susulan | null {
  if (!value || typeof value !== "object") return null;
  const s = value as Record<string, unknown>;
  const nama = typeof s.nama_penuh === "string" ? s.nama_penuh.trim().replace(/\s+/g, " ") : "";
  const email = typeof s.email === "string" ? s.email.trim().toLowerCase() : "";
  if (nama.length < 3 || nama.length > 100 || !EMAIL_RE.test(email) || email.length > 120) return null;
  return { nama, email };
}

/** A usable appointment request from the model's answer, or null. */
function readTempahan(value: unknown): Tempahan | null {
  if (!value || typeof value !== "object") return null;
  const t = value as Record<string, unknown>;
  if (typeof t.tarikh !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(t.tarikh)) return null;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 120) : null);
  const masa = t.masa === "pagi" || t.masa === "petang" || t.masa === "malam" ? t.masa : null;
  return { tarikh: t.tarikh, masa, nama: text(t.nama), sebab: text(t.sebab), doktor: text(t.doktor) };
}

interface Route {
  agentId: string;
  kecemasan: boolean;
  /** The router's short reason for its pick. */
  sebab: string;
  /** The language of the patient's last message, in English, e.g. "English" or "Mandarin Chinese". */
  bahasa: string;
  fallbackUsed: boolean;
  usage: TokenUsage;
}

/** Picks which agent answers. Falls back to the default agent if the router gives no usable answer. */
async function routeMessage(
  client: MessagesClient,
  model: string,
  team: AgentTeam,
  recent: ChatTurn[],
  question: string,
  previousAgentId: string | undefined,
  gambar?: GambarInput,
): Promise<Route> {
  const ids = team.agents.map((agent) => agent.id);
  const transcript = recent
    .map((turn) => `${turn.role === "user" ? "Pesakit" : findAgent(team, turn.agentId).nama}: ${turn.text}`)
    .join("\n");

  const response = await create(client, {
    ...common(model),
    max_tokens: 4000,
    output_config: {
      effort: "low",
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: { ejen: { type: "string", enum: ids }, kecemasan: { type: "boolean" }, sebab: { type: "string" }, bahasa: { type: "string" } },
          required: ["ejen", "kecemasan", "sebab", "bahasa"],
          additionalProperties: false,
        },
      },
    },
    system: [{ type: "text", text: buildRouterPrompt(team.agents), cache_control: { type: "ephemeral" } }],
    messages: [
      {
        role: "user",
        content: userContent(
          `<perbualan_sebelum>\n${transcript || "(tiada)"}\n</perbualan_sebelum>\n` +
          `<pembantu_semasa>${previousAgentId ?? "(tiada)"}</pembantu_semasa>\n` +
          `<mesej_terakhir>\n${gambar ? `[Gambar di atas]${question ? ` ${question}` : ""}` : question}\n</mesej_terakhir>`,
          gambar,
        ),
      },
    ],
  });

  const parsed = response.stop_reason === "refusal" ? null : parseJson(response);
  const agentId = typeof parsed?.ejen === "string" && ids.includes(parsed.ejen) ? parsed.ejen : DEFAULT_AGENT_ID;
  const sebab = typeof parsed?.sebab === "string" ? parsed.sebab.trim().slice(0, 120) : "";
  return { agentId, kecemasan: parsed?.kecemasan === true, sebab, bahasa: readBahasa(parsed?.bahasa), fallbackUsed: servedByFallback(response), usage: readUsage(response) };
}

async function create(client: MessagesClient, params: CreateParams): Promise<Message> {
  return (await client.beta.messages.create({ ...params, stream: false })) as Message;
}

/** The newest messages, starting from a user message as the API requires. */
function recentHistory(history: ChatTurn[]): ChatTurn[] {
  const recent = history.slice(-MAX_HISTORY_MESSAGES);
  const firstUser = recent.findIndex((turn) => turn.role === "user");
  return firstUser === -1 ? [] : recent.slice(firstUser);
}

function parseJson(response: Message): Record<string, unknown> | null {
  const text = response.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function servedByFallback(response: Message): boolean {
  return (response.usage?.iterations ?? []).some((entry) => entry.type === "fallback_message");
}

function readUsage(response: Message): TokenUsage {
  const usage = response.usage;
  return {
    input: usage?.input_tokens ?? 0,
    output: usage?.output_tokens ?? 0,
    cacheRead: usage?.cache_read_input_tokens ?? 0,
    cacheWrite: usage?.cache_creation_input_tokens ?? 0,
  };
}

function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite };
}
