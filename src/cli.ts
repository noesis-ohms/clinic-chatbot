import Anthropic from "@anthropic-ai/sdk";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { answer, type ChatTurn } from "./bot.ts";
import { loadFaq, unfilledPlaceholders } from "./faq.ts";

// Try the bot from a terminal:
//   npm run chat                          interactive chat
//   npm run chat -- "Pukul berapa buka?"  one question
//   npm run chat -- --faq other.md        use another FAQ file
const { values, positionals } = parseArgs({
  options: { faq: { type: "string", default: "faq.md" } },
  allowPositionals: true,
});

const faq = loadFaq(values.faq);
const missing = unfilledPlaceholders(faq).length;
if (missing > 0) {
  console.error(`Note: ${values.faq} still has ${missing} unfilled [ISI: ...] item(s). The bot will say it doesn't know those.`);
}

const client = new Anthropic();
const history: ChatTurn[] = [];

async function ask(question: string): Promise<void> {
  try {
    const reply = await answer({ client, faq, question, history });
    history.push({ role: "user", text: question }, { role: "assistant", text: reply });
    console.log(`Bot: ${reply}\n`);
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      console.error("The Claude API key is missing or invalid. Set ANTHROPIC_API_KEY in .env.");
    } else if (error instanceof Anthropic.RateLimitError) {
      console.error("The Claude API is rate limiting requests. Try again in a moment.");
    } else if (error instanceof Anthropic.APIError) {
      console.error(`Claude API error ${error.status}: ${error.message}`);
    } else if (error instanceof Anthropic.AnthropicError) {
      // Raised before any request is sent, e.g. when no API key is configured.
      console.error(`Could not call the Claude API: ${error.message}`);
    } else {
      throw error;
    }
    process.exitCode = 1;
  }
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
