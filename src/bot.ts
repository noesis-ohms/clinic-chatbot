import type Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_AGENT_ID, findAgent, type AgentTeam } from "./agents.ts";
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
}

export interface AnswerInput {
  client: MessagesClient;
  team: AgentTeam;
  faq: string;
  question: string;
  history?: ChatTurn[];
  /** Defaults to DEFAULT_MODEL. */
  model?: string;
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
  },
  required: ["balasan", "maklumat_tiada", "perlu_staf"],
  additionalProperties: false,
};

export async function answer({ client, team, faq, question, history = [], model = DEFAULT_MODEL }: AnswerInput): Promise<BotReply> {
  const recent = recentHistory(history);
  const messages = recent.map((turn) => ({ role: turn.role, content: turn.text }));
  const previousAgentId = recent.findLast((turn) => turn.role === "assistant")?.agentId;

  const route = await routeMessage(client, model, team, recent, question, previousAgentId);
  const agent = findAgent(team, route.agentId);

  // Tell the agent who answered last, so a new agent introduces itself on a handover.
  const handover = previousAgentId
    ? [{ role: "system" as const, content: `Mesej sebelum ini dijawab oleh ${findAgent(team, previousAgentId).nama}.` }]
    : [];

  // The shared rules and FAQ come first and are cached once for all four agents; each agent's part follows.
  const response = await create(client, {
    ...common(model),
    max_tokens: 16000,
    output_config: { effort: "medium", format: { type: "json_schema", schema: ANSWER_SCHEMA } },
    system: [
      { type: "text", text: buildSharedPrompt(team.sharedRules, faq), cache_control: { type: "ephemeral" } },
      { type: "text", text: buildAgentPrompt(agent), cache_control: { type: "ephemeral" } },
    ],
    messages: [...messages, { role: "user", content: question }, ...handover],
  });

  const usage = addUsage(route.usage, readUsage(response));
  const fallbackUsed = route.fallbackUsed || servedByFallback(response);
  const parsed = response.stop_reason === "refusal" ? null : parseJson(response);
  const reply = typeof parsed?.balasan === "string" ? parsed.balasan.trim() : "";

  if (!reply) {
    return { reply: FALLBACK_REPLY, agentId: agent.id, kecemasan: route.kecemasan, maklumatTiada: false, perluStaf: true, refusal: true, fallbackUsed, model, usage };
  }
  return {
    reply,
    agentId: agent.id,
    kecemasan: route.kecemasan,
    maklumatTiada: parsed?.maklumat_tiada === true,
    perluStaf: parsed?.perlu_staf === true,
    refusal: false,
    fallbackUsed,
    model,
    usage,
  };
}

interface Route {
  agentId: string;
  kecemasan: boolean;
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
          properties: { ejen: { type: "string", enum: ids }, kecemasan: { type: "boolean" } },
          required: ["ejen", "kecemasan"],
          additionalProperties: false,
        },
      },
    },
    system: [{ type: "text", text: buildRouterPrompt(team.agents), cache_control: { type: "ephemeral" } }],
    messages: [
      {
        role: "user",
        content:
          `<perbualan_sebelum>\n${transcript || "(tiada)"}\n</perbualan_sebelum>\n` +
          `<pembantu_semasa>${previousAgentId ?? "(tiada)"}</pembantu_semasa>\n` +
          `<mesej_terakhir>\n${question}\n</mesej_terakhir>`,
      },
    ],
  });

  const parsed = response.stop_reason === "refusal" ? null : parseJson(response);
  const agentId = typeof parsed?.ejen === "string" && ids.includes(parsed.ejen) ? parsed.ejen : DEFAULT_AGENT_ID;
  return { agentId, kecemasan: parsed?.kecemasan === true, fallbackUsed: servedByFallback(response), usage: readUsage(response) };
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
