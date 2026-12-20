// Test helper, loaded with `node --import` before the WhatsApp service: stands in for Meta's Graph API and the
// Claude API, so the whole message flow runs on this machine. Nothing leaves it.
//  - A patient number ending in 99 is past WhatsApp's 24-hour window: Meta refuses the reply (131047).
//  - A question with "GAGALAI" makes the Claude API fail.
const asal = globalThis.fetch;
let n = 0;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "request-id": "req_uji" } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const badan = typeof init.body === "string" ? init.body : "";
  if (url.hostname === "api.anthropic.com") {
    if (badan.includes("GAGALAI")) return json(400, { type: "error", error: { type: "invalid_request_error", message: "ujian" } });
    const text = JSON.stringify({
      ejen: "kak-liza", kecemasan: false, sebab: "ujian", bahasa: "ms",
      balasan: "Hai, ini balasan ujian.", maklumat_tiada: false, perlu_staf: false, tempahan: null,
    });
    return json(200, {
      id: `msg_uji${++n}`, type: "message", role: "assistant", model: "uji", content: [{ type: "text", text }],
      stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
    });
  }
  if (url.hostname === "graph.facebook.com" && url.pathname.endsWith("/messages")) {
    const isi = JSON.parse(badan || "{}");
    if (String(isi.to ?? "").endsWith("99")) {
      return json(400, { error: { message: "(#131047) Re-engagement message", type: "OAuthException", code: 131047, error_data: { details: "Message failed to send because more than 24 hours have passed since the customer last replied to this number." } } });
    }
    return json(200, { messaging_product: "whatsapp", messages: [{ id: `wamid.KELUAR${++n}` }] });
  }
  return asal(input, init);
};
