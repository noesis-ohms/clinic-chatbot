import Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { findAgent, loadAgentTeam } from "./agents.ts";
import { answer, DEFAULT_MODEL, type ChatTurn } from "./bot.ts";
import { loadFaq, unfilledPlaceholders } from "./faq.ts";
import { kandunganPaths, kandunganReader } from "./kandungan.ts";
import { loadRoster, notaRoster } from "./roster.ts";
import { appendRecord, DEFAULT_LOG_PATH } from "./log.ts";
import { DEFAULT_OTAK_PATH, otakReader } from "./otak.ts";

// Try the bot from a terminal:
//   npm run chat                          interactive chat
//   npm run chat -- "Pukul berapa buka?"  one question
//   npm run chat -- --faq other.md        use another FAQ file
//   npm run chat -- --no-log              don't write the chat log
const { values, positionals } = parseArgs({
  options: {
    faq: { type: "string", default: "faq.md" },
    agents: { type: "string", default: "agents" },
    log: { type: "string", default: DEFAULT_LOG_PATH },
    otak: { type: "string", default: DEFAULT_OTAK_PATH },
    "no-log": { type: "boolean", default: false },
  },
  allowPositionals: true,
});

// The default FAQ and the reply style follow staff's dashboard edits (data/faq.md, data/gaya.md) when there are any.
const faq = values.faq === "faq.md" ? kandunganReader(kandunganPaths("faq"))() : loadFaq(values.faq);
const gaya = kandunganReader(kandunganPaths("gaya"))();
const team = loadAgentTeam(values.agents);
const readOtak = otakReader(values.otak);
const missing = unfilledPlaceholders(faq).length;
if (missing > 0) {
  console.error(`Note: ${values.faq} still has ${missing} unfilled [ISI: ...] item(s). The bot will say it doesn't know those.`);
}

const client = new Anthropic();
const model = process.env.CLAUDE_MODEL || DEFAULT_MODEL;
const history: ChatTurn[] = [];
const conversationId = randomUUID();
const zeroUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

async function ask(question: string): Promise<void> {
  const started = Date.now();
  const base = { ts: new Date().toISOString(), conversationId, channel: "terminal", question, model };
  try {
    const { tempahan: _tempahan, ...result } = await answer({ client, team, faq, gaya, question, history, model, otak: readOtak(), jadual: notaRoster(loadRoster()) }); // no booking in the terminal
    history.push({ role: "user", text: question }, { role: "assistant", text: result.reply, agentId: result.agentId });
    const flags = [result.kecemasan && "kecemasan", result.perluStaf && "perlu staf", result.maklumatTiada && "tiada dalam FAQ"].filter(Boolean);
    console.log(`${findAgent(team, result.agentId).nama}: ${result.reply}${flags.length ? `\n  [${flags.join(", ")}]` : ""}\n`);
    log({ ...base, ...result, latencyMs: Date.now() - started });
  } catch (error) {
    let message: string;
    if (error instanceof Anthropic.AuthenticationError) {
      message = "The Claude API key is missing or invalid. Set ANTHROPIC_API_KEY in .env.";
    } else if (error instanceof Anthropic.RateLimitError) {
      message = "The Claude API is rate limiting requests. Try again in a moment.";
    } else if (error instanceof Anthropic.APIError) {
      message = `Claude API error ${error.status}: ${error.message}`;
    } else if (error instanceof Anthropic.AnthropicError) {
      // Raised before any request is sent, e.g. when no API key is configured.
      message = `Could not call the Claude API: ${error.message}`;
    } else {
      throw error;
    }
    console.error(message);
    process.exitCode = 1;
    log({
      ...base, agentId: "", reply: "", kecemasan: false, maklumatTiada: false, perluStaf: false,
      refusal: false, fallbackUsed: false, latencyMs: Date.now() - started, usage: zeroUsage, error: message,
    });
  }
}

function log(record: Parameters<typeof appendRecord>[1]): void {
  if (!values["no-log"]) appendRecord(values.log, record);
}

if (positionals.length > 0) {
  await ask(positionals.join(" "));
} else {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  console.log("Type a question (Ctrl+C to quit).\n");
  for await (const line of lines) {
    if (line.trim()) await ask(line.trim());
  }
}
