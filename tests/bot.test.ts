import assert from "node:assert/strict";
import { test } from "node:test";
import { answer, MODEL, type ChatTurn, type MessagesClient } from "../src/bot.ts";
import { FALLBACK_REPLY } from "../src/prompt.ts";

type CreateParams = Parameters<MessagesClient["beta"]["messages"]["create"]>[0];

/** A stand-in for the Anthropic client that records the request and returns a canned response. */
function fakeClient(response: { stop_reason: string; content: unknown[] }) {
  const requests: CreateParams[] = [];
  const client = {
    beta: {
      messages: {
        create: async (params: CreateParams) => {
          requests.push(params);
          return response;
        },
      },
    },
  } as unknown as MessagesClient;
  return { client, requests };
}

const FAQ = "Ahad: tutup";

test("returns the model's text and sends the FAQ in the system prompt", async () => {
  const { client, requests } = fakeClient({
    stop_reason: "end_turn",
    content: [
      { type: "thinking", thinking: "" },
      { type: "text", text: " Klinik tutup pada hari Ahad. " },
    ],
  });

  const reply = await answer({ client, faq: FAQ, question: "Ahad buka?" });

  assert.equal(reply, "Klinik tutup pada hari Ahad.");
  const request = requests[0]!;
  assert.equal(request.model, MODEL);
  assert.match(JSON.stringify(request.system), /Ahad: tutup/);
  assert.deepEqual(request.messages, [{ role: "user", content: "Ahad buka?" }]);
});

test("replays earlier messages before the new question", async () => {
  const { client, requests } = fakeClient({ stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] });
  const history: ChatTurn[] = [
    { role: "user", text: "Hai" },
    { role: "assistant", text: "Hai, boleh saya bantu?" },
  ];

  await answer({ client, faq: FAQ, question: "Ahad buka?", history });

  assert.deepEqual(requests[0]!.messages, [
    { role: "user", content: "Hai" },
    { role: "assistant", content: "Hai, boleh saya bantu?" },
    { role: "user", content: "Ahad buka?" },
  ]);
});

test("keeps only recent history and starts it on a user message", async () => {
  const { client, requests } = fakeClient({ stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] });
  const history: ChatTurn[] = [];
  for (let i = 1; i <= 7; i++) {
    history.push({ role: "user", text: `q${i}` }, { role: "assistant", text: `a${i}` });
  }
  history.push({ role: "user", text: "q8" });

  await answer({ client, faq: FAQ, question: "q9", history });

  const sent = requests[0]!.messages;
  assert.deepEqual(sent[0], { role: "user", content: "q4" });
  assert.equal(sent.length, 10);
  assert.deepEqual(sent.at(-1), { role: "user", content: "q9" });
});

test("a declined request gets the fallback reply", async () => {
  const { client } = fakeClient({ stop_reason: "refusal", content: [] });
  assert.equal(await answer({ client, faq: FAQ, question: "x" }), FALLBACK_REPLY);
});

test("a response with no text gets the fallback reply", async () => {
  const { client } = fakeClient({ stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }] });
  assert.equal(await answer({ client, faq: FAQ, question: "x" }), FALLBACK_REPLY);
});
