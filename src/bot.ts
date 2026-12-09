import type Anthropic from "@anthropic-ai/sdk";
import { buildSystemPrompt, FALLBACK_REPLY } from "./prompt.ts";

export const MODEL = "claude-opus-5-5";

/** Earlier messages replayed with each question. Older ones are forgotten. */
const MAX_HISTORY_MESSAGES = 10;

/** One earlier message in a chat. Plain text only: thinking blocks are never replayed. */
export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}

/** The part of the Anthropic client the bot uses, so tests can pass a fake. */
export interface MessagesClient {
  beta: { messages: Pick<Anthropic["beta"]["messages"], "create"> };
}

export interface AnswerInput {
  client: MessagesClient;
  faq: string;
  question: string;
  history?: ChatTurn[];
}

export async function answer({ client, faq, question, history = [] }: AnswerInput): Promise<string> {
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    // If the model declines a request, the API retries it on a fallback model in the same call.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low" },
    system: [{ type: "text", text: buildSystemPrompt(faq), cache_control: { type: "ephemeral" } }],
    messages: [
      ...recentHistory(history).map((turn) => ({ role: turn.role, content: turn.text })),
      { role: "user" as const, content: question },
    ],
  });

  if (response.stop_reason === "refusal") return FALLBACK_REPLY;
  const text = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim();
  return text || FALLBACK_REPLY;
}

/** The newest messages, starting from a user message as the API requires. */
function recentHistory(history: ChatTurn[]): ChatTurn[] {
  const recent = history.slice(-MAX_HISTORY_MESSAGES);
  const firstUser = recent.findIndex((turn) => turn.role === "user");
  return firstUser === -1 ? [] : recent.slice(firstUser);
}
